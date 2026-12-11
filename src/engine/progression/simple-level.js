/**
 * @fileoverview Progression Mode 3: Simple Level System (SPEC §3.6).
 * Tracks level, archetype, 3-5 narrative traits, and milestone advancement.
 */

import { rollCheck } from '../dice.js';

/**
 * @typedef {Object} SimpleLevelProgression
 * @property {number} level
 * @property {string} archetype
 * @property {string[]} traits
 * @property {{ current: number, required: number, history: Array<{ day: number, reason: string }> }} milestones
 */

/**
 * Computes the base check modifier for a Simple Level character.
 * Formula: floor(level / 2).
 * @param {number} level
 * @returns {number}
 */
export function computeLevelBonus(level) {
    const safeLevel = typeof level === 'number' && Number.isFinite(level) ? Math.max(1, Math.floor(level)) : 1;
    return Math.floor(safeLevel / 2);
}

/**
 * Simple Level progression strategy conforming to the §3.6 contract.
 */
export const simpleLevelStrategy = {
    id: 'simple_level',
    label: 'Simple Level',

    /**
     * Initializes a new Simple Level progression state.
     * @param {Object} [config]
     * @param {number} [config.level]
     * @param {string} [config.archetype]
     * @param {string[]} [config.traits]
     * @param {number} [config.milestonesRequired]
     * @returns {SimpleLevelProgression}
     */
    createInitialState(config = {}) {
        const level =
            typeof config.level === 'number' && Number.isFinite(config.level)
                ? Math.max(1, Math.min(100, Math.floor(config.level)))
                : 1;
        const archetype =
            typeof config.archetype === 'string' && config.archetype.trim()
                ? config.archetype.trim().slice(0, 80)
                : 'Wanderer';
        const traits = Array.isArray(config.traits)
            ? config.traits
                  .map((t) => String(t).trim())
                  .filter(Boolean)
                  .slice(0, 50)
            : ['Resourceful', 'Keen Instincts', 'Steady Nerve'];
        const required =
            typeof config.milestonesRequired === 'number' && Number.isFinite(config.milestonesRequired)
                ? Math.max(1, Math.floor(config.milestonesRequired))
                : 3;

        return {
            level,
            archetype,
            traits,
            milestones: {
                current: 0,
                required,
                history: [],
            },
        };
    },

    /**
     * Deterministically resolves a d20 or 3-tier narrative check.
     * Formula: d20 + floor(level / 2) + traitBonus + gearBonus vs DC.
     * @param {Record<string, any>} playerState
     * @param {Object} [checkRequest]
     * @param {string} [checkRequest.label]
     * @param {number | null} [checkRequest.dc]
     * @param {boolean} [checkRequest.traitApplied]
     * @param {string} [checkRequest.traitName]
     * @param {number} [checkRequest.traitBonus]
     * @param {number} [checkRequest.gearBonus]
     * @param {boolean} [checkRequest.advantage]
     * @param {boolean} [checkRequest.disadvantage]
     * @param {boolean} [checkRequest.narrativeMode]
     * @param {{ rng?: () => number }} [options]
     * @returns {{ successTier: string, rollDetails: Record<string, any>, mechanicalSummary: string }}
     */
    resolveCheck(playerState, checkRequest = {}, options = {}) {
        const prog = playerState?.progression ?? this.createInitialState();
        const level = prog.level ?? 1;
        const levelBonus = computeLevelBonus(level);
        const traits = Array.isArray(prog.traits) ? prog.traits : [];

        const matchedTrait = checkRequest.traitName
            ? traits.find((t) => t.toLowerCase() === String(checkRequest.traitName).trim().toLowerCase())
            : null;
        const traitActive = Boolean(checkRequest.traitApplied || matchedTrait);
        const traitBonus = traitActive
            ? typeof checkRequest.traitBonus === 'number' && Number.isFinite(checkRequest.traitBonus)
                ? Math.trunc(checkRequest.traitBonus)
                : 2
            : 0;
        const gearBonus =
            typeof checkRequest.gearBonus === 'number' && Number.isFinite(checkRequest.gearBonus)
                ? Math.trunc(checkRequest.gearBonus)
                : 0;
        const totalModifier = levelBonus + traitBonus + gearBonus;

        const result = rollCheck({
            label: checkRequest.label ?? (matchedTrait ? `${matchedTrait} Check` : 'Action Check'),
            modifier: totalModifier,
            dc: checkRequest.dc,
            advantage: checkRequest.advantage,
            disadvantage: checkRequest.disadvantage,
            narrativeMode: checkRequest.narrativeMode,
            rng: options.rng,
        });

        return {
            successTier: result.successTier,
            rollDetails: {
                ...result,
                components: {
                    level,
                    levelBonus,
                    traitBonus,
                    traitName: matchedTrait ?? (traitActive ? 'Narrative Trait' : null),
                    gearBonus,
                },
            },
            mechanicalSummary: result.mechanicalSummary,
        };
    },

    /**
     * Applies validated progression deltas (milestones, level changes, trait edits).
     * Returns an immutable copy of playerState plus user-facing notifications.
     * @param {Record<string, any>} playerState
     * @param {Record<string, any>} [delta]
     * @param {{ day?: number }} [context]
     * @returns {{ updatedState: Record<string, any>, notifications: string[] }}
     */
    applyDelta(playerState, delta = {}, context = {}) {
        const updated = structuredClone(playerState);
        if (!updated.progression || typeof updated.progression !== 'object') {
            updated.progression = this.createInitialState();
        }
        const prog = updated.progression;
        if (!prog.milestones || typeof prog.milestones !== 'object') {
            prog.milestones = { current: 0, required: 3, history: [] };
        }
        if (!Array.isArray(prog.traits)) prog.traits = [];

        /** @type {string[]} */
        const notifications = [];
        const day = context.day ?? 1;

        const milestoneGain =
            (delta.milestone ? 1 : 0) +
            (typeof delta.milestoneDelta === 'number' ? Math.max(0, Math.floor(delta.milestoneDelta)) : 0);

        if (milestoneGain > 0) {
            prog.milestones.current += milestoneGain;
            const reason = delta.reason || 'Story milestone achieved';
            prog.milestones.history.push({ day, reason });
            if (prog.milestones.history.length > 30) {
                prog.milestones.history = prog.milestones.history.slice(-30);
            }
            notifications.push(`Milestone +${milestoneGain}: ${reason}`);
        }

        let levelsGained = 0;
        const required = Math.max(1, prog.milestones.required || 3);
        while (prog.milestones.current >= required && prog.level < 100) {
            prog.milestones.current -= required;
            prog.level += 1;
            levelsGained += 1;
        }

        if (typeof delta.levelDelta === 'number' && delta.levelDelta !== 0) {
            const before = prog.level;
            prog.level = Math.max(1, Math.min(100, prog.level + Math.trunc(delta.levelDelta)));
            const diff = prog.level - before;
            if (diff > 0) levelsGained += diff;
            if (diff < 0) notifications.push(`Level decreased to ${prog.level}`);
        }

        if (levelsGained > 0) {
            const hpBonus = levelsGained * 5;
            const energyBonus = levelsGained * 2;
            updated.resources.maxHp += hpBonus;
            updated.resources.hp = Math.min(updated.resources.maxHp, updated.resources.hp + hpBonus);
            updated.resources.maxEnergy += energyBonus;
            updated.resources.energy = Math.min(
                updated.resources.maxEnergy,
                updated.resources.energy + energyBonus,
            );
            notifications.push(
                `Level Up! Now Level ${prog.level} (+${hpBonus} Max HP, +${energyBonus} Max Energy)`,
            );
        }

        if (typeof delta.addTrait === 'string' && delta.addTrait.trim()) {
            const trait = delta.addTrait.trim().slice(0, 80);
            if (!prog.traits.some((t) => t.toLowerCase() === trait.toLowerCase())) {
                prog.traits.push(trait);
                notifications.push(`Trait gained: ${trait}`);
            }
        }

        if (typeof delta.removeTrait === 'string' && delta.removeTrait.trim()) {
            const target = delta.removeTrait.trim().toLowerCase();
            const beforeLen = prog.traits.length;
            prog.traits = prog.traits.filter((t) => t.toLowerCase() !== target);
            if (prog.traits.length < beforeLen) {
                notifications.push(`Trait removed: ${delta.removeTrait.trim()}`);
            }
        }

        return { updatedState: updated, notifications };
    },

    /**
     * Static ruleset text injected into Tier 0 (MUST contain zero mutable character stats).
     * @returns {string}
     */
    formatTier0Rules() {
        return [
            'Progression Ruleset: Simple Level (Milestone-Driven)',
            '- Characters advance via narrative milestones rather than granular XP grinding.',
            '- Checks resolve deterministically as: d20 + floor(Level / 2) + Trait Bonus (+2 if relevant trait applies) + Gear Bonus vs DC (or 3-tier Fail / Partial / Full narrative resolution).',
            '- Do NOT roll dice or invent check math when a pre-resolved check result is provided in the volatile turn block; narrate consequences faithful to the resolved outcome tier.',
        ].join('\n');
    },

    /**
     * Compact volatile single-line summary injected into Tier 3 only.
     * @param {Record<string, any>} playerState
     * @returns {string}
     */
    formatTier3Summary(playerState) {
        const prog = playerState?.progression ?? this.createInitialState();
        const level = prog.level ?? 1;
        const bonus = computeLevelBonus(level);
        const traits = Array.isArray(prog.traits) && prog.traits.length > 0 ? prog.traits.join(', ') : 'None';
        const mCur = prog.milestones?.current ?? 0;
        const mReq = prog.milestones?.required ?? 3;
        return `Level ${level} ${prog.archetype || 'Wanderer'} (+${bonus} base) | Traits: ${traits} | Milestones: ${mCur}/${mReq}`;
    },
};
