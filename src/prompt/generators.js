/**
 * @fileoverview Validated AI & Offline Generators for World Seed, Power System, Polities/Conflicts,
 * Map Graph, Cast Memory Books, and 3-Way Player Persona Creator (SPEC §3.2, §5.3, AGENTS.md #6).
 */

import { createNpcMemoryBook } from '../engine/memory-books.js';
import { getProgressionStrategy } from '../engine/progression/index.js';
import {
    clampNumber,
    cleanString,
    extractJsonPayload,
    isPlainObject,
    sanitizeJsonValue,
    validateInventoryItem,
    validatePowerSystem,
} from '../state/validators.js';

/**
 * Shared timeout-guarded JSON generator wrapper. NEVER throws or blindly merges raw LLM output.
 * @template T
 * @param {Object} params
 * @param {string} params.systemPrompt
 * @param {string} params.userPrompt
 * @param {(req: Record<string, any>) => Promise<string>} params.generateRaw
 * @param {(parsed: any) => { ok: true, value: T } | { ok: false, errors: string[] }} params.validate
 * @param {number} [params.timeoutMs]
 * @param {string} [params.connectionProfile]
 * @returns {Promise<{ ok: true, data: T } | { ok: false, error: string }>}
 */
async function runJsonGenerator({
    systemPrompt,
    userPrompt,
    generateRaw,
    validate,
    timeoutMs = 20000,
    connectionProfile = '',
}) {
    if (typeof generateRaw !== 'function') {
        return { ok: false, error: 'Generator LLM bridge is unavailable.' };
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timerId = null;

    try {
        const timeoutPromise = new Promise((_, reject) => {
            timerId = setTimeout(() => {
                controller?.abort();
                reject(new Error(`Generator timed out after ${timeoutMs}ms.`));
            }, Math.max(50, timeoutMs));
        });
        const rawText = await Promise.race([
            generateRaw({
                prompt: userPrompt,
                systemPrompt,
                connectionProfile: connectionProfile || undefined,
                signal: controller?.signal,
            }),
            timeoutPromise,
        ]);
        const extracted = extractJsonPayload(rawText);
        if (!extracted.ok) return { ok: false, error: extracted.error };
        const validated = validate(extracted.data);
        if (!validated.ok) return { ok: false, error: validated.errors.join(' ') };
        return { ok: true, data: validated.value };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
        if (timerId !== null) clearTimeout(timerId);
    }
}

/**
 * Step 1 Generator: World Seed (title, genre, tone, summary).
 * @param {Object} params
 * @param {string} [params.genre]
 * @param {string} [params.tone]
 * @param {string} [params.userPrompt]
 * @param {(req: Record<string, any>) => Promise<string>} params.generateRaw
 * @param {number} [params.timeoutMs]
 * @param {string} [params.connectionProfile]
 */
export async function generateWorldSeed({
    genre = 'Dark Fantasy',
    tone = 'Gritty Political',
    userPrompt = '',
    generateRaw,
    timeoutMs,
    connectionProfile,
}) {
    return runJsonGenerator({
        systemPrompt:
            'You are a tabletop RPG world designer. Return ONLY valid JSON: { "title": string, "genre": string, "tone": string, "summary": string }.',
        userPrompt: `Genre: ${genre}\nTone: ${tone}\nConcept: ${userPrompt || 'Original compelling adventure setting.'}`,
        generateRaw,
        timeoutMs,
        connectionProfile,
        validate(raw) {
            if (!isPlainObject(raw)) return { ok: false, errors: ['World seed must be an object.'] };
            const clean = sanitizeJsonValue(raw);
            const title = cleanString(clean.title, '', 100);
            const summary = cleanString(clean.summary, '', 1200);
            if (!title || !summary) return { ok: false, errors: ['World seed requires title and summary.'] };
            return {
                ok: true,
                value: {
                    title,
                    genre: cleanString(clean.genre, genre, 60) || genre,
                    tone: cleanString(clean.tone, tone, 60) || tone,
                    summary,
                },
            };
        },
    });
}

/**
 * Step 2 Generator: Standalone AI Power System Framework (SPEC §3.2).
 * @param {Object} params
 * @param {Record<string, any>} params.worldSeed
 * @param {string} [params.userPrompt]
 * @param {(req: Record<string, any>) => Promise<string>} params.generateRaw
 * @param {number} [params.timeoutMs]
 * @param {string} [params.connectionProfile]
 */
export async function generatePowerSystem({
    worldSeed,
    userPrompt = '',
    generateRaw,
    timeoutMs,
    connectionProfile,
}) {
    return runJsonGenerator({
        systemPrompt: [
            'Design an original RPG Power System matching this JSON schema:',
            '{ "id": "ps_01", "name": string, "source": string, "acquisition": string, "tiers": [{ "rank": 1, "label": string, "powerRange": [min, max], "description": string }], "drawbacks": string, "legalityTags": string[] }',
            'Return ONLY valid JSON.',
        ].join('\n'),
        userPrompt: `World: ${JSON.stringify(worldSeed)}\nUser Guidance: ${userPrompt || 'Create 4 distinct tiers with clear drawbacks and 1-2 legality tags.'}`,
        generateRaw,
        timeoutMs,
        connectionProfile,
        validate: validatePowerSystem,
    });
}

/**
 * Step 3 Generator: Polities, Laws & Initial Conflict Clocks.
 * @param {Object} params
 * @param {Record<string, any>} params.worldSeed
 * @param {Record<string, any>} [params.powerSystem]
 * @param {string} [params.userPrompt]
 * @param {(req: Record<string, any>) => Promise<string>} params.generateRaw
 * @param {number} [params.timeoutMs]
 * @param {string} [params.connectionProfile]
 */
export async function generatePolitiesAndConflicts({
    worldSeed,
    powerSystem = {},
    userPrompt = '',
    generateRaw,
    timeoutMs,
    connectionProfile,
}) {
    return runJsonGenerator({
        systemPrompt: [
            'Generate 2-3 rival polities with laws and 1-2 active conflict clocks.',
            'Return ONLY valid JSON: { "polities": [{ "id": "pol_01", "name": string, "type": "kingdom|empire|republic|city_state|guild|cult|rebel", "politicalSystem": string, "stability": 0-100, "resources": 0-100, "laws": [{ "id": "law_01", "category": "magic|weapons|contraband|speech|caste|taxation", "tag": string, "title": string, "severity": "fine|confiscation|imprisonment|execution", "summary": string }] }], "conflicts": [{ "id": "conf_01", "title": string, "type": string, "aggressorId": string, "defenderId": string, "segments": 6, "filled": 1 }] }.',
        ].join('\n'),
        userPrompt: `World: ${JSON.stringify(worldSeed)}\nPowerSystem: ${JSON.stringify(powerSystem)}\nNotes: ${userPrompt || 'Tie at least one law to powerSystem legalityTags if present.'}`,
        generateRaw,
        timeoutMs,
        connectionProfile,
        validate(raw) {
            if (!isPlainObject(raw) || !Array.isArray(raw.polities) || raw.polities.length === 0) {
                return { ok: false, errors: ['Polities generator must return a non-empty polities array.'] };
            }
            const clean = sanitizeJsonValue(raw);
            const polities = clean.polities.filter(isPlainObject).slice(0, 6).map((p, idx) => ({
                id: cleanString(p.id, `pol_0${idx + 1}`, 60) || `pol_0${idx + 1}`,
                name: cleanString(p.name, `Polity ${idx + 1}`, 80) || `Polity ${idx + 1}`,
                type: cleanString(p.type, 'kingdom', 30) || 'kingdom',
                politicalSystem: cleanString(p.politicalSystem, 'Council', 120),
                stability: Math.floor(clampNumber(p.stability, 60, 0, 100)),
                resources: Math.floor(clampNumber(p.resources, 60, 0, 100)),
                capitalNodeId: null,
                laws: Array.isArray(p.laws)
                    ? p.laws.filter(isPlainObject).slice(0, 6).map((l, lIdx) => ({
                          id: cleanString(l.id, `law_${idx + 1}_${lIdx + 1}`, 60),
                          category: cleanString(l.category, 'contraband', 30),
                          tag: cleanString(l.tag, 'contraband', 60),
                          title: cleanString(l.title, 'Local Statute', 100),
                          severity: ['fine', 'confiscation', 'imprisonment', 'execution'].includes(l.severity)
                              ? l.severity
                              : 'fine',
                          summary: cleanString(l.summary, '', 200),
                      }))
                    : [],
            }));
            const conflicts = Array.isArray(clean.conflicts)
                ? clean.conflicts.filter(isPlainObject).slice(0, 4).map((c, idx) => ({
                      id: cleanString(c.id, `conf_0${idx + 1}`, 60) || `conf_0${idx + 1}`,
                      title: cleanString(c.title, 'Border Tension', 100) || 'Border Tension',
                      type: cleanString(c.type, 'border_war', 40),
                      aggressorId: cleanString(c.aggressorId, polities[0]?.id ?? '', 60),
                      defenderId: cleanString(c.defenderId, polities[1]?.id ?? polities[0]?.id ?? '', 60),
                      targetNodeId: null,
                      segments: Math.floor(clampNumber(c.segments, 6, 4, 12)),
                      filled: Math.floor(clampNumber(c.filled, 1, 0, 11)),
                      tickIntervalDays: Math.floor(clampNumber(c.tickIntervalDays, 7, 1, 60)),
                      onCompleteEffects: [],
                  }))
                : [];
            return { ok: true, value: { polities, conflicts } };
        },
    });
}

/**
 * Step 5 Generator: Cast Memory Books (with asymmetric knownFacts & secretsHeld) + Starting Hook.
 * @param {Object} params
 * @param {Record<string, any>} params.worldSeed
 * @param {Array<Record<string, any>>} [params.polities]
 * @param {string} [params.startingNodeId]
 * @param {string} [params.userPrompt]
 * @param {(req: Record<string, any>) => Promise<string>} params.generateRaw
 * @param {number} [params.timeoutMs]
 * @param {string} [params.connectionProfile]
 */
export async function generateCastAndHook({
    worldSeed,
    polities = [],
    startingNodeId = 'node_01',
    userPrompt = '',
    generateRaw,
    timeoutMs,
    connectionProfile,
}) {
    return runJsonGenerator({
        systemPrompt: [
            'Create 2-4 memorable starting NPCs with asymmetric knowledge and private secrets, plus an opening adventure hook.',
            'Return ONLY valid JSON: { "npcs": [{ "npcId": "npc_01", "name": string, "role": string, "factionId": string, "knownFacts": string[], "secretsHeld": string[] }], "startingHook": string }.',
        ].join('\n'),
        userPrompt: `World: ${JSON.stringify(worldSeed)}\nPolities: ${JSON.stringify(polities.map((p) => ({ id: p.id, name: p.name })))}\nNotes: ${userPrompt || 'Include at least one ally and one suspicious official.'}`,
        generateRaw,
        timeoutMs,
        connectionProfile,
        validate(raw) {
            if (!isPlainObject(raw) || !Array.isArray(raw.npcs) || raw.npcs.length === 0) {
                return { ok: false, errors: ['Cast generator requires a non-empty npcs array.'] };
            }
            const clean = sanitizeJsonValue(raw);
            /** @type {Record<string, any>} */
            const npcs = {};
            for (const entry of clean.npcs.filter(isPlainObject).slice(0, 6)) {
                const book = createNpcMemoryBook({ ...entry, currentNodeId: startingNodeId });
                npcs[book.npcId] = book;
            }
            return {
                ok: true,
                value: {
                    npcs,
                    startingHook: cleanString(clean.startingHook, 'Your journey begins at dusk.', 600),
                },
            };
        },
    });
}

/**
 * 3-Way Persona Generator (supports `auto` and `guided` modes; `manual` edits directly in UI).
 * @param {Object} params
 * @param {'auto' | 'guided'} params.mode
 * @param {Record<string, any>} params.worldSeed
 * @param {Record<string, any>} [params.powerSystem]
 * @param {Array<Record<string, any>>} [params.polities]
 * @param {'simple_level'|'stat_skill'|'power_scaling'} [params.progressionMode]
 * @param {string} [params.userPrompt]
 * @param {(req: Record<string, any>) => Promise<string>} params.generateRaw
 * @param {number} [params.timeoutMs]
 * @param {string} [params.connectionProfile]
 */
export async function generatePersona({
    mode = 'auto',
    worldSeed,
    powerSystem = {},
    polities = [],
    progressionMode = 'simple_level',
    userPrompt = '',
    generateRaw,
    timeoutMs,
    connectionProfile,
}) {
    const strategy = getProgressionStrategy(progressionMode);
    return runJsonGenerator({
        systemPrompt: [
            `Generate a grounded player persona for progressionMode="${progressionMode}".`,
            'Return ONLY valid JSON:',
            '{ "name": string, "archetype": string, "originPolityId": string, "personaSummary": string, "traits": string[], "progressionConfig": object, "startingItems": [{ "name": string, "category": "weapon|armor|consumable|key|misc", "mechanics": string, "legalityTags": string[] }] }.',
        ].join('\n'),
        userPrompt: [
            `Mode: ${mode}`,
            `World: ${JSON.stringify(worldSeed)}`,
            `PowerSystem: ${JSON.stringify(powerSystem)}`,
            `Polities: ${JSON.stringify(polities.map((p) => ({ id: p.id, name: p.name })))}`,
            mode === 'guided' && userPrompt ? `Player Prompt Guidance: ${userPrompt}` : 'Create an iconic, nuanced protagonist fitting this world.',
        ].join('\n'),
        generateRaw,
        timeoutMs,
        connectionProfile,
        validate(raw) {
            if (!isPlainObject(raw)) return { ok: false, errors: ['Persona must be a JSON object.'] };
            const clean = sanitizeJsonValue(raw);
            const name = cleanString(clean.name, '', 80);
            if (!name) return { ok: false, errors: ['Persona requires a non-empty name.'] };
            const archetype = cleanString(clean.archetype, 'Wanderer', 80) || 'Wanderer';
            const traits = Array.isArray(clean.traits)
                ? clean.traits.map((t) => cleanString(t, '', 60)).filter(Boolean).slice(0, 5)
                : [];
            const rawProg = isPlainObject(clean.progressionConfig) ? clean.progressionConfig : {};
            const progression = strategy.createInitialState({ archetype, traits, ...rawProg });
            const items = Array.isArray(clean.startingItems)
                ? clean.startingItems
                      .map((it) => validateInventoryItem(it))
                      .filter((v) => v.ok)
                      .map((v) => v.value)
                      .slice(0, 6)
                : [];
            const validPolityIds = new Set(polities.map((p) => p.id));
            const rawPol = cleanString(clean.originPolityId, '', 80);
            const originPolityId = validPolityIds.has(rawPol) ? rawPol : (polities[0]?.id ?? null);

            return {
                ok: true,
                value: {
                    name,
                    archetype,
                    originPolityId,
                    personaSummary: cleanString(clean.personaSummary, '', 1000),
                    progression,
                    startingItems: items,
                },
            };
        },
    });
}

/**
 * Offline fallback preset Power System for manual wizard editing without an LLM call.
 * @returns {Record<string, any>}
 */
export function createPresetPowerSystem() {
    return {
        id: 'ps_aether_resonance',
        name: 'Aether Resonance',
        source: 'Ambient ley-line channeling',
        acquisition: 'Awakened via trauma or Academy initiation',
        tiers: [
            { rank: 1, label: 'Spark', powerRange: [10, 50], description: 'Minor telekinesis and sensory flares' },
            { rank: 2, label: 'Conduit', powerRange: [51, 200], description: 'Combat-grade constructs and wards' },
            { rank: 3, label: 'Adept', powerRange: [201, 600], description: 'Battlefield resonance and domain shaping' },
            { rank: 4, label: 'Ascendant', powerRange: [601, 2000], description: 'City-scale devastation and reality bending' },
        ],
        drawbacks: 'Overchanneling causes crystalline burn along the veins',
        legalityTags: ['unlicensed_aether', 'blood_channeling'],
    };
}
