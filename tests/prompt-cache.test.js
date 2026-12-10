import { describe, expect, it } from 'vitest';
import { createSeededRng } from '../src/engine/dice.js';
import { addItem } from '../src/engine/inventory.js';
import { simpleLevelStrategy } from '../src/engine/progression/simple-level.js';
import {
    assemblePromptStack,
    buildTier0Prompt,
    buildTier1Prompt,
    canonicalSerialize,
    parseCyoaChoices,
} from '../src/prompt/assembler.js';
import { applyValidatedDelta } from '../src/prompt/sidecar.js';
import { createDefaultCampaign } from '../src/state/store.js';

describe('4-Tier Prompt-Cache Assembler', () => {
    it('keeps Tier 0, Tier 1, and prior Tier 2 turns 100% byte-identical across 10 mutating turns', () => {
        let campaign = createDefaultCampaign({
            title: 'Ashes of the Iron Crown',
            playerName: 'Kael',
            playMode: 'ttrpg',
            startingItems: [
                {
                    id: 'item_dagger',
                    name: 'Ashen Sigil Dagger',
                    category: 'weapon',
                    equippedSlot: 'main_hand',
                    quantity: 1,
                    slots: 1,
                    weight: 0.5,
                    rarity: 'rare',
                    mechanics: '+2 Combat',
                    legalityTags: ['concealed_weapon'],
                },
            ],
        });

        const rng = createSeededRng(4242);
        const baselineTier0 = campaign.memory.cachedTier0;
        const baselineTier1 = campaign.memory.cachedTier1;
        expect(baselineTier0.length).toBeGreaterThan(50);
        expect(baselineTier1.length).toBeGreaterThan(20);

        /** @type {Array<{ role: string, content: string }>} */
        const chatHistory = [];
        /** @type {string[]} */
        const tier0Snapshots = [];
        /** @type {string[]} */
        const tier1Snapshots = [];

        for (let turn = 1; turn <= 10; turn += 1) {
            // Roll a deterministic check for this turn
            const check = simpleLevelStrategy.resolveCheck(
                campaign.player,
                { label: `Turn ${turn} Maneuver`, dc: 12, traitApplied: turn % 2 === 0 },
                { rng },
            );

            chatHistory.push({ role: 'user', content: `Player turn ${turn} action.` });
            const historyBeforeAssemble = structuredClone(chatHistory);

            const assembled = assemblePromptStack(
                campaign,
                chatHistory,
                { pendingRoll: check },
                { cacheControlMode: 'none' },
            );

            tier0Snapshots.push(assembled.tier0Text);
            tier1Snapshots.push(assembled.tier1Text);

            // Tier 0 & Tier 1 MUST be byte-identical to initial frozen/epoch-locked strings
            expect(assembled.tier0Text).toBe(baselineTier0);
            expect(assembled.tier1Text).toBe(baselineTier1);
            expect(assembled.messages[0].content).toBe(baselineTier0);
            expect(assembled.messages[1].content).toBe(baselineTier1);

            // Original chatHistory array must NEVER be mutated
            expect(chatHistory).toEqual(historyBeforeAssemble);

            // Prior Tier 2 turns (M_0 .. M_n-1) must sit cleanly between Tier 1 and Tier 3
            const tier2Slice = assembled.messages.slice(2, assembled.messages.length - 2);
            expect(tier2Slice).toEqual(chatHistory.slice(0, -1));

            // Tier 3 ephemeral block must be immediately before the latest user message (Depth 0)
            const tier3Msg = assembled.messages[assembled.messages.length - 2];
            const latestUserMsg = assembled.messages[assembled.messages.length - 1];
            expect(tier3Msg.role).toBe('system');
            expect(tier3Msg.content).toContain('=== TIER 3: LIVE TURN STATE (EPHEMERAL) ===');
            expect(tier3Msg.content).toContain(check.mechanicalSummary);
            expect(tier3Msg.content).toContain(`HP ${campaign.player.resources.hp}/`);
            expect(tier3Msg.content).toContain('contraband_alerts:');
            expect(latestUserMsg).toEqual({ role: 'user', content: `Player turn ${turn} action.` });

            // Tier 0 & Tier 1 MUST NOT contain live per-turn dice rolls or HP diffs
            expect(assembled.tier0Text).not.toContain(check.mechanicalSummary);
            expect(assembled.tier1Text).not.toContain(check.mechanicalSummary);

            // Append GM reply & mutate HP, Currency, Inventory, Calendar, Volatile Deltas every turn
            chatHistory.push({ role: 'assistant', content: `GM narrates turn ${turn} outcome.` });
            const deltaApplied = applyValidatedDelta(
                campaign,
                {
                    resourceDeltas: { hp: turn % 2 === 0 ? -2 : 1, currency: turn * 3, energy: -1 },
                    inventoryOps: [
                        {
                            op: 'add',
                            item: {
                                name: `Relic Shard ${turn}`,
                                category: 'misc',
                                quantity: 1,
                                slots: 0.5,
                                weight: 0.2,
                                rarity: 'common',
                            },
                        },
                    ],
                    npcDeltas:
                        turn === 4
                            ? [
                                  {
                                      npcId: 'npc_stranger',
                                      name: 'Hooded Courier',
                                      role: 'Informant',
                                      summary: 'Slipped a coded note at the tavern.',
                                  },
                              ]
                            : [],
                    timeElapsedHours: 2,
                    summary: `Turn ${turn} state shifted.`,
                },
                { messageIndex: chatHistory.length - 1, pendingRollSummary: check.mechanicalSummary },
            );
            campaign = deltaApplied.updatedCampaign;
        }

        // Verify all 10 captured Tier 0 and Tier 1 prefixes are 100% byte-identical
        expect(new Set(tier0Snapshots).size).toBe(1);
        expect(new Set(tier1Snapshots).size).toBe(1);
        expect(campaign.memory.turnsSinceFlush).toBe(10);
        // Verify unexpected mid-epoch NPC stub appears in Tier 3, NOT Tier 1
        const finalStack = assemblePromptStack(campaign, chatHistory);
        expect(finalStack.tier3Text).toContain('Hooded Courier');
        expect(finalStack.tier1Text).not.toContain('Hooded Courier');
    });

    it('produces byte-identical Tier 0 & Tier 1 regardless of object key insertion order', () => {
        const a = canonicalSerialize({ z: 1, a: { d: 4, b: 2 }, m: [3, 1, 2] });
        const b = canonicalSerialize({ m: [3, 1, 2], a: { b: 2, d: 4 }, z: 1 });
        expect(a).toBe(b);

        const campA = createDefaultCampaign({ title: 'Key Order Test', playerName: 'Aria' });
        const campB = structuredClone(campA);
        // Reconstruct seed & polities with reversed key order
        campB.world.seed = {
            summary: campA.world.seed.summary,
            tone: campA.world.seed.tone,
            genre: campA.world.seed.genre,
        };
        campB.world.polities = [
            {
                laws: campA.world.polities[0].laws,
                capitalNodeId: campA.world.polities[0].capitalNodeId,
                resources: campA.world.polities[0].resources,
                stability: campA.world.polities[0].stability,
                politicalSystem: campA.world.polities[0].politicalSystem,
                type: campA.world.polities[0].type,
                name: campA.world.polities[0].name,
                id: campA.world.polities[0].id,
            },
        ];

        expect(buildTier0Prompt(campA)).toBe(buildTier0Prompt(campB));
        expect(buildTier1Prompt(campA)).toBe(buildTier1Prompt(campB));
    });

    it('attaches explicit Anthropic ephemeral cache_control breakpoints when enabled', () => {
        const campaign = createDefaultCampaign({ title: 'Cache Breakpoint Test' });
        const history = [
            { role: 'user', content: 'Turn 1 user' },
            { role: 'assistant', content: 'Turn 1 gm' },
            { role: 'user', content: 'Turn 2 user' },
        ];
        const stack = assemblePromptStack(campaign, history, {}, { cacheControlMode: 'anthropic' });

        expect(stack.messages[0].content).toEqual([
            { type: 'text', text: stack.tier0Text, cache_control: { type: 'ephemeral' } },
        ]);
        expect(stack.messages[1].content).toEqual([
            { type: 'text', text: stack.tier1Text, cache_control: { type: 'ephemeral' } },
        ]);
        expect(stack.breakpoints.tier2MovingIndex).toBe(3);
        expect(stack.messages[3].content[0].cache_control).toEqual({ type: 'ephemeral' });
        // Tier 3 must remain uncached plain text
        expect(typeof stack.messages[4].content).toBe('string');
    });

    it('respects NPC information asymmetry in Tier 1 (never leaks secretsHeld)', () => {
        const campaign = createDefaultCampaign({
            title: 'Asymmetry Test',
            npcs: {
                npc_krell: {
                    npcId: 'npc_krell',
                    name: 'Inquisitor Krell',
                    role: 'Magistrate',
                    currentNodeId: 'node_01',
                    status: 'alive',
                    relationship: { trust: -10, fear: 5, affinity: -20 },
                    knownFacts: ['Believes player is a merchant.'],
                    secretsHeld: ['SECRET: Skimming tariffs for rebels!'],
                    episodicHistory: [],
                },
            },
        });
        const tier1 = buildTier1Prompt(campaign);
        expect(tier1).toContain('Believes player is a merchant.');
        expect(tier1).not.toContain('Skimming tariffs');
    });

    it('parses CYOA <choices> blocks cleanly', () => {
        const raw =
            'The gatehouse looms ahead.\n<choices>\n1. Bribe the sergeant\n- Slip through the drain\n* Demand an audience\n</choices>';
        const parsed = parseCyoaChoices(raw);
        expect(parsed.hasChoices).toBe(true);
        expect(parsed.choices).toEqual([
            'Bribe the sergeant',
            'Slip through the drain',
            'Demand an audience',
        ]);
        expect(parsed.cleanedText).toBe('The gatehouse looms ahead.');
    });

    it('flags newly added contraband inside Tier 3 without touching Tier 0 or Tier 1', () => {
        const camp = createDefaultCampaign({ title: 'Contraband Check' });
        const beforeT0 = camp.memory.cachedTier0;
        const beforeT1 = camp.memory.cachedTier1;
        const added = addItem(camp.player.inventory, {
            name: 'Hidden Stiletto',
            category: 'weapon',
            legalityTags: ['concealed_weapon'],
        });
        expect(added.ok).toBe(true);
        if (added.ok) camp.player.inventory = added.updatedInventory;

        const stack = assemblePromptStack(camp, [{ role: 'user', content: 'Approach the gate.' }]);
        expect(stack.tier0Text).toBe(beforeT0);
        expect(stack.tier1Text).toBe(beforeT1);
        expect(stack.tier3Text).toContain('Hidden Stiletto violates "Gate Weapons Ban"');
    });
});
