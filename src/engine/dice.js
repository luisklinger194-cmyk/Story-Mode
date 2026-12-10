/**
 * @fileoverview Deterministic PRNG, dice notation parser, and check evaluator.
 * Executes purely in JavaScript before narrator LLM calls (AGENTS.md Invariant #3).
 */

/**
 * @typedef {Object} DiceRollResult
 * @property {string} notation
 * @property {number} count
 * @property {number} sides
 * @property {number[]} rolls
 * @property {number[]} keptRolls
 * @property {number} modifier
 * @property {number} total
 * @property {'normal' | 'advantage' | 'disadvantage'} mode
 * @property {boolean} isNat20
 * @property {boolean} isNat1
 * @property {string} breakdown
 */

/**
 * @typedef {Object} CheckResult
 * @property {string} label
 * @property {number | null} dc
 * @property {DiceRollResult} roll
 * @property {number} total
 * @property {number | null} margin
 * @property {'crit_fail' | 'fail' | 'partial' | 'pass' | 'crit_pass' | 'full'} successTier
 * @property {string} mechanicalSummary
 */

/**
 * Creates a deterministic Mulberry32 PRNG returning floats in [0, 1).
 * @param {number} seed
 * @returns {() => number}
 */
export function createSeededRng(seed) {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * Default runtime RNG using Web Crypto when available, falling back to Math.random.
 * @returns {number}
 */
export function defaultRng() {
    if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
        const buf = new Uint32Array(1);
        globalThis.crypto.getRandomValues(buf);
        return buf[0] / 4294967296;
    }
    return Math.random();
}

/**
 * Parses standard dice notation (e.g. "d20", "1d20+4", "2d6-1").
 * @param {string} notation
 * @returns {{ count: number, sides: number, modifier: number, normalized: string }}
 */
export function parseDiceNotation(notation) {
    const cleaned = String(notation ?? '').replace(/\s+/g, '').toLowerCase();
    const match = /^(\d*)d(\d+)([+-]\d+)?$/.exec(cleaned);
    if (!match) {
        throw new Error(`Invalid dice notation: "${notation}"`);
    }
    const count = match[1] ? Number.parseInt(match[1], 10) : 1;
    const sides = Number.parseInt(match[2], 10);
    const modifier = match[3] ? Number.parseInt(match[3], 10) : 0;

    if (count < 1 || count > 100 || sides < 2 || sides > 1000) {
        throw new Error(`Dice bounds out of range in "${notation}"`);
    }
    const modStr = modifier === 0 ? '' : modifier > 0 ? `+${modifier}` : `${modifier}`;
    return { count, sides, modifier, normalized: `${count}d${sides}${modStr}` };
}

/**
 * Rolls a single die with N sides using the provided RNG.
 * @param {number} sides
 * @param {() => number} rng
 * @returns {number}
 */
function rollDie(sides, rng) {
    return Math.floor(rng() * sides) + 1;
}

/**
 * Executes a deterministic dice roll with optional advantage/disadvantage.
 * @param {string} [notation]
 * @param {{ rng?: () => number, advantage?: boolean, disadvantage?: boolean, extraModifier?: number }} [options]
 * @returns {DiceRollResult}
 */
export function rollDice(notation = '1d20', options = {}) {
    const parsed = parseDiceNotation(notation);
    const rng = options.rng ?? defaultRng;
    const extraMod =
        typeof options.extraModifier === 'number' && Number.isFinite(options.extraModifier)
            ? Math.trunc(options.extraModifier)
            : 0;
    const totalModifier = parsed.modifier + extraMod;

    const adv = Boolean(options.advantage) && !Boolean(options.disadvantage);
    const disadv = Boolean(options.disadvantage) && !Boolean(options.advantage);
    /** @type {'normal' | 'advantage' | 'disadvantage'} */
    const mode = adv ? 'advantage' : disadv ? 'disadvantage' : 'normal';

    /** @type {number[]} */
    let rolls = [];
    /** @type {number[]} */
    let keptRolls = [];

    if (parsed.count === 1 && mode !== 'normal') {
        const first = rollDie(parsed.sides, rng);
        const second = rollDie(parsed.sides, rng);
        rolls = [first, second];
        keptRolls = [mode === 'advantage' ? Math.max(first, second) : Math.min(first, second)];
    } else {
        for (let i = 0; i < parsed.count; i += 1) {
            rolls.push(rollDie(parsed.sides, rng));
        }
        keptRolls = [...rolls];
    }

    const diceSum = keptRolls.reduce((acc, n) => acc + n, 0);
    const total = diceSum + totalModifier;
    const isNat20 = parsed.count === 1 && parsed.sides === 20 && keptRolls[0] === 20;
    const isNat1 = parsed.count === 1 && parsed.sides === 20 && keptRolls[0] === 1;

    const modLabel =
        totalModifier === 0
            ? ''
            : totalModifier > 0
              ? ` + ${totalModifier}`
              : ` - ${Math.abs(totalModifier)}`;
    const rollDetail =
        mode === 'normal'
            ? `${parsed.count}d${parsed.sides}(${rolls.join(', ')})`
            : `1d${parsed.sides}[${mode === 'advantage' ? 'adv' : 'dis'}: ${rolls.join(', ')} -> ${keptRolls[0]}]`;

    return {
        notation: parsed.normalized,
        count: parsed.count,
        sides: parsed.sides,
        rolls,
        keptRolls,
        modifier: totalModifier,
        total,
        mode,
        isNat20,
        isNat1,
        breakdown: `${rollDetail}${modLabel} = ${total}`,
    };
}

/**
 * Maps a resolved d20 check to a mechanical success tier.
 * @param {{ total: number, dc: number | null, isNat20: boolean, isNat1: boolean, narrativeMode?: boolean }} params
 * @returns {'crit_fail' | 'fail' | 'partial' | 'pass' | 'crit_pass' | 'full'}
 */
export function evaluateSuccessTier({ total, dc, isNat20, isNat1, narrativeMode = false }) {
    if (narrativeMode || dc === null) {
        if (total >= 15 || isNat20) return 'full';
        if (total >= 10 && !isNat1) return 'partial';
        return 'fail';
    }
    if (isNat20 || total >= dc + 5) return 'crit_pass';
    if (isNat1 || total <= dc - 8) return 'crit_fail';
    if (total >= dc) return 'pass';
    if (total >= dc - 3) return 'partial';
    return 'fail';
}

/**
 * Formats a human-readable tier badge label.
 * @param {string} tier
 * @returns {string}
 */
export function formatSuccessTier(tier) {
    const map = {
        crit_pass: 'Crit Pass',
        pass: 'Pass',
        full: 'Full Success',
        partial: 'Partial',
        fail: 'Fail',
        crit_fail: 'Crit Fail',
    };
    return map[tier] ?? tier;
}

/**
 * Executes a full d20 check with deterministic breakdown.
 * @param {Object} request
 * @param {string} [request.label]
 * @param {number} [request.modifier]
 * @param {number | null} [request.dc]
 * @param {boolean} [request.advantage]
 * @param {boolean} [request.disadvantage]
 * @param {boolean} [request.narrativeMode]
 * @param {() => number} [request.rng]
 * @returns {CheckResult}
 */
export function rollCheck(request = {}) {
    const label = String(request.label ?? 'Check').trim() || 'Check';
    const modifier =
        typeof request.modifier === 'number' && Number.isFinite(request.modifier)
            ? Math.trunc(request.modifier)
            : 0;
    const narrativeMode = Boolean(request.narrativeMode);
    const dc =
        narrativeMode || request.dc === null
            ? null
            : typeof request.dc === 'number' && Number.isFinite(request.dc)
              ? Math.trunc(request.dc)
              : 12;

    const roll = rollDice('1d20', {
        rng: request.rng,
        advantage: request.advantage,
        disadvantage: request.disadvantage,
        extraModifier: modifier,
    });
    const successTier = evaluateSuccessTier({
        total: roll.total,
        dc,
        isNat20: roll.isNat20,
        isNat1: roll.isNat1,
        narrativeMode,
    });
    const margin = dc !== null ? roll.total - dc : null;
    const dcText = dc !== null ? ` vs DC ${dc}` : ' (Narrative)';
    const mechanicalSummary = `${label}: ${roll.breakdown}${dcText} -> ${formatSuccessTier(successTier)}`;

    return {
        label,
        dc,
        roll,
        total: roll.total,
        margin,
        successTier,
        mechanicalSummary,
    };
}
