/**
 * @fileoverview Deterministic Progress Clocks & World-Altering Faction Turns Engine (SPEC §3.3, §4.3).
 * Executes onCompleteEffects (flip_node_owner, impose_law, close_edge, open_edge, set_node_status,
 * shift_diplomacy, chronicle_entry) and re-evaluates player contraband immediately.
 */

import {
    evaluateJurisdictionStatus,
    imposeLaw,
    updateDiplomaticRelation,
} from './geopolitics.js';
import { setEdgeClosed, setNodeOwner, setNodeStatus } from './map-graph.js';

/**
 * Counts how many tickIntervalDays boundaries are crossed between previousDay and currentDay.
 * Example: previousDay=1, currentDay=8, interval=7 => floor(7/7) - floor(0/7) = 1 tick.
 * @param {number} previousDay
 * @param {number} currentDay
 * @param {number} intervalDays
 * @returns {number}
 */
export function countCrossedIntervals(previousDay, currentDay, intervalDays) {
    const interval = Math.max(1, Math.floor(Number(intervalDays || 7)));
    const prev = Math.max(1, Math.floor(Number(previousDay || 1)));
    const cur = Math.max(prev, Math.floor(Number(currentDay || prev)));
    return Math.max(0, Math.floor((cur - 1) / interval) - Math.floor((prev - 1) / interval));
}

/**
 * Checks whether any active Conflict Clock has crossed a tickIntervalDays boundary.
 * Used to fire Epoch Flush Trigger #3 (SPEC §4.3).
 * @param {Record<string, any>} campaign
 * @param {number} previousDay
 * @param {number} currentDay
 * @returns {boolean}
 */
export function hasDueConflictTicks(campaign, previousDay, currentDay) {
    const conflicts = Array.isArray(campaign?.world?.conflicts) ? campaign.world.conflicts : [];
    return conflicts.some(
        (c) =>
            c &&
            !c.completed &&
            (c.filled ?? 0) < (c.segments ?? 6) &&
            countCrossedIntervals(previousDay, currentDay, c.tickIntervalDays ?? 7) > 0,
    );
}

/**
 * Executes a single ConflictClock `onCompleteEffect` deterministically on a cloned campaign draft.
 * @param {Record<string, any>} draft
 * @param {Record<string, any>} effect
 * @param {string} clockTitle
 * @returns {string | null} Human-readable summary of applied world mutation
 */
function applySingleEffect(draft, effect, clockTitle) {
    if (!effect || typeof effect !== 'object') return null;

    if (effect.type === 'flip_node_owner' && effect.nodeId) {
        draft.world.map = setNodeOwner(draft.world.map, effect.nodeId, effect.newPolityId ?? null);
        if (effect.newStatus) {
            draft.world.map = setNodeStatus(draft.world.map, effect.nodeId, effect.newStatus);
        }
        return `Territory flipped: ${effect.nodeId} -> ${effect.newPolityId ?? 'unclaimed'}`;
    }

    if (effect.type === 'impose_law' && effect.polityId && effect.law) {
        const res = imposeLaw(draft.world.polities, effect.polityId, effect.law);
        draft.world.polities = res.updatedPolities;
        return res.imposedLaw
            ? `Law imposed (${effect.polityId}): ${res.imposedLaw.title} [${res.imposedLaw.severity}]`
            : null;
    }

    if (effect.type === 'close_edge' && effect.edgeId) {
        draft.world.map = setEdgeClosed(draft.world.map, effect.edgeId, true);
        return `Route closed: ${effect.edgeId}`;
    }

    if (effect.type === 'open_edge' && effect.edgeId) {
        draft.world.map = setEdgeClosed(draft.world.map, effect.edgeId, false);
        return `Route reopened: ${effect.edgeId}`;
    }

    if (effect.type === 'set_node_status' && effect.nodeId && effect.status) {
        draft.world.map = setNodeStatus(draft.world.map, effect.nodeId, effect.status);
        return `Location status: ${effect.nodeId} is now ${effect.status}`;
    }

    if (effect.type === 'shift_diplomacy' && effect.polA && effect.polB) {
        draft.world.diplomacy = updateDiplomaticRelation(draft.world.diplomacy, effect.polA, effect.polB, {
            scoreDelta: effect.scoreDelta ?? -25,
            relation: effect.relation,
        });
        return `Diplomacy shifted: ${effect.polA} <-> ${effect.polB}`;
    }

    if (effect.type === 'chronicle_entry' && typeof effect.text === 'string' && effect.text.trim()) {
        if (!Array.isArray(draft.memory.globalChronicle)) draft.memory.globalChronicle = [];
        draft.memory.globalChronicle.push({
            epoch: draft.memory.epochCounter ?? 1,
            day: draft.calendar?.day ?? 1,
            reason: `conflict:${clockTitle}`,
            summary: effect.text.trim().slice(0, 480),
        });
        return effect.text.trim();
    }

    return null;
}

/**
 * Advances a specific Conflict Clock by `delta` segments. If it reaches `segments`,
 * fires all `onCompleteEffects`, marks the clock completed, and re-evaluates player contraband.
 * @param {Record<string, any>} campaign
 * @param {string} conflictId
 * @param {number} [delta]
 */
export function tickConflictClock(campaign, conflictId, delta = 1) {
    const next = structuredClone(campaign);
    const clock = (next.world?.conflicts ?? []).find((c) => c && c.id === conflictId);
    if (!clock) {
        return {
            updatedCampaign: next,
            ticked: false,
            completed: false,
            appliedEffects: /** @type {string[]} */ ([]),
            jurisdiction: evaluateJurisdictionStatus(next),
        };
    }

    const segments = Math.max(1, Math.floor(Number(clock.segments ?? 6)));
    const wasCompleted = Boolean(clock.completed);
    clock.filled = Math.max(0, Math.min(segments, Math.floor(Number(clock.filled ?? 0)) + Math.trunc(delta)));

    /** @type {string[]} */
    const appliedEffects = [];
    let completedNow = false;

    if (!wasCompleted && clock.filled >= segments) {
        clock.completed = true;
        completedNow = true;
        const effects = Array.isArray(clock.onCompleteEffects) ? clock.onCompleteEffects : [];
        for (const eff of effects) {
            const desc = applySingleEffect(next, eff, clock.title || clock.id);
            if (desc) appliedEffects.push(desc);
        }
        next.memory.volatileDeltas.push({
            kind: 'conflict_completed',
            conflictId: clock.id,
            summary: `Conflict resolved: ${clock.title} (${appliedEffects.join('; ') || 'completed'})`,
        });
    }

    return {
        updatedCampaign: next,
        ticked: true,
        completed: completedNow,
        appliedEffects,
        jurisdiction: evaluateJurisdictionStatus(next),
    };
}

/**
 * Runs deterministic off-screen Faction Turns for all active Conflict Clocks whose
 * `tickIntervalDays` boundary was crossed between `previousDay` and `currentDay`.
 * @param {Record<string, any>} campaign
 * @param {number} previousDay
 * @param {number} currentDay
 */
export function processDueConflictTicks(campaign, previousDay, currentDay) {
    let working = structuredClone(campaign);
    /** @type {Array<{ id: string, title: string, ticks: number, filled: number, segments: number }>} */
    const tickedConflicts = [];
    /** @type {Array<{ id: string, title: string, effects: string[] }>} */
    const completedConflicts = [];
    /** @type {string[]} */
    const appliedEffects = [];

    const ids = (working.world?.conflicts ?? []).filter((c) => c && !c.completed).map((c) => c.id);
    for (const id of ids) {
        const currentClock = working.world.conflicts.find((c) => c.id === id);
        if (!currentClock || currentClock.completed) continue;
        const dueTicks = countCrossedIntervals(previousDay, currentDay, currentClock.tickIntervalDays ?? 7);
        if (dueTicks <= 0) continue;

        const res = tickConflictClock(working, id, dueTicks);
        working = res.updatedCampaign;
        const after = working.world.conflicts.find((c) => c.id === id);
        if (after) {
            tickedConflicts.push({
                id: after.id,
                title: after.title,
                ticks: dueTicks,
                filled: after.filled,
                segments: after.segments,
            });
        }
        if (res.completed) {
            completedConflicts.push({
                id,
                title: currentClock.title,
                effects: res.appliedEffects,
            });
            appliedEffects.push(...res.appliedEffects);
        }
    }

    return {
        updatedCampaign: working,
        tickedConflicts,
        completedConflicts,
        appliedEffects,
        jurisdiction: evaluateJurisdictionStatus(working),
        shouldTriggerFlush: tickedConflicts.length > 0 || completedConflicts.length > 0,
    };
}

/**
 * Returns a human-readable bullet summary for a single ConflictClock onCompleteEffect.
 * @param {Record<string, any>} effect
 * @returns {string}
 */
export function describeConflictEffect(effect) {
    if (!effect || typeof effect !== 'object') return 'World event';
    if (effect.type === 'flip_node_owner') return `Flips ${effect.nodeId} to ${effect.newPolityId}`;
    if (effect.type === 'impose_law') return `Imposes law "${effect.law?.title || effect.law?.tag}" (${effect.law?.severity || 'fine'})`;
    if (effect.type === 'close_edge') return `Closes route ${effect.edgeId}`;
    if (effect.type === 'open_edge') return `Reopens route ${effect.edgeId}`;
    if (effect.type === 'set_node_status') return `Sets ${effect.nodeId} -> ${effect.status}`;
    if (effect.type === 'shift_diplomacy') return `Shifts diplomacy (${effect.polA} / ${effect.polB})`;
    if (effect.type === 'chronicle_entry') return effect.text;
    return String(effect.type || 'Effect');
}
