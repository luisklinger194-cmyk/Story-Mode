/**
 * @fileoverview Content-addressed storage for checkpoint snapshots (P1).
 * Most of a world (seed, power system, map, polities) and most NPC books do not change between
 * two checkpoints, yet each checkpoint used to carry a full copy, and campaigns live in
 * SillyTavern's settings.json. Identical slices are now stored once in `campaign.checkpointPool`
 * and checkpoints hold `{ $pool: key }` references to them. Exports and validation always work on
 * the resolved (full) form, so the export format does not change.
 */

import { canonicalSerialize, fingerprintText } from '../prompt/formatters.js';

export const POOLED_WORLD_KEYS = Object.freeze(['seed', 'powerSystem', 'polities', 'diplomacy', 'conflicts', 'map']);

/**
 * @param {unknown} value
 * @returns {value is { $pool: string }}
 */
function isPoolRef(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && typeof value.$pool === 'string';
}

/**
 * @param {Record<string, any>} pool
 * @param {unknown} value
 */
function resolveValue(pool, value) {
    if (!isPoolRef(value)) return structuredClone(value);
    return Object.hasOwn(pool, value.$pool) ? structuredClone(pool[value.$pool]) : undefined;
}

/**
 * Returns a full copy of a checkpoint's snapshot with every pool reference replaced.
 * References to missing pool entries resolve to `undefined`, which the validators then fill with defaults.
 * @param {Record<string, any> | null | undefined} pool
 * @param {Record<string, any> | null | undefined} snapshot
 * @returns {Record<string, any>}
 */
export function resolveSnapshotWithPool(pool, snapshot) {
    const safePool = pool && typeof pool === 'object' ? pool : {};
    const snap = snapshot && typeof snapshot === 'object' ? snapshot : {};
    const out = structuredClone({ ...snap, world: undefined, npcs: undefined });
    if (snap.world && typeof snap.world === 'object') {
        out.world = {};
        for (const [key, value] of Object.entries(snap.world)) {
            out.world[key] = resolveValue(safePool, value);
        }
    }
    if (snap.npcs && typeof snap.npcs === 'object') {
        out.npcs = {};
        for (const [npcId, value] of Object.entries(snap.npcs)) {
            const book = resolveValue(safePool, value);
            if (book !== undefined) out.npcs[npcId] = book;
        }
    }
    return out;
}

/**
 * @param {Record<string, any>} campaign
 * @param {Record<string, any>} checkpoint
 */
export function resolveCheckpointSnapshot(campaign, checkpoint) {
    return resolveSnapshotWithPool(campaign?.checkpointPool, checkpoint?.snapshot);
}

/**
 * Rebuilds `campaign.checkpointPool` from all checkpoints and replaces pooled slices with references.
 * Mutates `campaign`. Rebuilding from scratch also drops entries no checkpoint uses any more.
 * @param {Record<string, any>} campaign
 * @returns {Record<string, any>}
 */
export function compactCheckpoints(campaign) {
    if (!campaign || !Array.isArray(campaign.checkpoints)) return campaign;
    const oldPool = campaign.checkpointPool && typeof campaign.checkpointPool === 'object' ? campaign.checkpointPool : {};
    /** @type {Record<string, any>} */
    const pool = {};
    /** @type {Map<string, string>} */
    const serializedByKey = new Map();

    const intern = (value) => {
        if (value === undefined || value === null) return value;
        const json = canonicalSerialize(value);
        const base = `p_${fingerprintText(json)}_${json.length.toString(36)}`;
        let key = base;
        let n = 1;
        // A 32-bit hash can collide; the stored text decides, so a collision only costs a suffix.
        while (serializedByKey.has(key) && serializedByKey.get(key) !== json) {
            n += 1;
            key = `${base}_${n}`;
        }
        if (!serializedByKey.has(key)) {
            serializedByKey.set(key, json);
            pool[key] = JSON.parse(json);
        }
        return { $pool: key };
    };

    for (const cp of campaign.checkpoints) {
        if (!cp || typeof cp !== 'object' || !cp.snapshot) continue;
        const full = resolveSnapshotWithPool(oldPool, cp.snapshot);
        if (full.world && typeof full.world === 'object') {
            for (const key of POOLED_WORLD_KEYS) {
                if (key in full.world) full.world[key] = intern(full.world[key]);
            }
        }
        if (full.npcs && typeof full.npcs === 'object') {
            for (const npcId of Object.keys(full.npcs)) {
                full.npcs[npcId] = intern(full.npcs[npcId]);
            }
        }
        cp.snapshot = full;
    }
    campaign.checkpointPool = pool;
    return campaign;
}
