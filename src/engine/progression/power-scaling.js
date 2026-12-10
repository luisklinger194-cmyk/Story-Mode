/**
 * @fileoverview Progression Mode 1: Power Level & Scaling (SPEC §3.6).
 * Tracks trueTier, perceivedTier (hidden-power archetypes), optional powerIndex,
 * breakthroughProgress (0-100%), affinities, and abilities with a tier-gap dominance curve.
 */

import { formatSuccessTier, rollCheck } from '../dice.js';

const DEFAULT_TIER_LABELS = Object.freeze([
    'Unawakened',
    'Spark',
    'Conduit',
    'Adept',
    'Ascendant',
    'Sovereign',
    'Mythic',
]);

/**
 * Resolves a human-readable tier label from a PowerFramework or default ladder.
 * @param {number} rank
 * @param {Record<string, any>} [powerSystem]
 * @returns {string}
 */
export function getTierLabel(rank, powerSystem) {
    const safeRank = Math.max(1, Math.floor(rank || 1));
    const tiers = Array.isArray(powerSystem?.tiers) ? powerSystem.tiers : [];
    const matched = tiers.find((t) => Number(t?.rank) === safeRank);
    if (matched?.label) return String(matched.label);
    return DEFAULT_TIER_LABELS[Math.min(safeRank, DEFAULT_TIER_LABELS.length - 1)] ?? `Tier ${safeRank}`;
}

/**
 * Power Level & Scaling progression strategy conforming to the SPEC §3.6 contract.
 */
export const powerScalingStrategy = {
    id: 'power_scaling',
    label: 'Power Level & Scaling',

    /**
     * Initializes a Power Scaling progression state.
     * @param {Object} [config]
     * @param {number} [config.trueTier]
     * @param {number} [config.perceivedTier]
     * @param {number | null} [config.powerIndex]
     * @param {number} [config.breakthroughProgress]
     * @param {string[]} [config.affinities]
     * @param {Array<Record<string, any>>} [config.abilities]
     * @param {string} [config.archetype]
     */
    createInitialState(config = {}) {
        const trueTier =
            typeof config.trueTier === 'number' && Number.isFinite(config.trueTier)
                ? Math.max(1, Math.min(20, Math.floor(config.trueTier)))
                : 1;
        const perceivedTier =
            typeof config.perceivedTier === 'number' && Number.isFinite(config.perceivedTier)
                ? Math.max(1, Math.min(20, Math.floor(config.perceivedTier)))
                : trueTier;
        const powerIndex =
            config.powerIndex === null
                ? null
                : typeof config.powerIndex === 'number' && Number.isFinite(config.powerIndex)
                  ? Math.max(0, Math.floor(config.powerIndex))
                  : trueTier * 50;
        const breakthroughProgress =
            typeof config.breakthroughProgress === 'number' && Number.isFinite(config.breakthroughProgress)
                ? Math.max(0, Math.min(99, Math.floor(config.breakthroughProgress)))
                : 0;
        const affinities = Array.isArray(config.affinities)
            ? config.affinities.map((a) => String(a).trim()).filter(Boolean).slice(0, 8)
            : ['Aether'];
        const abilities = Array.isArray(config.abilities)
            ? config.abilities
                  .filter((a) => a && typeof a === 'object' && a.name)
                  .slice(0, 16)
                  .map((a, idx) => ({
                      id: String(a.id || `ab_${idx + 1}`),
                      name: String(a.name).trim().slice(0, 80),
                      tierReq: Math.max(1, Math.floor(Number(a.tierReq ?? 1))),
                      cost: Math.max(0, Math.floor(Number(a.cost ?? 2))),
                      tags: Array.isArray(a.tags) ? a.tags.map((t) => String(t).trim()).filter(Boolean) : [],
                      description: String(a.description ?? '').trim().slice(0, 200),
                  }))
            : [];

        return {
            archetype:
                typeof config.archetype === 'string' && config.archetype.trim()
                    ? config.archetype.trim().slice(0, 80)
                    : 'Channeler',
            trueTier,
            perceivedTier,
            powerIndex,
            breakthroughProgress,
            affinities,
            abilities,
        };
    },

    /**
     * Resolves a power check using a deterministic tier-gap dominance curve.
     * Overwhelming enemy gap (targetTier - actingTier >= 2) forces failure unless a counter/weakness applies.
     * @param {Record<string, any>} playerState
     * @param {Object} [checkRequest]
     * @param {string} [checkRequest.label]
     * @param {number} [checkRequest.targetTier]
     * @param {boolean} [checkRequest.usePerceivedTier]
     * @param {boolean} [checkRequest.counterApplied]
     * @param {string} [checkRequest.counterTag]
     * @param {number} [checkRequest.dc]
     * @param {number} [checkRequest.gearBonus]
     * @param {boolean} [checkRequest.advantage]
     * @param {boolean} [checkRequest.disadvantage]
     * @param {{ rng?: () => number, powerSystem?: Record<string, any> }} [options]
     */
    resolveCheck(playerState, checkRequest = {}, options = {}) {
        const prog = playerState?.progression ?? this.createInitialState();
        const label = String(checkRequest.label ?? 'Power Contest').trim() || 'Power Contest';
        const concealed = Boolean(checkRequest.usePerceivedTier);
        const actingTier = Math.max(1, Math.floor(concealed ? prog.perceivedTier : prog.trueTier));
        const targetTier =
            typeof checkRequest.targetTier === 'number' && Number.isFinite(checkRequest.targetTier)
                ? Math.max(1, Math.floor(checkRequest.targetTier))
                : actingTier;
        const counterApplied = Boolean(checkRequest.counterApplied || checkRequest.counterTag);
        const tierGap = targetTier - actingTier;
        const actingLabel = getTierLabel(actingTier, options.powerSystem);
        const targetLabel = getTierLabel(targetTier, options.powerSystem);
        const hiddenNote = concealed && prog.perceivedTier !== prog.trueTier ? ' [Masked Power]' : '';

        // Dominance curve: overwhelming higher tier forces failure without a counter/artifact/weakness
        if (tierGap >= 2 && !counterApplied) {
            return {
                successTier: 'crit_fail',
                rollDetails: {
                    label,
                    actingTier,
                    targetTier,
                    tierGap,
                    dominanceForced: true,
                    counterApplied: false,
                    concealed,
                },
                mechanicalSummary: `${label}: Tier ${actingTier} (${actingLabel})${hiddenNote} vs Tier ${targetTier} (${targetLabel}) -> Overwhelmed (Forced Fail; gap +${tierGap}, no counter)`,
            };
        }

        // Dominance curve: overwhelming player superiority crushes opposition automatically
        if (tierGap <= -2 && !checkRequest.disadvantage) {
            return {
                successTier: 'crit_pass',
                rollDetails: {
                    label,
                    actingTier,
                    targetTier,
                    tierGap,
                    dominanceForced: true,
                    counterApplied,
                    concealed,
                },
                mechanicalSummary: `${label}: Tier ${actingTier} (${actingLabel})${hiddenNote} vs Tier ${targetTier} (${targetLabel}) -> Dominant Victory (tier advantage +${Math.abs(tierGap)})`,
            };
        }

        // Contested band (-1, 0, +1, or mitigated gap via tagged counter/weakness)
        const effectiveGap = tierGap >= 2 && counterApplied ? tierGap - 2 : tierGap;
        const tierMod = -effectiveGap * 4;
        const counterMod = counterApplied ? 2 : 0;
        const gearBonus =
            typeof checkRequest.gearBonus === 'number' && Number.isFinite(checkRequest.gearBonus)
                ? Math.trunc(checkRequest.gearBonus)
                : 0;
        const totalModifier = tierMod + counterMod + gearBonus;
        const dc =
            typeof checkRequest.dc === 'number' && Number.isFinite(checkRequest.dc)
                ? Math.trunc(checkRequest.dc)
                : 12;

        const result = rollCheck({
            label,
            modifier: totalModifier,
            dc,
            advantage: checkRequest.advantage,
            disadvantage: checkRequest.disadvantage,
            rng: options.rng,
        });

        const counterText = counterApplied
            ? ` [Counter${checkRequest.counterTag ? `: ${checkRequest.counterTag}` : ''}]`
            : '';

        return {
            successTier: result.successTier,
            rollDetails: {
                ...result,
                actingTier,
                targetTier,
                tierGap,
                dominanceForced: false,
                counterApplied,
                concealed,
                components: { tierMod, counterMod, gearBonus },
            },
            mechanicalSummary: `${label} (T${actingTier}${hiddenNote} vs T${targetTier}${counterText}): ${result.roll.breakdown} vs DC ${dc} -> ${formatSuccessTier(result.successTier)}`,
        };
    },

    /**
     * Applies validated breakthrough, tier, hidden-power, affinity, and ability deltas.
     * @param {Record<string, any>} playerState
     * @param {Record<string, any>} [delta]
     * @param {{ powerSystem?: Record<string, any> }} [context]
     */
    applyDelta(playerState, delta = {}, context = {}) {
        const updated = structuredClone(playerState);
        if (!updated.progression || typeof updated.progression !== 'object') {
            updated.progression = this.createInitialState();
        }
        const prog = updated.progression;
        if (!Array.isArray(prog.affinities)) prog.affinities = [];
        if (!Array.isArray(prog.abilities)) prog.abilities = [];
        /** @type {string[]} */
        const notifications = [];

        if (typeof delta.breakthroughDelta === 'number' && delta.breakthroughDelta !== 0) {
            prog.breakthroughProgress = Math.max(
                0,
                (prog.breakthroughProgress ?? 0) + Math.trunc(delta.breakthroughDelta),
            );
            notifications.push(
                `Breakthrough ${delta.breakthroughDelta > 0 ? '+' : ''}${Math.trunc(delta.breakthroughDelta)}%`,
            );
        }

        let tiersGained = 0;
        while ((prog.breakthroughProgress ?? 0) >= 100 && prog.trueTier < 20) {
            prog.breakthroughProgress -= 100;
            prog.trueTier += 1;
            tiersGained += 1;
        }

        if (typeof delta.trueTierDelta === 'number' && delta.trueTierDelta !== 0) {
            const before = prog.trueTier;
            prog.trueTier = Math.max(1, Math.min(20, prog.trueTier + Math.trunc(delta.trueTierDelta)));
            const diff = prog.trueTier - before;
            if (diff > 0) tiersGained += diff;
        }

        if (tiersGained > 0) {
            const hpGain = tiersGained * 10;
            const enGain = tiersGained * 5;
            updated.resources.maxHp += hpGain;
            updated.resources.hp = Math.min(updated.resources.maxHp, updated.resources.hp + hpGain);
            updated.resources.maxEnergy += enGain;
            updated.resources.energy = Math.min(updated.resources.maxEnergy, updated.resources.energy + enGain);
            if (typeof prog.powerIndex === 'number') {
                prog.powerIndex += tiersGained * 100;
            }
            const label = getTierLabel(prog.trueTier, context.powerSystem);
            notifications.push(
                `Breakthrough! Reached Tier ${prog.trueTier} (${label}) (+${hpGain} Max HP, +${enGain} Max Energy)`,
            );
        }

        if (typeof delta.powerIndexDelta === 'number' && delta.powerIndexDelta !== 0) {
            const base = typeof prog.powerIndex === 'number' ? prog.powerIndex : prog.trueTier * 50;
            prog.powerIndex = Math.max(0, base + Math.trunc(delta.powerIndexDelta));
            notifications.push(
                `Power Index ${delta.powerIndexDelta > 0 ? '+' : ''}${Math.trunc(delta.powerIndexDelta)} (${prog.powerIndex})`,
            );
        }

        if (typeof delta.setPerceivedTier === 'number' && Number.isFinite(delta.setPerceivedTier)) {
            prog.perceivedTier = Math.max(1, Math.min(20, Math.floor(delta.setPerceivedTier)));
            notifications.push(`Perceived Tier set to ${prog.perceivedTier}`);
        }

        if (typeof delta.addAffinity === 'string' && delta.addAffinity.trim()) {
            const aff = delta.addAffinity.trim().slice(0, 60);
            if (!prog.affinities.some((a) => a.toLowerCase() === aff.toLowerCase())) {
                prog.affinities.push(aff);
                notifications.push(`Affinity awakened: ${aff}`);
            }
        }

        if (delta.addAbility && typeof delta.addAbility === 'object' && delta.addAbility.name) {
            const name = String(delta.addAbility.name).trim().slice(0, 80);
            if (name && !prog.abilities.some((a) => a.name.toLowerCase() === name.toLowerCase())) {
                prog.abilities.push({
                    id: String(delta.addAbility.id || `ab_${prog.abilities.length + 1}`),
                    name,
                    tierReq: Math.max(1, Math.floor(Number(delta.addAbility.tierReq ?? prog.trueTier))),
                    cost: Math.max(0, Math.floor(Number(delta.addAbility.cost ?? 2))),
                    tags: Array.isArray(delta.addAbility.tags) ? delta.addAbility.tags.map(String) : [],
                    description: String(delta.addAbility.description ?? '').slice(0, 200),
                });
                notifications.push(`Ability learned: ${name}`);
            }
        }

        return { updatedState: updated, notifications };
    },

    /**
     * Static ruleset text injected into Tier 0 (ZERO mutable character values).
     * @returns {string}
     */
    formatTier0Rules() {
        return [
            'Progression Ruleset: Power Level & Scaling (Tiered Dominance)',
            '- Characters possess a True Tier and a Perceived Tier (enabling hidden-power concealment; NPCs only react to Perceived Tier unless True Tier is revealed).',
            '- Contests resolve via a deterministic tier-gap dominance curve: facing a target >= 2 tiers higher forces failure unless a tagged counter, artifact, or weakness applies.',
            '- Breakthrough progress builds from 0% to 100%, triggering a qualitative tier ascension at 100%.',
            '- Always honor pre-resolved mechanical outcomes in the volatile turn block without inventing numbers.',
        ].join('\n');
    },

    /**
     * Compact volatile single-line summary injected into Tier 3 only.
     * @param {Record<string, any>} playerState
     * @param {Record<string, any>} [powerSystem]
     * @returns {string}
     */
    formatTier3Summary(playerState, powerSystem) {
        const prog = playerState?.progression ?? this.createInitialState();
        const tLabel = getTierLabel(prog.trueTier, powerSystem);
        const pLabel = getTierLabel(prog.perceivedTier, powerSystem);
        const mask =
            prog.perceivedTier !== prog.trueTier
                ? ` (Perceived: T${prog.perceivedTier} ${pLabel} — HIDDEN)`
                : '';
        const idx = typeof prog.powerIndex === 'number' ? ` | Power ${prog.powerIndex}` : '';
        const aff = Array.isArray(prog.affinities) && prog.affinities.length ? prog.affinities.join(', ') : 'None';
        return `True Tier ${prog.trueTier} ${tLabel}${mask}${idx} | Breakthrough ${prog.breakthroughProgress ?? 0}% | Affinities: ${aff}`;
    },
};
