/**
 * @fileoverview Abilities and spells that cost energy. Using one spends energy in JS and returns a
 * check bonus for the roll it is used with, so the narrator only describes the result.
 */

import { toSafeSlug } from '../state/constants.js';
import { clampNumber, cleanString, isPlainObject } from '../state/validators.js';

const MAX_ABILITIES = 24;

/**
 * @typedef {Object} Ability
 * @property {string} id
 * @property {string} name
 * @property {number} energyCost
 * @property {number} checkBonus
 * @property {string} description
 */

/**
 * @param {unknown} raw
 * @returns {Ability | null}
 */
export function normalizeAbility(raw) {
    if (!isPlainObject(raw)) return null;
    const name = cleanString(raw.name, '', 60);
    if (!name) return null;
    return {
        id: toSafeSlug(name, 'ab_') || 'ab_ability',
        name,
        energyCost: Math.floor(clampNumber(raw.energyCost, 1, 0, 999)),
        checkBonus: Math.trunc(clampNumber(raw.checkBonus, 2, -5, 10)),
        description: cleanString(raw.description, '', 240),
    };
}

/**
 * @param {unknown} raw
 * @returns {Ability[]}
 */
export function validateAbilities(raw) {
    const out = [];
    for (const a of Array.isArray(raw) ? raw : []) {
        const ability = normalizeAbility(a);
        if (ability && !out.some((o) => o.id === ability.id)) out.push(ability);
        if (out.length >= MAX_ABILITIES) break;
    }
    return out;
}

/**
 * @param {Ability[]} abilities
 * @param {Record<string, any>} raw
 */
export function learnAbility(abilities, raw) {
    const ability = normalizeAbility(raw);
    const list = validateAbilities(abilities);
    if (!ability || list.some((a) => a.id === ability.id) || list.length >= MAX_ABILITIES) {
        return { abilities: list, learned: null };
    }
    return { abilities: [...list, ability], learned: ability };
}

/**
 * @param {Ability[]} abilities
 * @param {string} idOrName
 */
export function forgetAbility(abilities, idOrName) {
    const key = String(idOrName ?? '').trim().toLowerCase();
    return validateAbilities(abilities).filter((a) => a.id !== key && a.name.toLowerCase() !== key);
}

/**
 * Spends the ability's energy. Fails without changing anything when energy is short.
 * @param {Record<string, any>} player
 * @param {string} abilityId
 * @returns {{ ok: true, player: Record<string, any>, ability: Ability, summary: string } | { ok: false, error: string }}
 */
export function useAbility(player, abilityId) {
    const ability = validateAbilities(player?.abilities).find((a) => a.id === abilityId);
    if (!ability) return { ok: false, error: 'Unknown ability.' };
    const energy = Number(player?.resources?.energy ?? 0);
    if (energy < ability.energyCost) {
        return { ok: false, error: `${ability.name} needs ${ability.energyCost} energy (you have ${energy}).` };
    }
    const next = structuredClone(player);
    next.resources.energy = energy - ability.energyCost;
    return {
        ok: true,
        player: next,
        ability,
        summary: `${ability.name} (-${ability.energyCost} EN${ability.checkBonus ? `, ${ability.checkBonus > 0 ? '+' : ''}${ability.checkBonus} to the check` : ''})`,
    };
}

/**
 * Validates untrusted ability ops from the sidecar (the narrator teaching or taking away an ability).
 * Energy spending is never taken from the sidecar: it already arrives as resourceDeltas.
 * @param {unknown} raw
 */
export function validateAbilityOps(raw) {
    const ops = [];
    for (const op of Array.isArray(raw) ? raw.slice(0, 4) : []) {
        if (!isPlainObject(op)) continue;
        if (op.op === 'learn') {
            const ability = normalizeAbility(op);
            if (ability) ops.push({ op: 'learn', ...ability });
        } else if (op.op === 'forget') {
            const name = cleanString(op.name, '', 60);
            if (name) ops.push({ op: 'forget', name });
        }
    }
    return ops;
}

/**
 * @param {Ability[]} abilities
 * @returns {string | null}
 */
export function formatAbilities(abilities) {
    const list = validateAbilities(abilities);
    if (list.length === 0) return null;
    return list.slice(0, 10).map((a) => `${a.name} (${a.energyCost} EN)`).join(', ');
}
