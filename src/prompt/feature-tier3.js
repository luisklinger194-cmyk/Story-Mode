/**
 * @fileoverview Prompt text for the game features: Tier 3 lines for the narrator, the compact
 * state the sidecar sees, and the sidecar's schema additions. Everything here is per-turn state,
 * so none of it may ever reach Tier 0 or Tier 1.
 */

import { formatAbilities } from '../engine/abilities.js';
import { formatEncounter } from '../engine/combat.js';
import { formatConditions } from '../engine/conditions.js';
import { formatParty, listCompanions } from '../engine/party.js';
import { formatActiveQuests } from '../engine/quests.js';
import { formatShopsHere, getShopsAt } from '../engine/shops.js';
import { isFeatureEnabled } from '../state/features.js';

/**
 * @param {Record<string, any>} campaign
 * @returns {string[]}
 */
export function buildFeatureTier3Lines(campaign) {
    const player = campaign?.player ?? {};
    const nodeId = campaign?.world?.map?.currentNodeId ?? '';
    const lines = [];
    const push = (label, value) => {
        if (value) lines.push(`${label}: ${value}`);
    };
    if (isFeatureEnabled(campaign, 'conditions')) push('conditions', formatConditions(player.conditions));
    if (isFeatureEnabled(campaign, 'abilities')) push('abilities', formatAbilities(player.abilities));
    if (isFeatureEnabled(campaign, 'npcMemory')) push('party', formatParty(campaign));
    if (isFeatureEnabled(campaign, 'quests')) push('active_quests', formatActiveQuests(player.quests));
    if (isFeatureEnabled(campaign, 'shops')) push('shops_here', formatShopsHere(campaign?.world?.shops, nodeId));
    if (isFeatureEnabled(campaign, 'combat')) {
        const encounter = formatEncounter(campaign?.world?.encounter ?? null, player);
        if (encounter) {
            lines.push(`encounter: ${encounter}`);
            lines.push('encounter_rules: HP and hits come from the dice in pre_resolved_check; do not invent damage numbers.');
        }
    }
    return lines;
}

/**
 * Compact feature state for the sidecar, so it can refer to existing quests, effects and foes
 * by name instead of inventing duplicates.
 * @param {Record<string, any>} campaign
 */
export function buildFeatureSnapshot(campaign) {
    const player = campaign?.player ?? {};
    const nodeId = campaign?.world?.map?.currentNodeId ?? '';
    const snap = {};
    if (isFeatureEnabled(campaign, 'quests')) {
        const quests = (player.quests ?? [])
            .filter((q) => q.status === 'active')
            .map((q) => ({ id: q.id, title: q.title, open: q.objectives.filter((o) => !o.done).map((o) => o.text) }));
        if (quests.length) snap.activeQuests = quests;
    }
    if (isFeatureEnabled(campaign, 'conditions') && player.conditions?.length) {
        snap.conditions = player.conditions.map((c) => c.name);
    }
    if (isFeatureEnabled(campaign, 'abilities') && player.abilities?.length) {
        snap.abilities = player.abilities.map((a) => a.name);
    }
    if (isFeatureEnabled(campaign, 'npcMemory')) {
        const party = listCompanions(campaign).map((c) => c.name);
        if (party.length) snap.party = party;
    }
    if (isFeatureEnabled(campaign, 'combat')) {
        const enc = campaign?.world?.encounter;
        if (enc) snap.encounter = enc.combatants.filter((c) => c.side !== 'player').map((c) => `${c.name} ${c.hp}/${c.maxHp}`);
    }
    if (isFeatureEnabled(campaign, 'shops')) {
        const shops = getShopsAt(campaign?.world?.shops, nodeId).map((s) => s.name);
        if (shops.length) snap.shopsHere = shops;
    }
    return snap;
}

export const FEATURE_SCHEMA_LINES = Object.freeze([
    '  "questOps": [{ "op": "start|add_objective|complete_objective|complete|fail", "title": string, "questId": string, "objective": string, "objectives": string[], "reward": string, "giverNpcId": string }],',
    '  "conditionOps": [{ "op": "add|remove", "name": string, "checkModifier": number, "hpPerHour": number, "durationHours": number, "note": string }],',
    '  "abilityOps": [{ "op": "learn|forget", "name": string, "energyCost": number, "checkBonus": number, "description": string }],',
    '  "encounterOps": [{ "op": "start|add|remove|end", "enemies": [{ "name": string, "hp": number, "defense": number, "attackBonus": number, "damage": "1d6+1" }], "name": string, "reason": string }],',
    '  "partyOps": [{ "op": "join|leave", "npcId": string, "name": string }],',
    '  "shopOps": [{ "op": "open|stock", "name": string, "priceMultiplier": number, "stock": [{ "name": string, "category": string, "price": number, "quantity": number }] }],',
]);

const OP_LIST = { type: 'array', items: { type: 'object' } };

export const FEATURE_SCHEMA_PROPERTIES = Object.freeze({
    questOps: OP_LIST,
    conditionOps: OP_LIST,
    abilityOps: OP_LIST,
    encounterOps: OP_LIST,
    partyOps: OP_LIST,
    shopOps: OP_LIST,
});
