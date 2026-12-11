/**
 * @fileoverview Global extension settings: defaults, value ranges and normalization.
 * Every write goes through `normalizeSettings` so a hand-edited settings.json or a bad
 * input field can never push timeouts, budgets or limits out of their working range.
 */

export const DEFAULT_EXTENSION_SETTINGS = Object.freeze({
    cacheControlMode: 'auto', // 'auto' | 'anthropic' | 'none'
    sidecarEnabled: true,
    sidecarTimeoutMs: 15000,
    compactorTimeoutMs: 25000,
    generatorTimeoutMs: 45000,
    generatorMaxTokens: 2560,
    maxCheckpoints: 25,
    stripChoicesFromDisplay: false,
    autoSendChoiceChips: false,
    epochTurnLimit: 12,
    slidingWindowTurns: 6,
    preservedContextMaxChars: 12000,
    sidecarConnectionProfile: '',
    compactorConnectionProfile: '',
    generatorConnectionProfile: '',
});

/**
 * @typedef {Object} NumericSettingSpec
 * @property {string} key
 * @property {string} label
 * @property {number} min
 * @property {number} max
 * @property {number} step
 * @property {string} [unit]
 */

/** @type {ReadonlyArray<NumericSettingSpec>} */
export const NUMERIC_SETTING_SPECS = Object.freeze([
    { key: 'epochTurnLimit', label: 'Turns between flushes', min: 2, max: 100, step: 1 },
    { key: 'slidingWindowTurns', label: 'Turns kept verbatim at a flush', min: 0, max: 40, step: 1 },
    { key: 'maxCheckpoints', label: 'Checkpoints kept', min: 5, max: 50, step: 1 },
    { key: 'preservedContextMaxChars', label: 'Lore budget (characters)', min: 0, max: 60000, step: 500 },
    { key: 'sidecarTimeoutMs', label: 'Sidecar timeout', min: 3000, max: 120000, step: 1000, unit: 'ms' },
    { key: 'compactorTimeoutMs', label: 'Compactor timeout', min: 5000, max: 180000, step: 1000, unit: 'ms' },
    { key: 'generatorTimeoutMs', label: 'Generator timeout', min: 10000, max: 300000, step: 5000, unit: 'ms' },
    { key: 'generatorMaxTokens', label: 'Generator token limit', min: 512, max: 8192, step: 128 },
]);

export const BOOLEAN_SETTING_KEYS = Object.freeze([
    'sidecarEnabled',
    'stripChoicesFromDisplay',
    'autoSendChoiceChips',
]);

export const PROFILE_SETTING_KEYS = Object.freeze([
    'sidecarConnectionProfile',
    'compactorConnectionProfile',
    'generatorConnectionProfile',
]);

const CACHE_MODES = new Set(['auto', 'anthropic', 'none']);

/**
 * Returns a complete, in-range settings object. Unknown keys are dropped.
 * @param {unknown} raw
 * @returns {Record<string, any>}
 */
export function normalizeSettings(raw) {
    const src = raw && typeof raw === 'object' ? /** @type {Record<string, any>} */ (raw) : {};
    const out = { ...DEFAULT_EXTENSION_SETTINGS };

    out.cacheControlMode = CACHE_MODES.has(src.cacheControlMode) ? src.cacheControlMode : out.cacheControlMode;
    for (const key of BOOLEAN_SETTING_KEYS) {
        if (typeof src[key] === 'boolean') out[key] = src[key];
    }
    for (const key of PROFILE_SETTING_KEYS) {
        if (typeof src[key] === 'string') out[key] = src[key].slice(0, 200);
    }
    for (const spec of NUMERIC_SETTING_SPECS) {
        const n = Number(src[spec.key]);
        if (src[spec.key] === undefined || src[spec.key] === null || src[spec.key] === '' || !Number.isFinite(n)) continue;
        out[spec.key] = Math.min(spec.max, Math.max(spec.min, Math.round(n)));
    }
    return out;
}
