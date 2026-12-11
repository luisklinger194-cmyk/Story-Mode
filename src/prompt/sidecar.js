/**
 * @fileoverview Async Post-Turn Sidecar Delta Extractor (SPEC §4.2, AGENTS.md Invariant #6).
 * Extracts strictly validated JSON deltas, produces full Undo snapshots (including world state),
 * never mutates Tier 0 / Tier 1 cached prefixes, and fails gracefully with retry support.
 */

import { tickConflictClock } from '../engine/conflicts.js';
import { applyInventoryOps } from '../engine/inventory.js';
import { clampRelationshipScore } from '../engine/memory-books.js';
import { getProgressionStrategy } from '../engine/progression/index.js';
import { isSafeIdentifier, normalizeNpcStatus, SEASONS } from '../state/constants.js';
import { isFeatureEnabled } from '../state/features.js';
import { extractJsonPayload, validateSidecarDelta } from '../state/validators.js';
import { applyFeatureDeltas } from './feature-deltas.js';
import { buildFeatureSnapshot, FEATURE_SCHEMA_LINES, FEATURE_SCHEMA_PROPERTIES } from './feature-tier3.js';

export const SIDECAR_SYSTEM_PROMPT = [
    'You are a strict RPG state-delta extractor.',
    'Analyze the latest story exchange and return ONLY a single valid JSON object (no commentary).',
    'Omit unchanged fields. Schema:',
    '{',
    '  "resourceDeltas": { "hp": number, "energy": number, "currency": number },',
    '  "inventoryOps": [{ "op": "add|remove|consume|equip|unequip", "item": { "name": string, "category": "weapon|armor|consumable|key|misc", "quantity": number, "legalityTags": string[] }, "itemId": string, "name": string, "quantity": number, "slot": string }],',
    '  "progressionOps": { "milestone": boolean, "reason": string, "addTrait": string, "skillTicks": [{ "skillId": string, "name": string, "ticks": number }] },',
    '  "npcDeltas": [{ "npcId": string, "name": string, "role": string, "trustDelta": number, "fearDelta": number, "affinityDelta": number, "addedFact": string, "newStatus": "alive|injured|missing|imprisoned|dead|unknown", "summary": string }],',
    '  "lawAndConflictOps": { "bountyDeltas": { "polityId": number }, "clockTicks": [{ "conflictId": string, "delta": number, "reason": string }] },',
    ...FEATURE_SCHEMA_LINES,
    '  "timeElapsedHours": number,',
    '  "summary": string',
    '}',
    'Always include "summary" (one short sentence), even when nothing else changed.',
    'Use encounterOps only when a fight starts, someone joins, flees or surrenders, or it ends; never report combat damage, the game rolls it.',
    'Refer to existing quests, effects and companions by the names in CurrentState.',
].join('\n');

const NUMBER = { type: 'number' };
const STRING = { type: 'string' };

/**
 * JSON schema sent as a structured-output hint on Chat Completion backends. Loose on purpose
 * (no strict mode): the real gatekeeper is `validateSidecarDelta`.
 */
export const SIDECAR_JSON_SCHEMA = Object.freeze({
    name: 'adventure_state_delta',
    description: 'Mechanical state changes caused by the latest story exchange.',
    strict: false,
    value: {
        type: 'object',
        properties: {
            resourceDeltas: { type: 'object', properties: { hp: NUMBER, energy: NUMBER, currency: NUMBER } },
            inventoryOps: { type: 'array', items: { type: 'object' } },
            progressionOps: { type: 'object' },
            npcDeltas: { type: 'array', items: { type: 'object' } },
            lawAndConflictOps: { type: 'object' },
            ...FEATURE_SCHEMA_PROPERTIES,
            timeElapsedHours: NUMBER,
            summary: STRING,
        },
        required: ['summary'],
    },
});

/**
 * Builds a compact sidecar extraction prompt from current state and last 1-2 turns.
 * @param {Record<string, any>} campaign
 * @param {Array<{ role: string, content: string }>} recentTurns
 * @returns {string}
 */
export function buildSidecarPrompt(campaign, recentTurns = []) {
    const res = campaign?.player?.resources ?? {};
    const items = (campaign?.player?.inventory?.items ?? []).map((i) => ({
        id: i.id,
        name: i.name,
        qty: i.quantity,
        equipped: i.equippedSlot,
    }));
    const npcs = Object.values(campaign?.npcs ?? {}).map((n) => ({
        id: n.npcId,
        name: n.name,
    }));
    const snapshot = {
        calendar: campaign?.calendar,
        inventory: items,
        knownNpcs: npcs,
        playerName: campaign?.player?.name,
        resources: res,
        ...buildFeatureSnapshot(campaign),
    };

    const transcript = recentTurns
        .slice(-2)
        .map((t) => `[${String(t.role || 'unknown').toUpperCase()}]: ${String(t.content || '').slice(0, 1800)}`)
        .join('\n\n');

    return [
        `CurrentState: ${JSON.stringify(snapshot)}`,
        '',
        'RecentExchange:',
        transcript,
        '',
        'Return ONLY the JSON delta object.',
    ].join('\n');
}

/**
 * Invokes the sidecar LLM asynchronously with a timeout guard and strict schema validation.
 * NEVER throws and NEVER mutates campaign state.
 * @param {Object} params
 * @param {Record<string, any>} params.campaign
 * @param {Array<{ role: string, content: string }>} params.recentTurns
 * @param {(req: Record<string, any>) => Promise<string>} params.generateRaw
 * @param {number} [params.timeoutMs]
 * @param {string} [params.connectionProfile]
 * @param {number} [params.maxTokens]
 */
export async function extractTurnDelta({
    campaign,
    recentTurns = [],
    generateRaw,
    timeoutMs = 15000,
    connectionProfile = '',
    maxTokens = 1024,
}) {
    const retryPayload = { recentTurns: structuredClone(recentTurns) };
    if (typeof generateRaw !== 'function') {
        return { ok: false, error: 'Sidecar generateRaw adapter is unavailable.', retryPayload };
    }

    const prompt = buildSidecarPrompt(campaign, recentTurns);
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timerId = null;

    try {
        const timeoutPromise = new Promise((_, reject) => {
            timerId = setTimeout(() => {
                controller?.abort();
                reject(new Error(`Sidecar timed out after ${timeoutMs}ms.`));
            }, Math.max(50, timeoutMs));
        });
        const callModel = (withSchema) =>
            Promise.race([
                generateRaw({
                    prompt,
                    systemPrompt: SIDECAR_SYSTEM_PROMPT,
                    connectionProfile: connectionProfile || undefined,
                    maxTokens,
                    signal: controller?.signal,
                    ...(withSchema ? { jsonSchema: SIDECAR_JSON_SCHEMA } : {}),
                }),
                timeoutPromise,
            ]);

        let rawText = await callModel(true);
        // SillyTavern answers '{}' when a source cannot honour the schema. A real reply always
        // carries "summary", so an empty object means "ask again without the schema".
        if (String(rawText ?? '').trim() === '{}') rawText = await callModel(false);

        const extracted = extractJsonPayload(rawText);
        if (!extracted.ok) return { ok: false, error: extracted.error, retryPayload };

        const validated = validateSidecarDelta(extracted.data);
        if (!validated.ok) {
            return {
                ok: false,
                error: `Sidecar schema validation failed: ${validated.errors.join(' ')}`,
                retryPayload,
            };
        }
        return { ok: true, delta: validated.value, rawText: String(rawText) };
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, error: `Sidecar call failed: ${message}`, retryPayload };
    } finally {
        if (timerId !== null) clearTimeout(timerId);
    }
}

/**
 * Advances campaign calendar deterministically by whole or fractional hours, carrying
 * `hourRemainder` across turns and rotating `season` every 90 days (B15).
 * @param {{ day: number, hour: number, hourRemainder?: number, season: string, era: string }} calendar
 * @param {number} hours
 */
export function advanceCalendar(calendar, hours) {
    if (typeof hours !== 'number' || !Number.isFinite(hours) || hours <= 0) {
        return { ...calendar, hourRemainder: Number(calendar.hourRemainder ?? 0) };
    }
    const accumulated = Number(calendar.hourRemainder ?? 0) + hours;
    const wholeHours = Math.floor(accumulated);
    const nextRemainder = Number((accumulated - wholeHours).toFixed(4));
    const totalHours = (calendar.hour ?? 0) + wholeHours;
    const daysAdded = Math.floor(totalHours / 24);
    const prevDay = Math.max(1, Math.floor(calendar.day ?? 1));
    const nextDay = prevDay + daysAdded;

    let nextSeason = calendar.season || 'Autumn';
    const seasonSteps = Math.floor((nextDay - 1) / 90) - Math.floor((prevDay - 1) / 90);
    if (seasonSteps > 0) {
        const curIdx = SEASONS.indexOf(nextSeason);
        const startIdx = curIdx >= 0 ? curIdx : 2;
        nextSeason = SEASONS[(startIdx + seasonSteps) % SEASONS.length];
    }

    return {
        ...calendar,
        day: nextDay,
        hour: totalHours % 24,
        hourRemainder: nextRemainder,
        season: nextSeason,
    };
}

/**
 * Applies a strictly validated Sidecar Delta to a cloned CampaignState, producing a complete
 * Undo snapshot (including world state, B7) and compact Event Chip summary.
 * Guarantees `cachedTier0` and `cachedTier1` stay untouched and blocks prototype pollution (S1).
 * @param {Record<string, any>} campaign
 * @param {Record<string, any>} delta
 * @param {{ progressionStrategy?: Record<string, any>, messageIndex?: number, pendingRollSummary?: string | null, incrementTurn?: boolean }} [options]
 */
export function applyValidatedDelta(campaign, delta, options = {}) {
    const strategy = options.progressionStrategy ?? getProgressionStrategy(campaign?.progressionMode);
    const messageIndex = options.messageIndex ?? -1;

    const undoSnapshot = {
        messageIndex,
        player: structuredClone(campaign.player),
        calendar: structuredClone(campaign.calendar),
        world: structuredClone(campaign.world),
        npcs: structuredClone(campaign.npcs),
        conflicts: structuredClone(campaign.world?.conflicts ?? []),
        volatileDeltas: structuredClone(campaign.memory?.volatileDeltas ?? []),
        turnsSinceFlush: Number(campaign.memory?.turnsSinceFlush ?? 0),
        appliedDelta: structuredClone(delta),
    };

    let next = structuredClone(campaign);
    const previousDay = Number(campaign.calendar?.day ?? 1);
    /** @type {string[]} */
    const chipParts = [];
    /** @type {string[]} */
    const notifications = [];

    if (options.pendingRollSummary) chipParts.push(options.pendingRollSummary);

    // 1. Resource Deltas
    const rd = delta.resourceDeltas ?? {};
    const res = next.player.resources;
    if (typeof rd.maxHp === 'number' && rd.maxHp !== 0) res.maxHp = Math.max(1, res.maxHp + Math.trunc(rd.maxHp));
    if (typeof rd.hp === 'number' && rd.hp !== 0) {
        const before = res.hp;
        res.hp = Math.max(0, Math.min(res.maxHp, res.hp + Math.trunc(rd.hp)));
        const diff = res.hp - before;
        if (diff !== 0) chipParts.push(`${diff > 0 ? '+' : ''}${diff} HP`);
    }
    if (typeof rd.maxEnergy === 'number' && rd.maxEnergy !== 0) {
        res.maxEnergy = Math.max(0, res.maxEnergy + Math.trunc(rd.maxEnergy));
    }
    if (typeof rd.energy === 'number' && rd.energy !== 0) {
        const before = res.energy;
        res.energy = Math.max(0, Math.min(res.maxEnergy, res.energy + Math.trunc(rd.energy)));
        const diff = res.energy - before;
        if (diff !== 0) chipParts.push(`${diff > 0 ? '+' : ''}${diff} EN`);
    }
    if (typeof rd.currency === 'number' && rd.currency !== 0) {
        const before = res.currency;
        res.currency = Math.max(0, res.currency + Math.trunc(rd.currency));
        const diff = res.currency - before;
        if (diff !== 0) chipParts.push(`${diff > 0 ? '+' : ''}${diff}g`);
    }

    // 2. Inventory Ops
    if (isFeatureEnabled(next, 'inventory') && Array.isArray(delta.inventoryOps) && delta.inventoryOps.length > 0) {
        const invResult = applyInventoryOps(next.player.inventory, delta.inventoryOps);
        next.player.inventory = invResult.updatedInventory;
        chipParts.push(...invResult.notifications);
        notifications.push(...invResult.notifications);
    }

    // 3. Progression Ops
    if (delta.progressionOps && Object.keys(delta.progressionOps).length > 0) {
        const progResult = strategy.applyDelta(next.player, delta.progressionOps, {
            day: next.calendar.day,
            powerSystem: next.world?.powerSystem,
        });
        next.player = progResult.updatedState;
        chipParts.push(...progResult.notifications);
        notifications.push(...progResult.notifications);
    }

    // 4. NPC Deltas & Mid-Epoch Stubs (guarded by isSafeIdentifier + Object.hasOwn, S1; clamped scores, B15)
    if (isFeatureEnabled(next, 'npcMemory') && Array.isArray(delta.npcDeltas)) {
        for (const npcDelta of delta.npcDeltas) {
            if (!isSafeIdentifier(npcDelta?.npcId)) continue;
            const npcId = npcDelta.npcId.trim();
            const existing = next.npcs && Object.hasOwn(next.npcs, npcId) ? next.npcs[npcId] : null;
            if (existing) {
                if (!existing.relationship) existing.relationship = { trust: 0, fear: 0, affinity: 0, debts: [] };
                existing.relationship.trust = clampRelationshipScore(
                    (existing.relationship.trust ?? 0) + (npcDelta.trustDelta ?? 0),
                );
                existing.relationship.fear = clampRelationshipScore(
                    (existing.relationship.fear ?? 0) + (npcDelta.fearDelta ?? 0),
                );
                existing.relationship.affinity = clampRelationshipScore(
                    (existing.relationship.affinity ?? 0) + (npcDelta.affinityDelta ?? 0),
                );
                if (npcDelta.addedFact && Array.isArray(existing.knownFacts)) {
                    if (!existing.knownFacts.some((f) => f.toLowerCase() === npcDelta.addedFact.toLowerCase())) {
                        existing.knownFacts.push(npcDelta.addedFact);
                    }
                }
                const normalizedStatus = normalizeNpcStatus(npcDelta.newStatus);
                if (normalizedStatus) existing.status = normalizedStatus;
                const label = `${existing.name}: ${npcDelta.summary || npcDelta.addedFact || 'standing updated'}`;
                next.memory.volatileDeltas.push({ messageIndex, kind: 'npc_delta', npcId: existing.npcId, summary: label });
                chipParts.push(`${existing.name} Δ`);
            } else {
                const stub = `NPC Stub [${npcDelta.name}${npcDelta.role ? ` - ${npcDelta.role}` : ''}]: ${
                    npcDelta.summary || npcDelta.addedFact || 'Encountered mid-scene.'
                }`;
                next.memory.volatileDeltas.push({
                    messageIndex,
                    kind: 'npc_stub',
                    npcId,
                    name: npcDelta.name,
                    role: npcDelta.role || 'Encountered Contact',
                    addedFact: npcDelta.addedFact || '',
                    summary: stub,
                });
                chipParts.push(`Met ${npcDelta.name}`);
            }
        }
    }

    // 5. Law & Conflict Ops
    const lc = delta.lawAndConflictOps ?? { bountyDeltas: {}, clockTicks: [] };
    if (isFeatureEnabled(next, 'geopolitics')) {
        for (const [polId, amount] of Object.entries(lc.bountyDeltas ?? {})) {
            if (!isSafeIdentifier(polId) || !amount) continue;
            const prevBounty = Object.hasOwn(next.player.bounties, polId) ? next.player.bounties[polId] : 0;
            const nextVal = Math.max(0, prevBounty + Math.trunc(amount));
            if (nextVal === 0) delete next.player.bounties[polId];
            else next.player.bounties[polId] = nextVal;
            chipParts.push(`Bounty ${amount > 0 ? '+' : ''}${amount}g`);
        }
    }
    let conflictCompleted = false;
    if (isFeatureEnabled(next, 'conflicts')) {
        for (const tick of lc.clockTicks ?? []) {
            const tickRes = tickConflictClock(next, tick.conflictId, tick.delta);
            if (tickRes.ticked) {
                next = tickRes.updatedCampaign;
                const clock = (next.world?.conflicts ?? []).find((c) => c.id === tick.conflictId);
                if (clock) chipParts.push(`${clock.title} ${clock.filled}/${clock.segments}`);
                if (tickRes.completed) {
                    conflictCompleted = true;
                    notifications.push(...tickRes.appliedEffects);
                }
            }
        }
    }

    // 6. Calendar (carries fractional hours & rotates seasons, B15)
    if (typeof delta.timeElapsedHours === 'number' && delta.timeElapsedHours > 0) {
        next.calendar = advanceCalendar(next.calendar, delta.timeElapsedHours);
        chipParts.push(`+${delta.timeElapsedHours}h`);
    }

    // 7. Game features (quests, conditions, abilities, encounter, party, shops)
    const features = applyFeatureDeltas(next, delta, { hours: delta.timeElapsedHours });
    next = features.campaign;
    chipParts.push(...features.chipParts);

    if (delta.summary || chipParts.length > 0) {
        next.memory.volatileDeltas.push({
            messageIndex,
            kind: 'turn_delta',
            summary: delta.summary || chipParts.join(' · '),
        });
    }
    if (options.incrementTurn !== false) {
        next.memory.turnsSinceFlush = Number(next.memory.turnsSinceFlush ?? 0) + 1;
    }

    // Enforce Tier 0 & Tier 1 prefix immutability explicitly
    next.memory.cachedTier0 = campaign.memory.cachedTier0;
    next.memory.cachedTier1 = campaign.memory.cachedTier1;

    return {
        updatedCampaign: next,
        undoSnapshot,
        previousDay,
        newDay: Number(next.calendar?.day ?? previousDay),
        conflictCompleted,
        chipSummary: {
            messageIndex,
            parts: chipParts.length > 0 ? chipParts : ['No mechanical changes'],
            details: notifications.length > 0 ? notifications : chipParts,
            rollSummary: options.pendingRollSummary ?? null,
            reverted: false,
        },
        notifications,
    };
}
