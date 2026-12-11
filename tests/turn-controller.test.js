import { describe, expect, it } from 'vitest';
import { assemblePromptStack } from '../src/prompt/assembler.js';
import { generatePolitiesAndConflicts } from '../src/prompt/generators.js';
import { createTelemetryMonitor } from '../src/prompt/telemetry.js';
import { createTurnController } from '../src/runtime/turn-controller.js';
import { createMockSTAdapter, EXTENSION_KEY, ST_EVENTS } from '../src/st-bridge.js';
import { createCampaignStore } from '../src/state/store.js';

function createHarness(options = {}) {
    const bridge = createMockSTAdapter(options);
    const store = createCampaignStore(bridge);
    const telemetryMonitor = createTelemetryMonitor();
    /** @type {Array<Record<string, any>>} */
    const toasts = [];
    const controller = createTurnController({
        bridge,
        store,
        telemetryMonitor,
        showToast: (t) => toasts.push(t),
    });
    return { bridge, store, telemetryMonitor, controller, toasts };
}

describe('Turn Controller & SillyTavern Integration Regressions (B1-B8, I1-I3)', () => {
    it('B1: never drops history or latest user message when prompt array is shorter than lastFlushedMessageIndex', () => {
        const { store } = createHarness();
        const camp = store.createCampaign({ title: 'Long Chat' }, { bindToCurrentChat: true });
        return camp.then((c) => {
            c.memory.lastFlushedMessageIndex = 150;
            const trimmedPrompt = [];
            for (let i = 0; i < 40; i += 1) {
                trimmedPrompt.push({ role: i % 2 === 0 ? 'user' : 'assistant', content: `Msg ${i}` });
            }
            trimmedPrompt.push({ role: 'user', content: 'Open the iron gate carefully.' });

            const assembled = assemblePromptStack(c, trimmedPrompt);
            const last = assembled.messages[assembled.messages.length - 1];
            expect(last.role).toBe('user');
            expect(last.content).toBe('Open the iron gate carefully.');
            expect(assembled.messages.length).toBeGreaterThan(4);
        });
    });

    it('B2: skips quiet & impersonate generations, preserves Continue partial reply last, and keeps World Info', async () => {
        const { bridge, store, controller } = createHarness({ initialChatId: 'chat_gen' });
        await store.createCampaign({ title: 'Prompt Guard' }, { bindToCurrentChat: true });
        store.setPendingRoll({ mechanicalSummary: 'Stealth: d20(15)+2=17 vs DC 13 -> Success' });

        // 1. Quiet generation must NOT be rewritten and must NOT consume pendingRoll
        controller.handleGenerateInterceptor([], 4096, () => {}, 'quiet');
        const quietEvent = {
            dryRun: false,
            chat: [{ role: 'system', content: 'Summarize this conversation.' }],
        };
        await bridge.emit(ST_EVENTS.CHAT_COMPLETION_PROMPT_READY, quietEvent);
        expect(quietEvent.chat).toHaveLength(1);
        expect(quietEvent.chat[0].content).toBe('Summarize this conversation.');
        expect(store.getPendingRoll()).not.toBeNull();

        // 2. Impersonate must NOT be rewritten and must NOT consume pendingRoll
        controller.handleGenerateInterceptor([], 4096, () => {}, 'impersonate');
        const impEvent = {
            dryRun: false,
            chat: [{ role: 'system', content: 'Write as the player character.' }],
        };
        await bridge.emit(ST_EVENTS.CHAT_COMPLETION_PROMPT_READY, impEvent);
        expect(impEvent.chat[0].content).toBe('Write as the player character.');
        expect(store.getPendingRoll()).not.toBeNull();

        // 3. Continue keeps partial assistant reply as the LAST message and does NOT consume pendingRoll
        controller.handleGenerateInterceptor([], 4096, () => {}, 'continue');
        const contEvent = {
            dryRun: false,
            chat: [
                { role: 'system', content: 'Lorebook: The Iron Crown was forged in Ash.' },
                { role: 'user', content: 'Inspect the crown.' },
                { role: 'assistant', content: 'You trace the cold runes along the rim...' },
            ],
        };
        await bridge.emit(ST_EVENTS.CHAT_COMPLETION_PROMPT_READY, contEvent);
        const lastMsg = contEvent.chat[contEvent.chat.length - 1];
        expect(lastMsg.role).toBe('assistant');
        expect(lastMsg.content).toContain('trace the cold runes');
        // Tier 3 sits immediately before the partial assistant reply and preserves Lorebook context
        const tier3 = contEvent.chat[contEvent.chat.length - 2];
        expect(tier3.role).toBe('system');
        expect(tier3.content).toContain('TIER 3');
        expect(tier3.content).toContain('Lorebook: The Iron Crown was forged in Ash.');
        expect(store.getPendingRoll()).not.toBeNull();

        // 4. Normal generation consumes pendingRoll
        controller.handleGenerateInterceptor([], 4096, () => {}, 'normal');
        const normalEvent = {
            dryRun: false,
            chat: [{ role: 'user', content: 'Slip past the watchman.' }],
        };
        await bridge.emit(ST_EVENTS.CHAT_COMPLETION_PROMPT_READY, normalEvent);
        expect(store.getPendingRoll()).toBeNull();
        expect(normalEvent.chat[normalEvent.chat.length - 2].content).toContain('pre_resolved_check');
    });

    it('B3: deduplicates concurrent flushes and preserves mid-flight mutations arriving during async compaction', async () => {
        /** @type {((val: string) => void) | null} */
        let resolveCompactor = null;
        const { store, controller } = createHarness({
            initialChatId: 'chat_race',
            generateRaw: () =>
                new Promise((resolve) => {
                    resolveCompactor = resolve;
                }),
        });
        const camp = await store.createCampaign({ title: 'Race Safety' }, { bindToCurrentChat: true });

        // Start flush #1 and immediately attempt overlapping flush #2
        const flush1 = controller.runEpochFlush(camp.campaignId, 'manual');
        const flush2 = await controller.runEpochFlush(camp.campaignId, 'manual');
        expect(flush2.skipped).toBe(true);

        // Mutate HP & currency WHILE compactor LLM is still awaiting
        store.updateCampaign(camp.campaignId, (d) => {
            d.player.resources.hp = 18;
            d.player.resources.currency = 99;
        });

        resolveCompactor?.(JSON.stringify({ chronicleSummary: 'The party negotiated at the docks.' }));
        const res1 = await flush1;
        expect(res1.ok).toBe(true);

        const after = store.getCampaign(camp.campaignId);
        expect(after.player.resources.hp).toBe(18);
        expect(after.player.resources.currency).toBe(99);
        expect(after.memory.epochCounter).toBe(2);
        expect(after.memory.globalChronicle).toHaveLength(1);
    });

    it('B4: Continue sends only newly appended text to sidecar and never double-applies earlier gold', async () => {
        /** @type {string[]} */
        const promptsSeen = [];
        const { bridge, store } = createHarness({
            initialChatId: 'chat_cont',
            generateRaw: async (req) => {
                promptsSeen.push(req.prompt);
                if (req.prompt.includes('50 gold')) {
                    return JSON.stringify({ resourceDeltas: { currency: 50 }, summary: 'Found 50g' });
                }
                return JSON.stringify({ resourceDeltas: { hp: -3 }, summary: 'Sprained wrist' });
            },
        });
        const camp = await store.createCampaign({ title: 'Continue Test' }, { bindToCurrentChat: true });
        const chat = bridge.ensureChat('chat_cont').messages;
        chat.push({ is_user: true, mes: 'Search the chest.', send_date: 't1' });
        chat.push({ is_user: false, mes: 'You find 50 gold coins inside.', swipe_id: 0, send_date: 't2' });

        await bridge.emit(ST_EVENTS.MESSAGE_RECEIVED, 1, 'normal');
        expect(store.getCampaign(camp.campaignId).player.resources.currency).toBe(85);

        // Now Continue appends new text onto the same message
        chat[1].mes = 'You find 50 gold coins inside. A hidden needle pricks your hand for -3 HP.';
        await bridge.emit(ST_EVENTS.MESSAGE_RECEIVED, 1, 'continue');

        expect(promptsSeen[1]).not.toContain('50 gold');
        expect(promptsSeen[1]).toContain('hidden needle');
        expect(store.getCampaign(camp.campaignId).player.resources.currency).toBe(85);
        expect(store.getCampaign(camp.campaignId).player.resources.hp).toBe(27);
    });

    it('B5 & B6: drops late stale sidecar results after swipe and restores earlier swipe delta on swipe-back', async () => {
        /** @type {((val: string) => void) | null} */
        let resolveLate = null;
        let callCount = 0;
        const { bridge, store } = createHarness({
            initialChatId: 'chat_swipe',
            generateRaw: () => {
                callCount += 1;
                if (callCount === 1) {
                    return Promise.resolve(JSON.stringify({ resourceDeltas: { currency: 20 }, summary: 'Swipe 0 +20g' }));
                }
                if (callCount === 2) {
                    return new Promise((r) => { resolveLate = r; });
                }
                return Promise.resolve(JSON.stringify({ resourceDeltas: { hp: -5 }, summary: 'Swipe 2 -5HP' }));
            },
        });
        const camp = await store.createCampaign({ title: 'Swipe Test' }, { bindToCurrentChat: true });
        const chat = bridge.ensureChat('chat_swipe').messages;
        chat.push({ is_user: true, mes: 'Bargain with merchant.', send_date: 'd1' });
        chat.push({ is_user: false, mes: 'He hands you 20 gold.', swipe_id: 0, swipes: ['He hands you 20 gold.'], send_date: 'd2' });

        // Swipe 0 applied (+20g => 55g)
        await bridge.emit(ST_EVENTS.MESSAGE_RECEIVED, 1);
        expect(store.getCampaign(camp.campaignId).player.resources.currency).toBe(55);

        // User swipes to swipe 1 (reverts swipe 0 => 35g), async sidecar starts for swipe 1
        chat[1].swipe_id = 1;
        chat[1].mes = 'The guard stabs you for -12 HP!';
        await bridge.emit(ST_EVENTS.MESSAGE_SWIPED, 1);
        expect(store.getCampaign(camp.campaignId).player.resources.currency).toBe(35);

        const inFlightSwipe1 = bridge.emit(ST_EVENTS.MESSAGE_RECEIVED, 1);
        // Before swipe 1 sidecar finishes, user swipes BACK to swipe 0!
        chat[1].swipe_id = 0;
        chat[1].mes = 'He hands you 20 gold.';
        await bridge.emit(ST_EVENTS.MESSAGE_SWIPED, 1);
        // B6: Swiping back to swipe 0 must restore swipe 0's +20g immediately!
        expect(store.getCampaign(camp.campaignId).player.resources.currency).toBe(55);

        // B5: Now swipe 1's late sidecar resolves — it MUST be dropped because active swipe is 0!
        resolveLate?.(JSON.stringify({ resourceDeltas: { hp: -12 }, summary: 'Stale stab' }));
        await inFlightSwipe1;
        expect(store.getCampaign(camp.campaignId).player.resources.hp).toBe(30);
    });

    it('B7: latest undo restores world state, earlier undo keeps later turns, and MESSAGE_DELETED handles chat-length arg', async () => {
        const { bridge, store } = createHarness({
            initialChatId: 'chat_del',
            generateRaw: async (req) => {
                if (req.prompt.includes('Turn One')) {
                    return JSON.stringify({ resourceDeltas: { currency: 10 }, summary: 'T1 +10g' });
                }
                return JSON.stringify({ resourceDeltas: { currency: 25 }, summary: 'T2 +25g' });
            },
        });
        const camp = await store.createCampaign({ title: 'Delete & Undo' }, { bindToCurrentChat: true });
        const chat = bridge.ensureChat('chat_del').messages;
        chat.push({ is_user: true, mes: 'Act 1', send_date: 's0' });
        chat.push({ is_user: false, mes: 'Turn One reward', swipe_id: 0, send_date: 's1' });
        await bridge.emit(ST_EVENTS.MESSAGE_RECEIVED, 1);

        chat.push({ is_user: true, mes: 'Act 2', send_date: 's2' });
        chat.push({ is_user: false, mes: 'Turn Two reward', swipe_id: 0, send_date: 's3' });
        await bridge.emit(ST_EVENTS.MESSAGE_RECEIVED, 3);
        expect(store.getCampaign(camp.campaignId).player.resources.currency).toBe(70); // 35 + 10 + 25

        // Undo EARLIER turn (index 1) -> must subtract only +10g and preserve Turn Two's +25g!
        expect(store.undoMessageDelta(camp.campaignId, 1)).toBe(true);
        expect(store.getCampaign(camp.campaignId).player.resources.currency).toBe(60);

        // Now delete message at index 3; modern ST emits MESSAGE_DELETED with new chat length (3)
        chat.splice(3, 1);
        await bridge.emit(ST_EVENTS.MESSAGE_DELETED, chat.length);
        expect(store.getCampaign(camp.campaignId).player.resources.currency).toBe(35);
    });

    it('B8: increments turnsSinceFlush and triggers Epoch Flush even when sidecarEnabled is false', async () => {
        const { bridge, store } = createHarness({
            initialChatId: 'chat_nosidecar',
            generateRaw: async () => JSON.stringify({ chronicleSummary: 'Auto compacted with sidecar off.' }),
        });
        store.updateSettings({ sidecarEnabled: false, epochTurnLimit: 2 });
        const camp = await store.createCampaign({ title: 'Sidecar Off' }, { bindToCurrentChat: true });
        const chat = bridge.ensureChat('chat_nosidecar').messages;

        chat.push({ is_user: false, mes: 'Turn 1 prose.', send_date: 'a1' });
        await bridge.emit(ST_EVENTS.MESSAGE_RECEIVED, 0);
        expect(store.getCampaign(camp.campaignId).memory.turnsSinceFlush).toBe(1);

        chat.push({ is_user: false, mes: 'Turn 2 prose.', send_date: 'a2' });
        await bridge.emit(ST_EVENTS.MESSAGE_RECEIVED, 1);
        const after = store.getCampaign(camp.campaignId);
        expect(after.memory.epochCounter).toBe(2);
        expect(after.memory.turnsSinceFlush).toBe(0);
    });

    it('I1, I2, I3: injects Text Completion fallback, blocks cross-chat binding leak, and gives generators higher token budget', async () => {
        const { bridge, store, controller, toasts } = createHarness({
            initialChatId: 'chat_tc',
            mainApi: 'kobold',
            chats: {
                chat_tc: { metadata: {}, messages: [] },
                chat_other: { metadata: {}, messages: [] },
            },
            generateRaw: async () =>
                JSON.stringify({
                    polities: [{ id: 'pol_1', name: 'Ash Hold', type: 'kingdom', laws: [] }],
                    conflicts: [],
                }),
        });
        const camp = await store.createCampaign({ title: 'Text Gen Realm' }, { bindToCurrentChat: true });

        // I1: Text completion receives Tier 0+1 and Tier 3 via setExtensionPrompt
        controller.handleGenerateInterceptor([], 4096, () => {}, 'normal');
        expect(bridge.state.extensionPrompts.get(`${EXTENSION_KEY}_prefix`)?.value).toContain('TIER 0');
        expect(bridge.state.extensionPrompts.get(`${EXTENSION_KEY}_turn`)?.value).toContain('TIER 3');

        // I2: Switching to chat_other and attempting to bind same campaign throws CAMPAIGN_ALREADY_BOUND
        await bridge.switchChat('chat_other');
        await expect(store.bindCampaignToCurrentChat(camp.campaignId)).rejects.toMatchObject({
            code: 'CAMPAIGN_ALREADY_BOUND',
        });

        // I2: Simulating ST "Branch from here" (copied chat_metadata) surfaces fork toast
        bridge.ensureChat('chat_other').metadata[EXTENSION_KEY] = { campaignId: camp.campaignId };
        controller.handleChatChanged();
        expect(toasts.some((t) => t.actionLabel === 'Fork Branch')).toBe(true);

        // I3: Generator requests higher maxTokens (>= 2560) and passes AbortSignal
        const genRes = await generatePolitiesAndConflicts({
            worldSeed: { title: 'Test', genre: 'Fantasy' },
            generateRaw: (req) => bridge.generateRaw(req),
        });
        expect(genRes.ok).toBe(true);
        const lastLog = bridge.state.generateRawLog[bridge.state.generateRawLog.length - 1];
        expect(lastLog.maxTokens).toBeGreaterThanOrEqual(2560);
        expect(lastLog.hasSignal).toBe(true);
    });
});
