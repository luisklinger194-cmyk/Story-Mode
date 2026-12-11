import { describe, expect, it } from 'vitest';
import manifest from '../manifest.json' with { type: 'json' };
import * as entry from '../index.js';
import { extractTurnDelta } from '../src/prompt/sidecar.js';
import { createTelemetryMonitor } from '../src/prompt/telemetry.js';
import { createStandaloneChatEngine } from '../src/runtime/standalone-chat-engine.js';
import { createMockSTAdapter, EXTENSION_KEY } from '../src/st-bridge.js';
import { normalizeSettings } from '../src/state/settings.js';
import { createCampaignStore } from '../src/state/store.js';

function createHarness(options = {}) {
    const bridge = createMockSTAdapter(options);
    const store = createCampaignStore(bridge);
    const toasts = [];
    const engine = createStandaloneChatEngine({
        bridge,
        store,
        telemetryMonitor: createTelemetryMonitor(),
        showToast: (t) => toasts.push(t),
    });
    return { bridge, store, engine, toasts };
}

describe('manifest hooks & standalone contract', () => {
    it('maps every hook to an exported function, enables auto_update, and omits generate_interceptor', () => {
        expect(manifest.auto_update).toBe(true);
        expect(manifest.generate_interceptor).toBeUndefined();
        expect(manifest.hooks).toEqual({
            install: 'onInstall',
            enable: 'onEnable',
            disable: 'onDisable',
            delete: 'onDelete',
            clean: 'onClean',
        });
        for (const fnName of Object.values(manifest.hooks)) {
            expect(typeof entry[fnName]).toBe('function');
        }
    });

    it('initializes on onInstall and cleans up extension settings cleanly on onClean', () => {
        const extSettings = {};
        let saved = 0;
        const prevST = globalThis.SillyTavern;
        globalThis.SillyTavern = {
            getContext: () => ({
                extensionSettings: extSettings,
                saveSettingsDebounced: () => { saved += 1; },
                eventTypes: {},
                eventSource: { on: () => {}, removeListener: () => {} },
            }),
        };
        try {
            entry.onInstall();
            expect(globalThis.stAdventureGenerateInterceptor).toBeUndefined();
            entry.onDelete();

            entry.onEnable();
            extSettings[EXTENSION_KEY] = { campaigns: {} };
            entry.onClean();
            expect(extSettings[EXTENSION_KEY]).toBeUndefined();
            expect(saved).toBeGreaterThan(0);
        } finally {
            entry.onDisable();
            if (prevST === undefined) delete globalThis.SillyTavern;
            else globalThis.SillyTavern = prevST;
        }
    });
});

describe('editing a standalone narrator reply', () => {
    it('reverts the old delta and applies the one read from the edited text', async () => {
        const { store, engine } = createHarness({
            streamChatCompletion: async () => 'Inside the purse are 80 gold coins.',
            generateRaw: async (req) => {
                if (req.prompt.includes('80 gold')) return JSON.stringify({ resourceDeltas: { currency: 80 }, summary: 'Found 80g' });
                if (req.prompt.includes('20 gold')) return JSON.stringify({ resourceDeltas: { currency: 20 }, summary: 'Found 20g' });
                return JSON.stringify({ summary: 'Nothing' });
            },
        });
        const camp = await store.createCampaign({ title: 'Edit Test' });
        const sent = await engine.sendUserMessage(camp.campaignId, 'Open the purse.');
        expect(sent.ok).toBe(true);

        const before = store.getCampaign(camp.campaignId);
        expect(before.player.resources.currency).toBe(115);
        const turnsBefore = before.memory.turnsSinceFlush;

        await engine.editMessage(camp.campaignId, sent.messageIndex, 'Inside the purse are 20 gold coins.');

        const after = store.getCampaign(camp.campaignId);
        expect(after.player.resources.currency).toBe(55);
        expect(after.memory.turnsSinceFlush).toBe(turnsBefore);
        expect(store.listChipSummaries(camp.campaignId)[0].parts.join(' ')).toContain('20');
    });

    it('ignores edits that leave the text unchanged and edits of user messages', async () => {
        let calls = 0;
        const { store, engine } = createHarness({
            streamChatCompletion: async () => 'You receive a 5 gold tip.',
            generateRaw: async () => {
                calls += 1;
                return JSON.stringify({ resourceDeltas: { currency: 5 }, summary: 'Tip' });
            },
        });
        const camp = await store.createCampaign({ title: 'Edit Guard' });
        const sent = await engine.sendUserMessage(camp.campaignId, 'Play a tune.');
        expect(calls).toBe(1);

        // Unchanged text on GM message -> no extra sidecar call
        await engine.editMessage(camp.campaignId, sent.messageIndex, 'You receive a 5 gold tip.');
        expect(calls).toBe(1);

        // User message edit -> updates text, no extra sidecar call
        await engine.editMessage(camp.campaignId, 0, 'Play a louder tune.');
        expect(calls).toBe(1);
        expect(store.getMessages(camp.campaignId)[0].content).toBe('Play a louder tune.');
    });
});

describe('persisted event chips inside standalone campaign.chat', () => {
    it('survives creating a fresh store instance and still undoes via inverse delta', async () => {
        const bridge = createMockSTAdapter({
            streamChatCompletion: async () => 'You pocket 30 gold coins.',
            generateRaw: async () => JSON.stringify({ resourceDeltas: { currency: 30 }, summary: 'Found 30g' }),
        });
        const store1 = createCampaignStore(bridge);
        const engine1 = createStandaloneChatEngine({
            bridge,
            store: store1,
            telemetryMonitor: createTelemetryMonitor(),
        });
        const camp = await store1.createCampaign({ title: 'Reloadable' });
        const sent = await engine1.sendUserMessage(camp.campaignId, 'Search desk.');
        expect(store1.getCampaign(camp.campaignId).player.resources.currency).toBe(65);
        expect(store1.getCampaign(camp.campaignId).chat.undoEntries).toHaveLength(1);

        // Simulate browser reload with a brand-new store reading the same extensionSettings
        const store2 = createCampaignStore(bridge);
        const chips = store2.listChipSummaries(camp.campaignId);
        expect(chips).toHaveLength(1);
        expect(chips[0].parts.join(' ')).toContain('+30g');

        expect(store2.undoMessageDelta(camp.campaignId, sent.messageIndex)).toBe(true);
        expect(store2.getCampaign(camp.campaignId).player.resources.currency).toBe(35);
    });
});

describe('sidecar schema retry & settings normalization', () => {
    it('retries without jsonSchema if a backend returns empty {}', async () => {
        let calls = 0;
        const res = await extractTurnDelta({
            campaign: createCampaignStore(createMockSTAdapter()).getCampaign('none') ?? {
                player: { name: 'Kael', resources: {}, inventory: { items: [] } },
                npcs: {},
                calendar: { day: 1, hour: 8 },
            },
            recentTurns: [{ role: 'assistant', content: 'Found 10 gold.' }],
            generateRaw: async (req) => {
                calls += 1;
                if (req.jsonSchema) return '{}';
                return JSON.stringify({ resourceDeltas: { currency: 10 }, summary: 'Found 10g' });
            },
        });
        expect(calls).toBe(2);
        expect(res.ok).toBe(true);
    });

    it('clamps numeric settings and normalizes defaultFeatures and new standalone settings', () => {
        const s = normalizeSettings({
            narratorMaxTokens: 999999,
            epochTurnLimit: 1,
            streamResponses: false,
            defaultPlayMode: 'cyoa',
            defaultProgressionMode: 'stat_skill',
            defaultFeatures: { combat: false, shops: false },
        });
        expect(s.narratorMaxTokens).toBe(8192);
        expect(s.epochTurnLimit).toBe(2);
        expect(s.streamResponses).toBe(false);
        expect(s.defaultPlayMode).toBe('cyoa');
        expect(s.defaultProgressionMode).toBe('stat_skill');
        expect(s.defaultFeatures.combat).toBe(false);
        expect(s.defaultFeatures.shops).toBe(false);
        expect(s.defaultFeatures.quests).toBe(true);
    });
});
