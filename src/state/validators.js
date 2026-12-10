/**
 * @fileoverview Strict runtime JSON parsing, prototype-pollution sanitization,
 * and schema validation for all untrusted LLM payloads and imported campaign files.
 */

import { createNpcMemoryBook } from '../engine/memory-books.js';
import { powerScalingStrategy } from '../engine/progression/power-scaling.js';
import { statSkillStrategy } from '../engine/progression/stat-skill.js';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const PLAY_MODES = new Set(['ttrpg', 'cyoa']);
const PROGRESSION_MODES = new Set(['simple_level', 'stat_skill', 'power_scaling']);
const ITEM_CATEGORIES = new Set(['weapon', 'armor', 'consumable', 'key', 'misc']);
const ITEM_RARITIES = new Set(['common', 'uncommon', 'rare', 'epic', 'legendary']);
const ENCUMBRANCE_MODES = new Set(['slots', 'weight']);
const LAW_SEVERITIES = new Set(['fine', 'confiscation', 'imprisonment', 'execution']);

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
function cleanStringArray(val, maxItems = 32) {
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
    const id =
        cleanString(raw.id, '', 80) ||
        `item_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'misc'}`;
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
            traits: cleanStringArray(raw.traits, 10),
            milestones: {
                current: Math.floor(clampNumber(rawMilestones.current, 0, 0, 999)),
                required: Math.floor(clampNumber(rawMilestones.required, 3, 1, 50)),
                history,
            },
        },
    };
}

export { validateSidecarDelta } from './delta-validator.js';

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

    return {
        ok: true,
        value: {
            id: cleanString(clean.id, '', 80) || `ps_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
            name,
            source: cleanString(clean.source, '', 200),
            acquisition: cleanString(clean.acquisition, '', 200),
            tiers,
            drawbacks: cleanString(clean.drawbacks, '', 240),
            legalityTags: cleanStringArray(clean.legalityTags, 16),
        },
    };
}

/**
 * Validates and normalizes a complete CampaignState root object (SPEC §3.1).
 * @param {unknown} raw
 * @returns {{ ok: true, value: Record<string, any> } | { ok: false, errors: string[] }}
 */
export function validateCampaignState(raw) {
    if (!isPlainObject(raw)) {
        return { ok: false, errors: ['Campaign state must be a JSON object.'] };
    }
    const clean = sanitizeJsonValue(raw);
    /** @type {string[]} */
    const errors = [];

    const campaignId = cleanString(clean.campaignId, '', 100);
    if (!campaignId) errors.push('campaignId must be a non-empty string.');
    const title = cleanString(clean.title, '', 120);
    if (!title) errors.push('title must be a non-empty string.');
    if (clean.playMode !== undefined && !PLAY_MODES.has(clean.playMode)) {
        errors.push(`Unsupported playMode: ${String(clean.playMode)}`);
    }
    if (clean.progressionMode !== undefined && !PROGRESSION_MODES.has(clean.progressionMode)) {
        errors.push(`Unsupported progressionMode: ${String(clean.progressionMode)}`);
    }
    if (errors.length > 0) return { ok: false, errors };

    const progressionMode = PROGRESSION_MODES.has(clean.progressionMode)
        ? clean.progressionMode
        : 'simple_level';
    const cal = isPlainObject(clean.calendar) ? clean.calendar : {};
    const world = isPlainObject(clean.world) ? clean.world : {};
    const seed = isPlainObject(world.seed) ? world.seed : {};
    const map = isPlainObject(world.map) ? world.map : {};
    const player = isPlainObject(clean.player) ? clean.player : {};
    const res = isPlainObject(player.resources) ? player.resources : {};
    const inv = isPlainObject(player.inventory) ? player.inventory : {};
    const mem = isPlainObject(clean.memory) ? clean.memory : {};

    const items = Array.isArray(inv.items)
        ? inv.items.map((r) => validateInventoryItem(r)).filter((v) => v.ok).map((v) => v.value)
        : [];
    const polities = Array.isArray(world.polities)
        ? world.polities.filter(isPlainObject).map((p) => ({
              id: cleanString(p.id, 'pol_01', 80),
              name: cleanString(p.name, 'Unnamed Polity', 100),
              type: cleanString(p.type, 'kingdom', 40),
              politicalSystem: cleanString(p.politicalSystem, '', 160),
              stability: Math.floor(clampNumber(p.stability, 50, 0, 100)),
              resources: Math.floor(clampNumber(p.resources, 50, 0, 100)),
              capitalNodeId: cleanString(p.capitalNodeId, '', 80) || null,
              laws: Array.isArray(p.laws)
                  ? p.laws.filter(isPlainObject).map((l) => ({
                        id: cleanString(l.id, 'law_01', 80),
                        category: cleanString(l.category, 'contraband', 40),
                        tag: cleanString(l.tag, '', 80),
                        title: cleanString(l.title, 'Local Statute', 120),
                        severity: LAW_SEVERITIES.has(l.severity) ? l.severity : 'fine',
                        summary: cleanString(l.summary, '', 240),
                    }))
                  : [],
          }))
        : [];

    const rawProg = isPlainObject(player.progression) ? player.progression : {};
    let progression = {};
    if (progressionMode === 'power_scaling') {
        progression = powerScalingStrategy.createInitialState(rawProg);
    } else if (progressionMode === 'stat_skill') {
        progression = statSkillStrategy.createInitialState(rawProg);
    } else {
        const resSimple = validateSimpleLevelState(rawProg);
        progression = resSimple.ok ? resSimple.value : {};
    }

    const psCheck =
        isPlainObject(world.powerSystem) && world.powerSystem.name
            ? validatePowerSystem(world.powerSystem)
            : null;
    const powerSystem = psCheck?.ok ? psCheck.value : {};

    /** @type {Record<string, any>} */
    const npcs = {};
    if (isPlainObject(clean.npcs)) {
        for (const [key, rawNpc] of Object.entries(clean.npcs)) {
            if (!isPlainObject(rawNpc)) continue;
            const book = createNpcMemoryBook({ npcId: key, ...rawNpc });
            npcs[book.npcId] = book;
        }
    }

    const maxHp = Math.floor(clampNumber(res.maxHp, 30, 1, 99999));
    const maxEnergy = Math.floor(clampNumber(res.maxEnergy, 10, 0, 99999));
    /** @type {Record<string, number>} */
    const bounties = {};
    if (isPlainObject(player.bounties)) {
        for (const [polId, amt] of Object.entries(player.bounties)) {
            if (typeof amt === 'number' && Number.isFinite(amt) && amt > 0) {
                bounties[cleanString(polId, '', 80)] = Math.floor(amt);
            }
        }
    }

    return {
        ok: true,
        value: {
            schemaVersion: Math.floor(clampNumber(clean.schemaVersion, 1, 1, 100)),
            campaignId,
            title,
            playMode: PLAY_MODES.has(clean.playMode) ? clean.playMode : 'ttrpg',
            progressionMode,
            calendar: {
                day: Math.floor(clampNumber(cal.day, 1, 1, 999999)),
                hour: Math.floor(clampNumber(cal.hour, 8, 0, 23)),
                season: cleanString(cal.season, 'Autumn', 40) || 'Autumn',
                era: cleanString(cal.era, 'Year 1', 60) || 'Year 1',
            },
            world: {
                seed: {
                    genre: cleanString(seed.genre, 'Fantasy', 80),
                    tone: cleanString(seed.tone, 'Grounded Adventure', 80),
                    summary: cleanString(seed.summary, '', 2000),
                },
                powerSystem,
                polities,
                diplomacy: isPlainObject(world.diplomacy) ? world.diplomacy : {},
                conflicts: Array.isArray(world.conflicts) ? world.conflicts.filter(isPlainObject) : [],
                map: {
                    nodes: Array.isArray(map.nodes) ? map.nodes.filter(isPlainObject) : [],
                    edges: Array.isArray(map.edges) ? map.edges.filter(isPlainObject) : [],
                    currentNodeId: cleanString(map.currentNodeId, 'node_01', 80),
                    backdropUrl: typeof map.backdropUrl === 'string' ? map.backdropUrl : null,
                },
            },
            player: {
                name: cleanString(player.name, 'Wanderer', 80) || 'Wanderer',
                originPolityId: cleanString(player.originPolityId, '', 80) || null,
                personaSummary: cleanString(player.personaSummary, '', 1500),
                progression,
                resources: {
                    hp: Math.floor(clampNumber(res.hp, maxHp, 0, maxHp)),
                    maxHp,
                    energy: Math.floor(clampNumber(res.energy, maxEnergy, 0, maxEnergy)),
                    maxEnergy,
                    currency: Math.floor(clampNumber(res.currency, 0, 0, 9999999)),
                },
                inventory: {
                    encumbranceMode: ENCUMBRANCE_MODES.has(inv.encumbranceMode) ? inv.encumbranceMode : 'slots',
                    maxSlots: Math.floor(clampNumber(inv.maxSlots, 12, 1, 200)),
                    maxWeight: clampNumber(inv.maxWeight, 50, 1, 5000),
                    items,
                },
                bounties,
            },
            npcs,
            memory: {
                globalChronicle: Array.isArray(mem.globalChronicle)
                    ? mem.globalChronicle.map((e) => (typeof e === 'string' ? cleanString(e, '', 500) : e))
                    : [],
                epochCounter: Math.floor(clampNumber(mem.epochCounter, 1, 1, 99999)),
                turnsSinceFlush: Math.floor(clampNumber(mem.turnsSinceFlush, 0, 0, 9999)),
                lastFlushedMessageIndex: Math.floor(clampNumber(mem.lastFlushedMessageIndex, -1, -1, 999999)),
                cachedTier0: typeof mem.cachedTier0 === 'string' ? mem.cachedTier0 : '',
                cachedTier1: typeof mem.cachedTier1 === 'string' ? mem.cachedTier1 : '',
                volatileDeltas: Array.isArray(mem.volatileDeltas) ? mem.volatileDeltas : [],
            },
            checkpoints: Array.isArray(clean.checkpoints) ? clean.checkpoints : [],
        },
    };
}
