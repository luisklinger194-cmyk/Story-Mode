import { describe, expect, it } from 'vitest';
import { assemblePromptStack } from '../src/prompt/assembler.js';
import { executeEpochFlush } from '../src/prompt/epoch-flush.js';
import { requestMapBackdrop, requestNpcPortrait } from '../src/prompt/media.js';
import { extractTurnDelta } from '../src/prompt/sidecar.js';
import { computeCacheTelemetry, createTelemetryMonitor } from '../src/prompt/telemetry.js';
import { createMockSTAdapter } from '../src/st-bridge.js';
import { createDefaultCampaign } from '../src/state/store.js';

describe('Phase 4: Cache Telemetry, Prefix Drift Detection, Multi-Profile Routing & Media Hooks', () => {
    it('accurately reports per-tier token estimates, cache hit ratio, turns until flush, and flags unexpected Tier 0/1 drift', () => {
        const campaign = createDefaultCampaign({ title: 'Telemetry Saga', playerName: 'Kael' });
        const monitor = createTelemetryMonitor();
        const settings = { epochTurnLimit: 12 };

        const history = [
            { role: 'user', content: 'Turn 1: I examine the iron gatehouse and watch the patrol.' },
            { role: 'assistant', content: 'Turn 1: Two wardens lean on halberds beside the brazier.' },
            { role: 'user', content: 'Turn 2: I approach quietly and present my papers.' },
        ];

        const stack1 = assemblePromptStack(campaign, history);
        const rep1 = monitor.record(campaign, history, settings, stack1);

        expect(rep1.tokens.tier0).toBeGreaterThan(20);
        expect(rep1.tokens.tier1).toBeGreaterThan(10);
        expect(rep1.tokens.tier2).toBeGreaterThan(0);
        expect(rep1.tokens.tier3).toBeGreaterThan(10);
        expect(rep1.tokens.total).toBe(
            rep1.tokens.tier0 + rep1.tokens.tier1 + rep1.tokens.tier2 + rep1.tokens.tier3 + rep1.tokens.latestTurn,
        );
        expect(rep1.estimatedCacheHitPercent).toBeGreaterThan(50);
        expect(rep1.turnsUntilFlush).toBe(12);
        expect(rep1.driftDetected).toBe(false);

        // Next turn with unchanged Tier 0 & Tier 1 -> still zero drift!
        const nextHistory = [
            ...history,
            { role: 'assistant', content: 'Turn 2: The warden stamps your papers.' },
            { role: 'user', content: 'Turn 3: I step inside the market square.' },
        ];
        const stack2 = assemblePromptStack(campaign, nextHistory);
        const rep2 = monitor.record(campaign, nextHistory, settings, stack2);
        expect(rep2.driftDetected).toBe(false);
        expect(rep2.tokens.tier2).toBeGreaterThan(rep1.tokens.tier2);

        // Inject an UNEXPECTED mid-epoch Tier 1 mutation (same epochCounter!) -> MUST flag drift immediately!
        const corrupted = structuredClone(campaign);
        corrupted.memory.cachedTier1 += '\nROGUE MUTATION';
        const stackDrift = assemblePromptStack(corrupted, nextHistory);
        const repDrift = monitor.record(corrupted, nextHistory, settings, stackDrift);
        expect(repDrift.driftDetected).toBe(true);
        expect(repDrift.mutationAlerts.some((a) => a.tier === 'tier1')).toBe(true);

        // Inject an UNEXPECTED Tier 0 mutation -> MUST flag Tier 0 drift too!
        const corruptedT0 = structuredClone(campaign);
        corruptedT0.memory.cachedTier0 += '\nHP: 12';
        const repT0 = computeCacheTelemetry({
            campaign: corruptedT0,
            chatMessages: nextHistory,
            settings,
            baseline: {
                tier0Hash: rep1.tier0Hash,
                tier1Hash: rep1.tier1Hash,
                epochCounter: rep1.epochCounter,
            },
        });
        expect(repT0.driftDetected).toBe(true);
        expect(repT0.mutationAlerts[0].tier).toBe('tier0');
    });

    it('routes Sidecar and Epoch Compactor calls through dedicated SillyTavern Connection Profiles', async () => {
        const mockBridge = createMockSTAdapter({
            generateRaw: async (req) => {
                if (req.systemPrompt?.includes('chronicle compactor')) {
                    return JSON.stringify({ chronicleSummary: 'Compacted via dedicated profile.' });
                }
                return JSON.stringify({ resourceDeltas: { currency: 5 }, summary: 'Picked up coins.' });
            },
        });
        const campaign = createDefaultCampaign({ title: 'Routing Test' });

        const sidecarRes = await extractTurnDelta({
            campaign,
            recentTurns: [{ role: 'user', content: 'Loot pouch' }],
            generateRaw: (req) => mockBridge.generateRaw(req),
            connectionProfile: 'prof_fast_sidecar',
        });
        expect(sidecarRes.ok).toBe(true);

        const flushRes = await executeEpochFlush({
            campaign,
            chatMessages: [{ role: 'user', content: 'Turn 1' }],
            generateRaw: (req) => mockBridge.generateRaw(req),
            settings: {
                sidecarConnectionProfile: 'prof_fast_sidecar',
                compactorConnectionProfile: 'prof_local_8b',
            },
        });
        expect(flushRes.ok).toBe(true);

        expect(mockBridge.state.generateRawLog[0].connectionProfile).toBe('prof_fast_sidecar');
        expect(mockBridge.state.generateRawLog[1].connectionProfile).toBe('prof_local_8b');
        expect(mockBridge.listConnectionProfiles()).toHaveLength(3);
    });

    it('handles optional NPC portrait & map backdrop media hooks gracefully when enabled or unavailable', async () => {
        const okPortrait = await requestNpcPortrait({
            npcBook: { name: 'Inquisitor Krell', role: 'Magistrate' },
            worldSeed: { genre: 'Dark Fantasy', tone: 'Noir' },
            generateImage: async () => 'data:image/png;base64,FAKE',
        });
        expect(okPortrait.ok).toBe(true);
        if (okPortrait.ok) {
            expect(okPortrait.imageUrl).toBe('data:image/png;base64,FAKE');
            expect(okPortrait.prompt).toContain('Inquisitor Krell');
        }

        const missingSd = await requestMapBackdrop({
            worldSeed: { genre: 'Dark Fantasy' },
            activeNode: { region: 'Northmarch' },
            generateImage: async () => null,
        });
        expect(missingSd.ok).toBe(false);
    });
});
