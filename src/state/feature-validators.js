/**
 * @fileoverview Validation of stored game-feature state (quests, conditions, abilities, party,
 * encounter, shops, roll log) for campaign imports, settings loads and checkpoint snapshots.
 */

import { validateAbilities } from '../engine/abilities.js';
import { validateEncounter } from '../engine/combat.js';
import { validateConditions } from '../engine/conditions.js';
import { validateParty } from '../engine/party.js';
import { validateQuests } from '../engine/quests.js';
import { validateShops } from '../engine/shops.js';
import { clampNumber, cleanString, isPlainObject } from './validators.js';

const MAX_ROLL_LOG = 20;

/**
 * @param {Record<string, any>} player Raw player object.
 * @param {Record<string, any>} npcs   Already validated NPC map.
 */
export function validatePlayerFeatures(player, npcs) {
    return {
        quests: validateQuests(player?.quests),
        conditions: validateConditions(player?.conditions),
        abilities: validateAbilities(player?.abilities),
        party: validateParty(player?.party, npcs),
    };
}

/**
 * @param {Record<string, any>} world Raw world object.
 * @param {Array<{ id: string }>} nodes Validated map nodes; shops at unknown nodes are dropped.
 */
export function validateWorldFeatures(world, nodes) {
    const nodeIds = new Set(nodes.map((n) => n.id));
    return {
        encounter: validateEncounter(world?.encounter),
        shops: validateShops(world?.shops).filter((s) => nodeIds.has(s.nodeId)),
    };
}

/**
 * @param {unknown} raw
 */
export function validateRollLog(raw) {
    const out = [];
    for (const e of Array.isArray(raw) ? raw.slice(-MAX_ROLL_LOG) : []) {
        if (!isPlainObject(e)) continue;
        const notation = cleanString(e.notation, '', 80);
        if (!notation) continue;
        out.push({
            label: cleanString(e.label, '', 60),
            notation,
            total: Math.trunc(clampNumber(e.total, 0, -99999, 99999)),
            breakdown: cleanString(e.breakdown, '', 240),
            day: Math.floor(clampNumber(e.day, 1, 1, 999999)),
            hour: Math.floor(clampNumber(e.hour, 0, 0, 23)),
        });
    }
    return out;
}
