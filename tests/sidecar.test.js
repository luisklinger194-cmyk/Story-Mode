import { describe, expect, it, vi } from 'vitest';
import { applyValidatedDelta, extractTurnDelta } from '../src/prompt/sidecar.js';
import { createDefaultCampaign } from '../src/state/store.js';

describe('Async Sidecar Delta Extractor & Graceful Fallback', () => {
    const sampleTurns = [
        { role: 'user', content: 'I buy a torch for 5 gold and climb the tower.' },
        { role: 'assistant', content: 'You lose your footing slightly (-3 HP) and claim a torch.' },
    ];

    it('extracts fenced JSON deltas cleanly and applies clamped mutations without touching Tier 0/1', async () => {
        const campaign = createDefaultCampaign({ title: 'Sidecar Valid Test' });
        const beforeT0 = campaign.memory.cachedTier0;
        const beforeT1 = campaign.memory.cachedTier1;

        const generateRaw = vi.fn(async () => {
            return [
                'Here is the extracted state update:',
                '```json',
                JSON.stringify({
                    resourceDeltas: { hp: -3, currency: -5 },
                    inventoryOps: [
                        { op: 'add', item: { name: 'Pitch Torch', category: 'misc', quantity: 1 } },
                    ],
                    progressionOps: { milestone: true, reason: 'Reached watchtower summit' },
                    timeElapsedHours: 1,
                    summary: 'Bought Pitch Torch and climbed tower.',
                }),
                '```',
            ].join('\n');
        });

        const res = await extractTurnDelta({
            campaign,
            recentTurns: sampleTurns,
            generateRaw,
            timeoutMs: 2000,
        });

        expect(res.ok).toBe(true);
        if (!res.ok) return;

        const applied = applyValidatedDelta(campaign, res.delta, { messageIndex: 1 });
        expect(applied.updatedCampaign.player.resources.hp).toBe(27);
        expect(applied.updatedCampaign.player.resources.currency).toBe(30);
        expect(applied.updatedCampaign.player.inventory.items[0].name).toBe('Pitch Torch');
        expect(applied.updatedCampaign.player.progression.milestones.current).toBe(1);
        expect(applied.updatedCampaign.calendar.hour).toBe(9);
        expect(applied.updatedCampaign.memory.cachedTier0).toBe(beforeT0);
        expect(applied.updatedCampaign.memory.cachedTier1).toBe(beforeT1);
    });

    it('fails gracefully on API rejection without throwing or mutating state, and recovers on retry', async () => {
        const campaign = createDefaultCampaign({ title: 'Sidecar Error Test' });
        const snapshotBefore = JSON.stringify(campaign);

        let attempts = 0;
        const flakyGenerate = vi.fn(async () => {
            attempts += 1;
            if (attempts === 1) {
                throw new Error('HTTP 503 Backend Unavailable');
            }
            return JSON.stringify({ resourceDeltas: { currency: 12 }, summary: 'Found coin purse.' });
        });

        const failed = await extractTurnDelta({
            campaign,
            recentTurns: sampleTurns,
            generateRaw: flakyGenerate,
        });
        expect(failed.ok).toBe(false);
        expect(JSON.stringify(campaign)).toBe(snapshotBefore);
        if (failed.ok) return;
        expect(failed.error).toContain('HTTP 503');

        // Retry using returned retryPayload
        const retried = await extractTurnDelta({
            campaign,
            recentTurns: failed.retryPayload.recentTurns,
            generateRaw: flakyGenerate,
        });
        expect(retried.ok).toBe(true);
        if (retried.ok) {
            expect(retried.delta.resourceDeltas.currency).toBe(12);
        }
    });

    it('fails gracefully when sidecar LLM times out', async () => {
        const campaign = createDefaultCampaign({ title: 'Sidecar Timeout Test' });
        const slowGenerate = vi.fn(
            () =>
                new Promise((resolve) => {
                    setTimeout(() => resolve('{}'), 500);
                }),
        );

        const res = await extractTurnDelta({
            campaign,
            recentTurns: sampleTurns,
            generateRaw: slowGenerate,
            timeoutMs: 60,
        });
        expect(res.ok).toBe(false);
        if (!res.ok) {
            expect(res.error).toContain('timed out');
        }
    });

    it('rejects unparseable prose and invalid field types without corrupting campaign state', async () => {
        const campaign = createDefaultCampaign({ title: 'Sidecar Corrupt Test' });

        const garbageRes = await extractTurnDelta({
            campaign,
            recentTurns: sampleTurns,
            generateRaw: async () => 'Sorry, I cannot comply with JSON formatting today.',
        });
        expect(garbageRes.ok).toBe(false);

        const badTypesRes = await extractTurnDelta({
            campaign,
            recentTurns: sampleTurns,
            generateRaw: async () =>
                JSON.stringify({
                    resourceDeltas: { hp: 'not_a_number' },
                    timeElapsedHours: -10,
                }),
        });
        expect(badTypesRes.ok).toBe(false);
        if (!badTypesRes.ok) {
            expect(badTypesRes.error).toContain('validation failed');
        }
    });
});
