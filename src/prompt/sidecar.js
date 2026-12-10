/**
 * @fileoverview Async Post-Turn Sidecar Delta Extractor (SPEC §4.2, AGENTS.md Invariant #6).
 * Extracts strictly validated JSON deltas, produces one-tap Undo snapshots,
 * never mutates Tier 0 / Tier 1 cached prefixes, and fails gracefully with retry support.
 */

import { tickConflictClock } from '../engine/conflicts.js';
import { applyInventoryOps } from '../engine/inventory.js';
import { getProgressionStrategy } from '../engine/progression/index.js';
import { extractJsonPayload, validateSidecarDelta } from '../state/validators.js';

export const SIDECAR_SYSTEM_PROMPT = [
    'You are a strict RPG state-delta extractor.',
    'Analyze the latest story exchange and return ONLY a single valid JSON object (no commentary).',
    'Omit unchanged fields. Schema:',
    '{',
    '  "resourceDeltas": { "hp": number, "energy": number, "currency": number },',
    '  "inventoryOps": [{ "op": "add|remove|consume|equip|unequip", "item": { "name": string, "category": "weapon|armor|consumable|key|misc", "quantity": number, "legalityTags": string[] }, "itemId": string, "name": string, "quantity": number, "slot": string }],',
    '  "progressionOps": { "milestone": boolean, "reason": string, "addTrait": string },',
    '  "npcDeltas": [{ "npcId": string, "name": string, "role": string, "trustDelta": number, "addedFact": string, "summary": string }],',
    '  "lawAndConflictOps": { "bountyDeltas": { "polityId": number }, "clockTicks": [{ "conflictId": string, "delta": number, "reason": string }] },',
    '  "timeElapsedHours": number,',
    '  "summary": string',
    '}',
].join('\n');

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
 * @returns {Promise<
 *   | { ok: true, delta: Record<string, any>, rawText: string }
 *   | { ok: false, error: string, retryPayload: { recentTurns: Array<{ role: string, content: string }> } }
 * >}
 */
export async function extractTurnDelta({
    campaign,
    recentTurns = [],
    generateRaw,
    timeoutMs = 15000,
    connectionProfile = '',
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

        const rawText = await Promise.race([
            generateRaw({
                prompt,
                systemPrompt: SIDECAR_SYSTEM_PROMPT,
                connectionProfile: connectionProfile || undefined,
                signal: controller?.signal,
            }),
            timeoutPromise,
        ]);

        const extracted = extractJsonPayload(rawText);
        if (!extracted.ok) {
            return { ok: false, error: extracted.error, retryPayload };
        }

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
        if (timerId !== null) {
            clearTimeout(timerId);
        }
    }
}

/**
 * Advances campaign calendar deterministically by whole/fractional hours.
 * @param {{ day: number, hour: number, season: string, era: string }} calendar
 * @param {number} hours
 * @returns {{ day: number, hour: number, season: string, era: string }}
 */
function advanceCalendar(calendar, hours) {
    const wholeHours = Math.floor(hours);
    if (wholeHours <= 0) return { ...calendar };
    const totalHours = (calendar.hour ?? 0) + wholeHours;
    const daysAdded = Math.floor(totalHours / 24);
    return {
        ...calendar,
        day: (calendar.day ?? 1) + daysAdded,
        hour: totalHours % 24,
    };
}

/**
 * Applies a strictly validated Sidecar Delta to a cloned CampaignState, producing an Undo snapshot
 * and compact Event Chip summary. Guarantees `cachedTier0` and `cachedTier1` stay untouched.
 * @param {Record<string, any>} campaign
 * @param {Record<string, any>} delta
 * @param {{ progressionStrategy?: Record<string, any>, messageIndex?: number, pendingRollSummary?: string | null }} [options]
 * @returns {{
 *   updatedCampaign: Record<string, any>,
 *   undoSnapshot: Record<string, any>,
 *   chipSummary: { messageIndex: number, parts: string[], details: string[], rollSummary: string | null, reverted: boolean },
 *   notifications: string[]
 * }}
 */
export function applyValidatedDelta(campaign, delta, options = {}) {
    const strategy = options.progressionStrategy ?? getProgressionStrategy(campaign?.progressionMode);
    const messageIndex = options.messageIndex ?? -1;

    const undoSnapshot = {
        messageIndex,
        player: structuredClone(campaign.player),
        calendar: structuredClone(campaign.calendar),
        npcs: structuredClone(campaign.npcs),
        conflicts: structuredClone(campaign.world?.conflicts ?? []),
        volatileDeltas: structuredClone(campaign.memory?.volatileDeltas ?? []),
        turnsSinceFlush: Number(campaign.memory?.turnsSinceFlush ?? 0),
    };

    let next = structuredClone(campaign);
    const previousDay = Number(campaign.calendar?.day ?? 1);
    /** @type {string[]} */
    const chipParts = [];
    /** @type {string[]} */
    const notifications = [];

    if (options.pendingRollSummary) {
        chipParts.push(options.pendingRollSummary);
    }

    // 1. Resource Deltas
    const rd = delta.resourceDeltas ?? {};
    const res = next.player.resources;
    if (typeof rd.maxHp === 'number' && rd.maxHp !== 0) {
        res.maxHp = Math.max(1, res.maxHp + Math.trunc(rd.maxHp));
    }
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
    if (Array.isArray(delta.inventoryOps) && delta.inventoryOps.length > 0) {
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

    // 4. NPC Deltas & Mid-Epoch Stubs (NEVER mutate cachedTier1!)
    if (Array.isArray(delta.npcDeltas)) {
        for (const npcDelta of delta.npcDeltas) {
            const existing = next.npcs?.[npcDelta.npcId];
            if (existing) {
                if (!existing.relationship) existing.relationship = { trust: 0, fear: 0, affinity: 0, debts: [] };
                existing.relationship.trust = (existing.relationship.trust ?? 0) + (npcDelta.trustDelta ?? 0);
                existing.relationship.fear = (existing.relationship.fear ?? 0) + (npcDelta.fearDelta ?? 0);
                existing.relationship.affinity =
                    (existing.relationship.affinity ?? 0) + (npcDelta.affinityDelta ?? 0);
                if (npcDelta.addedFact && Array.isArray(existing.knownFacts)) {
                    if (!existing.knownFacts.some((f) => f.toLowerCase() === npcDelta.addedFact.toLowerCase())) {
                        existing.knownFacts.push(npcDelta.addedFact);
                    }
                }
                if (npcDelta.newStatus) {
                    existing.status = npcDelta.newStatus;
                }
                const label = `${existing.name}: ${npcDelta.summary || npcDelta.addedFact || 'standing updated'}`;
                next.memory.volatileDeltas.push({
                    messageIndex,
                    kind: 'npc_delta',
                    npcId: existing.npcId,
                    summary: label,
                });
                chipParts.push(`${existing.name} Δ`);
            } else {
                const stub = `NPC Stub [${npcDelta.name}${npcDelta.role ? ` - ${npcDelta.role}` : ''}]: ${
                    npcDelta.summary || npcDelta.addedFact || 'Encountered mid-scene.'
                }`;
                next.memory.volatileDeltas.push({
                    messageIndex,
                    kind: 'npc_stub',
                    npcId: npcDelta.npcId,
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
    for (const [polId, amount] of Object.entries(lc.bountyDeltas ?? {})) {
        if (!polId || !amount) continue;
        const nextVal = Math.max(0, (next.player.bounties[polId] ?? 0) + Math.trunc(amount));
        if (nextVal === 0) delete next.player.bounties[polId];
        else next.player.bounties[polId] = nextVal;
        chipParts.push(`Bounty ${amount > 0 ? '+' : ''}${amount}g`);
    }
    let conflictCompleted = false;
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

    // 6. Calendar
    if (typeof delta.timeElapsedHours === 'number' && delta.timeElapsedHours > 0) {
        next.calendar = advanceCalendar(next.calendar, delta.timeElapsedHours);
        chipParts.push(`+${Math.floor(delta.timeElapsedHours)}h`);
    }

    if (delta.summary || chipParts.length > 0) {
        next.memory.volatileDeltas.push({
            messageIndex,
            kind: 'turn_delta',
            summary: delta.summary || chipParts.join(' · '),
        });
    }
    next.memory.turnsSinceFlush = Number(next.memory.turnsSinceFlush ?? 0) + 1;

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
