/**
 * @fileoverview 4-Tier Stratified Prompt-Cache Assembler (SPEC §4.1, AGENTS.md Invariant #2).
 * Guarantees byte-for-byte identical Tier 0 (Frozen) and Tier 1 (Epoch-Locked) prefixes
 * across turns between Epoch Flushes using deterministic key serialization.
 */

import { evaluateJurisdictionStatus } from '../engine/geopolitics.js';
import { getEncumbrance } from '../engine/inventory.js';
import { getProgressionStrategy } from '../engine/progression/index.js';
import {
    canonicalSerialize,
    fingerprintText,
    getActiveJurisdiction,
    parseCyoaChoices,
} from './formatters.js';

export { canonicalSerialize, fingerprintText, getActiveJurisdiction, parseCyoaChoices };

/**
 * Builds the FROZEN Tier 0 system prefix.
 * STRICT INVARIANT: NEVER includes mutable per-turn values (HP, energy, currency, level,
 * inventory items, turn count, calendar, dice rolls, timestamps, or live NPC moods).
 * @param {Record<string, any>} campaign
 * @param {Record<string, any>} [progressionStrategy]
 * @returns {string}
 */
export function buildTier0Prompt(campaign, progressionStrategy) {
    const strategy = progressionStrategy ?? getProgressionStrategy(campaign?.progressionMode);
    const seed = campaign?.world?.seed ?? {};
    const powerSystem = campaign?.world?.powerSystem ?? {};
    const macroPolities = Array.isArray(campaign?.world?.polities)
        ? [...campaign.world.polities]
              .sort((a, b) => String(a.id).localeCompare(String(b.id)))
              .map((p) => ({
                  id: p.id,
                  name: p.name,
                  politicalSystem: p.politicalSystem ?? '',
                  type: p.type ?? 'kingdom',
              }))
        : [];

    const staticPayload = {
        campaignTitle: campaign?.title ?? 'Untitled Adventure',
        defaultPlayMode: campaign?.playMode ?? 'ttrpg',
        macroPolities,
        playerCorePersona: {
            archetype: campaign?.player?.progression?.archetype ?? 'Wanderer',
            name: campaign?.player?.name ?? 'Wanderer',
            originPolityId: campaign?.player?.originPolityId ?? null,
            personaSummary: campaign?.player?.personaSummary ?? '',
        },
        powerSystem,
        worldBible: {
            genre: seed.genre ?? 'Fantasy',
            summary: seed.summary ?? '',
            tone: seed.tone ?? 'Grounded Adventure',
        },
    };

    return [
        '=== TIER 0: ADVENTURE ENGINE CORE (STATIC) ===',
        'Role: You are the Game Master narrating an interactive story campaign.',
        'Output Rules:',
        '- Write vivid, grounded narrative prose reacting to player intent and world state.',
        '- Never invent or override pre-rolled deterministic check results provided in the volatile turn block.',
        '- Never emit raw stat tables or JSON blocks inside narrative prose.',
        '- When the active turn mode is CYOA, append 3-4 concise player options inside <choices>...</choices> tags at the very end.',
        '',
        strategy.formatTier0Rules(),
        '',
        `StaticWorldSpec: ${canonicalSerialize(staticPayload)}`,
    ].join('\n');
}

/**
 * Builds the EPOCH-LOCKED Tier 1 system prefix.
 * Rebuilt ONLY at campaign creation or Epoch Flush (never mid-epoch).
 * Respects NPC information asymmetry (exposes only `knownFacts`, never `secretsHeld`).
 * @param {Record<string, any>} campaign
 * @returns {string}
 */
export function buildTier1Prompt(campaign) {
    const { node } = getActiveJurisdiction(campaign);
    const currentNodeId = campaign?.world?.map?.currentNodeId ?? '';

    const politiesSnapshot = Array.isArray(campaign?.world?.polities)
        ? [...campaign.world.polities]
              .sort((a, b) => String(a.id).localeCompare(String(b.id)))
              .map((p) => ({
                  capitalNodeId: p.capitalNodeId ?? null,
                  id: p.id,
                  laws: Array.isArray(p.laws)
                      ? [...p.laws]
                            .sort((a, b) => String(a.id).localeCompare(String(b.id)))
                            .map((l) => ({
                                category: l.category,
                                id: l.id,
                                severity: l.severity,
                                tag: l.tag,
                                title: l.title,
                            }))
                      : [],
                  name: p.name,
                  resources: p.resources ?? 50,
                  stability: p.stability ?? 50,
              }))
        : [];

    const conflictsSnapshot = Array.isArray(campaign?.world?.conflicts)
        ? [...campaign.world.conflicts]
              .sort((a, b) => String(a.id).localeCompare(String(b.id)))
              .map((c) => ({
                  aggressorId: c.aggressorId ?? null,
                  defenderId: c.defenderId ?? null,
                  filled: c.filled ?? 0,
                  id: c.id,
                  segments: c.segments ?? 6,
                  targetNodeId: c.targetNodeId ?? null,
                  title: c.title ?? '',
                  type: c.type ?? 'conflict',
              }))
        : [];

    const npcMap = campaign?.npcs && typeof campaign.npcs === 'object' ? campaign.npcs : {};
    const presentNpcs = Object.values(npcMap)
        .filter((n) => n && (!currentNodeId || n.currentNodeId === currentNodeId))
        .sort((a, b) => String(a.npcId).localeCompare(String(b.npcId)))
        .map((n) => ({
            episodicHistory: Array.isArray(n.episodicHistory) ? n.episodicHistory : [],
            factionId: n.factionId ?? null,
            knownFacts: Array.isArray(n.knownFacts) ? n.knownFacts : [],
            name: n.name ?? n.npcId,
            npcId: n.npcId,
            relationship: n.relationship ?? { affinity: 0, fear: 0, trust: 0 },
            role: n.role ?? '',
            status: n.status ?? 'alive',
        }));

    const epochPayload = {
        activeRegion: node
            ? {
                  id: node.id,
                  name: node.name,
                  ownerPolityId: node.ownerPolityId ?? null,
                  region: node.region ?? '',
                  status: node.status ?? 'normal',
              }
            : { id: currentNodeId || 'unknown', name: 'Starting Area' },
        conflicts: conflictsSnapshot,
        diplomacy: campaign?.world?.diplomacy ?? {},
        epoch: campaign?.memory?.epochCounter ?? 1,
        globalChronicle: Array.isArray(campaign?.memory?.globalChronicle)
            ? campaign.memory.globalChronicle
            : [],
        polities: politiesSnapshot,
        presentNpcMemoryBooks: presentNpcs,
    };

    return [
        '=== TIER 1: EPOCH-LOCKED WORLD STATE ===',
        `EpochSnapshot: ${canonicalSerialize(epochPayload)}`,
    ].join('\n');
}

/**
 * Builds the compact VOLATILE Tier 3 Depth-0 ephemeral block (injected right before latest turn,
 * never persisted into chat history).
 * @param {Record<string, any>} campaign
 * @param {{ pendingRoll?: Record<string, any> | null, extraNotes?: string[] }} [turnContext]
 * @returns {string}
 */
export function buildTier3EphemeralBlock(campaign, turnContext = {}) {
    const strategy = getProgressionStrategy(campaign?.progressionMode);
    const jurisdiction = evaluateJurisdictionStatus(campaign);
    const { node, polity, contraband, heatLevel } = jurisdiction;
    const res = campaign?.player?.resources ?? { hp: 30, maxHp: 30, energy: 10, maxEnergy: 10, currency: 0 };
    const cal = campaign?.calendar ?? { day: 1, hour: 8, season: 'Autumn', era: 'Year 1' };
    const inv = campaign?.player?.inventory ?? { encumbranceMode: 'slots', maxSlots: 12, items: [] };
    const enc = getEncumbrance(inv);

    const equipped = (inv.items ?? [])
        .filter((i) => Boolean(i.equippedSlot))
        .map((i) => `${i.name}[${i.equippedSlot}]`);
    const carried = (inv.items ?? [])
        .filter((i) => !i.equippedSlot)
        .slice(0, 10)
        .map((i) => (i.quantity > 1 ? `${i.name} x${i.quantity}` : i.name));

    const bounties = Object.entries(campaign?.player?.bounties ?? {})
        .filter(([, amt]) => Number(amt) > 0)
        .map(([polId, amt]) => `${polId}:${amt}`);

    const urgentConflicts = (campaign?.world?.conflicts ?? [])
        .filter((c) => c && !c.completed && c.segments > 0 && c.filled / c.segments >= 0.75)
        .map((c) => `${c.title} (${c.filled}/${c.segments})`);

    const volatileDeltas = Array.isArray(campaign?.memory?.volatileDeltas)
        ? campaign.memory.volatileDeltas.slice(-12)
        : [];

    const lines = [
        '=== TIER 3: LIVE TURN STATE (EPHEMERAL) ===',
        `mode: ${campaign?.playMode ?? 'ttrpg'}${campaign?.playMode === 'cyoa' ? ' (append 3-4 options in <choices>...</choices>)' : ' (structured TTRPG)'}`,
        `location: ${node?.name ?? 'Unknown'}${polity ? ` (${polity.name})` : ''} | heat: ${heatLevel}`,
        `calendar: Day ${cal.day}, ${String(cal.hour).padStart(2, '0')}:00 (${cal.season}, ${cal.era})`,
        `resources: HP ${res.hp}/${res.maxHp} | Energy ${res.energy}/${res.maxEnergy} | Currency ${res.currency}`,
        `progression: ${strategy.formatTier3Summary(campaign?.player, campaign?.world?.powerSystem)}`,
        `inventory_load: ${enc.mode === 'weight' ? `${enc.usedWeight}/${enc.maxWeight} wt` : `${enc.usedSlots}/${enc.maxSlots} slots`}${enc.overencumbered ? ' [OVERENCUMBERED]' : ''}`,
        `equipped: ${equipped.length ? equipped.join(', ') : 'None'}`,
        `carried: ${carried.length ? carried.join(', ') : 'Empty'}`,
    ];

    if (contraband.violations.length > 0) {
        const list = contraband.violations
            .map((v) => `${v.itemName} violates "${v.lawTitle}" (${v.severity})`)
            .join('; ');
        lines.push(`contraband_alerts: ${list}`);
    }
    if (bounties.length > 0) {
        lines.push(`active_bounties: ${bounties.join(', ')}`);
    }
    if (urgentConflicts.length > 0) {
        lines.push(`urgent_conflicts: ${urgentConflicts.join('; ')}`);
    }
    if (volatileDeltas.length > 0) {
        lines.push('recent_volatile_deltas:');
        for (const entry of volatileDeltas) {
            const text = typeof entry === 'string' ? entry : entry.summary ?? canonicalSerialize(entry);
            lines.push(`  - ${text}`);
        }
    }
    if (turnContext?.pendingRoll) {
        lines.push(
            `pre_resolved_check: ${turnContext.pendingRoll.mechanicalSummary} (HONOR THIS EXACT OUTCOME)`,
        );
    }
    if (Array.isArray(turnContext?.extraNotes)) {
        for (const note of turnContext.extraNotes) {
            if (note) lines.push(`note: ${note}`);
        }
    }

    return lines.join('\n');
}

/**
 * Formats message content with optional Anthropic ephemeral cache_control marker.
 * @param {string | Array<Record<string, any>>} content
 * @param {boolean} withBreakpoint
 * @returns {string | Array<Record<string, any>>}
 */
function formatMessageContent(content, withBreakpoint) {
    if (!withBreakpoint) return content;
    if (typeof content === 'string') {
        return [{ type: 'text', text: content, cache_control: { type: 'ephemeral' } }];
    }
    if (Array.isArray(content) && content.length > 0) {
        const cloned = content.map((part) => (part && typeof part === 'object' ? { ...part } : part));
        const last = cloned[cloned.length - 1];
        if (last && typeof last === 'object') {
            last.cache_control = { type: 'ephemeral' };
        }
        return cloned;
    }
    return content;
}

/**
 * Assembles the complete 4-Tier Stratified Prompt Stack without mutating Tier 0, Tier 1,
 * or prior Tier 2 messages.
 * @param {Record<string, any>} campaign
 * @param {Array<{ role: string, content: any, name?: string }>} [nativeMessages]
 * @param {{ pendingRoll?: Record<string, any> | null, extraNotes?: string[] }} [turnContext]
 * @param {{ cacheControlMode?: 'none' | 'anthropic', enableMovingBreakpoint?: boolean }} [options]
 * @returns {{
 *   messages: Array<Record<string, any>>,
 *   tier0Text: string,
 *   tier1Text: string,
 *   tier3Text: string,
 *   tier0Hash: string,
 *   tier1Hash: string,
 *   breakpoints: { tier0Index: number, tier1Index: number, tier2MovingIndex: number | null },
 *   stats: { tier0Chars: number, tier1Chars: number, tier2Count: number, tier3Chars: number }
 * }}
 */
export function assemblePromptStack(campaign, nativeMessages = [], turnContext = {}, options = {}) {
    const useAnthropicCache = options.cacheControlMode === 'anthropic';
    const enableMoving = options.enableMovingBreakpoint !== false;

    const tier0Text =
        typeof campaign?.memory?.cachedTier0 === 'string' && campaign.memory.cachedTier0.length > 0
            ? campaign.memory.cachedTier0
            : buildTier0Prompt(campaign);
    const tier1Text =
        typeof campaign?.memory?.cachedTier1 === 'string' && campaign.memory.cachedTier1.length > 0
            ? campaign.memory.cachedTier1
            : buildTier1Prompt(campaign);
    const tier3Text = buildTier3EphemeralBlock(campaign, turnContext);

    const lastFlushed = Number(campaign?.memory?.lastFlushedMessageIndex ?? -1);
    const startIdx = Math.max(0, lastFlushed + 1);
    const chatTurns = nativeMessages
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
        .slice(startIdx)
        .map((m) => ({
            role: m.role,
            content: typeof m.content === 'string' ? m.content : structuredClone(m.content),
            ...(m.name ? { name: m.name } : {}),
        }));

    const hasTrailingUserTurn =
        chatTurns.length > 0 && chatTurns[chatTurns.length - 1].role === 'user';
    const priorTurns = hasTrailingUserTurn ? chatTurns.slice(0, -1) : chatTurns;
    const latestUserTurn = hasTrailingUserTurn ? chatTurns[chatTurns.length - 1] : null;

    /** @type {Array<Record<string, any>>} */
    const messages = [
        { role: 'system', content: formatMessageContent(tier0Text, useAnthropicCache) },
        { role: 'system', content: formatMessageContent(tier1Text, useAnthropicCache) },
    ];

    /** @type {number | null} */
    let tier2MovingIndex = null;
    const movingTargetInPrior =
        useAnthropicCache && enableMoving && priorTurns.length >= 2 ? priorTurns.length - 1 : -1;

    priorTurns.forEach((msg, idx) => {
        const markHere = idx === movingTargetInPrior;
        if (markHere) tier2MovingIndex = messages.length;
        messages.push({ ...msg, content: formatMessageContent(msg.content, markHere) });
    });

    // Tier 3 ephemeral Depth-0 injection right before latest user message (never cached, never saved)
    messages.push({ role: 'system', content: tier3Text });
    if (latestUserTurn) messages.push(latestUserTurn);

    return {
        messages,
        tier0Text,
        tier1Text,
        tier3Text,
        tier0Hash: fingerprintText(tier0Text),
        tier1Hash: fingerprintText(tier1Text),
        breakpoints: { tier0Index: 0, tier1Index: 1, tier2MovingIndex },
        stats: {
            tier0Chars: tier0Text.length,
            tier1Chars: tier1Text.length,
            tier2Count: priorTurns.length,
            tier3Chars: tier3Text.length,
        },
    };
}
