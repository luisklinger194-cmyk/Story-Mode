/**
 * @fileoverview Pure deterministic Geopolitics, Diplomacy Matrix & Law Enforcement Engine (SPEC §3.3).
 * Manages sorted-pair diplomacy keys, polity stats, statute imposition/repeal, and player heat/contraband status.
 */

import { compareCodePoint } from '../state/constants.js';
import { evaluateContraband } from './inventory.js';
import { getNode } from './map-graph.js';

const VALID_RELATIONS = new Set(['allied', 'trade', 'neutral', 'cold_war', 'open_war', 'vassal']);
const VALID_SEVERITIES = new Set(['fine', 'confiscation', 'imprisonment', 'execution']);

/**
 * Builds the canonical sorted pair key `"polA::polB"` for the Diplomacy Matrix (SPEC §3.3).
 * Uses code-point ordering so keys are identical across all browser locales (B15).
 * @param {string} polA
 * @param {string} polB
 * @returns {string}
 */
export function diplomacyKey(polA, polB) {
    const a = String(polA ?? '').trim();
    const b = String(polB ?? '').trim();
    return compareCodePoint(a, b) <= 0 ? `${a}::${b}` : `${b}::${a}`;
}

/**
 * Derives a default relation stance from a diplomatic score (-100..100).
 * @param {number} score
 * @returns {'allied'|'trade'|'neutral'|'cold_war'|'open_war'}
 */
export function relationFromScore(score) {
    if (score >= 65) return 'allied';
    if (score >= 25) return 'trade';
    if (score > -25) return 'neutral';
    if (score > -65) return 'cold_war';
    return 'open_war';
}

/**
 * Reads the diplomatic stance between two polities (defaults cleanly to neutral / 0).
 * @param {Record<string, any>} diplomacy
 * @param {string} polA
 * @param {string} polB
 * @returns {{ key: string, relation: string, score: number }}
 */
export function getDiplomaticRelation(diplomacy, polA, polB) {
    const key = diplomacyKey(polA, polB);
    const entry = diplomacy?.[key];
    if (entry && typeof entry === 'object') {
        const score = Math.max(-100, Math.min(100, Math.round(Number(entry.score ?? 0))));
        const relation = VALID_RELATIONS.has(entry.relation) ? entry.relation : relationFromScore(score);
        return { key, relation, score };
    }
    return { key, relation: 'neutral', score: 0 };
}

/**
 * Immutably updates the diplomacy matrix between two polities.
 * @param {Record<string, any>} diplomacy
 * @param {string} polA
 * @param {string} polB
 * @param {{ score?: number, scoreDelta?: number, relation?: string }} patch
 * @returns {Record<string, any>}
 */
export function updateDiplomaticRelation(diplomacy, polA, polB, patch = {}) {
    const next = structuredClone(diplomacy ?? {});
    const current = getDiplomaticRelation(next, polA, polB);
    const nextScore =
        typeof patch.score === 'number' && Number.isFinite(patch.score)
            ? Math.max(-100, Math.min(100, Math.round(patch.score)))
            : Math.max(-100, Math.min(100, Math.round(current.score + Number(patch.scoreDelta ?? 0))));
    const nextRelation =
        patch.relation && VALID_RELATIONS.has(patch.relation)
            ? patch.relation
            : relationFromScore(nextScore);
    next[current.key] = { relation: nextRelation, score: nextScore };
    return next;
}

/**
 * Immutably imposes (or upgrades) a LawRule on a target polity without duplicating identical tags.
 * @param {Array<Record<string, any>>} polities
 * @param {string} polityId
 * @param {Record<string, any>} rawLaw
 * @returns {{ updatedPolities: Array<Record<string, any>>, imposedLaw: Record<string, any> | null }}
 */
export function imposeLaw(polities, polityId, rawLaw) {
    const next = structuredClone(Array.isArray(polities) ? polities : []);
    const polity = next.find((p) => p && p.id === polityId);
    if (!polity || !rawLaw || typeof rawLaw !== 'object') {
        return { updatedPolities: next, imposedLaw: null };
    }
    const tag = String(rawLaw.tag ?? '').trim().toLowerCase();
    if (!tag) return { updatedPolities: next, imposedLaw: null };

    if (!Array.isArray(polity.laws)) polity.laws = [];
    const normalized = {
        id: String(rawLaw.id || `law_${tag.replace(/[^a-z0-9]+/g, '_')}`),
        category: String(rawLaw.category || 'contraband').trim(),
        tag,
        title: String(rawLaw.title || tag.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())).trim(),
        severity: VALID_SEVERITIES.has(rawLaw.severity) ? rawLaw.severity : 'fine',
        summary: String(rawLaw.summary || `Enforces strict prohibition on ${tag.replace(/_/g, ' ')}.`).trim(),
    };

    const existingIdx = polity.laws.findIndex((l) => String(l.tag).toLowerCase() === tag);
    if (existingIdx !== -1) {
        polity.laws[existingIdx] = normalized;
    } else {
        polity.laws.push(normalized);
    }
    return { updatedPolities: next, imposedLaw: normalized };
}

/**
 * Immutably repeals a law by id or tag from a target polity.
 * @param {Array<Record<string, any>>} polities
 * @param {string} polityId
 * @param {string} lawIdOrTag
 */
export function repealLaw(polities, polityId, lawIdOrTag) {
    const next = structuredClone(Array.isArray(polities) ? polities : []);
    const polity = next.find((p) => p && p.id === polityId);
    if (!polity || !Array.isArray(polity.laws)) return next;
    const needle = String(lawIdOrTag ?? '').trim().toLowerCase();
    polity.laws = polity.laws.filter(
        (l) => String(l.id).toLowerCase() !== needle && String(l.tag).toLowerCase() !== needle,
    );
    return next;
}

/**
 * Immutably adjusts a polity's stability and resources (clamped 0-100).
 * @param {Array<Record<string, any>>} polities
 * @param {string} polityId
 * @param {{ stabilityDelta?: number, resourcesDelta?: number }} deltas
 */
export function adjustPolityStats(polities, polityId, deltas = {}) {
    const next = structuredClone(Array.isArray(polities) ? polities : []);
    const polity = next.find((p) => p && p.id === polityId);
    if (!polity) return next;
    if (typeof deltas.stabilityDelta === 'number') {
        polity.stability = Math.max(0, Math.min(100, Math.round((polity.stability ?? 50) + deltas.stabilityDelta)));
    }
    if (typeof deltas.resourcesDelta === 'number') {
        polity.resources = Math.max(0, Math.min(100, Math.round((polity.resources ?? 50) + deltas.resourcesDelta)));
    }
    return next;
}

/**
 * Unified jurisdiction law, bounty, contraband, and HUD heat assessment for the player's current node.
 * @param {Record<string, any>} campaign
 */
export function evaluateJurisdictionStatus(campaign) {
    const map = campaign?.world?.map ?? { nodes: [], currentNodeId: '' };
    const node = getNode(map, map.currentNodeId);
    const polities = Array.isArray(campaign?.world?.polities) ? campaign.world.polities : [];
    const ownerId = node?.ownerPolityId ?? campaign?.player?.originPolityId ?? null;
    const polity = ownerId ? (polities.find((p) => p.id === ownerId) ?? null) : null;
    const activeLaws = Array.isArray(polity?.laws) ? polity.laws : [];
    const contraband = evaluateContraband(campaign?.player?.inventory, activeLaws);
    const activeBounty = polity ? Number(campaign?.player?.bounties?.[polity.id] ?? 0) : 0;

    /** @type {'clear'|'caution'|'wanted'|'hunted'} */
    let heatLevel = 'clear';
    /** @type {'ok'|'warn'|'danger'} */
    let hudTone = 'ok';
    let label = 'Clear';

    if (activeBounty >= 200 || contraband.highestSeverity === 'execution') {
        heatLevel = 'hunted';
        hudTone = 'danger';
        label = activeBounty > 0 ? `Hunted (${activeBounty}g)` : 'Execution Contraband';
    } else if (activeBounty > 0 || contraband.highestSeverity === 'imprisonment') {
        heatLevel = 'wanted';
        hudTone = 'danger';
        label = activeBounty > 0 ? `Bounty ${activeBounty}g` : 'Severe Contraband';
    } else if (contraband.violations.length > 0) {
        heatLevel = 'caution';
        hudTone = 'warn';
        label = `${contraband.violations.length} Contraband`;
    }

    return {
        node,
        polity,
        activeLaws,
        contraband,
        activeBounty,
        heatLevel,
        hudTone,
        label,
    };
}

/**
 * Lists all unique polity pairs with their diplomatic relations for the mobile Diplomacy Matrix.
 * @param {Record<string, any>} world
 * @returns {Array<{ polA: Record<string, any>, polB: Record<string, any>, key: string, relation: string, score: number }>}
 */
export function buildDiplomacyMatrixRows(world) {
    const polities = Array.isArray(world?.polities) ? world.polities : [];
    const diplomacy = world?.diplomacy ?? {};
    const rows = [];
    for (let i = 0; i < polities.length; i += 1) {
        for (let j = i + 1; j < polities.length; j += 1) {
            const rel = getDiplomaticRelation(diplomacy, polities[i].id, polities[j].id);
            rows.push({ polA: polities[i], polB: polities[j], ...rel });
        }
    }
    return rows;
}
