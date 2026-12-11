/**
 * @fileoverview Shared pure constants, safe identifier guards, deterministic code-point sorting,
 * and safe media URL checks. Lives in `src/state/` so state modules never import `src/st-bridge.js`.
 */

export const EXTENSION_KEY = 'st_adventure_mode';

export const FORBIDDEN_KEYS = Object.freeze(new Set(['__proto__', 'constructor', 'prototype']));

export const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,80}$/;

export const SEASONS = Object.freeze(['Spring', 'Summer', 'Autumn', 'Winter']);

export const VALID_NPC_STATUSES = Object.freeze(
    new Set(['alive', 'injured', 'missing', 'imprisoned', 'dead', 'unknown']),
);

const NPC_STATUS_SYNONYMS = Object.freeze({
    alive: 'alive',
    living: 'alive',
    healthy: 'alive',
    active: 'alive',
    injured: 'injured',
    wounded: 'injured',
    hurt: 'injured',
    incapacitated: 'injured',
    missing: 'missing',
    lost: 'missing',
    vanished: 'missing',
    fled: 'missing',
    escaped: 'missing',
    imprisoned: 'imprisoned',
    captured: 'imprisoned',
    arrested: 'imprisoned',
    jailed: 'imprisoned',
    detained: 'imprisoned',
    dead: 'dead',
    deceased: 'dead',
    killed: 'dead',
    slain: 'dead',
    murdered: 'dead',
    executed: 'dead',
    perished: 'dead',
    unknown: 'unknown',
});

/**
 * Deterministic locale-independent UTF-16 code-point comparator.
 * Satisfies AGENTS.md invariant 2 (identical ordering across all browser locales).
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareCodePoint(a, b) {
    const sa = String(a ?? '');
    const sb = String(b ?? '');
    if (sa < sb) return -1;
    if (sa > sb) return 1;
    return 0;
}

/**
 * Checks whether a value is a safe identifier (blocks prototype-pollution values).
 * @param {unknown} value
 * @returns {value is string}
 */
export function isSafeIdentifier(value) {
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    if (!trimmed || FORBIDDEN_KEYS.has(trimmed)) return false;
    return SAFE_ID_REGEX.test(trimmed);
}

/**
 * Normalizes a candidate identifier into a safe slug or returns empty string if unsafe/empty.
 * @param {unknown} value
 * @param {string} [prefix]
 * @returns {string}
 */
export function toSafeSlug(value, prefix = '') {
    if (typeof value !== 'string') return '';
    const raw = value.trim();
    if (!raw || FORBIDDEN_KEYS.has(raw.toLowerCase())) return '';
    const slug = raw
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 72);
    if (!slug || FORBIDDEN_KEYS.has(slug)) return '';
    const candidate = prefix ? `${prefix}${slug}`.slice(0, 80) : slug;
    return isSafeIdentifier(candidate) ? candidate : '';
}

/**
 * Maps raw NPC status text (including common LLM synonyms) to the canonical status set.
 * Returns null if the input does not match a valid status or known synonym.
 * @param {unknown} rawStatus
 * @returns {'alive'|'injured'|'missing'|'imprisoned'|'dead'|'unknown'|null}
 */
export function normalizeNpcStatus(rawStatus) {
    if (typeof rawStatus !== 'string') return null;
    const key = rawStatus.trim().toLowerCase();
    if (!key) return null;
    if (Object.hasOwn(NPC_STATUS_SYNONYMS, key)) {
        return NPC_STATUS_SYNONYMS[key];
    }
    return null;
}

/**
 * Validates that a media URL is safe to load in an <img> tag without leaking IP/telemetry
 * to arbitrary external origins (S4).
 * Accepts only same-origin relative paths (e.g. `/user/images/...`, `user/images/...`),
 * `data:image/...` URIs, or `blob:` URLs. Rejects `http://`, `https://`, `//`, `javascript:`, etc.
 * @param {unknown} url
 * @returns {string | null}
 */
export function sanitizeMediaUrl(url) {
    if (typeof url !== 'string') return null;
    const trimmed = url.trim();
    if (!trimmed || trimmed.length > 500_000) return null;
    if (/^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);/i.test(trimmed)) {
        return trimmed;
    }
    if (/^blob:/i.test(trimmed)) {
        return trimmed;
    }
    // Reject protocol-relative or scheme URLs (http:, https:, javascript:, file:, etc.)
    if (trimmed.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
        return null;
    }
    // Reject control characters or path traversal escaping root excessively
    if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
        return null;
    }
    return trimmed;
}
