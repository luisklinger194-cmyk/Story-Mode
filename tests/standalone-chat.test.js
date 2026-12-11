import { describe, expect, it } from 'vitest';
import { assemblePromptStack, buildTier0Prompt, buildTier1Prompt } from '../src/prompt/assembler.js';
import { createTelemetryMonitor } from '../src/prompt/telemetry.js';
import { createCampaignActions } from '../src/runtime/campaign-actions.js';
import { createStandaloneChatEngine } from '../src/runtime/standalone-chat-engine.js';
import { createMockSTAdapter } from '../src/st-bridge.js';
import { createCampaignStore } from '../src/state/store.js';

function setup(options = {}) {
    const bridge = createMockSTAdapter(options);
    const store = createCampaignStore(bridge);
    const telemetryMonitor = createTelemetryMonitor();
    const toasts = [];
    const streams = [];
    const engine = createStandaloneChatEngine({
        bridge,
        store,
        telemetryMonitor,
        showToast: (t) => toasts.push(t),
        onStreamUpdate: (s) => streams.push({ ...s }),
    });
    const actions = createCampaignActions({
        bridge,
        store,
        telemetryMonitor,
        turnController: engine,
        showToast: (t) => toasts.push(t),
    });
    return { bridge, store, telemetryMonitor, engine, actions, toasts, streams };
}

describe('Standalone Adventure Chat Engine', () => {
    it('streams narrator replies using Narrator Connection Profile, honors pending rolls, and preserves Tier 0/1 immutability', async () => {
        const { bridge, store, engine, streams } = setup({
            cacheControlMode: 'anthropic',
            streamChatCompletion: async (req) => {
                req.onToken?.('The gate ');
                req.onToken?.('The gate swings open.\n<choices>\n- Step inside\n- Wait outside\n</choices>');
                return 'The gate swings open.\n<choices>\n- Step inside\n- Wait outside\n</choices>';
            },
            generateRaw: async () =>
                JSON.stringify({ resourceDeltas: { currency: -5 }, timeElapsedHours: 1, summary: 'Paid 5g toll.' }),
        });

        store.updateSettings({ narratorConnectionProfile: 'prof_narrator_claude', narratorMaxTokens: 1536 });
        const camp = await store.createCampaign({
            title: 'Standalone Gate',
            playMode: 'cyoa',
            customInstructions: 'Write in gritty second person.',
        });
        const tier0Before = camp.memory.cachedTier0;
        const tier1Before = camp.memory.cachedTier1;
        expect(tier0Before).toContain('Write in gritty second person.');

        store.setPendingRoll({ mechanicalSummary: 'Persuasion: d20(17)+2=19 vs DC 13 -> Success' });
        const res = await engine.sendUserMessage(camp.campaignId, 'Bribe the gatekeeper.');
        expect(res.ok).toBe(true);
        expect(store.getPendingRoll()).toBeNull();

        // Streaming chunks fired and Narrator Profile + Anthropic breakpoints were sent
        expect(streams.some((s) => s.busy && s.text.includes('The gate'))).toBe(true);
        const call = bridge.state.streamCompletionLog[0];
        expect(call.connectionProfile).toBe('prof_narrator_claude');
        expect(call.maxTokens).toBe(1536);
        expect(call.messages[call.messages.length - 2].content).toContain('pre_resolved_check');

        // Choices parsed and Sidecar delta applied without drifting Tier 0/1
        expect(store.getLatestChoices()).toEqual(['Step inside', 'Wait outside']);
        const after = store.getCampaign(camp.campaignId);
        expect(after.player.resources.currency).toBe(30);
        expect(after.memory.cachedTier0).toBe(tier0Before);
        expect(after.memory.cachedTier1).toBe(tier1Before);
        expect(after.chat.messages).toHaveLength(2);
    });

    it('generates an atmospheric Opening Scene directly into campaign.chat.messages', async () => {
        const { store, engine } = setup({
            streamChatCompletion: async () => 'Fog curls over Oakhaven Harbor as bells toll midnight.',
        });
        const camp = await store.createCampaign({
            title: 'Harbor Fog',
            openingHook: 'A derelict ship enters the fogbound harbor.',
        });
        const res = await engine.generateOpeningScene(camp.campaignId);
        expect(res.ok).toBe(true);
        expect(store.getMessages(camp.campaignId)).toHaveLength(1);
        expect(store.getMessages(camp.campaignId)[0].content).toContain('Oakhaven Harbor');
    });

    it('handles Regenerate + Swipe delta swap and Continue delta slicing cleanly', async () => {
        let replyTurn = 0;
        const { store, engine } = setup({
            streamChatCompletion: async () => {
                replyTurn += 1;
                if (replyTurn === 1) return 'You find a pouch of 15 gold.';
                if (replyTurn === 2) return 'You find a pouch of 40 gold.';
                return 'Then a thief snatches 10 gold as you turn!';
            },
            generateRaw: async (req) => {
                const p = String(req.prompt ?? '');
                if (p.includes('snatches 10 gold')) {
                    // Must ONLY see newly appended Continue slice, not the earlier 40 gold!
                    expect(p).not.toContain('40 gold');
                    return JSON.stringify({ resourceDeltas: { currency: -10 }, summary: 'Lost 10g' });
                }
                if (p.includes('40 gold')) return JSON.stringify({ resourceDeltas: { currency: 40 }, summary: 'Found 40g' });
                if (p.includes('15 gold')) return JSON.stringify({ resourceDeltas: { currency: 15 }, summary: 'Found 15g' });
                return JSON.stringify({ summary: 'No change' });
            },
        });

        const camp = await store.createCampaign({ title: 'Swipes & Continue' });
        const sent = await engine.sendUserMessage(camp.campaignId, 'Check the chest.');
        expect(store.getCampaign(camp.campaignId).player.resources.currency).toBe(50); // 35 + 15

        // Regenerate creates swipe #1 (40g), reverting swipe #0 (15g)
        await engine.regenerateMessage(camp.campaignId, sent.messageIndex);
        expect(store.getCampaign(camp.campaignId).player.resources.currency).toBe(75); // 35 + 40
        expect(store.getMessages(camp.campaignId)[sent.messageIndex].swipes).toHaveLength(2);

        // Swipe back to swipe #0 -> deterministically restores 50g
        expect(engine.swipeMessage(camp.campaignId, sent.messageIndex, 0)).toBe(true);
        expect(store.getCampaign(camp.campaignId).player.resources.currency).toBe(50);

        // Swipe forward to swipe #1 -> restores 75g
        expect(engine.swipeMessage(camp.campaignId, sent.messageIndex, 1)).toBe(true);
        expect(store.getCampaign(camp.campaignId).player.resources.currency).toBe(75);

        // Continue appends text and runs sidecar ONLY on newly appended text (-10g -> 65g)
        await engine.continueMessage(camp.campaignId, sent.messageIndex);
        expect(store.getCampaign(camp.campaignId).player.resources.currency).toBe(65);
    });

    it('gates prompts and sidecar deltas by per-campaign Feature Toggles', async () => {
        const { store, engine } = setup({
            streamChatCompletion: async () => 'A merchant offers you a dagger and a quest to slay bandits!',
            generateRaw: async () =>
                JSON.stringify({
                    resourceDeltas: { currency: 10 },
                    inventoryOps: [{ op: 'add', item: { name: 'Iron Dagger', category: 'weapon' } }],
                    questOps: [{ op: 'start', title: 'Clear Bandits', objectives: ['Find camp'] }],
                    encounterOps: [{ op: 'start', enemies: [{ name: 'Bandit', hp: 10, defense: 11, attackBonus: 2, damage: '1d6' }] }],
                    summary: 'Encountered merchant.',
                }),
        });

        const camp = await store.createCampaign({
            title: 'Narrative Only',
            features: {
                combat: false,
                inventory: false,
                shops: false,
                quests: false,
                geopolitics: false,
                conflicts: false,
                npcMemory: false,
            },
        });

        // Tier 0, Tier 1, Tier 3 should omit disabled systems
        const t0 = buildTier0Prompt(camp);
        const t1 = buildTier1Prompt(camp);
        const stack = assemblePromptStack(camp, [{ role: 'user', content: 'Look around.' }]);
        expect(t0).toContain('"macroPolities":[]');
        expect(t1).toContain('"polities":[]');
        expect(stack.tier3Text).not.toContain('inventory_load');
        expect(stack.tier3Text).not.toContain('heat:');

        // Sidecar should still apply core currency, while ignoring disabled inventory/quests/combat ops
        await engine.sendUserMessage(camp.campaignId, 'Talk to the merchant.');
        const after = store.getCampaign(camp.campaignId);
        expect(after.player.resources.currency).toBe(45);
        expect(after.player.inventory.items).toHaveLength(0);
        expect(after.player.quests).toHaveLength(0);
        expect(after.world.encounter).toBeNull();
    });

    it('synchronizes standalone chat.messages when rewinding or forking a Checkpoint', async () => {
        const { store, engine, actions } = setup({
            streamChatCompletion: async () => 'You step into the mist.',
            generateRaw: async () => JSON.stringify({ resourceDeltas: { hp: -4 }, summary: 'Chilled by mist.' }),
        });

        const camp = await store.createCampaign({ title: 'Timeline Sync' });
        await engine.sendUserMessage(camp.campaignId, 'Turn 1');
        expect(store.getMessages(camp.campaignId)).toHaveLength(2);
        actions.handleSaveCheckpoint(camp.campaignId);
        const cpId = store.getCampaign(camp.campaignId).checkpoints[0].checkpointId;

        await engine.sendUserMessage(camp.campaignId, 'Turn 2');
        expect(store.getMessages(camp.campaignId)).toHaveLength(4);

        // Rewind to Turn 1 checkpoint -> restores HP AND slices chat back to 2 messages!
        actions.handleRewindCheckpoint(camp.campaignId, cpId);
        expect(store.getMessages(camp.campaignId)).toHaveLength(2);
        expect(store.getCampaign(camp.campaignId).player.resources.hp).toBe(26);
    });

    it('deduplicates concurrent Epoch Flushes and preserves mid-flight mutations', async () => {
        let resolveCompactor = null;
        const { store, engine } = setup({
            generateRaw: () =>
                new Promise((resolve) => {
                    resolveCompactor = resolve;
                }),
        });
        const camp = await store.createCampaign({ title: 'Flush Concurrency' });

        const f1 = engine.runEpochFlush(camp.campaignId, 'manual');
        const f2 = await engine.runEpochFlush(camp.campaignId, 'manual');
        expect(f2.skipped).toBe(true);

        store.updateCampaign(camp.campaignId, (d) => {
            d.player.resources.hp = 12;
            d.player.resources.currency = 88;
        });

        resolveCompactor?.(JSON.stringify({ chronicleSummary: 'Survived the ambush.' }));
        const done = await f1;
        expect(done.ok).toBe(true);
        const after = store.getCampaign(camp.campaignId);
        expect(after.player.resources.hp).toBe(12);
        expect(after.player.resources.currency).toBe(88);
    });
});
