/**
 * @fileoverview Pure deterministic Map Graph engine (SPEC §3.4).
 * Supports node/edge queries, Fog of War transitions, Dijkstra shortest-path routing,
 * travel preview with destination law/contraband inspection, and travel resolution.
 */

import { tickConditions } from './conditions.js';
import { evaluateContraband } from './inventory.js';
import { moveCompanionsTo } from './party.js';

const VALID_DISCOVERY = new Set(['unexplored', 'rumored', 'discovered', 'cleared']);
const VALID_STATUS = new Set(['normal', 'besieged', 'ruined', 'blockaded']);

/**
 * @typedef {Object} MapNode
 * @property {string} id
 * @property {string} name
 * @property {string} region
 * @property {number} x
 * @property {number} y
 * @property {string | null} parentNodeId
 * @property {string | null} ownerPolityId
 * @property {'unexplored'|'rumored'|'discovered'|'cleared'} discovery
 * @property {'normal'|'besieged'|'ruined'|'blockaded'} status
 * @property {string[]} localPoiIds
 * @property {string[]} presentNpcIds
 */

/**
 * @typedef {Object} MapEdge
 * @property {string} id
 * @property {string} from
 * @property {string} to
 * @property {number} travelHours
 * @property {string} terrain
 * @property {number} danger
 * @property {boolean} closed
 * @property {boolean} borderCrossing
 */

/**
 * Retrieves a MapNode by id.
 * @param {Record<string, any>} map
 * @param {string} nodeId
 * @returns {MapNode | null}
 */
export function getNode(map, nodeId) {
    const nodes = Array.isArray(map?.nodes) ? map.nodes : [];
    return nodes.find((n) => n && n.id === nodeId) ?? null;
}

/**
 * Returns all edges incident to a node along with the neighbor node id.
 * @param {Record<string, any>} map
 * @param {string} nodeId
 * @returns {Array<{ edge: MapEdge, neighborId: string, neighbor: MapNode | null }>}
 */
export function getNeighbors(map, nodeId) {
    const edges = Array.isArray(map?.edges) ? map.edges : [];
    const out = [];
    for (const edge of edges) {
        if (!edge) continue;
        if (edge.from === nodeId) {
            out.push({ edge, neighborId: edge.to, neighbor: getNode(map, edge.to) });
        } else if (edge.to === nodeId) {
            out.push({ edge, neighborId: edge.from, neighbor: getNode(map, edge.from) });
        }
    }
    return out;
}

/**
 * Finds the lowest-travelHours open route between two nodes using Dijkstra's algorithm.
 * Ignores edges marked `closed: true`.
 * @param {Record<string, any>} map
 * @param {string} fromNodeId
 * @param {string} toNodeId
 * @returns {{
 *   reachable: boolean,
 *   pathNodeIds: string[],
 *   edges: MapEdge[],
 *   totalHours: number,
 *   maxDanger: number,
 *   borderCrossings: number,
 *   blockedReason: string | null
 * }}
 */
export function findShortestPath(map, fromNodeId, toNodeId) {
    if (!getNode(map, fromNodeId) || !getNode(map, toNodeId)) {
        return {
            reachable: false,
            pathNodeIds: [],
            edges: [],
            totalHours: 0,
            maxDanger: 0,
            borderCrossings: 0,
            blockedReason: 'Unknown map location.',
        };
    }
    if (fromNodeId === toNodeId) {
        return {
            reachable: true,
            pathNodeIds: [fromNodeId],
            edges: [],
            totalHours: 0,
            maxDanger: 0,
            borderCrossings: 0,
            blockedReason: null,
        };
    }

    /** @type {Map<string, number>} */
    const dist = new Map([[fromNodeId, 0]]);
    /** @type {Map<string, { prev: string, edge: MapEdge }>} */
    const prevMap = new Map();
    /** @type {Set<string>} */
    const visited = new Set();

    while (true) {
        let current = null;
        let bestDist = Infinity;
        for (const [id, d] of dist.entries()) {
            if (!visited.has(id) && d < bestDist) {
                bestDist = d;
                current = id;
            }
        }
        if (current === null || current === toNodeId) break;
        visited.add(current);

        for (const { edge, neighborId } of getNeighbors(map, current)) {
            if (edge.closed || visited.has(neighborId)) continue;
            const weight = Math.max(1, Number(edge.travelHours ?? 4));
            const candidate = bestDist + weight;
            if (candidate < (dist.get(neighborId) ?? Infinity)) {
                dist.set(neighborId, candidate);
                prevMap.set(neighborId, { prev: current, edge });
            }
        }
    }

    if (!prevMap.has(toNodeId)) {
        const directClosed = getNeighbors(map, fromNodeId).some(
            (n) => n.neighborId === toNodeId && n.edge.closed,
        );
        return {
            reachable: false,
            pathNodeIds: [],
            edges: [],
            totalHours: 0,
            maxDanger: 0,
            borderCrossings: 0,
            blockedReason: directClosed
                ? 'Direct route is closed or blockaded.'
                : 'No open route connects these locations.',
        };
    }

    /** @type {string[]} */
    const pathNodeIds = [];
    /** @type {MapEdge[]} */
    const edges = [];
    let cursor = toNodeId;
    while (cursor !== fromNodeId) {
        pathNodeIds.unshift(cursor);
        const step = prevMap.get(cursor);
        if (!step) break;
        edges.unshift(step.edge);
        cursor = step.prev;
    }
    pathNodeIds.unshift(fromNodeId);

    const totalHours = edges.reduce((sum, e) => sum + Math.max(1, Number(e.travelHours ?? 4)), 0);
    const maxDanger = edges.reduce((m, e) => Math.max(m, Number(e.danger ?? 1)), 1);
    const borderCrossings = edges.filter((e) => Boolean(e.borderCrossing)).length;

    return {
        reachable: true,
        pathNodeIds,
        edges,
        totalHours,
        maxDanger,
        borderCrossings,
        blockedReason: null,
    };
}

/**
 * Computes a complete pre-travel preview for the mobile Tap-Node Travel Preview card:
 * travel hours, danger rating, border crossing, destination law diffs, and contraband alerts.
 * @param {Record<string, any>} campaign
 * @param {string} targetNodeId
 */
export function previewTravel(campaign, targetNodeId) {
    const map = campaign?.world?.map ?? { nodes: [], edges: [], currentNodeId: '' };
    const originNode = getNode(map, map.currentNodeId);
    const targetNode = getNode(map, targetNodeId);
    const route = findShortestPath(map, map.currentNodeId, targetNodeId);

    const polities = Array.isArray(campaign?.world?.polities) ? campaign.world.polities : [];
    const originPolity = polities.find((p) => p.id === originNode?.ownerPolityId) ?? null;
    const destPolity = polities.find((p) => p.id === targetNode?.ownerPolityId) ?? null;
    const originLaws = Array.isArray(originPolity?.laws) ? originPolity.laws : [];
    const destLaws = Array.isArray(destPolity?.laws) ? destPolity.laws : [];

    const originTagSet = new Set(originLaws.map((l) => String(l.tag).toLowerCase()));
    const destTagSet = new Set(destLaws.map((l) => String(l.tag).toLowerCase()));
    const newlyEnforcedLaws = destLaws.filter((l) => !originTagSet.has(String(l.tag).toLowerCase()));
    const liftedLaws = originLaws.filter((l) => !destTagSet.has(String(l.tag).toLowerCase()));

    const borderCrossed =
        route.borderCrossings > 0 ||
        Boolean(originPolity?.id && destPolity?.id && originPolity.id !== destPolity.id);
    const projectedContraband = evaluateContraband(campaign?.player?.inventory, destLaws);

    return {
        isCurrent: map.currentNodeId === targetNodeId,
        originNode,
        targetNode,
        originPolity,
        destPolity,
        route,
        borderCrossed,
        newlyEnforcedLaws,
        liftedLaws,
        projectedContraband,
    };
}

/**
 * Advances campaign calendar deterministically by travel hours and reports crossed day boundaries.
 * @param {{ day: number, hour: number, season: string, era: string }} calendar
 * @param {number} hours
 */
function advanceTravelCalendar(calendar, hours) {
    const previousDay = Math.max(1, Math.floor(calendar.day ?? 1));
    const wholeHours = Math.max(0, Math.floor(hours));
    const totalHours = Math.floor(calendar.hour ?? 8) + wholeHours;
    const daysCrossed = Math.floor(totalHours / 24);
    return {
        calendar: {
            ...calendar,
            day: previousDay + daysCrossed,
            hour: totalHours % 24,
        },
        previousDay,
        newDay: previousDay + daysCrossed,
        daysCrossed,
    };
}

/**
 * Deterministically resolves player travel along the shortest open route:
 * moves currentNodeId, updates Fog of War, advances calendar, evaluates contraband,
 * and signals a mandatory Epoch Flush (SPEC §4.3 trigger #2).
 * @param {Record<string, any>} campaign
 * @param {string} targetNodeId
 */
export function resolveTravel(campaign, targetNodeId) {
    const preview = previewTravel(campaign, targetNodeId);
    if (preview.isCurrent) {
        return { ok: false, error: 'Already at this location.', preview };
    }
    if (!preview.targetNode || !preview.route.reachable) {
        return {
            ok: false,
            error: preview.route.blockedReason ?? 'Destination unreachable.',
            preview,
        };
    }

    const next = structuredClone(campaign);
    const destNode = getNode(next.world.map, targetNodeId);
    if (!destNode) {
        return { ok: false, error: 'Destination node missing.', preview };
    }

    // Move & update Fog of War on traversed nodes + adjacent neighbors
    next.world.map.currentNodeId = targetNodeId;
    for (const nodeId of preview.route.pathNodeIds) {
        const n = getNode(next.world.map, nodeId);
        if (n && (n.discovery === 'unexplored' || n.discovery === 'rumored')) {
            n.discovery = 'discovered';
        }
    }
    for (const { neighbor } of getNeighbors(next.world.map, targetNodeId)) {
        if (neighbor && neighbor.discovery === 'unexplored') {
            neighbor.discovery = 'rumored';
        }
    }

    const calResult = advanceTravelCalendar(next.calendar, preview.route.totalHours);
    next.calendar = calResult.calendar;
    moveCompanionsTo(next, targetNodeId);
    const ticked = tickConditions(next.player.conditions ?? [], preview.route.totalHours, next.player.resources);
    next.player.conditions = ticked.conditions;

    const effects = [
        ticked.hpChange ? `${ticked.hpChange > 0 ? '+' : ''}${ticked.hpChange} HP from effects` : '',
        ticked.expired.length ? `ended: ${ticked.expired.join(', ')}` : '',
    ].filter(Boolean);
    const travelNote = `Traveled from ${preview.originNode?.name ?? 'origin'} to ${destNode.name} (${preview.route.totalHours}h${preview.borderCrossed ? ', border crossing' : ''}${effects.length ? `; ${effects.join('; ')}` : ''}).`;
    next.memory.volatileDeltas.push({
        kind: 'travel',
        fromNodeId: preview.originNode?.id ?? null,
        toNodeId: targetNodeId,
        summary: travelNote,
    });

    return {
        ok: true,
        updatedCampaign: next,
        travelSummary: travelNote,
        hoursElapsed: preview.route.totalHours,
        previousDay: calResult.previousDay,
        newDay: calResult.newDay,
        daysCrossed: calResult.daysCrossed,
        borderCrossed: preview.borderCrossed,
        contraband: preview.projectedContraband,
        triggerEpochFlush: true,
    };
}

/**
 * Immutably updates a node's owning polity.
 * @param {Record<string, any>} map
 * @param {string} nodeId
 * @param {string | null} newPolityId
 */
export function setNodeOwner(map, nodeId, newPolityId) {
    const next = structuredClone(map);
    const node = getNode(next, nodeId);
    if (node) node.ownerPolityId = newPolityId;
    return next;
}

/**
 * Immutably updates a node's operational status.
 * @param {Record<string, any>} map
 * @param {string} nodeId
 * @param {string} status
 */
export function setNodeStatus(map, nodeId, status) {
    const next = structuredClone(map);
    const node = getNode(next, nodeId);
    if (node && VALID_STATUS.has(status)) {
        node.status = /** @type {MapNode['status']} */ (status);
    }
    return next;
}

/**
 * Immutably updates a node's Fog of War discovery state.
 * @param {Record<string, any>} map
 * @param {string} nodeId
 * @param {string} discovery
 */
export function setNodeDiscovery(map, nodeId, discovery) {
    const next = structuredClone(map);
    const node = getNode(next, nodeId);
    if (node && VALID_DISCOVERY.has(discovery)) {
        node.discovery = /** @type {MapNode['discovery']} */ (discovery);
    }
    return next;
}

/**
 * Immutably opens or closes a map edge (e.g., siege blockade).
 * @param {Record<string, any>} map
 * @param {string} edgeId
 * @param {boolean} closed
 */
export function setEdgeClosed(map, edgeId, closed) {
    const next = structuredClone(map);
    const edge = (next.edges ?? []).find((e) => e && e.id === edgeId);
    if (edge) edge.closed = Boolean(closed);
    return next;
}
