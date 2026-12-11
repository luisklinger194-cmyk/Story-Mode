/**
 * @fileoverview 4-Tier Stratified Prompt-Cache Assembler (SPEC §4.1, AGENTS.md Invariant #2).
 * Guarantees byte-for-byte identical Tier 0 (Frozen) and Tier 1 (Epoch-Locked) prefixes
 * across turns between Epoch Flushes using deterministic code-point sorting & serialization.
 */

import { evaluateJurisdictionStatus } from '../engine/geopolitics.js';
import { getEncumbrance } from '../engine/inventory.js';
import { computeRelationshipBand } from '../engine/memory-books.js';
import { getProgressionStrategy } from '../engine/progression/index.js';
import { compareCodePoint } from '../state/constants.js';
import { isFeatureEnabled } from '../state/features.js';
import { buildFeatureTier3Lines } from './feature-tier3.js';
import {
    canonicalSerialize,
    collectPreservedSystemContext,
    fingerprintText,
    formatMessageContent,
    getActiveJurisdiction,
    parseCyoaChoices,
    selectTier2Turns,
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
    const geopoliticsOn = isFeatureEnabled(campaign, 'geopolitics');
    const macroPolities =
        geopoliticsOn && Array.isArray(campaign?.world?.polities)
            ? [...campaign.world.polities]
                  .sort((a, b) => compareCodePoint(a.id, b.id))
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

    const customInstructions =
        typeof campaign?.customInstructions === 'string' && campaign.customInstructions.trim()
            ? campaign.customInstructions.trim()
            : '';

    const parts = [
        '=== TIER 0: ADVENTURE ENGINE CORE (STATIC) ===',
        'Role: You are the Game Master narrating an interactive story campaign.',
        'Output Rules:',
        '- Write vivid, grounded narrative prose reacting to player intent and world state.',
        '- Never invent or override pre-rolled deterministic check results provided in the volatile turn block.',
        '- Never emit raw stat tables or JSON blocks inside narrative prose.',
        '- When the active turn mode is CYOA, append 3-4 concise player options inside <choices>...</choices> tags at the very end.',
    ];
    if (customInstructions) {
        parts.push('', `CustomGMInstructions: ${customInstructions}`);
    }
    parts.push('', strategy.formatTier0Rules(), '', `StaticWorldSpec: ${canonicalSerialize(staticPayload)}`);
    return parts.join('\n');
}

/**
 * Builds the EPOCH-LOCKED Tier 1 system prefix.
 * Rebuilt ONLY at campaign creation or Epoch Flush (never mid-epoch).
 * Stores coarse epoch-locked relationship bands (not live numeric moods, R1) and never leaks `secretsHeld`.
 * @param {Record<string, any>} campaign
 * @returns {string}
 */
export function buildTier1Prompt(campaign) {
    const { node } = getActiveJurisdiction(campaign);
    const currentNodeId = campaign?.world?.map?.currentNodeId ?? '';
    const geopoliticsOn = isFeatureEnabled(campaign, 'geopolitics');
    const conflictsOn = isFeatureEnabled(campaign, 'conflicts');
    const npcMemoryOn = isFeatureEnabled(campaign, 'npcMemory');

    const politiesSnapshot =
        geopoliticsOn && Array.isArray(campaign?.world?.polities)
            ? [...campaign.world.polities]
                  .sort((a, b) => compareCodePoint(a.id, b.id))
                  .map((p) => ({
                      capitalNodeId: p.capitalNodeId ?? null,
                      id: p.id,
                      laws: Array.isArray(p.laws)
                          ? [...p.laws]
                                .sort((a, b) => compareCodePoint(a.id, b.id))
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

    const conflictsSnapshot =
        conflictsOn && Array.isArray(campaign?.world?.conflicts)
            ? [...campaign.world.conflicts]
                  .sort((a, b) => compareCodePoint(a.id, b.id))
                  .map((c) => ({
                      aggressorPolityId: c.aggressorPolityId ?? null,
                      completed: Boolean(c.completed),
                      defenderPolityId: c.defenderPolityId ?? null,
                      filled: c.filled ?? 0,
                      id: c.id,
                      segments: c.segments ?? 6,
                      targetNodeId: c.targetNodeId ?? null,
                      title: c.title ?? '',
                      type: c.type ?? 'conflict',
                  }))
            : [];

    const npcMap = npcMemoryOn && campaign?.npcs && typeof campaign.npcs === 'object' ? campaign.npcs : {};
    const presentNpcs = Object.values(npcMap)
        .filter((n) => n && (!currentNodeId || n.currentNodeId === currentNodeId))
        .sort((a, b) => compareCodePoint(a.npcId, b.npcId))
        .map((n) => ({
            episodicHistory: Array.isArray(n.episodicHistory) ? n.episodicHistory : [],
            factionId: n.factionId ?? null,
            knownFacts: Array.isArray(n.knownFacts) ? n.knownFacts : [],
            name: n.name ?? n.npcId,
            npcId: n.npcId,
            relationshipBand: computeRelationshipBand(n.relationship),
            role: n.role ?? '',
            status: n.status ?? 'alive',
        }));

    const epochPayload = {
        activeRegion: node
            ? {
                  id: node.id,
                  name: node.name,
                  ownerPolityId: geopoliticsOn ? (node.ownerPolityId ?? null) : null,
                  region: node.region ?? '',
                  status: node.status ?? 'normal',
              }
            : { id: currentNodeId || 'unknown', name: 'Starting Area' },
        conflicts: conflictsSnapshot,
        diplomacy: geopoliticsOn ? (campaign?.world?.diplomacy ?? {}) : {},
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
 * never persisted into chat history). Carries live NPC standings (R1) and optional preserved context.
 * @param {Record<string, any>} campaign
 * @param {{ pendingRoll?: Record<string, any> | null, extraNotes?: string[], preservedSystemContext?: string[] }} [turnContext]
 * @returns {string}
 */
export function buildTier3EphemeralBlock(campaign, turnContext = {}) {
    const strategy = getProgressionStrategy(campaign?.progressionMode);
    const geopoliticsOn = isFeatureEnabled(campaign, 'geopolitics');
    const inventoryOn = isFeatureEnabled(campaign, 'inventory');
    const conflictsOn = isFeatureEnabled(campaign, 'conflicts');
    const npcMemoryOn = isFeatureEnabled(campaign, 'npcMemory');

    const { node, polity, contraband, heatLevel } = evaluateJurisdictionStatus(campaign);
    const res = campaign?.player?.resources ?? { hp: 30, maxHp: 30, energy: 10, maxEnergy: 10, currency: 0 };
    const cal = campaign?.calendar ?? { day: 1, hour: 8, season: 'Autumn', era: 'Year 1' };
    const inv = campaign?.player?.inventory ?? { encumbranceMode: 'slots', maxSlots: 12, items: [] };
    const enc = getEncumbrance(inv);
    const currentNodeId = campaign?.world?.map?.currentNodeId ?? '';

    const equipped = (inv.items ?? []).filter((i) => Boolean(i.equippedSlot)).map((i) => `${i.name}[${i.equippedSlot}]`);
    const carried = (inv.items ?? [])
        .filter((i) => !i.equippedSlot)
        .slice(0, 10)
        .map((i) => (i.quantity > 1 ? `${i.name} x${i.quantity}` : i.name));
    const bounties = geopoliticsOn
        ? Object.entries(campaign?.player?.bounties ?? {})
              .filter(([, amt]) => Number(amt) > 0)
              .map(([polId, amt]) => `${polId}:${amt}`)
        : [];
    const urgentConflicts = conflictsOn
        ? (campaign?.world?.conflicts ?? [])
              .filter((c) => c && !c.completed && c.segments > 0 && c.filled / c.segments >= 0.75)
              .map((c) => `${c.title} (${c.filled}/${c.segments})`)
        : [];

    const presentStandings = npcMemoryOn
        ? Object.values(campaign?.npcs ?? {})
              .filter((n) => n && (!currentNodeId || n.currentNodeId === currentNodeId))
              .sort((a, b) => compareCodePoint(a.npcId, b.npcId))
              .slice(0, 8)
              .map((n) => {
                  const r = n.relationship ?? { trust: 0, fear: 0, affinity: 0 };
                  return `${n.name}[${n.status ?? 'alive'}] trust:${r.trust ?? 0} fear:${r.fear ?? 0} aff:${r.affinity ?? 0}`;
              })
        : [];

    const volatileDeltas = Array.isArray(campaign?.memory?.volatileDeltas)
        ? campaign.memory.volatileDeltas.slice(-12)
        : [];

    const lines = [
        '=== TIER 3: LIVE TURN STATE (EPHEMERAL) ===',
        `mode: ${campaign?.playMode ?? 'ttrpg'}${campaign?.playMode === 'cyoa' ? ' (append 3-4 options in <choices>...</choices>)' : ' (structured TTRPG)'}`,
        `location: ${node?.name ?? 'Unknown'}${geopoliticsOn && polity ? ` (${polity.name})` : ''}${geopoliticsOn ? ` | heat: ${heatLevel}` : ''}`,
        `calendar: Day ${cal.day}, ${String(cal.hour).padStart(2, '0')}:00 (${cal.season}, ${cal.era})`,
        `resources: HP ${res.hp}/${res.maxHp} | Energy ${res.energy}/${res.maxEnergy} | Currency ${res.currency}`,
        `progression: ${strategy.formatTier3Summary(campaign?.player, campaign?.world?.powerSystem)}`,
    ];

    if (inventoryOn) {
        lines.push(
            `inventory_load: ${enc.mode === 'weight' ? `${enc.usedWeight}/${enc.maxWeight} wt` : `${enc.usedSlots}/${enc.maxSlots} slots`}${enc.overencumbered ? ' [OVERENCUMBERED]' : ''}`,
            `equipped: ${equipped.length ? equipped.join(', ') : 'None'}`,
            `carried: ${carried.length ? carried.join(', ') : 'Empty'}`,
        );
    }

    lines.push(...buildFeatureTier3Lines(campaign));

    if (presentStandings.length > 0) lines.push(`npc_standings: ${presentStandings.join(' | ')}`);
    if (geopoliticsOn && inventoryOn && contraband.violations.length > 0) {
        lines.push(
            `contraband_alerts: ${contraband.violations.map((v) => `${v.itemName} violates "${v.lawTitle}" (${v.severity})`).join('; ')}`,
        );
    }
    if (bounties.length > 0) lines.push(`active_bounties: ${bounties.join(', ')}`);
    if (urgentConflicts.length > 0) lines.push(`urgent_conflicts: ${urgentConflicts.join('; ')}`);
    if (volatileDeltas.length > 0) {
        lines.push('recent_volatile_deltas:');
        for (const entry of volatileDeltas) {
            lines.push(`  - ${typeof entry === 'string' ? entry : entry.summary ?? canonicalSerialize(entry)}`);
        }
    }
    if (turnContext?.pendingRoll) {
        lines.push(`pre_resolved_check: ${turnContext.pendingRoll.mechanicalSummary} (HONOR THIS EXACT OUTCOME)`);
    }
    for (const note of turnContext?.extraNotes ?? []) {
        if (note) lines.push(`note: ${note}`);
    }
    if (Array.isArray(turnContext?.preservedSystemContext) && turnContext.preservedSystemContext.length > 0) {
        lines.push('preserved_st_context:');
        for (const block of turnContext.preservedSystemContext) {
            lines.push(block);
        }
    }
    return lines.join('\n');
}

/**
 * Assembles the complete 4-Tier Stratified Prompt Stack without mutating Tier 0, Tier 1,
 * or prior Tier 2 messages. Handles `continue` properly (B2) and avoids index-mismatch slicing (B1).
 * @param {Record<string, any>} campaign
 * @param {Array<{ role: string, content: any, name?: string }>} [nativeMessages]
 * @param {{ pendingRoll?: Record<string, any> | null, extraNotes?: string[] }} [turnContext]
 * @param {{ cacheControlMode?: 'none' | 'anthropic', enableMovingBreakpoint?: boolean, fullChatMessages?: Array<Record<string, any>> | null, generationType?: string, preserveNativeSystem?: boolean, preservedContextMaxChars?: number }} [options]
 */
export function assemblePromptStack(campaign, nativeMessages = [], turnContext = {}, options = {}) {
    const useAnthropicCache = options.cacheControlMode === 'anthropic';
    const enableMoving = options.enableMovingBreakpoint !== false;
    const isContinue = options.generationType === 'continue';

    const tier0Text =
        typeof campaign?.memory?.cachedTier0 === 'string' && campaign.memory.cachedTier0.length > 0
            ? campaign.memory.cachedTier0
            : buildTier0Prompt(campaign);
    const tier1Text =
        typeof campaign?.memory?.cachedTier1 === 'string' && campaign.memory.cachedTier1.length > 0
            ? campaign.memory.cachedTier1
            : buildTier1Prompt(campaign);

    const preserved =
        options.preserveNativeSystem !== false
            ? collectPreservedSystemContext(nativeMessages, options.preservedContextMaxChars)
            : { blocks: [], truncated: false, totalChars: 0, keptChars: 0 };
    const tier3Text = buildTier3EphemeralBlock(campaign, {
        ...turnContext,
        preservedSystemContext: preserved.blocks,
    });

    const lastFlushed = Number(campaign?.memory?.lastFlushedMessageIndex ?? -1);
    const chatTurns = selectTier2Turns(nativeMessages, options.fullChatMessages ?? null, lastFlushed);

    const lastTurn = chatTurns.length > 0 ? chatTurns[chatTurns.length - 1] : null;
    const keepLastAfterTier3 =
        Boolean(lastTurn) && (lastTurn.role === 'user' || (isContinue && lastTurn.role === 'assistant'));
    const priorTurns = keepLastAfterTier3 ? chatTurns.slice(0, -1) : chatTurns;
    const trailingTurn = keepLastAfterTier3 ? lastTurn : null;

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

    // Tier 3 ephemeral Depth-0 injection right before latest user turn (or partial assistant turn on continue)
    messages.push({ role: 'system', content: tier3Text });
    if (trailingTurn) messages.push(trailingTurn);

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
        preservedContext: {
            truncated: preserved.truncated,
            totalChars: preserved.totalChars,
            keptChars: preserved.keptChars,
        },
    };
}
