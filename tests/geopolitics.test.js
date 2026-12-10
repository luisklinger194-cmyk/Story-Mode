import { describe, expect, it } from 'vitest';
import {
    countCrossedIntervals,
    hasDueConflictTicks,
    processDueConflictTicks,
} from '../src/engine/conflicts.js';
import {
    diplomacyKey,
    evaluateJurisdictionStatus,
    getDiplomaticRelation,
    updateDiplomaticRelation,
} from '../src/engine/geopolitics.js';
import { evaluateContraband } from '../src/engine/inventory.js';
import { findShortestPath, previewTravel, resolveTravel } from '../src/engine/map-graph.js';
import { assemblePromptStack } from '../src/prompt/assembler.js';
import { executeEpochFlush } from '../src/prompt/epoch-flush.js';
import { createDefaultCampaign } from '../src/state/store.js';

function createRichGeopoliticsCampaign() {
    return createDefaultCampaign({
        title: 'Siege of Oakhaven',
        playerName: 'Kael',
        startingItems: [
            {
                id: 'item_focus',
                name: 'Unmarked Aether Lens',
                category: 'misc',
                quantity: 1,
                slots: 1,
                weight: 0.3,
                rarity: 'uncommon',
                legalityTags: ['unlicensed_aether'],
            },
        ],
        world: {
            seed: { genre: 'Dark Fantasy', tone: 'Political War', summary: 'Border cities under siege.' },
            powerSystem: {},
            polities: [
                {
                    id: 'pol_iron',
                    name: 'Iron Crown',
                    type: 'empire',
                    politicalSystem: 'Martial Regency',
                    stability: 70,
                    resources: 82,
                    capitalNodeId: 'node_01',
                    laws: [
                        {
                            id: 'law_blades',
                            category: 'weapons',
                            tag: 'concealed_weapon',
                            title: 'No Hidden Blades',
                            severity: 'confiscation',
                            summary: 'Blades must be peace-bonded.',
                        },
                    ],
                },
                {
                    id: 'pol_free',
                    name: 'Freehold of Oakhaven',
                    type: 'city_state',
                    politicalSystem: 'Merchant Council',
                    stability: 55,
                    resources: 60,
                    capitalNodeId: 'node_02',
                    laws: [],
                },
            ],
            diplomacy: {
                [diplomacyKey('pol_iron', 'pol_free')]: { relation: 'open_war', score: -80 },
            },
            conflicts: [
                {
                    id: 'conf_siege',
                    title: 'Siege of Oakhaven',
                    type: 'border_war',
                    aggressorId: 'pol_iron',
                    defenderId: 'pol_free',
                    targetNodeId: 'node_02',
                    segments: 6,
                    filled: 5,
                    tickIntervalDays: 7,
                    onCompleteEffects: [
                        { type: 'flip_node_owner', nodeId: 'node_02', newPolityId: 'pol_iron' },
                        {
                            type: 'impose_law',
                            polityId: 'pol_iron',
                            law: {
                                id: 'law_aether',
                                category: 'magic',
                                tag: 'unlicensed_aether',
                                title: 'Martial Aether Confiscation',
                                severity: 'imprisonment',
                                summary: 'All unlicensed Aether devices are banned under martial law.',
                            },
                        },
                        { type: 'close_edge', edgeId: 'edge_02' },
                        {
                            type: 'chronicle_entry',
                            text: 'Oakhaven fell to the Iron Crown; martial law declared and the East Bridge closed.',
                        },
                    ],
                },
            ],
            map: {
                currentNodeId: 'node_02',
                backdropUrl: null,
                nodes: [
                    {
                        id: 'node_01',
                        name: 'Iron Bastion',
                        region: 'Northmarch',
                        x: 20,
                        y: 35,
                        parentNodeId: null,
                        ownerPolityId: 'pol_iron',
                        discovery: 'discovered',
                        status: 'normal',
                        localPoiIds: [],
                        presentNpcIds: [],
                    },
                    {
                        id: 'node_02',
                        name: 'Oakhaven Market',
                        region: 'Heartlands',
                        x: 52,
                        y: 55,
                        parentNodeId: null,
                        ownerPolityId: 'pol_free',
                        discovery: 'discovered',
                        status: 'besieged',
                        localPoiIds: [],
                        presentNpcIds: [],
                    },
                    {
                        id: 'node_03',
                        name: 'Eastbridge Crossing',
                        region: 'Riverlands',
                        x: 82,
                        y: 45,
                        parentNodeId: null,
                        ownerPolityId: 'pol_free',
                        discovery: 'rumored',
                        status: 'normal',
                        localPoiIds: [],
                        presentNpcIds: [],
                    },
                    {
                        id: 'node_04',
                        name: 'Sunken Ruins',
                        region: 'Outer Marsh',
                        x: 78,
                        y: 82,
                        parentNodeId: null,
                        ownerPolityId: null,
                        discovery: 'unexplored',
                        status: 'ruined',
                        localPoiIds: [],
                        presentNpcIds: [],
                    },
                ],
                edges: [
                    {
                        id: 'edge_01',
                        from: 'node_01',
                        to: 'node_02',
                        travelHours: 8,
                        terrain: 'highway',
                        danger: 3,
                        closed: false,
                        borderCrossing: true,
                    },
                    {
                        id: 'edge_02',
                        from: 'node_02',
                        to: 'node_03',
                        travelHours: 6,
                        terrain: 'bridge',
                        danger: 2,
                        closed: false,
                        borderCrossing: false,
                    },
                    {
                        id: 'edge_03',
                        from: 'node_03',
                        to: 'node_04',
                        travelHours: 10,
                        terrain: 'marsh',
                        danger: 4,
                        closed: false,
                        borderCrossing: false,
                    },
                ],
            },
        },
    });
}

describe('Phase 3: Map Graph, Geopolitics, Laws & World-Altering Conflict Clocks', () => {
    it('fills a Conflict Clock on a calendar tick -> flips node owner, closes edge, imposes law, and flags previously legal item as contraband', async () => {
        const campaign = createRichGeopoliticsCampaign();

        // Initially at Oakhaven (Freehold, no laws) -> Unmarked Aether Lens is 100% LEGAL!
        const beforeStatus = evaluateJurisdictionStatus(campaign);
        expect(beforeStatus.polity?.id).toBe('pol_free');
        expect(beforeStatus.contraband.violations).toHaveLength(0);
        expect(beforeStatus.heatLevel).toBe('clear');

        // Advance calendar from Day 1 -> Day 8 (crosses 7-day tickIntervalDays boundary)
        expect(countCrossedIntervals(1, 8, 7)).toBe(1);
        expect(hasDueConflictTicks(campaign, 1, 8)).toBe(true);

        const shifted = structuredClone(campaign);
        shifted.calendar.day = 8;
        const result = processDueConflictTicks(shifted, 1, 8);

        expect(result.completedConflicts).toHaveLength(1);
        const next = result.updatedCampaign;

        // 1. Map node owner automatically flipped from pol_free -> pol_iron
        const oakhaven = next.world.map.nodes.find((n) => n.id === 'node_02');
        expect(oakhaven?.ownerPolityId).toBe('pol_iron');

        // 2. Edge edge_02 automatically closed (blocking travel from Oakhaven -> Eastbridge!)
        const closedEdge = next.world.map.edges.find((e) => e.id === 'edge_02');
        expect(closedEdge?.closed).toBe(true);
        const blockedRoute = findShortestPath(next.world.map, 'node_02', 'node_03');
        expect(blockedRoute.reachable).toBe(false);

        // 3. New law imposed on pol_iron -> previously legal Aether Lens is IMMEDIATELY flagged as contraband!
        const ironPol = next.world.polities.find((p) => p.id === 'pol_iron');
        const contraband = evaluateContraband(next.player.inventory, ironPol?.laws);
        expect(contraband.violations).toHaveLength(1);
        expect(contraband.violations[0].itemName).toBe('Unmarked Aether Lens');
        expect(contraband.highestSeverity).toBe('imprisonment');

        const afterStatus = evaluateJurisdictionStatus(next);
        expect(afterStatus.heatLevel).toBe('wanted');
        expect(afterStatus.hudTone).toBe('danger');

        // 4. Chronicle entry appended AND Tier 3 ephemeral prompt reflects new contraband alert!
        expect(next.memory.globalChronicle.some((c) => c.summary.includes('Oakhaven fell'))).toBe(true);
        const promptStack = assemblePromptStack(next, [{ role: 'user', content: 'Walk into the square.' }]);
        expect(promptStack.tier3Text).toContain('Unmarked Aether Lens violates "Martial Aether Confiscation"');
        expect(promptStack.tier3Text).toContain('heat: wanted');
    });

    it('resolves multi-hop travel, updates Fog of War discovery, previews destination laws, and triggers Epoch Flush', async () => {
        const campaign = createRichGeopoliticsCampaign();

        // Preview travel from Oakhaven (node_02) -> Eastbridge (node_03)
        const preview = previewTravel(campaign, 'node_03');
        expect(preview.route.reachable).toBe(true);
        expect(preview.route.totalHours).toBe(6);

        // Resolve travel to Eastbridge -> discovers node_03 & reveals adjacent unexplored node_04 as rumored!
        const traveled = resolveTravel(campaign, 'node_03');
        expect(traveled.ok).toBe(true);
        if (!traveled.ok) return;

        expect(traveled.triggerEpochFlush).toBe(true);
        const moved = traveled.updatedCampaign;
        expect(moved.world.map.currentNodeId).toBe('node_03');
        expect(moved.world.map.nodes.find((n) => n.id === 'node_03')?.discovery).toBe('discovered');
        expect(moved.world.map.nodes.find((n) => n.id === 'node_04')?.discovery).toBe('rumored');
        expect(moved.calendar.hour).toBe(14); // 08:00 + 6h

        // Execute Travel-triggered Epoch Flush -> Tier 1 updates active region to Eastbridge while Tier 0 stays frozen
        const flushed = await executeEpochFlush({
            campaign: moved,
            reason: 'travel',
            allowDeterministicFallback: true,
        });
        expect(flushed.ok).toBe(true);
        if (flushed.ok) {
            expect(flushed.updatedCampaign.memory.cachedTier0).toBe(campaign.memory.cachedTier0);
            expect(flushed.updatedCampaign.memory.cachedTier1).toContain('Eastbridge Crossing');
        }
    });

    it('maintains canonical symmetric diplomacy keys regardless of polity argument order', () => {
        expect(diplomacyKey('pol_z', 'pol_a')).toBe('pol_a::pol_z');
        expect(diplomacyKey('pol_a', 'pol_z')).toBe('pol_a::pol_z');

        let dip = updateDiplomaticRelation({}, 'pol_iron', 'pol_free', { score: -75 });
        expect(getDiplomaticRelation(dip, 'pol_free', 'pol_iron')).toEqual({
            key: 'pol_free::pol_iron',
            relation: 'open_war',
            score: -75,
        });
        dip = updateDiplomaticRelation(dip, 'pol_free', 'pol_iron', { scoreDelta: 110 });
        expect(getDiplomaticRelation(dip, 'pol_iron', 'pol_free').relation).toBe('trade');
    });
});
