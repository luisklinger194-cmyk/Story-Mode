import { describe, expect, it } from 'vitest';
import { learnAbility, useAbility } from '../src/engine/abilities.js';
import { getEncounterOutcome, getWeaponDamage, npcAttack, playerAttack, startEncounter } from '../src/engine/combat.js';
import { addCondition, applyRest, resolvePlayerCheck, tickConditions } from '../src/engine/conditions.js';
import { appendRollLog, parseExtendedNotation, rollExtended } from '../src/engine/dice-notation.js';
import { addMapEdge, addMapNode, removeMapNode } from '../src/engine/map-editor.js';
import { resolveTravel } from '../src/engine/map-graph.js';
import { addGroupCompanions, joinParty } from '../src/engine/party.js';
import { simpleLevelStrategy } from '../src/engine/progression/simple-level.js';
import { applyQuestOps, validateQuestOps } from '../src/engine/quests.js';
import { buyItem, sellItem } from '../src/engine/shops.js';
import { buildTier3EphemeralBlock } from '../src/prompt/assembler.js';
import { applyValidatedDelta } from '../src/prompt/sidecar.js';
import { createSTBridge } from '../src/st-bridge.js';
import { createDefaultCampaign } from '../src/state/store.js';
import { validateCampaignState, validateSidecarDelta } from '../src/state/validators.js';

/** RNG that makes die(sides) return the listed faces in order (repeating the last one). */
function faces(sides, list) {
    let i = 0;
    return () => {
        const v = list[Math.min(i, list.length - 1)];
        i += 1;
        return (v - 0.5) / sides;
    };
}

function campaignWithNpc() {
    return createDefaultCampaign({
        title: 'Features',
        npcs: { npc_mara: { npcId: 'npc_mara', name: 'Mara', role: 'Guide', currentNodeId: 'node_01' } },
    });
}

describe('quests', () => {
    it('starts, advances and completes a quest from validated ops', () => {
        const ops = validateQuestOps([
            { op: 'start', title: 'The Lost Seal', objectives: ['Find the archivist', 'Recover the seal'], reward: '50 gold' },
            { op: 'bogus' },
        ]);
        expect(ops).toHaveLength(1);
        let { quests } = applyQuestOps([], ops);
        ({ quests } = applyQuestOps(quests, validateQuestOps([{ op: 'complete_objective', title: 'the lost seal', objective: 'find the archivist' }])));
        expect(quests[0].objectives.map((o) => o.done)).toEqual([true, false]);
        ({ quests } = applyQuestOps(quests, validateQuestOps([{ op: 'complete', questId: quests[0].id }])));
        expect(quests[0].status).toBe('completed');
    });
});

describe('conditions and rest', () => {
    it('ticks durations, applies HP per hour and expires', () => {
        const conds = addCondition([], { name: 'Poisoned', hpPerHour: -2, checkModifier: -2, durationHours: 3 });
        const res = { hp: 20, maxHp: 30 };
        const out = tickConditions(conds, 5, res);
        expect(res.hp).toBe(14);
        expect(out.expired).toEqual(['Poisoned']);
        expect(out.conditions).toHaveLength(0);
    });

    it('folds condition penalties into checks', () => {
        const campaign = createDefaultCampaign({ title: 'Cond' });
        const player = { ...campaign.player, conditions: addCondition([], { name: 'Exhausted', checkModifier: -3 }) };
        const plain = resolvePlayerCheck(simpleLevelStrategy, campaign.player, { label: 'Climb', dc: 12 }, { rng: faces(20, [10]) });
        const tired = resolvePlayerCheck(simpleLevelStrategy, player, { label: 'Climb', dc: 12 }, { rng: faces(20, [10]) });
        expect(tired.rollDetails.total).toBe(plain.rollDetails.total - 3);
        expect(tired.mechanicalSummary).toContain('Exhausted -3');
    });

    it('a long rest restores HP and energy', () => {
        const campaign = createDefaultCampaign({ title: 'Rest' });
        campaign.player.resources.hp = 5;
        campaign.player.resources.energy = 0;
        const out = applyRest(campaign.player, 'long');
        expect(out.hours).toBe(8);
        expect(out.player.resources.hp).toBe(30);
        expect(out.player.resources.energy).toBe(10);
    });
});

describe('abilities', () => {
    it('spends energy and refuses when short', () => {
        const campaign = createDefaultCampaign({ title: 'Abil' });
        campaign.player.abilities = learnAbility([], { name: 'Firebolt', energyCost: 4, checkBonus: 3 }).abilities;
        const first = useAbility(campaign.player, 'ab_firebolt');
        expect(first.ok).toBe(true);
        expect(first.player.resources.energy).toBe(6);
        first.player.resources.energy = 2;
        expect(useAbility(first.player, 'ab_firebolt').ok).toBe(false);
    });
});

describe('dice notation', () => {
    it('keeps the highest dice, explodes and rolls fate dice', () => {
        expect(rollExtended('4d6kh3', { rng: faces(6, [1, 6, 3, 5]) }).total).toBe(14);
        expect(rollExtended('2d6!', { rng: faces(6, [6, 2, 4]) }).total).toBe(12);
        expect(rollExtended('4dF+1', { rng: faces(3, [3, 3, 1, 2]) }).total).toBe(2);
        expect(rollExtended('1d20-2+1d4', { rng: faces(20, [10]) }).breakdown).toMatch(/= \d+$/);
        expect(() => parseExtendedNotation('3d6kh4')).toThrow();
        expect(() => parseExtendedNotation('hello')).toThrow();
    });

    it('caps the roll log', () => {
        let log = [];
        for (let i = 0; i < 25; i += 1) log = appendRollLog(log, { notation: '1d6', total: i, breakdown: 'x' });
        expect(log).toHaveLength(20);
        expect(log[0].total).toBe(5);
    });
});

describe('combat', () => {
    it('runs a fight from start to victory with deterministic rolls', () => {
        const campaign = createDefaultCampaign({ title: 'Fight' });
        let enc = startEncounter(
            { playerName: 'Kael', enemies: [{ name: 'Bandit', hp: 6, defense: 11, attackBonus: 2, damage: '1d4' }] },
            { rng: faces(20, [15, 5]) },
        );
        expect(enc.combatants[0].id).toBe('player');
        const check = resolvePlayerCheck(simpleLevelStrategy, campaign.player, { label: 'Attack', dc: 11 }, { rng: faces(20, [14]) });
        expect(playerAttack(enc, 'nobody', check).ok).toBe(false);
        const banditId = enc.combatants.find((c) => c.side === 'enemy').id;
        const hit = playerAttack(enc, banditId, check, { damage: '1d8', rng: faces(8, [6]) });
        expect(hit.ok).toBe(true);
        expect(hit.damage).toBe(6);
        expect(hit.summary).toContain('is down');
        enc = hit.encounter;
        expect(getEncounterOutcome(enc, campaign.player)).toBe('victory');
    });

    it('an enemy hit lowers the player HP', () => {
        const campaign = createDefaultCampaign({ title: 'Fight 2' });
        const enc = startEncounter(
            { playerName: 'Kael', enemies: [{ name: 'Wolf', hp: 8, attackBonus: 3, damage: '1d6' }] },
            { rng: faces(20, [1, 20]) },
        );
        expect(enc.combatants[0].name).toBe('Wolf');
        const out = npcAttack(enc, campaign.player, { playerDefense: 12, rng: faces(20, [15]) });
        expect(out.ok).toBe(true);
        expect(out.player.resources.hp).toBeLessThan(30);
        expect(out.encounter.turnIndex).toBe(1);
    });

    it('reads weapon dice from equipped mechanics', () => {
        expect(getWeaponDamage({ inventory: { items: [] } }).damage).toBe('1d4');
        const player = { inventory: { items: [{ name: 'Axe', category: 'weapon', equippedSlot: 'main', mechanics: 'Deals 1d8+1 slashing' }] } };
        expect(getWeaponDamage(player).damage).toBe('1d8+1');
    });
});

describe('shops', () => {
    it('buys and sells with exact currency changes', () => {
        const campaign = createDefaultCampaign({ title: 'Shop' });
        campaign.world.shops = [{ id: 'shop_smith', name: 'Smithy', nodeId: 'node_01', priceMultiplier: 1.5, stock: [{ name: 'Dagger', category: 'weapon', price: 10, quantity: 1 }] }];
        const bought = buyItem(campaign, 'shop_smith', 'Dagger');
        expect(bought.ok).toBe(true);
        expect(bought.campaign.player.resources.currency).toBe(20);
        expect(bought.campaign.world.shops[0].stock[0].quantity).toBe(0);
        expect(buyItem(bought.campaign, 'shop_smith', 'Dagger').ok).toBe(false);
        const sold = sellItem(bought.campaign, 'shop_smith', 'Dagger');
        expect(sold.campaign.player.resources.currency).toBe(27);
        expect(sold.campaign.player.inventory.items).toHaveLength(0);
    });
});

describe('party and travel', () => {
    it('companions follow the player and conditions tick on the road', () => {
        let campaign = campaignWithNpc();
        campaign.world.map.nodes.push({ id: 'node_02', name: 'Ridge', x: 60, y: 40, discovery: 'discovered', status: 'normal', localPoiIds: [], presentNpcIds: [] });
        campaign.world.map.edges.push({ id: 'edge_01', from: 'node_01', to: 'node_02', travelHours: 4, terrain: 'road', danger: 1 });
        const joined = joinParty(campaign, 'Mara');
        expect(joined.ok).toBe(true);
        campaign = joined.campaign;
        campaign.player.conditions = addCondition([], { name: 'Bleeding', hpPerHour: -1, durationHours: 2 });
        const trip = resolveTravel(campaign, 'node_02');
        expect(trip.ok).toBe(true);
        expect(trip.updatedCampaign.npcs.npc_mara.currentNodeId).toBe('node_02');
        expect(trip.updatedCampaign.player.resources.hp).toBe(28);
        expect(trip.updatedCampaign.player.conditions).toHaveLength(0);
    });
});

describe('group chats', () => {
    it('reads enabled group members from the SillyTavern context', () => {
        const prev = globalThis.SillyTavern;
        globalThis.SillyTavern = {
            getContext: () => ({
                groupId: 'g1',
                groups: [{ id: 'g1', members: ['mara.png', 'tov.png', 'off.png'], disabled_members: ['off.png'] }],
                characters: [{ avatar: 'mara.png', name: 'Mara' }, { avatar: 'tov.png', name: 'Tov' }, { avatar: 'off.png', name: 'Off' }],
            }),
        };
        try {
            expect(createSTBridge().getGroupMembers().map((m) => m.name)).toEqual(['Mara', 'Tov']);
        } finally {
            globalThis.SillyTavern = prev;
        }
    });

    it('adds group members as companions, creating memory books when needed', () => {
        const campaign = campaignWithNpc();
        const out = addGroupCompanions(campaign, [{ name: 'Mara' }, { name: 'Tov' }]);
        expect(out.notes).toHaveLength(2);
        expect(out.campaign.npcs.npc_tov.role).toBe('Companion');
        expect(out.campaign.player.party.map((m) => m.npcId)).toEqual(['npc_mara', 'npc_tov']);
        expect(validateCampaignState(out.campaign).value.player.party).toHaveLength(2);
    });
});

describe('map editor', () => {
    it('adds and links a location, refuses to remove the current one', () => {
        const campaign = createDefaultCampaign({ title: 'Map' });
        const added = addMapNode(campaign.world.map, { name: 'Old Mill', region: 'Heartlands', x: 20, y: 70 });
        expect(added.ok).toBe(true);
        const linked = addMapEdge(added.map, { from: 'node_01', to: added.nodeId, travelHours: 2 });
        expect(linked.ok).toBe(true);
        expect(addMapEdge(linked.map, { from: added.nodeId, to: 'node_01' }).ok).toBe(false);
        campaign.world.map = linked.map;
        expect(removeMapNode(campaign, 'node_01').ok).toBe(false);
        const removed = removeMapNode(campaign, added.nodeId);
        expect(removed.ok).toBe(true);
        expect(removed.campaign.world.map.edges).toHaveLength(0);
    });
});

describe('sidecar integration', () => {
    it('validates and applies feature ops, keeping Tier 0 and Tier 1 untouched', () => {
        const campaign = campaignWithNpc();
        const t0 = campaign.memory.cachedTier0;
        const t1 = campaign.memory.cachedTier1;
        const v = validateSidecarDelta({
            summary: 'A bandit ambush; Mara joins.',
            timeElapsedHours: 1,
            questOps: [{ op: 'start', title: 'Clear the Road', objectives: ['Defeat the bandits'] }],
            conditionOps: [{ op: 'add', name: 'Shaken', checkModifier: -1, durationHours: 2 }, { op: 'add' }],
            abilityOps: [{ op: 'learn', name: 'Shield Bash', energyCost: 2, checkBonus: 2 }],
            partyOps: [{ op: 'join', name: 'Mara' }, { op: 'join', name: 'Nobody' }],
            encounterOps: [{ op: 'start', enemies: [{ name: 'Bandit', hp: 7, damage: 'not dice' }] }],
            shopOps: [{ op: 'open', name: 'Toll House', stock: [{ name: 'Bread', category: 'consumable', price: 2 }] }],
        });
        expect(v.ok).toBe(true);
        expect(v.value.conditionOps).toHaveLength(1);
        const out = applyValidatedDelta(campaign, v.value);
        const next = out.updatedCampaign;
        expect(next.player.quests[0].title).toBe('Clear the Road');
        expect(next.player.conditions[0].hoursLeft).toBe(2);
        expect(next.player.abilities[0].name).toBe('Shield Bash');
        expect(next.player.party).toEqual([{ npcId: 'npc_mara', joinedDay: 1 }]);
        expect(next.world.encounter.combatants.map((c) => c.side).sort()).toEqual(['ally', 'enemy', 'player']);
        expect(next.world.encounter.combatants.find((c) => c.side === 'enemy').damage).toBe('1d6');
        expect(next.world.shops[0].nodeId).toBe('node_01');
        expect(next.memory.cachedTier0).toBe(t0);
        expect(next.memory.cachedTier1).toBe(t1);

        const tier3 = buildTier3EphemeralBlock(next);
        expect(tier3).toContain('active_quests: Clear the Road -> Defeat the bandits');
        expect(tier3).toContain('conditions: Shaken');
        expect(tier3).toContain('party: Mara');
        expect(tier3).toContain('encounter: round 1');
        expect(tier3).toContain('shops_here: Toll House: Bread 2');

        const roundTrip = validateCampaignState(JSON.parse(JSON.stringify(next)));
        expect(roundTrip.ok).toBe(true);
        expect(roundTrip.value.player.quests).toEqual(next.player.quests);
        expect(roundTrip.value.world.encounter).toEqual(next.world.encounter);
        expect(roundTrip.value.world.shops).toEqual(next.world.shops);
        expect(roundTrip.value.player.party).toEqual(next.player.party);
    });
});
