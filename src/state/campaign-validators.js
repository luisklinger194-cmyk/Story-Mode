/**
 * @fileoverview Full CampaignState and Checkpoint snapshot validation (S1, S3, S4, B9, R2).
 * Re-exported through `src/state/validators.js`.
 */

import { createNpcMemoryBook } from '../engine/memory-books.js';
import { powerScalingStrategy } from '../engine/progression/power-scaling.js';
import { statSkillStrategy } from '../engine/progression/stat-skill.js';
import { resolveSnapshotWithPool } from './checkpoint-pool.js';
import { validateCampaignChat } from './chat-schema.js';
import { isSafeIdentifier, SEASONS } from './constants.js';
import { normalizeFeatures } from './features.js';
import { validatePlayerFeatures, validateRollLog, validateWorldFeatures } from './feature-validators.js';
import {
    clampNumber,
    cleanString,
    isPlainObject,
    sanitizeJsonValue,
    validateInventoryItem,
    validatePowerSystem,
    validateSimpleLevelState,
} from './validators.js';
import {
    validateConflicts,
    validateDiplomacy,
    validateGlobalChronicle,
    validatePolities,
    validateVolatileDeltas,
    validateWorldMap,
} from './world-validators.js';

const PLAY_MODES = new Set(['ttrpg', 'cyoa']);
const PROGRESSION_MODES = new Set(['simple_level', 'stat_skill', 'power_scaling']);
const ENCUMBRANCE_MODES = new Set(['slots', 'weight']);
const CAMPAIGN_STATUSES = new Set(['setup', 'active']);

/**
 * Validates the core playable slice (calendar, world, player, npcs) shared by CampaignState
 * and Checkpoint snapshots so rewinding to an imported checkpoint can never bypass validation (S3).
 * @param {Record<string, any>} clean
 * @param {'simple_level'|'stat_skill'|'power_scaling'} progressionMode
 */
export function validateCampaignCoreSlice(clean, progressionMode = 'simple_level') {
    const cal = isPlainObject(clean.calendar) ? clean.calendar : {};
    const world = isPlainObject(clean.world) ? clean.world : {};
    const seed = isPlainObject(world.seed) ? world.seed : {};
    const player = isPlainObject(clean.player) ? clean.player : {};
    const res = isPlainObject(player.resources) ? player.resources : {};
    const inv = isPlainObject(player.inventory) ? player.inventory : {};

    const items = Array.isArray(inv.items)
        ? inv.items.map((r) => validateInventoryItem(r)).filter((v) => v.ok).map((v) => v.value)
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
            if (!isSafeIdentifier(key) || !isPlainObject(rawNpc)) continue;
            const book = createNpcMemoryBook({ npcId: key, ...rawNpc });
            if (isSafeIdentifier(book.npcId)) npcs[book.npcId] = book;
        }
    }

    const maxHp = Math.floor(clampNumber(res.maxHp, 30, 1, 99999));
    const maxEnergy = Math.floor(clampNumber(res.maxEnergy, 10, 0, 99999));
    /** @type {Record<string, number>} */
    const bounties = {};
    if (isPlainObject(player.bounties)) {
        for (const [polId, amt] of Object.entries(player.bounties)) {
            if (!isSafeIdentifier(polId)) continue;
            if (typeof amt === 'number' && Number.isFinite(amt) && amt > 0) {
                bounties[polId.trim()] = Math.floor(Math.min(amt, 9999999));
            }
        }
    }

    const map = validateWorldMap(world.map);
    const rawOrigin = cleanString(player.originPolityId, '', 80);
    const rawSeason = cleanString(cal.season, 'Autumn', 40);

    return {
        calendar: {
            day: Math.floor(clampNumber(cal.day, 1, 1, 999999)),
            hour: Math.floor(clampNumber(cal.hour, 8, 0, 23)),
            hourRemainder: clampNumber(cal.hourRemainder, 0, 0, 0.9999),
            season: SEASONS.includes(rawSeason) ? rawSeason : (rawSeason || 'Autumn'),
            era: cleanString(cal.era, 'Year 1', 60) || 'Year 1',
        },
        world: {
            seed: {
                genre: cleanString(seed.genre, 'Fantasy', 80),
                tone: cleanString(seed.tone, 'Grounded Adventure', 80),
                summary: cleanString(seed.summary, '', 2000),
            },
            powerSystem,
            polities: validatePolities(world.polities),
            diplomacy: validateDiplomacy(world.diplomacy),
            conflicts: validateConflicts(world.conflicts),
            map,
            ...validateWorldFeatures(world, map.nodes),
        },
        player: {
            name: cleanString(player.name, 'Wanderer', 80) || 'Wanderer',
            originPolityId: isSafeIdentifier(rawOrigin) ? rawOrigin : null,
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
            ...validatePlayerFeatures(player, npcs),
        },
        npcs,
    };
}

/**
 * Validates and sanitizes checkpoints including their embedded snapshots (S3, P1, B11).
 * @param {unknown} rawCheckpoints
 * @param {'simple_level'|'stat_skill'|'power_scaling'} progressionMode
 */
export function validateCheckpoints(rawCheckpoints, progressionMode) {
    if (!Array.isArray(rawCheckpoints)) return [];
    const seenIds = new Set();
    const out = [];
    for (const cp of rawCheckpoints.slice(-50)) {
        if (!isPlainObject(cp)) continue;
        const rawId = cleanString(cp.checkpointId ?? cp.id, '', 100);
        if (!isSafeIdentifier(rawId) || seenIds.has(rawId)) continue;
        seenIds.add(rawId);
        const snap = isPlainObject(cp.snapshot) ? cp.snapshot : {};
        const core = validateCampaignCoreSlice(snap, progressionMode);
        const rawParent = cleanString(cp.parentCheckpointId, '', 100);
        const createdAt =
            typeof cp.createdAt === 'string' && cp.createdAt.trim()
                ? cleanString(cp.createdAt, '', 60)
                : new Date(clampNumber(cp.createdAt, Date.now(), 0, 9e15)).toISOString();
        const memSnap = isPlainObject(snap.memory) ? snap.memory : {};
        out.push({
            checkpointId: rawId,
            parentCheckpointId: isSafeIdentifier(rawParent) ? rawParent : null,
            branchName: cleanString(cp.branchName, 'main', 80) || 'main',
            epoch: Math.floor(clampNumber(cp.epoch, 1, 1, 99999)),
            day: Math.floor(clampNumber(cp.day, core.calendar.day, 1, 999999)),
            messageIndex: Math.floor(clampNumber(cp.messageIndex, -1, -1, 999999)),
            label: cleanString(cp.label, `Checkpoint ${out.length + 1}`, 120) || `Checkpoint ${out.length + 1}`,
            createdAt,
            snapshot: {
                calendar: core.calendar,
                player: core.player,
                world: core.world,
                npcs: core.npcs,
                memory: {
                    epochCounter: Math.floor(clampNumber(memSnap.epochCounter, 1, 1, 99999)),
                    turnsSinceFlush: Math.floor(clampNumber(memSnap.turnsSinceFlush, 0, 0, 9999)),
                    lastFlushedMessageIndex: Math.floor(
                        clampNumber(memSnap.lastFlushedMessageIndex, -1, -1, 999999),
                    ),
                    volatileDeltas: validateVolatileDeltas(memSnap.volatileDeltas),
                    chronicleCount:
                        typeof memSnap.chronicleCount === 'number' && Number.isFinite(memSnap.chronicleCount)
                            ? Math.floor(clampNumber(memSnap.chronicleCount, 0, 0, 200))
                            : null,
                    ...(Array.isArray(memSnap.globalChronicle)
                        ? { globalChronicle: validateGlobalChronicle(memSnap.globalChronicle) }
                        : {}),
                },
            },
        });
    }
    return out;
}

/**
 * Validates and normalizes a complete CampaignState root object (Schema v2).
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
    if (!campaignId || !isSafeIdentifier(campaignId)) {
        errors.push('campaignId must be a safe non-empty identifier.');
    }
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
    const mem = isPlainObject(clean.memory) ? clean.memory : {};
    const core = validateCampaignCoreSlice(clean, progressionMode);
    const pool = isPlainObject(clean.checkpointPool) ? clean.checkpointPool : {};
    const resolvedCheckpoints = Array.isArray(clean.checkpoints)
        ? clean.checkpoints.map((cp) =>
              isPlainObject(cp) ? { ...cp, snapshot: resolveSnapshotWithPool(pool, cp.snapshot) } : cp,
          )
        : [];
    const checkpoints = validateCheckpoints(resolvedCheckpoints, progressionMode);

    const rawActiveCp = cleanString(mem.activeCheckpointId, '', 100);
    const maxCpSeq = checkpoints.reduce((acc, cp) => {
        const m = /_(\d+)$/.exec(cp.checkpointId);
        return Math.max(acc, m ? Number(m[1]) : 0);
    }, checkpoints.length);

    const updatedAt =
        typeof clean.updatedAt === 'string' && clean.updatedAt.trim()
            ? cleanString(clean.updatedAt, '', 60)
            : new Date().toISOString();

    return {
        ok: true,
        value: {
            schemaVersion: Math.floor(clampNumber(clean.schemaVersion, 2, 1, 100)),
            campaignId,
            title,
            status: CAMPAIGN_STATUSES.has(clean.status) ? clean.status : 'active',
            playMode: PLAY_MODES.has(clean.playMode) ? clean.playMode : 'ttrpg',
            progressionMode,
            customInstructions: cleanString(clean.customInstructions, '', 1500),
            openingHook: cleanString(clean.openingHook, '', 2000),
            features: normalizeFeatures(clean.features),
            updatedAt,
            calendar: core.calendar,
            world: core.world,
            player: core.player,
            npcs: core.npcs,
            chat: validateCampaignChat(clean.chat),
            memory: {
                globalChronicle: validateGlobalChronicle(mem.globalChronicle),
                epochCounter: Math.floor(clampNumber(mem.epochCounter, 1, 1, 99999)),
                turnsSinceFlush: Math.floor(clampNumber(mem.turnsSinceFlush, 0, 0, 9999)),
                lastFlushedMessageIndex: Math.floor(clampNumber(mem.lastFlushedMessageIndex, -1, -1, 999999)),
                cachedTier0: typeof mem.cachedTier0 === 'string' ? mem.cachedTier0 : '',
                cachedTier1: typeof mem.cachedTier1 === 'string' ? mem.cachedTier1 : '',
                volatileDeltas: validateVolatileDeltas(mem.volatileDeltas),
                rollLog: validateRollLog(mem.rollLog),
                activeCheckpointId: isSafeIdentifier(rawActiveCp) ? rawActiveCp : null,
                branchName: cleanString(mem.branchName, 'main', 80) || 'main',
                nextCheckpointSeq: Math.floor(
                    clampNumber(mem.nextCheckpointSeq, maxCpSeq + 1, maxCpSeq + 1, 999999),
                ),
            },
            checkpoints,
        },
    };
}
