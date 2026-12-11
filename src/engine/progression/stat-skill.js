/**
 * @fileoverview Progression Mode 2: Stat & Skill System (SPEC §3.6).
 * Tracks configurable attributes, 1 mainLevel + mainXp, and independent per-skill levels
 * advancing via usage ticks or training. Resolution: d20 + attrMod + skillLevel + gearMod vs DC.
 */

import { isSafeIdentifier } from '../../state/constants.js';
import { formatSuccessTier, rollCheck } from '../dice.js';

/**
 * Converts a skillId slug like `lockpicking` or `sleight_of_hand` into a clean display label.
 * @param {string} skillId
 * @returns {string}
 */
function titleCaseSkillName(skillId) {
    return String(skillId ?? '')
        .replace(/[_-]+/g, ' ')
        .trim()
        .replace(/\b\w/g, (c) => c.toUpperCase()) || 'Skill';
}

export const DEFAULT_ATTRIBUTES = Object.freeze({
    STR: 10,
    DEX: 10,
    CON: 10,
    INT: 10,
    WIS: 10,
    CHA: 10,
});

export const DEFAULT_SKILLS = Object.freeze({
    athletics: { name: 'Athletics', level: 1, xp: 0, xpToNext: 100, attr: 'STR' },
    stealth: { name: 'Stealth', level: 1, xp: 0, xpToNext: 100, attr: 'DEX' },
    perception: { name: 'Perception', level: 1, xp: 0, xpToNext: 100, attr: 'WIS' },
    persuasion: { name: 'Persuasion', level: 1, xp: 0, xpToNext: 100, attr: 'CHA' },
    arcana: { name: 'Arcana', level: 0, xp: 0, xpToNext: 100, attr: 'INT' },
});

/**
 * Standard TTRPG attribute modifier: floor((score - 10) / 2).
 * @param {number} score
 * @returns {number}
 */
export function computeAttributeModifier(score) {
    const safe = typeof score === 'number' && Number.isFinite(score) ? score : 10;
    return Math.floor((safe - 10) / 2);
}

/**
 * XP required for the next main level.
 * @param {number} level
 * @returns {number}
 */
export function mainXpForNextLevel(level) {
    return Math.max(100, Math.floor(level) * 150);
}

/**
 * XP required for the next skill level.
 * @param {number} skillLevel
 * @returns {number}
 */
export function skillXpForNextLevel(skillLevel) {
    return Math.max(50, (Math.floor(skillLevel) + 1) * 60);
}

/**
 * Stat & Skill progression strategy conforming to the SPEC §3.6 contract.
 */
export const statSkillStrategy = {
    id: 'stat_skill',
    label: 'Stat & Skill System',

    /**
     * Initializes a Stat & Skill progression state.
     * @param {Object} [config]
     * @param {string} [config.archetype]
     * @param {number} [config.mainLevel]
     * @param {number} [config.mainXp]
     * @param {number} [config.unspentAttributePoints]
     * @param {Record<string, number>} [config.attributes]
     * @param {Record<string, Record<string, any>>} [config.skills]
     * @param {string[]} [config.perks]
     */
    createInitialState(config = {}) {
        const mainLevel =
            typeof config.mainLevel === 'number' && Number.isFinite(config.mainLevel)
                ? Math.max(1, Math.min(100, Math.floor(config.mainLevel)))
                : 1;
        const mainXp =
            typeof config.mainXp === 'number' && Number.isFinite(config.mainXp)
                ? Math.max(0, Math.floor(config.mainXp))
                : 0;
        /** @type {Record<string, number>} */
        const attributes = {};
        const rawAttrs =
            config.attributes && typeof config.attributes === 'object'
                ? config.attributes
                : DEFAULT_ATTRIBUTES;
        for (const [k, v] of Object.entries(rawAttrs)) {
            const key = String(k).trim().toUpperCase().slice(0, 12);
            if (!isSafeIdentifier(key)) continue;
            attributes[key] =
                typeof v === 'number' && Number.isFinite(v) ? Math.max(1, Math.min(30, Math.floor(v))) : 10;
        }
        if (Object.keys(attributes).length === 0) {
            Object.assign(attributes, DEFAULT_ATTRIBUTES);
        }

        const firstAttr = Object.keys(attributes)[0] ?? 'STR';
        /** @type {Record<string, { name: string, level: number, xp: number, xpToNext: number, attr: string }>} */
        const skills = {};
        const rawSkills =
            config.skills && typeof config.skills === 'object' ? config.skills : DEFAULT_SKILLS;
        for (const [rawId, entry] of Object.entries(rawSkills)) {
            if (!entry || typeof entry !== 'object') continue;
            const id = String(rawId).trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_');
            if (!isSafeIdentifier(id)) continue;
            const level = Math.max(0, Math.min(20, Math.floor(Number(entry.level ?? 0))));
            const attrKey = String(entry.attr ?? firstAttr).trim().toUpperCase();
            const rawName = typeof entry.name === 'string' ? entry.name.trim().slice(0, 60) : '';
            skills[id] = {
                name: rawName || titleCaseSkillName(id),
                level,
                xp: Math.max(0, Math.floor(Number(entry.xp ?? 0))),
                xpToNext: Math.max(
                    20,
                    Math.floor(Number(entry.xpToNext ?? skillXpForNextLevel(level))),
                ),
                attr: Object.hasOwn(attributes, attrKey) ? attrKey : firstAttr,
            };
        }

        return {
            archetype:
                typeof config.archetype === 'string' && config.archetype.trim()
                    ? config.archetype.trim().slice(0, 80)
                    : 'Adventurer',
            mainLevel,
            mainXp,
            mainXpToNext: mainXpForNextLevel(mainLevel),
            unspentAttributePoints: Math.max(0, Math.floor(Number(config.unspentAttributePoints ?? 0))),
            attributes,
            skills,
            perks: Array.isArray(config.perks)
                ? config.perks.map((p) => String(p).trim()).filter(Boolean).slice(0, 20)
                : [],
        };
    },

    /**
     * Resolves a check deterministically: d20 + attrMod + skillLevel + gearMod vs DC.
     * @param {Record<string, any>} playerState
     * @param {Object} [checkRequest]
     * @param {string} [checkRequest.label]
     * @param {string} [checkRequest.skillId]
     * @param {string} [checkRequest.attr]
     * @param {number} [checkRequest.dc]
     * @param {number} [checkRequest.gearBonus]
     * @param {boolean} [checkRequest.advantage]
     * @param {boolean} [checkRequest.disadvantage]
     * @param {{ rng?: () => number }} [options]
     */
    resolveCheck(playerState, checkRequest = {}, options = {}) {
        const prog = playerState?.progression ?? this.createInitialState();
        const attrs = prog.attributes ?? DEFAULT_ATTRIBUTES;
        const skills = prog.skills ?? {};

        const rawReqSkill = checkRequest.skillId ? String(checkRequest.skillId).trim().toLowerCase() : null;
        const requestedSkillId = rawReqSkill && isSafeIdentifier(rawReqSkill) ? rawReqSkill : null;
        const skill = requestedSkillId && Object.hasOwn(skills, requestedSkillId) ? skills[requestedSkillId] : null;
        const attrKey = String(checkRequest.attr ?? skill?.attr ?? Object.keys(attrs)[0] ?? 'STR').toUpperCase();
        const attrScore = isSafeIdentifier(attrKey) && Object.hasOwn(attrs, attrKey) ? attrs[attrKey] : 10;
        const attrMod = computeAttributeModifier(attrScore);
        const skillLevel = skill ? Math.max(0, Math.floor(skill.level ?? 0)) : 0;
        const gearBonus = typeof checkRequest.gearBonus === 'number' && Number.isFinite(checkRequest.gearBonus)
            ? Math.trunc(checkRequest.gearBonus)
            : 0;
        const totalModifier = attrMod + skillLevel + gearBonus;
        const dc = typeof checkRequest.dc === 'number' && Number.isFinite(checkRequest.dc)
            ? Math.trunc(checkRequest.dc)
            : 12;

        const label = String(checkRequest.label ?? '').trim()
            || (skill ? `${skill.name} (${attrKey})` : `${attrKey} Check`);

        const result = rollCheck({
            label,
            modifier: totalModifier,
            dc,
            advantage: checkRequest.advantage,
            disadvantage: checkRequest.disadvantage,
            rng: options.rng,
        });

        return {
            successTier: result.successTier,
            rollDetails: {
                ...result,
                components: {
                    attrKey, attrScore, attrMod,
                    skillId: requestedSkillId, skillName: skill?.name ?? null, skillLevel, gearBonus,
                },
            },
            mechanicalSummary: `${label}: ${result.roll.breakdown} vs DC ${dc} -> ${formatSuccessTier(result.successTier)}`,
        };
    },

    /**
     * Applies main XP, independent skill usage ticks/XP, attribute allocations, and perks.
     * @param {Record<string, any>} playerState
     * @param {Record<string, any>} [delta]
     */
    applyDelta(playerState, delta = {}) {
        const updated = structuredClone(playerState);
        if (!updated.progression || typeof updated.progression !== 'object') {
            updated.progression = this.createInitialState();
        }
        const prog = updated.progression;
        if (!prog.attributes) prog.attributes = { ...DEFAULT_ATTRIBUTES };
        if (!prog.skills) prog.skills = {};
        if (!Array.isArray(prog.perks)) prog.perks = [];
        /** @type {string[]} */
        const notifications = [];

        const xpGain =
            (typeof delta.mainXpDelta === 'number' ? Math.max(0, Math.floor(delta.mainXpDelta)) : 0) +
            (typeof delta.xpDelta === 'number' ? Math.max(0, Math.floor(delta.xpDelta)) : 0);
        if (xpGain > 0) {
            prog.mainXp = (prog.mainXp ?? 0) + xpGain;
            notifications.push(`+${xpGain} Main XP`);
            let levelsGained = 0;
            while (prog.mainXp >= (prog.mainXpToNext ?? mainXpForNextLevel(prog.mainLevel)) && prog.mainLevel < 100) {
                prog.mainXp -= prog.mainXpToNext ?? mainXpForNextLevel(prog.mainLevel);
                prog.mainLevel += 1;
                prog.mainXpToNext = mainXpForNextLevel(prog.mainLevel);
                prog.unspentAttributePoints = (prog.unspentAttributePoints ?? 0) + 1;
                levelsGained += 1;
            }
            if (levelsGained > 0) {
                const hpGain = levelsGained * 6;
                const enGain = levelsGained * 2;
                updated.resources.maxHp += hpGain;
                updated.resources.hp = Math.min(updated.resources.maxHp, updated.resources.hp + hpGain);
                updated.resources.maxEnergy += enGain;
                updated.resources.energy = Math.min(updated.resources.maxEnergy, updated.resources.energy + enGain);
                notifications.push(
                    `Level Up! Main Level ${prog.mainLevel} (+${hpGain} Max HP, +${enGain} Max Energy, +${levelsGained} Attr Pt)`,
                );
            }
        }

        if (Array.isArray(delta.skillTicks)) {
            const fallbackAttr = Object.keys(prog.attributes)[0] ?? 'STR';
            for (const tick of delta.skillTicks) {
                const skillId = String(tick?.skillId ?? '').trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_');
                if (!isSafeIdentifier(skillId)) continue;
                if (!Object.hasOwn(prog.skills, skillId)) {
                    const attrKey = String(tick.attr ?? fallbackAttr).toUpperCase();
                    const rawName = typeof tick.name === 'string' ? tick.name.trim().slice(0, 60) : '';
                    prog.skills[skillId] = {
                        name: rawName || titleCaseSkillName(skillId),
                        level: 0,
                        xp: 0,
                        xpToNext: skillXpForNextLevel(0),
                        attr: Object.hasOwn(prog.attributes, attrKey) ? attrKey : fallbackAttr,
                    };
                }
                const skill = prog.skills[skillId];
                const gain = typeof tick.xp === 'number' && tick.xp > 0
                    ? Math.floor(tick.xp)
                    : Math.max(1, Math.floor(Number(tick.ticks ?? 1))) * 25;
                skill.xp += gain;
                let skillLevels = 0;
                while (skill.xp >= skill.xpToNext && skill.level < 20) {
                    skill.xp -= skill.xpToNext;
                    skill.level += 1;
                    skill.xpToNext = skillXpForNextLevel(skill.level);
                    skillLevels += 1;
                }
                notifications.push(
                    skillLevels > 0 ? `${skill.name} Lv.${skill.level} (+${skillLevels})` : `${skill.name} +${gain} XP`,
                );
            }
        }

        if (delta.allocateAttribute && typeof delta.allocateAttribute === 'object') {
            const attrKey = String(delta.allocateAttribute.attr ?? '').toUpperCase();
            const amount = Math.max(1, Math.floor(Number(delta.allocateAttribute.delta ?? 1)));
            const spend = delta.allocateAttribute.spendPoint !== false;
            if (isSafeIdentifier(attrKey) && Object.hasOwn(prog.attributes, attrKey)) {
                if (!spend || (prog.unspentAttributePoints ?? 0) >= amount) {
                    prog.attributes[attrKey] = Math.min(30, prog.attributes[attrKey] + amount);
                    if (spend) prog.unspentAttributePoints -= amount;
                    notifications.push(`${attrKey} +${amount} (${prog.attributes[attrKey]})`);
                }
            }
        }

        // 4. Perks
        if (typeof delta.addPerk === 'string' && delta.addPerk.trim()) {
            const perk = delta.addPerk.trim().slice(0, 80);
            if (!prog.perks.some((p) => p.toLowerCase() === perk.toLowerCase())) {
                prog.perks.push(perk);
                notifications.push(`Perk unlocked: ${perk}`);
            }
        }

        return { updatedState: updated, notifications };
    },

    /**
     * Static ruleset text injected into Tier 0 (ZERO mutable stats).
     * @returns {string}
     */
    formatTier0Rules() {
        return [
            'Progression Ruleset: Stat & Skill System',
            '- Characters have core attributes (modifier = floor((Score - 10) / 2)), 1 Main Level + Main XP (unlocking HP, Energy, Perks, and Attribute Points), and individual Skills that level independently through usage ticks or training.',
            '- Skill checks resolve deterministically as: d20 + Attribute Mod + Skill Level + Gear Bonus vs DC.',
            '- Never invent check math when a pre-resolved roll is provided in the volatile turn block.',
        ].join('\n');
    },

    /**
     * Compact volatile single-line summary injected into Tier 3 only.
     * @param {Record<string, any>} playerState
     * @returns {string}
     */
    formatTier3Summary(playerState) {
        const prog = playerState?.progression ?? this.createInitialState();
        const attrSummary = Object.entries(prog.attributes ?? {})
            .map(([k, v]) => {
                const mod = computeAttributeModifier(Number(v));
                return `${k}:${v}(${mod >= 0 ? '+' : ''}${mod})`;
            })
            .join(' ');
        const topSkills = Object.values(prog.skills ?? {})
            .sort((a, b) => (b.level ?? 0) - (a.level ?? 0))
            .slice(0, 5)
            .map((s) => `${s.name} Lv.${s.level}`)
            .join(', ');
        return `Main Lv.${prog.mainLevel ?? 1} (${prog.mainXp ?? 0}/${prog.mainXpToNext ?? 150} XP) | ${attrSummary} | Skills: ${topSkills || 'None'}`;
    },
};
