/**
 * @fileoverview Editing the world map after the World Builder: add, change and remove locations
 * and routes. Every result goes back through `validateWorldMap`, so a hand edit can never store
 * what an import would reject. Changes reach the narrator's Tier 1 at the next Epoch Flush.
 */

import { isSafeIdentifier, toSafeSlug } from '../state/constants.js';
import { validateWorldMap } from '../state/world-validators.js';

const NODE_FIELDS = ['name', 'region', 'x', 'y', 'summary', 'discovery', 'status', 'ownerPolityId', 'parentNodeId'];
const EDGE_FIELDS = ['travelHours', 'terrain', 'danger', 'closed', 'borderCrossing', 'notes'];

/**
 * @param {Set<string>} taken
 * @param {string} base
 */
function freeId(taken, base) {
    let id = base;
    let n = 2;
    while (taken.has(id)) id = `${base}_${n++}`.slice(0, 80);
    return id;
}

/**
 * @param {Record<string, any>} map
 * @param {Record<string, any>} fields
 * @returns {{ ok: true, map: Record<string, any>, nodeId: string } | { ok: false, error: string }}
 */
export function addMapNode(map, fields) {
    const name = String(fields?.name ?? '').trim();
    if (!name) return { ok: false, error: 'Give the location a name.' };
    const next = structuredClone(map);
    const nodeId = freeId(new Set(next.nodes.map((n) => n.id)), toSafeSlug(name, 'node_') || 'node_new');
    const node = { id: nodeId, discovery: 'discovered', status: 'normal', localPoiIds: [], presentNpcIds: [] };
    for (const key of NODE_FIELDS) if (fields[key] !== undefined) node[key] = fields[key];
    next.nodes.push(node);
    const clean = validateWorldMap(next);
    if (clean.nodes.length !== next.nodes.length) return { ok: false, error: 'The map is full.' };
    return { ok: true, map: clean, nodeId };
}

/**
 * @param {Record<string, any>} map
 * @param {string} nodeId
 * @param {Record<string, any>} patch
 */
export function updateMapNode(map, nodeId, patch) {
    const next = structuredClone(map);
    const node = next.nodes.find((n) => n.id === nodeId);
    if (!node) return { ok: false, error: 'Location not found.' };
    for (const key of NODE_FIELDS) if (patch[key] !== undefined) node[key] = patch[key];
    if (node.parentNodeId === nodeId) node.parentNodeId = null;
    return { ok: true, map: validateWorldMap(next) };
}

/**
 * Removes a location and the routes touching it. Refuses the player's location, polity capitals
 * and conflict targets, since those references live in the epoch-locked world state.
 * @param {Record<string, any>} campaign
 * @param {string} nodeId
 * @returns {{ ok: true, campaign: Record<string, any> } | { ok: false, error: string }}
 */
export function removeMapNode(campaign, nodeId) {
    const map = campaign.world.map;
    if (!map.nodes.some((n) => n.id === nodeId)) return { ok: false, error: 'Location not found.' };
    if (map.currentNodeId === nodeId) return { ok: false, error: 'You are standing here. Travel elsewhere first.' };
    const capitalOf = (campaign.world.polities ?? []).find((p) => p.capitalNodeId === nodeId);
    if (capitalOf) return { ok: false, error: `This is the capital of ${capitalOf.name}.` };
    const conflict = (campaign.world.conflicts ?? []).find((c) => !c.completed && c.targetNodeId === nodeId);
    if (conflict) return { ok: false, error: `"${conflict.title}" targets this location.` };
    const next = structuredClone(campaign);
    const m = next.world.map;
    m.nodes = m.nodes.filter((n) => n.id !== nodeId);
    for (const n of m.nodes) if (n.parentNodeId === nodeId) n.parentNodeId = null;
    m.edges = m.edges.filter((e) => e.from !== nodeId && e.to !== nodeId);
    next.world.map = validateWorldMap(m);
    if (Array.isArray(next.world.shops)) next.world.shops = next.world.shops.filter((s) => s.nodeId !== nodeId);
    for (const npc of Object.values(next.npcs ?? {})) if (npc.currentNodeId === nodeId) npc.currentNodeId = null;
    return { ok: true, campaign: next };
}

/**
 * @param {Record<string, any>} map
 * @param {Record<string, any>} fields  Needs `from` and `to`.
 */
export function addMapEdge(map, fields) {
    const from = String(fields?.from ?? '');
    const to = String(fields?.to ?? '');
    const ids = new Set(map.nodes.map((n) => n.id));
    if (!ids.has(from) || !ids.has(to)) return { ok: false, error: 'Pick two existing locations.' };
    if (from === to) return { ok: false, error: 'A route needs two different locations.' };
    if (map.edges.some((e) => (e.from === from && e.to === to) || (e.from === to && e.to === from))) {
        return { ok: false, error: 'These locations are already connected.' };
    }
    const next = structuredClone(map);
    const edgeId = freeId(new Set(next.edges.map((e) => e.id)), `edge_${from}_${to}`.slice(0, 72));
    const edge = { id: isSafeIdentifier(edgeId) ? edgeId : freeId(new Set(next.edges.map((e) => e.id)), 'edge_new'), from, to };
    for (const key of EDGE_FIELDS) if (fields[key] !== undefined) edge[key] = fields[key];
    next.edges.push(edge);
    const clean = validateWorldMap(next);
    if (clean.edges.length !== next.edges.length) return { ok: false, error: 'The map has too many routes.' };
    return { ok: true, map: clean, edgeId: edge.id };
}

/**
 * @param {Record<string, any>} map
 * @param {string} edgeId
 * @param {Record<string, any>} patch
 */
export function updateMapEdge(map, edgeId, patch) {
    const next = structuredClone(map);
    const edge = next.edges.find((e) => e.id === edgeId);
    if (!edge) return { ok: false, error: 'Route not found.' };
    for (const key of EDGE_FIELDS) if (patch[key] !== undefined) edge[key] = patch[key];
    return { ok: true, map: validateWorldMap(next) };
}

/**
 * @param {Record<string, any>} map
 * @param {string} edgeId
 */
export function removeMapEdge(map, edgeId) {
    if (!map.edges.some((e) => e.id === edgeId)) return { ok: false, error: 'Route not found.' };
    const next = structuredClone(map);
    next.edges = next.edges.filter((e) => e.id !== edgeId);
    return { ok: true, map: validateWorldMap(next) };
}
