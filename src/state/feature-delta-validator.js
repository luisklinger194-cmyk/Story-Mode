/**
 * @fileoverview Validation for the game-feature parts of a sidecar delta (quests, conditions,
 * abilities, encounters, party, shops). Lenient by design: a malformed entry is dropped while
 * the rest of the delta still applies, because these ops are additive and easy to retry.
 */

import { validateAbilityOps } from '../engine/abilities.js';
import { validateEncounterOps } from '../engine/combat.js';
import { validateConditionOps } from '../engine/conditions.js';
import { validatePartyOps } from '../engine/party.js';
import { validateQuestOps } from '../engine/quests.js';
import { validateShopOps } from '../engine/shops.js';

const FEATURE_OPS = Object.freeze({
    questOps: validateQuestOps,
    conditionOps: validateConditionOps,
    abilityOps: validateAbilityOps,
    encounterOps: validateEncounterOps,
    partyOps: validatePartyOps,
    shopOps: validateShopOps,
});

export const FEATURE_OP_KEYS = Object.freeze(Object.keys(FEATURE_OPS));

/**
 * Returns only the op lists that have at least one valid entry.
 * @param {Record<string, any>} clean Sanitized sidecar payload.
 * @returns {Record<string, Array<Record<string, any>>>}
 */
export function validateFeatureDeltas(clean) {
    /** @type {Record<string, Array<Record<string, any>>>} */
    const out = {};
    for (const [key, validate] of Object.entries(FEATURE_OPS)) {
        const ops = validate(clean?.[key]);
        if (ops.length > 0) out[key] = ops;
    }
    return out;
}
