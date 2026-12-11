/**
 * @fileoverview Status effects with durations, their check modifiers, and resting.
 * Durations count in-game hours, so they expire when the calendar advances (sidecar time,
 * travel, rests) rather than per message.
 */

import { toSafeSlug } from '../state/constants.js';
import { clampNumber, cleanString, isPlainObject } from '../state/validators.js';

const MAX_CONDITIONS = 12;

/**
 * @typedef {Object} Condition
 * @property {string} id
 * @property {string} name
 * @property {number} checkModifier  Added to every check while active (usually negative).
 * @property {number} hpPerHour      Damage (negative) or regeneration (positive) per in-game hour.
 * @property {number | null} hoursLeft  null means it lasts until removed.
 * @property {string} note
 */

/**
 * @param {unknown} raw
 * @returns {Condition | null}
 */
export function normalizeCondition(raw) {
    if (!isPlainObject(raw)) return null;
    const name = cleanString(raw.name, '', 60);
    if (!name) return null;
    const hours = raw.hoursLeft ?? raw.durationHours;
    return {
        id: toSafeSlug(name, 'cond_') || 'cond_effect',
        name,
        checkModifier: Math.trunc(clampNumber(raw.checkModifier, 0, -10, 10)),
        hpPerHour: Math.trunc(clampNumber(raw.hpPerHour, 0, -20, 20)),
        hoursLeft: typeof hours === 'number' && Number.isFinite(hours) && hours > 0 ? Math.min(8760, hours) : null,
        note: cleanString(raw.note, '', 160),
    };
}

/**
 * @param {unknown} raw
 * @returns {Condition[]}
 */
export function validateConditions(raw) {
    const out = [];
    for (const c of Array.isArray(raw) ? raw : []) {
        const cond = normalizeCondition(c);
        if (cond && !out.some((o) => o.id === cond.id)) out.push(cond);
        if (out.length >= MAX_CONDITIONS) break;
    }
    return out;
}

/**
 * Adds or refreshes a condition (same name replaces the old one, so re-poisoning resets the timer).
 * @param {Condition[]} conditions
 * @param {Record<string, any>} raw
 */
export function addCondition(conditions, raw) {
    const cond = normalizeCondition(raw);
    if (!cond) return validateConditions(conditions);
    return [...validateConditions(conditions).filter((c) => c.id !== cond.id), cond].slice(-MAX_CONDITIONS);
}

/**
 * @param {Condition[]} conditions
 * @param {string} idOrName
 */
export function removeCondition(conditions, idOrName) {
    const key = String(idOrName ?? '').trim().toLowerCase();
    return validateConditions(conditions).filter((c) => c.id !== key && c.name.toLowerCase() !== key);
}

/**
 * Advances durations by `hours` and applies per-hour HP effects to `resources` (mutated).
 * @param {Condition[]} conditions
 * @param {number} hours
 * @param {{ hp: number, maxHp: number } | null} [resources]
 * @returns {{ conditions: Condition[], expired: string[], hpChange: number }}
 */
export function tickConditions(conditions, hours, resources = null) {
    const list = validateConditions(conditions);
    const h = Math.max(0, Number(hours) || 0);
    if (h === 0) return { conditions: list, expired: [], hpChange: 0 };
    const expired = [];
    let hpChange = 0;
    const kept = [];
    for (const c of list) {
        const active = c.hoursLeft === null ? h : Math.min(h, c.hoursLeft);
        hpChange += Math.trunc(c.hpPerHour * active);
        if (c.hoursLeft !== null && c.hoursLeft - h <= 0) {
            expired.push(c.name);
            continue;
        }
        kept.push(c.hoursLeft === null ? c : { ...c, hoursLeft: Math.round((c.hoursLeft - h) * 100) / 100 });
    }
    if (resources && hpChange !== 0) {
        const before = resources.hp;
        resources.hp = Math.max(0, Math.min(resources.maxHp, resources.hp + hpChange));
        hpChange = resources.hp - before;
    }
    return { conditions: kept, expired, hpChange };
}

/**
 * @param {Condition[]} conditions
 */
export function getConditionCheckModifier(conditions) {
    return validateConditions(conditions).reduce((sum, c) => sum + c.checkModifier, 0);
}

/**
 * Resolves a check through the progression strategy with condition modifiers and an optional
 * ability bonus folded into the strategies' shared `gearBonus` input.
 * @param {Record<string, any>} strategy
 * @param {Record<string, any>} player
 * @param {Record<string, any>} request
 * @param {Record<string, any>} [options]
 */
export function resolvePlayerCheck(strategy, player, request, options = {}) {
    const condMod = getConditionCheckModifier(player?.conditions);
    const abilityBonus = Math.trunc(Number(request?.abilityBonus) || 0);
    const extra = condMod + abilityBonus;
    if (extra === 0) return strategy.resolveCheck(player, request, options);
    const names = validateConditions(player?.conditions)
        .filter((c) => c.checkModifier !== 0)
        .map((c) => `${c.name} ${c.checkModifier > 0 ? '+' : ''}${c.checkModifier}`);
    if (abilityBonus) names.push(`ability ${abilityBonus > 0 ? '+' : ''}${abilityBonus}`);
    const label = `${request?.label ?? 'Action Check'} [${names.join(', ')}]`;
    return strategy.resolveCheck(
        player,
        { ...request, label, gearBonus: Math.trunc(Number(request?.gearBonus) || 0) + extra },
        options,
    );
}

/**
 * Validates untrusted condition ops from the sidecar.
 * @param {unknown} raw
 */
export function validateConditionOps(raw) {
    const ops = [];
    for (const op of Array.isArray(raw) ? raw.slice(0, 8) : []) {
        if (!isPlainObject(op)) continue;
        if (op.op === 'add') {
            const cond = normalizeCondition(op);
            if (cond) ops.push({ op: 'add', ...cond });
        } else if (op.op === 'remove') {
            const name = cleanString(op.name, '', 60);
            if (name) ops.push({ op: 'remove', name });
        }
    }
    return ops;
}

export const REST_KINDS = Object.freeze({
    short: { hours: 1, hpFraction: 0.25, energyFraction: 0.5, label: 'Short rest' },
    long: { hours: 8, hpFraction: 1, energyFraction: 1, label: 'Long rest' },
});

/**
 * Resting: restores a share of HP and energy and lets timed conditions run down.
 * The caller advances the calendar by the returned hours.
 * @param {Record<string, any>} player
 * @param {'short' | 'long'} kind
 * @returns {{ player: Record<string, any>, hours: number, summary: string }}
 */
export function applyRest(player, kind) {
    const spec = REST_KINDS[kind] ?? REST_KINDS.short;
    const next = structuredClone(player);
    const res = next.resources;
    const hpBefore = res.hp;
    const enBefore = res.energy;
    res.hp = Math.min(res.maxHp, res.hp + Math.ceil(res.maxHp * spec.hpFraction));
    res.energy = Math.min(res.maxEnergy, res.energy + Math.ceil(res.maxEnergy * spec.energyFraction));
    const ticked = tickConditions(next.conditions, spec.hours, res);
    next.conditions = ticked.conditions;
    const parts = [`${spec.label} (${spec.hours}h)`];
    if (res.hp !== hpBefore) parts.push(`HP ${hpBefore}->${res.hp}`);
    if (res.energy !== enBefore) parts.push(`EN ${enBefore}->${res.energy}`);
    if (ticked.expired.length) parts.push(`ended: ${ticked.expired.join(', ')}`);
    return { player: next, hours: spec.hours, summary: parts.join(' · ') };
}

/**
 * @param {Condition[]} conditions
 * @returns {string | null}
 */
export function formatConditions(conditions) {
    const list = validateConditions(conditions);
    if (list.length === 0) return null;
    return list
        .map((c) => {
            const mods = [];
            if (c.checkModifier) mods.push(`checks ${c.checkModifier > 0 ? '+' : ''}${c.checkModifier}`);
            if (c.hpPerHour) mods.push(`${c.hpPerHour > 0 ? '+' : ''}${c.hpPerHour} HP/h`);
            if (c.hoursLeft !== null) mods.push(`${c.hoursLeft}h left`);
            return mods.length ? `${c.name} (${mods.join(', ')})` : c.name;
        })
        .join('; ');
}
