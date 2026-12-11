/**
 * @fileoverview Strict schema validation for untrusted LLM Sidecar Delta Patches (SPEC §4.2).
 * Hardened against prototype-pollution ID values (S1), status drift (B10), empty skill names (B13),
 * and extreme economy swings (S4).
 */

import {
    isSafeIdentifier,
    normalizeNpcStatus,
    toSafeSlug,
} from './constants.js';
import {
    clampNumber,
    cleanString,
    isPlainObject,
    sanitizeJsonValue,
    validateInventoryItem,
} from './validators.js';
import { validateFeatureDeltas } from './feature-delta-validator.js';

const INVENTORY_OPS = new Set(['add', 'remove', 'consume', 'equip', 'unequip']);

const RESOURCE_BOUNDS = Object.freeze({
    hp: [-500, 500],
    maxHp: [-100, 100],
    energy: [-500, 500],
    maxEnergy: [-100, 100],
    currency: [-2000, 2000],
});

/**
 * Validates an untrusted LLM Sidecar Delta Patch strictly (SPEC §4.2).
 * Rejects malformed root or mistyped fields instead of guessing blindly.
 * @param {unknown} raw
 * @returns {{ ok: true, value: Record<string, any> } | { ok: false, errors: string[] }}
 */
export function validateSidecarDelta(raw) {
    if (!isPlainObject(raw)) {
        return { ok: false, errors: ['Sidecar delta payload must be a JSON object.'] };
    }
    const clean = sanitizeJsonValue(raw);
    /** @type {string[]} */
    const errors = [];

    /** @type {Record<string, number>} */
    const resourceDeltas = {};
    if (clean.resourceDeltas !== undefined) {
        if (!isPlainObject(clean.resourceDeltas)) {
            errors.push('resourceDeltas must be an object.');
        } else {
            for (const [field, [min, max]] of Object.entries(RESOURCE_BOUNDS)) {
                if (clean.resourceDeltas[field] !== undefined) {
                    const v = clean.resourceDeltas[field];
                    if (typeof v !== 'number' || !Number.isFinite(v)) {
                        errors.push(`resourceDeltas.${field} must be a finite number.`);
                    } else {
                        resourceDeltas[field] = clampNumber(v, 0, min, max);
                    }
                }
            }
        }
    }

    /** @type {Array<Record<string, any>>} */
    const inventoryOps = [];
    if (clean.inventoryOps !== undefined) {
        if (!Array.isArray(clean.inventoryOps)) {
            errors.push('inventoryOps must be an array.');
        } else {
            for (const opEntry of clean.inventoryOps) {
                if (!isPlainObject(opEntry) || !INVENTORY_OPS.has(opEntry.op)) {
                    errors.push('Invalid inventoryOps entry or unsupported op.');
                    continue;
                }
                if (opEntry.op === 'add') {
                    const itemResult = validateInventoryItem(opEntry.item ?? opEntry);
                    if (!itemResult.ok) errors.push(...itemResult.errors);
                    else inventoryOps.push({ op: 'add', item: itemResult.value });
                } else {
                    const rawItemId = cleanString(opEntry.itemId ?? opEntry.id, '', 80);
                    const itemId = rawItemId && isSafeIdentifier(rawItemId) ? rawItemId : '';
                    const name = cleanString(opEntry.name, '', 120);
                    if (!itemId && !name) {
                        errors.push(`inventoryOps.${opEntry.op} requires a valid itemId or name.`);
                    } else {
                        inventoryOps.push({
                            op: opEntry.op,
                            itemId: itemId || null,
                            name: name || null,
                            quantity: Math.floor(clampNumber(opEntry.quantity, 1, 1, 999)),
                            slot: cleanString(opEntry.slot, '', 40) || null,
                        });
                    }
                }
            }
        }
    }

    /** @type {Record<string, any>} */
    const progressionOps = {};
    if (clean.progressionOps !== undefined) {
        if (!isPlainObject(clean.progressionOps)) {
            errors.push('progressionOps must be an object.');
        } else {
            const p = clean.progressionOps;
            if (p.milestone !== undefined) {
                if (typeof p.milestone !== 'boolean') errors.push('progressionOps.milestone must be boolean.');
                else progressionOps.milestone = p.milestone;
            }
            if (p.milestoneDelta !== undefined) {
                if (typeof p.milestoneDelta !== 'number' || !Number.isFinite(p.milestoneDelta)) {
                    errors.push('progressionOps.milestoneDelta must be a finite number.');
                } else {
                    progressionOps.milestoneDelta = Math.floor(clampNumber(p.milestoneDelta, 0, 0, 10));
                }
            }
            if (p.levelDelta !== undefined) {
                if (typeof p.levelDelta !== 'number' || !Number.isFinite(p.levelDelta)) {
                    errors.push('progressionOps.levelDelta must be a finite number.');
                } else {
                    progressionOps.levelDelta = Math.floor(clampNumber(p.levelDelta, 0, -5, 5));
                }
            }
            if (p.reason !== undefined) progressionOps.reason = cleanString(p.reason, '', 160);
            if (p.addTrait !== undefined) {
                const t = cleanString(p.addTrait, '', 80);
                if (t) progressionOps.addTrait = t;
            }
            if (p.removeTrait !== undefined) {
                const t = cleanString(p.removeTrait, '', 80);
                if (t) progressionOps.removeTrait = t;
            }
            if (typeof p.xpDelta === 'number' && Number.isFinite(p.xpDelta)) {
                progressionOps.xpDelta = Math.floor(clampNumber(p.xpDelta, 0, 0, 5000));
            }
            if (typeof p.mainXpDelta === 'number' && Number.isFinite(p.mainXpDelta)) {
                progressionOps.mainXpDelta = Math.floor(clampNumber(p.mainXpDelta, 0, 0, 5000));
            }
            if (Array.isArray(p.skillTicks)) {
                progressionOps.skillTicks = p.skillTicks
                    .filter(isPlainObject)
                    .map((s) => {
                        const rawSkillId = cleanString(s.skillId, '', 60);
                        const skillId = isSafeIdentifier(rawSkillId) ? rawSkillId.toLowerCase() : '';
                        const cleanedName = cleanString(s.name, '', 60);
                        return {
                            skillId,
                            name: cleanedName || undefined,
                            attr: cleanString(s.attr, '', 12) || undefined,
                            ticks: Math.floor(clampNumber(s.ticks, 1, 1, 10)),
                            xp: typeof s.xp === 'number' ? Math.floor(clampNumber(s.xp, 0, 0, 5000)) : undefined,
                        };
                    })
                    .filter((s) => isSafeIdentifier(s.skillId));
            }
            if (typeof p.addPerk === 'string' && p.addPerk.trim()) {
                progressionOps.addPerk = cleanString(p.addPerk, '', 80);
            }
            if (typeof p.breakthroughDelta === 'number' && Number.isFinite(p.breakthroughDelta)) {
                progressionOps.breakthroughDelta = Math.floor(clampNumber(p.breakthroughDelta, 0, -100, 200));
            }
            if (typeof p.powerIndexDelta === 'number' && Number.isFinite(p.powerIndexDelta)) {
                progressionOps.powerIndexDelta = Math.floor(clampNumber(p.powerIndexDelta, 0, -10000, 10000));
            }
            if (typeof p.trueTierDelta === 'number' && Number.isFinite(p.trueTierDelta)) {
                progressionOps.trueTierDelta = Math.floor(clampNumber(p.trueTierDelta, 0, -5, 5));
            }
            if (typeof p.setPerceivedTier === 'number' && Number.isFinite(p.setPerceivedTier)) {
                progressionOps.setPerceivedTier = Math.floor(clampNumber(p.setPerceivedTier, 1, 1, 20));
            }
            if (typeof p.addAffinity === 'string' && p.addAffinity.trim()) {
                progressionOps.addAffinity = cleanString(p.addAffinity, '', 60);
            }
        }
    }

    /** @type {Array<Record<string, any>>} */
    const npcDeltas = [];
    if (clean.npcDeltas !== undefined) {
        if (!Array.isArray(clean.npcDeltas)) {
            errors.push('npcDeltas must be an array.');
        } else {
            for (const entry of clean.npcDeltas) {
                if (!isPlainObject(entry)) {
                    errors.push('npcDeltas entry must be an object.');
                    continue;
                }
                const rawNpcId = cleanString(entry.npcId, '', 80);
                const name = cleanString(entry.name, '', 80);
                if (rawNpcId && !isSafeIdentifier(rawNpcId)) {
                    errors.push(`Rejected unsafe npcId: ${rawNpcId}`);
                    continue;
                }
                const resolvedNpcId = rawNpcId || toSafeSlug(name, 'npc_');
                if (!resolvedNpcId || !isSafeIdentifier(resolvedNpcId)) {
                    errors.push('npcDeltas entry requires a valid npcId or name.');
                    continue;
                }
                const normalizedStatus = normalizeNpcStatus(entry.newStatus);
                npcDeltas.push({
                    npcId: resolvedNpcId,
                    name: name || resolvedNpcId,
                    role: cleanString(entry.role, '', 80),
                    trustDelta: clampNumber(entry.trustDelta, 0, -50, 50),
                    fearDelta: clampNumber(entry.fearDelta, 0, -50, 50),
                    affinityDelta: clampNumber(entry.affinityDelta, 0, -50, 50),
                    addedFact: cleanString(entry.addedFact, '', 240),
                    newStatus: normalizedStatus || '',
                    summary: cleanString(entry.summary, '', 200),
                });
            }
        }
    }

    /** @type {{ bountyDeltas: Record<string, number>, clockTicks: Array<{ conflictId: string, delta: number, reason: string }> }} */
    const lawAndConflictOps = { bountyDeltas: {}, clockTicks: [] };
    if (clean.lawAndConflictOps !== undefined) {
        if (!isPlainObject(clean.lawAndConflictOps)) {
            errors.push('lawAndConflictOps must be an object.');
        } else {
            const lc = clean.lawAndConflictOps;
            if (lc.bountyDeltas !== undefined) {
                if (!isPlainObject(lc.bountyDeltas)) {
                    errors.push('lawAndConflictOps.bountyDeltas must be an object.');
                } else {
                    for (const [polId, delta] of Object.entries(lc.bountyDeltas)) {
                        if (!isSafeIdentifier(polId)) {
                            errors.push(`Rejected unsafe polityId in bountyDeltas: ${polId}`);
                            continue;
                        }
                        if (typeof delta === 'number' && Number.isFinite(delta)) {
                            lawAndConflictOps.bountyDeltas[polId.trim()] = clampNumber(
                                delta,
                                0,
                                -5000,
                                5000,
                            );
                        } else {
                            errors.push(`Invalid bountyDelta for ${polId}.`);
                        }
                    }
                }
            }
            if (lc.clockTicks !== undefined) {
                if (!Array.isArray(lc.clockTicks)) {
                    errors.push('lawAndConflictOps.clockTicks must be an array.');
                } else {
                    for (const tick of lc.clockTicks) {
                        const conflictId = isPlainObject(tick) ? cleanString(tick.conflictId, '', 80) : '';
                        if (!isSafeIdentifier(conflictId)) {
                            errors.push('Invalid clockTicks entry.');
                            continue;
                        }
                        lawAndConflictOps.clockTicks.push({
                            conflictId,
                            delta: Math.floor(clampNumber(tick.delta, 1, -6, 6)),
                            reason: cleanString(tick.reason, '', 160),
                        });
                    }
                }
            }
        }
    }

    let timeElapsedHours = 0;
    if (clean.timeElapsedHours !== undefined) {
        if (
            typeof clean.timeElapsedHours !== 'number' ||
            !Number.isFinite(clean.timeElapsedHours) ||
            clean.timeElapsedHours < 0
        ) {
            errors.push('timeElapsedHours must be a non-negative finite number.');
        } else {
            timeElapsedHours = clampNumber(clean.timeElapsedHours, 0, 0, 720);
        }
    }

    if (errors.length > 0) return { ok: false, errors };

    return {
        ok: true,
        value: {
            resourceDeltas,
            inventoryOps,
            progressionOps,
            npcDeltas,
            lawAndConflictOps,
            timeElapsedHours,
            summary: cleanString(clean.summary, '', 240),
            ...validateFeatureDeltas(clean),
        },
    };
}
