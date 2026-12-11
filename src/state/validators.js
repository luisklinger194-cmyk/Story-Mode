/**
 * @fileoverview Strict runtime JSON parsing, prototype-pollution sanitization,
 * and schema validation for untrusted LLM payloads and imported campaign files.
 */

import { FORBIDDEN_KEYS, isSafeIdentifier, toSafeSlug } from './constants.js';

const ITEM_CATEGORIES = new Set(['weapon', 'armor', 'consumable', 'key', 'misc']);
const ITEM_RARITIES = new Set(['common', 'uncommon', 'rare', 'epic', 'legendary']);

/**
 * Checks whether a value is a plain JS object (not null, not Array).
 * @param {unknown} val
 * @returns {val is Record<string, any>}
 */
export function isPlainObject(val) {
    return val !== null && typeof val === 'object' && !Array.isArray(val);
}

/**
 * Recursively strips forbidden prototype-pollution keys and clones JSON-safe data.
 * @param {unknown} value
 * @returns {any}
 */
export function sanitizeJsonValue(value) {
    if (Array.isArray(value)) {
        return value.map((item) => sanitizeJsonValue(item));
    }
    if (isPlainObject(value)) {
        /** @type {Record<string, any>} */
        const clean = {};
        for (const key of Object.keys(value)) {
            if (FORBIDDEN_KEYS.has(key)) continue;
            clean[key] = sanitizeJsonValue(value[key]);
        }
        return clean;
    }
    if (typeof value === 'number' && !Number.isFinite(value)) {
        return null;
    }
    return value;
}

/**
 * Safely extracts and parses a JSON object from raw LLM text (supports markdown fences or wrapper prose).
 * Never throws.
 * @param {unknown} rawText
 * @returns {{ ok: true, data: any } | { ok: false, error: string }}
 */
export function extractJsonPayload(rawText) {
    if (typeof rawText !== 'string' || !rawText.trim()) {
        return { ok: false, error: 'Empty or non-string JSON payload.' };
    }
    const trimmed = rawText.trim();
    const candidates = [trimmed];

    const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
    let match = fenceRegex.exec(trimmed);
    while (match) {
        if (match[1]?.trim()) {
            candidates.push(match[1].trim());
        }
        match = fenceRegex.exec(trimmed);
    }

    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
        candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
    }

    for (const candidate of candidates) {
        try {
            const parsed = JSON.parse(candidate);
            return { ok: true, data: sanitizeJsonValue(parsed) };
        } catch {
            // Try next candidate
        }
    }
    return { ok: false, error: 'Unable to parse valid JSON from payload.' };
}

/**
 * Clamps a finite number to [min, max].
 * @param {unknown} val
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export function clampNumber(val, fallback, min, max) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
    return Math.min(max, Math.max(min, val));
}

/**
 * Sanitizes a bounded string.
 * @param {unknown} val
 * @param {string} fallback
 * @param {number} [maxLen]
 * @returns {string}
 */
export function cleanString(val, fallback, maxLen = 500) {
    if (typeof val !== 'string') return fallback;
    const s = val.trim();
    return s.length > maxLen ? s.slice(0, maxLen) : s;
}

/**
 * Sanitizes an array of unique trimmed strings.
 * @param {unknown} val
 * @param {number} [maxItems]
 * @returns {string[]}
 */
export function cleanStringArray(val, maxItems = 32) {
    if (!Array.isArray(val)) return [];
    const seen = new Set();
    const out = [];
    for (const entry of val) {
        if (typeof entry !== 'string') continue;
        const trimmed = entry.trim().slice(0, 120);
        if (!trimmed || seen.has(trimmed)) continue;
        seen.add(trimmed);
        out.push(trimmed);
        if (out.length >= maxItems) break;
    }
    return out;
}

/**
 * Validates and normalizes an InventoryItem (SPEC §3.7).
 * @param {unknown} raw
 * @returns {{ ok: true, value: Record<string, any> } | { ok: false, errors: string[] }}
 */
export function validateInventoryItem(raw) {
    if (!isPlainObject(raw)) {
        return { ok: false, errors: ['Inventory item must be an object.'] };
    }
    const name = cleanString(raw.name, '', 120);
    if (!name) {
        return { ok: false, errors: ['Inventory item requires a non-empty name.'] };
    }
    const rawId = cleanString(raw.id, '', 80);
    const id = (isSafeIdentifier(rawId) ? rawId : '') || toSafeSlug(name, 'item_') || 'item_misc';
    const category = ITEM_CATEGORIES.has(raw.category) ? raw.category : 'misc';
    const rarity = ITEM_RARITIES.has(raw.rarity) ? raw.rarity : 'common';

    return {
        ok: true,
        value: {
            id,
            name,
            category,
            equippedSlot:
                typeof raw.equippedSlot === 'string' && raw.equippedSlot.trim()
                    ? cleanString(raw.equippedSlot, '', 40)
                    : null,
            quantity: Math.floor(clampNumber(raw.quantity, 1, 1, 9999)),
            slots: clampNumber(raw.slots, 1, 0, 100),
            weight: clampNumber(raw.weight, 0.5, 0, 1000),
            rarity,
            mechanics: cleanString(raw.mechanics, '', 240),
            legalityTags: cleanStringArray(raw.legalityTags, 16),
            notes: cleanString(raw.notes, '', 400),
        },
    };
}

/**
 * Validates and normalizes Simple Level progression state (SPEC §3.6 Mode 3).
 * @param {unknown} raw
 * @returns {{ ok: true, value: Record<string, any> } | { ok: false, errors: string[] }}
 */
export function validateSimpleLevelState(raw) {
    if (!isPlainObject(raw)) {
        return { ok: false, errors: ['Simple level state must be an object.'] };
    }
    const rawMilestones = isPlainObject(raw.milestones) ? raw.milestones : {};
    const history = Array.isArray(rawMilestones.history)
        ? rawMilestones.history
              .filter(isPlainObject)
              .slice(-30)
              .map((h) => ({
                  day: Math.floor(clampNumber(h.day, 1, 1, 99999)),
                  reason: cleanString(h.reason, 'Milestone achieved', 160),
              }))
        : [];

    return {
        ok: true,
        value: {
            level: Math.floor(clampNumber(raw.level, 1, 1, 100)),
            archetype: cleanString(raw.archetype, 'Adventurer', 80) || 'Adventurer',
            traits: cleanStringArray(raw.traits, 50),
            milestones: {
                current: Math.floor(clampNumber(rawMilestones.current, 0, 0, 999)),
                required: Math.floor(clampNumber(rawMilestones.required, 3, 1, 50)),
                history,
            },
        },
    };
}

/**
 * Validates and normalizes a PowerFramework (SPEC §3.2).
 * @param {unknown} raw
 * @returns {{ ok: true, value: Record<string, any> } | { ok: false, errors: string[] }}
 */
export function validatePowerSystem(raw) {
    if (!isPlainObject(raw)) {
        return { ok: false, errors: ['Power system must be an object.'] };
    }
    const clean = sanitizeJsonValue(raw);
    const name = cleanString(clean.name, '', 100);
    if (!name) {
        return { ok: false, errors: ['Power system requires a non-empty name.'] };
    }
    const tiers = Array.isArray(clean.tiers)
        ? clean.tiers
              .filter(isPlainObject)
              .slice(0, 12)
              .map((t, idx) => {
                  const range =
                      Array.isArray(t.powerRange) && t.powerRange.length >= 2
                          ? [
                                Math.max(0, Math.floor(clampNumber(t.powerRange[0], idx * 50, 0, 1e9))),
                                Math.max(1, Math.floor(clampNumber(t.powerRange[1], (idx + 1) * 100, 1, 1e9))),
                            ]
                          : [idx * 50 + 1, (idx + 1) * 100];
                  return {
                      rank: Math.floor(clampNumber(t.rank, idx + 1, 1, 20)),
                      label: cleanString(t.label, `Tier ${idx + 1}`, 60) || `Tier ${idx + 1}`,
                      powerRange: range,
                      description: cleanString(t.description, '', 240),
                  };
              })
              .sort((a, b) => a.rank - b.rank)
        : [];

    const rawId = cleanString(clean.id, '', 80);
    return {
        ok: true,
        value: {
            id: (isSafeIdentifier(rawId) ? rawId : '') || toSafeSlug(name, 'ps_') || 'ps_custom',
            name,
            source: cleanString(clean.source, '', 200),
            acquisition: cleanString(clean.acquisition, '', 200),
            tiers,
            drawbacks: cleanString(clean.drawbacks, '', 240),
            legalityTags: cleanStringArray(clean.legalityTags, 16),
        },
    };
}

export { validateSidecarDelta } from './delta-validator.js';
export { validateCampaignCoreSlice, validateCampaignState, validateCheckpoints } from './campaign-validators.js';
