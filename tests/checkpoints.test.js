import { describe, expect, it } from 'vitest';
import { processDueConflictTicks } from '../src/engine/conflicts.js';
import { addItem, removeItem } from '../src/engine/inventory.js';
import { addKnownFact } from '../src/engine/memory-books.js';
import {
    buildCheckpointTree,
    computeCheckpointDiff,
    createCheckpoint,
    forkCampaignFromCheckpoint,
    rewindToCheckpoint,
} from '../src/state/checkpoints.js';
import { createDefaultCampaign } from '../src/state/store.js';

function createCheckpointScenario() {
    return createDefaultCampaign({
        title: 'Branching Crown',
        playerName: 'Kael',
        startingItems: [
            {
                id: 'item_pass',
                name: 'Transit Pass',
                category: 'key',
                quantity: 1,
                slots: 1,
                weight: 0.1,
                rarity: 'common',
            },
        ],
        world: {
            seed: { genre: 'Dark Fantasy', tone: 'Political', summary: 'War at the river gate.' },
            powerSystem: {},
            polities: [
                { id: 'pol_iron', name: 'Iron Crown', type: 'empire', stability: 70, resources: 80, laws: [] },
                { id: 'pol_free', name: 'Oakhaven', type: 'city_state', stability: 60, resources: 60, laws: [] },
            ],
            diplomacy: { 'pol_free::pol_iron': { relation: 'open_war', score: -80 } },
            conflicts: [
                {
                    id: 'conf_siege',
                    title: 'Siege of Oakhaven',
                    segments: 6,
                    filled: 5,
                    tickIntervalDays: 7,
                    onCompleteEffects: [
                        { type: 'flip_node_owner', nodeId: 'node_01', newPolityId: 'pol_iron' },
                        {
                            type: 'impose_law',
                            polityId: 'pol_iron',
                            law: { tag: 'curfew', title: 'Martial Curfew', severity: 'imprisonment' },
                        },
                        { type: 'close_edge', edgeId: 'edge_01' },
                    ],
                },
            ],
            map: {
                currentNodeId: 'node_01',
                backdropUrl: null,
                nodes: [
                    {
                        id: 'node_01',
                        name: 'Oakhaven Market',
                        region: 'Heartlands',
                        x: 50,
                        y: 50,
                        ownerPolityId: 'pol_free',
                        discovery: 'discovered',
                        status: 'besieged',
                    },
                    {
                        id: 'node_02',
                        name: 'River Watch',
                        region: 'Heartlands',
                        x: 80,
                        y: 50,
                        ownerPolityId: 'pol_free',
                        discovery: 'discovered',
                        status: 'normal',
                    },
                ],
                edges: [
                    {
                        id: 'edge_01',
                        from: 'node_01',
                        to: 'node_02',
                        travelHours: 4,
                        danger: 2,
                        closed: false,
                        borderCrossing: false,
                    },
                ],
            },
        },
        npcs: {
            npc_krell: {
                npcId: 'npc_krell',
                name: 'Inquisitor Krell',
                role: 'Magistrate',
                currentNodeId: 'node_01',
                status: 'alive',
                relationship: { trust: 0, fear: 0, affinity: 0, debts: [] },
                knownFacts: ['Met Kael at dawn.'],
                secretsHeld: ['Secret tariff ledger.'],
                episodicHistory: [{ day: 1, summary: 'Brief greeting.' }],
            },
        },
    });
}

describe('Phase 4: Branching Checkpoints, State-Diff Preview, Rewind & Fork', () => {
    it('rewinds to an earlier checkpoint restoring exact inventory, map ownership, closed edges, conflict clocks, and NPC memory books', () => {
        const base = createCheckpointScenario();
        const frozenTier0 = base.memory.cachedTier0;

        // Capture Checkpoint 1 at message #2
        const chk1Res = createCheckpoint(base, {
            messageIndex: 2,
            label: 'Before Siege Fall',
        });
        let evolved = chk1Res.updatedCampaign;
        const chk1Id = chk1Res.checkpoint.checkpointId;

        // Mutate inventory (remove Transit Pass, add Stolen Seal), trigger Siege completion on Day 8, evolve NPC book
        evolved.player.inventory = removeItem(evolved.player.inventory, 'item_pass', 1).updatedInventory;
        const added = addItem(evolved.player.inventory, {
            id: 'item_seal',
            name: 'Stolen Crown Seal',
            category: 'key',
        });
        if (added.ok) evolved.player.inventory = added.updatedInventory;
        evolved.player.resources.hp = 12;
        evolved.player.resources.currency = 5;
        evolved.npcs.npc_krell = addKnownFact(evolved.npcs.npc_krell, 'Arrested Kael after siege.');
        evolved.npcs.npc_krell.relationship.trust = -60;
        evolved.calendar.day = 8;
        evolved = processDueConflictTicks(evolved, 1, 8).updatedCampaign;

        // Confirm world changed dramatically
        expect(evolved.world.map.nodes[0].ownerPolityId).toBe('pol_iron');
        expect(evolved.world.map.edges[0].closed).toBe(true);
        expect(evolved.world.conflicts[0].filled).toBe(6);
        expect(evolved.world.conflicts[0].completed).toBe(true);
        expect(evolved.player.inventory.items.map((i) => i.id)).toEqual(['item_seal']);

        // Compute State-Diff Preview before rewinding
        const diff = computeCheckpointDiff(evolved, chk1Res.checkpoint);
        expect(diff.calendarDiff).toEqual({ fromDay: 8, toDay: 1 });
        expect(diff.inventoryDiff.itemsRestored).toContain('Transit Pass (x1)');
        expect(diff.inventoryDiff.itemsDropped).toContain('Stolen Crown Seal (x1)');
        expect(diff.mapOwnerDiffs).toHaveLength(1);
        expect(diff.mapOwnerDiffs[0]).toMatchObject({ fromPolity: 'pol_iron', toPolity: 'pol_free' });
        expect(diff.conflictDiffs[0]).toMatchObject({ fromFilled: 6, toFilled: 5 });
        expect(diff.npcDiffs[0]).toMatchObject({ npcId: 'npc_krell', fromFacts: 2, toFacts: 1 });

        // Execute exact Rewind
        const rewound = rewindToCheckpoint(evolved, chk1Id);
        expect(rewound.ok).toBe(true);
        if (!rewound.ok) return;

        const restored = rewound.updatedCampaign;
        expect(restored.calendar.day).toBe(1);
        expect(restored.player.resources.hp).toBe(30);
        expect(restored.player.resources.currency).toBe(35);
        expect(restored.player.inventory.items.map((i) => i.id)).toEqual(['item_pass']);
        expect(restored.world.map.nodes[0].ownerPolityId).toBe('pol_free');
        expect(restored.world.map.edges[0].closed).toBe(false);
        expect(restored.world.conflicts[0].filled).toBe(5);
        expect(restored.world.conflicts[0].completed).toBeFalsy();
        expect(restored.world.polities[0].laws).toHaveLength(0);
        expect(restored.npcs.npc_krell.knownFacts).toEqual(['Met Kael at dawn.']);
        expect(restored.npcs.npc_krell.relationship.trust).toBe(0);
        expect(restored.memory.cachedTier0).toBe(frozenTier0);
        expect(restored.memory.cachedTier1).not.toContain('Arrested Kael after siege.');
    });

    it('builds a branching checkpoint tree and forks an isolated campaign branch without mutating original', () => {
        let camp = createCheckpointScenario();
        const c1 = createCheckpoint(camp, { label: 'Root Dawn', messageIndex: 1 });
        camp = c1.updatedCampaign;
        const c2 = createCheckpoint(camp, { label: 'Main Path Day 2', messageIndex: 4 });
        camp = c2.updatedCampaign;

        // Rewind to c1 and create an alternate branch c3
        const rew = rewindToCheckpoint(camp, c1.checkpoint.checkpointId);
        expect(rew.ok).toBe(true);
        if (!rew.ok) return;
        const c3 = createCheckpoint(rew.updatedCampaign, {
            label: 'Alt Smuggler Path',
            messageIndex: 4,
            branchName: 'smuggler',
        });
        camp = c3.updatedCampaign;

        const tree = buildCheckpointTree(camp.checkpoints);
        expect(tree).toHaveLength(3);
        expect(tree[0].isBranchPoint).toBe(true);
        expect(tree[1].depth).toBe(1);
        expect(tree[2].depth).toBe(1);

        const forked = forkCampaignFromCheckpoint(camp, c1.checkpoint.checkpointId, {
            branchName: 'what_if',
        });
        expect(forked.ok).toBe(true);
        if (forked.ok) {
            expect(forked.forkedCampaign.campaignId).not.toBe(camp.campaignId);
            expect(forked.forkedCampaign.title).toContain('what_if');
            expect(forked.forkedCampaign.checkpoints).toHaveLength(1);
        }
    });
});
