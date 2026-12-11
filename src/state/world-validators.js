/**
 * @fileoverview Strict schema validators for World sub-trees (polities, diplomacy, map nodes/edges,
 * conflicts + onCompleteEffects), chronicle, and volatile deltas (S3, S4, R2).
 */

import { compareCodePoint, isSafeIdentifier, sanitizeMediaUrl, toSafeSlug } from './constants.js';

const LAW_SEVERITIES = new Set(['fine', 'confiscation', 'imprisonment', 'execution']);
const VALID_RELATIONS = new Set(['allied', 'trade', 'neutral', 'cold_war', 'open_war', 'vassal']);
const NODE_DISCOVERIES = new Set(['unexplored', 'undiscovered', 'rumored', 'discovered', 'visited', 'cleared']);
const NODE_STATUSES = new Set(['normal', 'besieged', 'occupied', 'ruined', 'blockaded', 'quarantined', 'prosperous']);
const VOLATILE_KINDS = new Set(['npc_stub', 'npc_delta', 'bounty', 'clock_tick', 'turn_delta', 'travel']);

/** @param {unknown} val */
function isPlain(val) {
    return val !== null && typeof val === 'object' && !Array.isArray(val);
}

/** @param {unknown} val @param {number} fb @param {number} min @param {number} max */
function clampNum(val, fb, min, max) {
    return typeof val === 'number' && Number.isFinite(val) ? Math.min(max, Math.max(min, val)) : fb;
}

/** @param {unknown} val @param {string} fb @param {number} [maxLen] */
function cleanStr(val, fb, maxLen = 500) {
    if (typeof val !== 'string') return fb;
    const s = val.trim();
    return s.length > maxLen ? s.slice(0, maxLen) : s;
}

/** @param {unknown} val @param {number} [maxItems] */
function cleanIdArray(val, maxItems = 40) {
    if (!Array.isArray(val)) return [];
    const seen = new Set();
    const out = [];
    for (const item of val) {
        if (!isSafeIdentifier(item)) continue;
        const id = item.trim();
        if (seen.has(id)) continue;
        seen.add(id);
        out.push(id);
        if (out.length >= maxItems) break;
    }
    return out;
}

/** @param {unknown} rawLaw @param {number} [idx] */
export function validateLawRule(rawLaw, idx = 1) {
    if (!isPlain(rawLaw)) return null;
    const tag = cleanStr(rawLaw.tag, '', 80).toLowerCase();
    const rawId = cleanStr(rawLaw.id, '', 80);
    return {
        id: isSafeIdentifier(rawId) ? rawId : toSafeSlug(tag || `law_${idx}`, 'law_') || `law_${idx}`,
        category: cleanStr(rawLaw.category, 'contraband', 40) || 'contraband',
        tag,
        title: cleanStr(rawLaw.title, 'Local Statute', 120) || 'Local Statute',
        severity: LAW_SEVERITIES.has(rawLaw.severity) ? rawLaw.severity : 'fine',
        summary: cleanStr(rawLaw.summary, '', 240),
    };
}

/** @param {unknown} rawPolities */
export function validatePolities(rawPolities) {
    if (!Array.isArray(rawPolities)) return [];
    return rawPolities
        .filter(isPlain)
        .slice(0, 60)
        .map((p, idx) => {
            const rawId = cleanStr(p.id, '', 80);
            const rawCap = cleanStr(p.capitalNodeId, '', 80);
            return {
                id: isSafeIdentifier(rawId) ? rawId : `pol_${String(idx + 1).padStart(2, '0')}`,
                name: cleanStr(p.name, 'Unnamed Polity', 100) || 'Unnamed Polity',
                type: cleanStr(p.type, 'kingdom', 40) || 'kingdom',
                politicalSystem: cleanStr(p.politicalSystem, '', 160),
                stability: Math.floor(clampNum(p.stability, 50, 0, 100)),
                resources: Math.floor(clampNum(p.resources, 50, 0, 100)),
                capitalNodeId: isSafeIdentifier(rawCap) ? rawCap : null,
                laws: Array.isArray(p.laws)
                    ? p.laws.map((l, i) => validateLawRule(l, i + 1)).filter(Boolean).slice(0, 40)
                    : [],
            };
        });
}

/** @param {unknown} rawDiplomacy */
export function validateDiplomacy(rawDiplomacy) {
    /** @type {Record<string, { relation: string, score: number }>} */
    const out = {};
    if (!isPlain(rawDiplomacy)) return out;
    for (const [rawKey, entry] of Object.entries(rawDiplomacy)) {
        if (!isPlain(entry)) continue;
        const parts = rawKey.split('::');
        if (parts.length !== 2 || !isSafeIdentifier(parts[0]) || !isSafeIdentifier(parts[1])) continue;
        const a = parts[0].trim();
        const b = parts[1].trim();
        const canonical = compareCodePoint(a, b) <= 0 ? `${a}::${b}` : `${b}::${a}`;
        out[canonical] = {
            relation: VALID_RELATIONS.has(entry.relation) ? entry.relation : 'neutral',
            score: Math.round(clampNum(entry.score, 0, -100, 100)),
        };
    }
    return out;
}

/** @param {unknown} e */
function validateConflictEffect(e) {
    if (!isPlain(e) || typeof e.type !== 'string') return null;
    if (e.type === 'flip_node_owner') {
        const nodeId = cleanStr(e.nodeId, '', 80);
        if (!isSafeIdentifier(nodeId)) return null;
        const newPol = cleanStr(e.newPolityId, '', 80);
        const out = { type: e.type, nodeId, newPolityId: isSafeIdentifier(newPol) ? newPol : null };
        if (NODE_STATUSES.has(e.newStatus)) out.newStatus = e.newStatus;
        return out;
    }
    if (e.type === 'impose_law') {
        const polityId = cleanStr(e.polityId, '', 80);
        const law = validateLawRule(e.law);
        return isSafeIdentifier(polityId) && law?.tag ? { type: e.type, polityId, law } : null;
    }
    if (e.type === 'close_edge' || e.type === 'open_edge') {
        const edgeId = cleanStr(e.edgeId, '', 80);
        return isSafeIdentifier(edgeId) ? { type: e.type, edgeId } : null;
    }
    if (e.type === 'set_node_status') {
        const nodeId = cleanStr(e.nodeId, '', 80);
        return isSafeIdentifier(nodeId) && NODE_STATUSES.has(e.status)
            ? { type: e.type, nodeId, status: e.status }
            : null;
    }
    if (e.type === 'shift_diplomacy') {
        const polA = cleanStr(e.polA, '', 80);
        const polB = cleanStr(e.polB, '', 80);
        if (!isSafeIdentifier(polA) || !isSafeIdentifier(polB)) return null;
        const out = { type: e.type, polA, polB, scoreDelta: Math.round(clampNum(e.scoreDelta, -25, -200, 200)) };
        if (VALID_RELATIONS.has(e.relation)) out.relation = e.relation;
        return out;
    }
    if (e.type === 'chronicle_entry') {
        const text = cleanStr(e.text, '', 480);
        return text ? { type: e.type, text } : null;
    }
    return null;
}

/** @param {unknown} rawConflicts */
export function validateConflicts(rawConflicts) {
    if (!Array.isArray(rawConflicts)) return [];
    return rawConflicts
        .filter(isPlain)
        .slice(0, 60)
        .map((c, idx) => {
            const rawId = cleanStr(c.id, '', 80);
            const segments = Math.floor(clampNum(c.segments, 6, 2, 24));
            const filled = Math.floor(clampNum(c.filled, 0, 0, segments));
            const target = cleanStr(c.targetNodeId, '', 80);
            const aggr = cleanStr(c.aggressorPolityId, '', 80);
            const def = cleanStr(c.defenderPolityId, '', 80);
            return {
                id: isSafeIdentifier(rawId) ? rawId : `conf_${String(idx + 1).padStart(2, '0')}`,
                title: cleanStr(c.title, 'Regional Tension', 120) || 'Regional Tension',
                type: cleanStr(c.type, 'border_skirmish', 40) || 'border_skirmish',
                aggressorPolityId: isSafeIdentifier(aggr) ? aggr : null,
                defenderPolityId: isSafeIdentifier(def) ? def : null,
                targetNodeId: isSafeIdentifier(target) ? target : null,
                segments,
                filled,
                autoTickIntervalDays: Math.floor(clampNum(c.autoTickIntervalDays, 0, 0, 365)),
                completed: Boolean(c.completed) || filled >= segments,
                summary: cleanStr(c.summary, '', 320),
                onCompleteEffects: Array.isArray(c.onCompleteEffects)
                    ? c.onCompleteEffects.map(validateConflictEffect).filter(Boolean).slice(0, 12)
                    : [],
            };
        });
}

/** @param {unknown} rawMap */
export function validateWorldMap(rawMap) {
    const map = isPlain(rawMap) ? rawMap : {};
    const nodes = Array.isArray(map.nodes)
        ? map.nodes
              .filter(isPlain)
              .slice(0, 120)
              .map((n, idx) => {
                  const rawId = cleanStr(n.id, '', 80);
                  const ownerId = cleanStr(n.ownerPolityId, '', 80);
                  const parentId = cleanStr(n.parentNodeId, '', 80);
                  return {
                      id: isSafeIdentifier(rawId) ? rawId : `node_${String(idx + 1).padStart(2, '0')}`,
                      name: cleanStr(n.name, `Location ${idx + 1}`, 100) || `Location ${idx + 1}`,
                      region: cleanStr(n.region, 'Frontier', 80) || 'Frontier',
                      x: clampNum(n.x, 50, 0, 100),
                      y: clampNum(n.y, 50, 0, 100),
                      parentNodeId: isSafeIdentifier(parentId) ? parentId : null,
                      ownerPolityId: isSafeIdentifier(ownerId) ? ownerId : null,
                      discovery: NODE_DISCOVERIES.has(n.discovery) ? n.discovery : 'undiscovered',
                      status: NODE_STATUSES.has(n.status) ? n.status : 'normal',
                      summary: cleanStr(n.summary, '', 320),
                      localPoiIds: cleanIdArray(n.localPoiIds, 24),
                      presentNpcIds: cleanIdArray(n.presentNpcIds, 40),
                  };
              })
        : [];
    const edges = Array.isArray(map.edges)
        ? map.edges
              .filter(isPlain)
              .slice(0, 240)
              .map((e, idx) => {
                  const rawId = cleanStr(e.id, '', 80);
                  const from = cleanStr(e.from, '', 80);
                  const to = cleanStr(e.to, '', 80);
                  if (!isSafeIdentifier(from) || !isSafeIdentifier(to)) return null;
                  return {
                      id: isSafeIdentifier(rawId) ? rawId : `edge_${String(idx + 1).padStart(2, '0')}`,
                      from,
                      to,
                      travelHours: clampNum(e.travelHours, 4, 0.5, 2400),
                      terrain: cleanStr(e.terrain, 'road', 40) || 'road',
                      danger: Math.floor(clampNum(e.danger, 1, 0, 5)),
                      closed: Boolean(e.closed),
                      borderCrossing: Boolean(e.borderCrossing),
                      notes: cleanStr(e.notes, '', 200),
                  };
              })
              .filter(Boolean)
        : [];
    const rawCur = cleanStr(map.currentNodeId, '', 80);
    return {
        nodes,
        edges,
        currentNodeId: isSafeIdentifier(rawCur) ? rawCur : (nodes[0]?.id ?? 'node_01'),
        backdropUrl: sanitizeMediaUrl(map.backdropUrl),
    };
}

/** @param {unknown} rawChronicle */
export function validateGlobalChronicle(rawChronicle) {
    if (!Array.isArray(rawChronicle)) return [];
    const out = [];
    for (const entry of rawChronicle.slice(-200)) {
        if (typeof entry === 'string') {
            const s = cleanStr(entry, '', 500);
            if (s) out.push(s);
        } else if (isPlain(entry)) {
            const summary = cleanStr(entry.summary, '', 500);
            if (!summary) continue;
            out.push({
                epoch: Math.floor(clampNum(entry.epoch, 1, 1, 99999)),
                day: Math.floor(clampNum(entry.day, 1, 1, 999999)),
                reason: cleanStr(entry.reason, 'epoch_flush', 100),
                summary,
            });
        }
    }
    return out;
}

/** @param {unknown} rawDeltas */
export function validateVolatileDeltas(rawDeltas) {
    if (!Array.isArray(rawDeltas)) return [];
    const out = [];
    for (const entry of rawDeltas.slice(-100)) {
        if (!isPlain(entry) || !VOLATILE_KINDS.has(entry.kind)) continue;
        if (entry.kind === 'npc_stub' || entry.kind === 'npc_delta') {
            const npcId = cleanStr(entry.npcId, '', 80);
            if (!isSafeIdentifier(npcId)) continue;
            out.push({
                kind: entry.kind,
                npcId,
                name: cleanStr(entry.name, npcId, 80),
                role: cleanStr(entry.role, '', 80),
                addedFact: cleanStr(entry.addedFact, '', 240),
                summary: cleanStr(entry.summary, '', 240),
            });
        } else if (entry.kind === 'bounty') {
            const polityId = cleanStr(entry.polityId, '', 80);
            if (!isSafeIdentifier(polityId)) continue;
            out.push({ kind: 'bounty', polityId, delta: Math.round(clampNum(entry.delta, 0, -10000, 10000)) });
        } else if (entry.kind === 'clock_tick') {
            const conflictId = cleanStr(entry.conflictId, '', 80);
            if (!isSafeIdentifier(conflictId)) continue;
            out.push({
                kind: 'clock_tick',
                conflictId,
                delta: Math.round(clampNum(entry.delta, 1, -6, 6)),
                reason: cleanStr(entry.reason, '', 160),
            });
        } else if (entry.kind === 'travel') {
            const summary = cleanStr(entry.summary, '', 240);
            const fromNodeId = cleanStr(entry.fromNodeId, '', 80);
            const toNodeId = cleanStr(entry.toNodeId, '', 80);
            out.push({
                kind: 'travel',
                fromNodeId: isSafeIdentifier(fromNodeId) ? fromNodeId : null,
                toNodeId: isSafeIdentifier(toNodeId) ? toNodeId : null,
                summary,
            });
        } else if (entry.kind === 'turn_delta') {
            const summary = cleanStr(entry.summary, '', 240);
            if (summary) out.push({ kind: 'turn_delta', summary });
        }
    }
    return out;
}
