/**
 * @fileoverview Applies the game-feature ops of a validated sidecar delta (quests, conditions,
 * abilities, encounter, party, shops) to an already cloned campaign, and runs timed conditions
 * down by the hours that passed this turn.
 */

import { forgetAbility, learnAbility } from '../engine/abilities.js';
import { applyEncounterOps } from '../engine/combat.js';
import { addCondition, removeCondition, tickConditions } from '../engine/conditions.js';
import { applyPartyOps, listCompanions } from '../engine/party.js';
import { applyQuestOps } from '../engine/quests.js';
import { applyShopOps } from '../engine/shops.js';
import { isFeatureEnabled } from '../state/features.js';

/**
 * @param {Record<string, any>} next  Cloned campaign; mutated and also returned (party ops clone).
 * @param {Record<string, any>} delta Validated sidecar delta.
 * @param {{ hours?: number, rng?: () => number }} [ctx]
 * @returns {{ campaign: Record<string, any>, chipParts: string[] }}
 */
export function applyFeatureDeltas(next, delta, ctx = {}) {
    /** @type {string[]} */
    const chipParts = [];
    let campaign = next;
    const player = campaign.player;

    if (isFeatureEnabled(campaign, 'conditions')) {
        // Existing conditions run down first, so an effect gained this turn starts at full length.
        if (ctx.hours && ctx.hours > 0 && Array.isArray(player.conditions) && player.conditions.length) {
            const ticked = tickConditions(player.conditions, ctx.hours, player.resources);
            player.conditions = ticked.conditions;
            if (ticked.hpChange) chipParts.push(`${ticked.hpChange > 0 ? '+' : ''}${ticked.hpChange} HP (effects)`);
            if (ticked.expired.length) chipParts.push(`Ended: ${ticked.expired.join(', ')}`);
        }

        for (const op of delta.conditionOps ?? []) {
            if (op.op === 'add') {
                player.conditions = addCondition(player.conditions ?? [], op);
                chipParts.push(`+${op.name}`);
            } else {
                const before = (player.conditions ?? []).length;
                player.conditions = removeCondition(player.conditions ?? [], op.name);
                if (player.conditions.length < before) chipParts.push(`-${op.name}`);
            }
        }
    }

    if (isFeatureEnabled(campaign, 'quests') && delta.questOps?.length) {
        const res = applyQuestOps(player.quests ?? [], delta.questOps);
        player.quests = res.quests;
        chipParts.push(...res.notes);
    }

    if (isFeatureEnabled(campaign, 'abilities')) {
        for (const op of delta.abilityOps ?? []) {
            if (op.op === 'learn') {
                const res = learnAbility(player.abilities ?? [], op);
                player.abilities = res.abilities;
                if (res.learned) chipParts.push(`Learned ${res.learned.name}`);
            } else {
                player.abilities = forgetAbility(player.abilities ?? [], op.name);
            }
        }
    }

    if (isFeatureEnabled(campaign, 'npcMemory') && delta.partyOps?.length) {
        const res = applyPartyOps(campaign, delta.partyOps);
        campaign = res.campaign;
        chipParts.push(...res.notes);
    }

    if (isFeatureEnabled(campaign, 'combat') && delta.encounterOps?.length) {
        const res = applyEncounterOps(campaign.world.encounter ?? null, delta.encounterOps, {
            playerName: campaign.player.name,
            companions: listCompanions(campaign),
            rng: ctx.rng,
        });
        campaign.world.encounter = res.encounter;
        chipParts.push(...res.notes);
    }

    if (isFeatureEnabled(campaign, 'shops') && delta.shopOps?.length) {
        const res = applyShopOps(campaign.world.shops ?? [], delta.shopOps, campaign.world.map.currentNodeId);
        campaign.world.shops = res.shops;
        chipParts.push(...res.notes);
    }

    return { campaign, chipParts };
}
