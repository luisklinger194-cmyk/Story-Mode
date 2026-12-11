/**
 * @fileoverview Extended dice notation for the free dice roller and combat damage:
 * `NdM`, keep highest/lowest (`4d6kh3`, `2d20kl1`), exploding dice (`3d6!`), Fate dice (`4dF`),
 * and several terms joined by + or - (`1d8+1d6+2`). Uses the same RNG as checks.
 */

import { defaultRng } from './dice.js';

const MAX_DICE = 100;
const MAX_SIDES = 1000;
const MAX_EXPLOSIONS = 50;

/**
 * @typedef {Object} DiceTerm
 * @property {1 | -1} sign
 * @property {'dice' | 'flat'} kind
 * @property {number} [count]
 * @property {number | 'F'} [sides]
 * @property {'kh' | 'kl' | null} [keep]
 * @property {number} [keepCount]
 * @property {boolean} [explode]
 * @property {number} [value]
 */

/**
 * Parses notation into terms. Throws with a readable message on bad input.
 * @param {string} notation
 * @returns {DiceTerm[]}
 */
export function parseExtendedNotation(notation) {
    const cleaned = String(notation ?? '').replace(/\s+/g, '').toLowerCase();
    if (!cleaned || cleaned.length > 80) throw new Error('Enter dice like 1d20+3, 4d6kh3 or 3d6!.');
    const termRe = /([+-]?)(?:(\d*)d(\d+|f)(?:(kh|kl)(\d+))?(!)?|(\d+))/gy;
    /** @type {DiceTerm[]} */
    const terms = [];
    let diceTotal = 0;
    let pos = 0;
    while (pos < cleaned.length) {
        termRe.lastIndex = pos;
        const m = termRe.exec(cleaned);
        if (!m || m[0] === '' || (terms.length > 0 && !m[1])) throw new Error(`Cannot read "${notation}".`);
        const sign = m[1] === '-' ? -1 : 1;
        if (m[7] !== undefined) {
            terms.push({ sign, kind: 'flat', value: Number.parseInt(m[7], 10) });
        } else {
            const count = m[2] ? Number.parseInt(m[2], 10) : 1;
            const sides = m[3] === 'f' ? 'F' : Number.parseInt(m[3], 10);
            if (count < 1 || count > MAX_DICE) throw new Error(`Use 1 to ${MAX_DICE} dice.`);
            if (sides !== 'F' && (sides < 2 || sides > MAX_SIDES)) throw new Error(`Dice need 2 to ${MAX_SIDES} sides.`);
            const keepCount = m[5] ? Number.parseInt(m[5], 10) : count;
            if (m[4] && (keepCount < 1 || keepCount > count)) throw new Error('Keep count must be between 1 and the number of dice.');
            if (m[6] && sides === 'F') throw new Error('Fate dice cannot explode.');
            diceTotal += count;
            terms.push({ sign, kind: 'dice', count, sides, keep: m[4] ? /** @type {'kh'|'kl'} */ (m[4]) : null, keepCount, explode: Boolean(m[6]) });
        }
        pos = termRe.lastIndex;
    }
    if (diceTotal > MAX_DICE) throw new Error(`Use at most ${MAX_DICE} dice in one roll.`);
    if (!terms.some((t) => t.kind === 'dice')) throw new Error('Add at least one die, for example 1d20.');
    return terms;
}

/**
 * Rolls extended notation.
 * @param {string} notation
 * @param {{ rng?: () => number }} [options]
 * @returns {{ notation: string, total: number, breakdown: string, terms: Array<{ rolls: number[], kept: number[], subtotal: number }> }}
 */
export function rollExtended(notation, options = {}) {
    const rng = options.rng ?? defaultRng;
    const terms = parseExtendedNotation(notation);
    const die = (sides) => Math.floor(rng() * sides) + 1;
    let total = 0;
    const parts = [];
    const detail = [];
    for (const term of terms) {
        const signStr = term.sign < 0 ? '-' : parts.length ? '+' : '';
        if (term.kind === 'flat') {
            total += term.sign * (term.value ?? 0);
            parts.push(`${signStr}${term.value}`);
            detail.push({ rolls: [], kept: [], subtotal: term.sign * (term.value ?? 0) });
            continue;
        }
        /** @type {number[]} */
        const rolls = [];
        for (let i = 0; i < (term.count ?? 1); i += 1) {
            if (term.sides === 'F') {
                rolls.push(die(3) - 2);
                continue;
            }
            let r = die(/** @type {number} */ (term.sides));
            let sum = r;
            let explosions = 0;
            while (term.explode && r === term.sides && explosions < MAX_EXPLOSIONS) {
                r = die(/** @type {number} */ (term.sides));
                sum += r;
                explosions += 1;
            }
            rolls.push(sum);
        }
        let kept = rolls;
        if (term.keep) {
            const sorted = [...rolls].sort((a, b) => (term.keep === 'kh' ? b - a : a - b));
            kept = sorted.slice(0, term.keepCount);
        }
        const subtotal = term.sign * kept.reduce((a, b) => a + b, 0);
        total += subtotal;
        const fmt = term.sides === 'F' ? (n) => (n > 0 ? '+' : n < 0 ? '-' : '0') : String;
        const label = `${term.count}d${term.sides}${term.keep ? `${term.keep}${term.keepCount}` : ''}${term.explode ? '!' : ''}`;
        parts.push(`${signStr}${label}[${rolls.map(fmt).join(',')}${term.keep ? ` keep ${kept.map(fmt).join(',')}` : ''}]`);
        detail.push({ rolls, kept, subtotal });
    }
    return { notation: String(notation).replace(/\s+/g, ''), total, breakdown: `${parts.join(' ')} = ${total}`, terms: detail };
}

/**
 * Appends a roll to a capped log (newest last).
 * @param {Array<Record<string, any>>} log
 * @param {{ label?: string, notation: string, total: number, breakdown: string }} roll
 * @param {{ day?: number, hour?: number }} [when]
 * @param {number} [max]
 */
export function appendRollLog(log, roll, when = {}, max = 20) {
    const entry = {
        label: String(roll.label ?? '').slice(0, 60),
        notation: String(roll.notation).slice(0, 80),
        total: Number(roll.total) || 0,
        breakdown: String(roll.breakdown).slice(0, 240),
        day: Number(when.day ?? 1),
        hour: Number(when.hour ?? 0),
    };
    return [...(Array.isArray(log) ? log : []), entry].slice(-max);
}
