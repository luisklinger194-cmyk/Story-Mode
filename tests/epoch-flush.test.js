import { describe, expect, it, vi } from 'vitest';
import { assemblePromptStack } from '../src/prompt/assembler.js';
import { executeEpochFlush, shouldTriggerEpochFlush } from '../src/prompt/epoch-flush.js';
import { applyValidatedDelta } from '../src/prompt/sidecar.js';
import { createDefaultCampaign } from '../src/state/store.js';

describe('Epoch Flush & Compaction Pipeline', () => {
    it('folds 12 turns of volatileDeltas into NPC Memory Books & Chronicle, resets counters, rebuilds Tier 1, keeps Tier 0 frozen, and creates a Checkpoint', async () => {
        let campaign = createDefaultCampaign({
            title: 'Epoch Compaction Saga',
            playerName: 'Kael',
            npcs: {
                npc_krell: {
                    npcId: 'npc_krell',
                    name: 'Inquisitor Krell',
                    role: 'Magistrate',
                    currentNodeId: 'node_01',
                    knownFacts: ['Suspects southern travelers.'],
                    secretsHeld: ['Secretly owes money to dock smugglers.'],
                    episodicHistory: Array.from({ length: 11 }, (_, i) => ({
                        day: 1,
                        summary: `Prior inspection #${i + 1}`,
                    })),
                },
            },
        });

        const frozenTier0 = campaign.memory.cachedTier0;
        const initialTier1 = campaign.memory.cachedTier1;
        /** @type {Array<{ role: string, content: string }>} */
        const chatMessages = [];

        // Simulate 12 turns of gameplay accumulating volatileDeltas
        for (let turn = 1; turn <= 12; turn += 1) {
            chatMessages.push({ role: 'user', content: `Turn ${turn} player action.` });
            chatMessages.push({ role: 'assistant', content: `Turn ${turn} GM narration.` });

            const applied = applyValidatedDelta(
                campaign,
                {
                    resourceDeltas: { currency: turn % 2 === 0 ? -2 : 5 },
                    npcDeltas:
                        turn === 5
                            ? [
                                  {
                                      npcId: 'npc_stranger',
                                      name: 'Lantern Runner',
                                      role: 'Spy',
                                      addedFact: 'Traded cipher key with Kael.',
                                      summary: 'Passed a cipher key near the well.',
                                  },
                              ]
                            : turn <= 3
                              ? [
                                    {
                                        npcId: 'npc_krell',
                                        trustDelta: -2,
                                        addedFact: `Logged Kael on turn ${turn}.`,
                                        summary: `Questioned Kael during turn ${turn}.`,
                                    },
                                ]
                              : [],
                    timeElapsedHours: 2,
                    summary: `Turn ${turn} event resolved.`,
                },
                { messageIndex: chatMessages.length - 1 },
            );
            campaign = applied.updatedCampaign;

            if (turn < 12) {
                expect(shouldTriggerEpochFlush(campaign, { epochTurnLimit: 12 }).triggered).toBe(false);
                // Tier 0 & Tier 1 MUST stay 100% byte-identical before flush!
                expect(campaign.memory.cachedTier0).toBe(frozenTier0);
                expect(campaign.memory.cachedTier1).toBe(initialTier1);
            }
        }

        // Turn 12 crosses threshold!
        const checkTrigger = shouldTriggerEpochFlush(campaign, { epochTurnLimit: 12 });
        expect(checkTrigger.triggered).toBe(true);
        expect(campaign.memory.turnsSinceFlush).toBe(12);
        expect(campaign.npcs.npc_stranger).toBeUndefined(); // Still only a stub before flush!

        const mockCompactor = vi.fn(async () =>
            JSON.stringify({
                chronicleSummary:
                    'Kael endured repeated inspections by Inquisitor Krell and obtained a cipher key from the Lantern Runner.',
            }),
        );

        const flushed = await executeEpochFlush({
            campaign,
            chatMessages,
            generateRaw: mockCompactor,
            settings: { slidingWindowTurns: 6, sidecarTimeoutMs: 5000 },
            reason: 'turn_threshold',
        });

        expect(flushed.ok).toBe(true);
        if (!flushed.ok) return;

        const next = flushed.updatedCampaign;
        // 1. Tier 0 MUST remain 100% byte-identical
        expect(next.memory.cachedTier0).toBe(frozenTier0);
        // 2. Tier 1 rebuilt with promoted NPC & chronicle, without leaking secretsHeld
        expect(next.memory.cachedTier1).not.toBe(initialTier1);
        expect(next.memory.cachedTier1).toContain('Lantern Runner');
        expect(next.memory.cachedTier1).toContain('obtained a cipher key');
        expect(next.memory.cachedTier1).not.toContain('owes money to dock smugglers');
        // 3. Counters reset & epoch incremented
        expect(next.memory.turnsSinceFlush).toBe(0);
        expect(next.memory.volatileDeltas).toEqual([]);
        expect(next.memory.epochCounter).toBe(2);
        // 4. Sliding verbatim window preserved (24 msgs - 6 kept = flushed up to index 17)
        expect(next.memory.lastFlushedMessageIndex).toBe(17);
        const postFlushStack = assemblePromptStack(next, chatMessages);
        expect(postFlushStack.stats.tier2Count).toBe(6);
        // 5. Mid-epoch NPC stub promoted & Krell's episodicHistory compressed to <= 12
        expect(flushed.promotedNpcIds).toEqual(['npc_stranger']);
        expect(next.npcs.npc_stranger.name).toBe('Lantern Runner');
        expect(next.npcs.npc_krell.episodicHistory.length).toBeLessThanOrEqual(12);
        // 6. Chronicle appended & automatic Checkpoint created
        expect(next.memory.globalChronicle).toHaveLength(1);
        expect(next.checkpoints).toHaveLength(1);
        expect(next.checkpoints[0].epoch).toBe(1);
    });

    it('fails gracefully without corrupting state when compactor LLM errors', async () => {
        const campaign = createDefaultCampaign({ title: 'Compactor Fail Test' });
        campaign.memory.turnsSinceFlush = 12;
        const snapshotBefore = JSON.stringify(campaign);

        const res = await executeEpochFlush({
            campaign,
            chatMessages: [{ role: 'user', content: 'hi' }],
            generateRaw: async () => {
                throw new Error('502 Bad Gateway');
            },
            allowDeterministicFallback: false,
        });

        expect(res.ok).toBe(false);
        expect(JSON.stringify(campaign)).toBe(snapshotBefore);
    });
});
