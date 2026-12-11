import { describe, expect, it } from 'vitest';
import manifest from '../manifest.json' with { type: 'json' };
import * as entry from '../index.js';
import { assemblePromptStack } from '../src/prompt/assembler.js';
import { extractTurnDelta } from '../src/prompt/sidecar.js';
import { createTelemetryMonitor } from '../src/prompt/telemetry.js';
import { createTurnController } from '../src/runtime/turn-controller.js';
import { createMockSTAdapter, EXTENSION_KEY, ST_EVENTS } from '../src/st-bridge.js';
import { normalizeSettings } from '../src/state/settings.js';
import { createCampaignStore } from '../src/state/store.js';

function createHarness(options = {}) {
    const bridge = createMockSTAdapter(options);
    const store = createCampaignStore(bridge);
    const toasts = [];
    const controller = createTurnController({
        bridge,
        store,
        telemetryMonitor: createTelemetryMonitor(),
        showToast: (t) => toasts.push(t),
    });
    return { bridge, store, controller, toasts };
}

describe('manifest hooks', () => {
    it('maps every hook to a function that index.js exports and enables auto_update', () => {
        expect(manifest.auto_update).toBe(true);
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
        expect(manifest.requires).toBeUndefined();
        expect(manifest.optional).toBeUndefined();
    });

    it('initializes on onInstall and cleans up interceptor and settings on onDelete/onClean', () => {
        const listeners = new Map();
        const extSettings = {};
        let saved = 0;
        const prevST = globalThis.SillyTavern;
        globalThis.SillyTavern = {
            getContext: () => ({
                extensionSettings: extSettings,
                saveSettingsDebounced: () => { saved += 1; },
                chatMetadata: {},
                saveMetadata: async () => {},
                getCurrentChatId: () => 'chat_live',
                chat: [],
                eventTypes: { CHAT_CHANGED: 'chat_id_changed' },
                eventSource: {
                    on: (ev, fn) => listeners.set(ev, (listeners.get(ev) ?? []).concat(fn)),
                    removeListener: (ev, fn) => listeners.set(ev, (listeners.get(ev) ?? []).filter((f) => f !== fn)),
                },
                setExtensionPrompt: () => {},
            }),
        };
        try {
            entry.onInstall();
            expect(typeof globalThis.stAdventureGenerateInterceptor).toBe('function');
            expect(listeners.get('chat_id_changed')?.length).toBe(1);
            entry.onDelete();
            expect(globalThis.stAdventureGenerateInterceptor).toBeUndefined();
            expect(listeners.get('chat_id_changed')?.length).toBe(0);

            entry.onEnable();
            extSettings[EXTENSION_KEY] = { campaigns: {} };
            entry.onClean();
            expect(extSettings[EXTENSION_KEY]).toBeUndefined();
            expect(saved).toBeGreaterThan(0);
            expect(globalThis.stAdventureGenerateInterceptor).toBeUndefined();
        } finally {
            entry.onDisable();
            if (prevST === undefined) delete globalThis.SillyTavern;
            else globalThis.SillyTavern = prevST;
        }
    });
});

describe('editing a narrator reply', () => {
    it('reverts the old delta and applies the one read from the new text', async () => {
        const { bridge, store } = createHarness({
            initialChatId: 'chat_edit',
            generateRaw: async (req) => {
                if (req.prompt.includes('80 gold')) return JSON.stringify({ resourceDeltas: { currency: 80 }, summary: 'Found 80g' });
                if (req.prompt.includes('20 gold')) return JSON.stringify({ resourceDeltas: { currency: 20 }, summary: 'Found 20g' });
                return JSON.stringify({ summary: 'Nothing' });
            },
        });
        const camp = await store.createCampaign({ title: 'Edit' }, { bindToCurrentChat: true });
        const chat = bridge.ensureChat('chat_edit').messages;
        chat.push({ is_user: true, mes: 'Open the purse.', send_date: 'e1' });
        chat.push({ is_user: false, mes: 'Inside are 80 gold coins.', swipe_id: 0, send_date: 'e2' });

        await bridge.emit(ST_EVENTS.MESSAGE_RECEIVED, 1, 'normal');
        const before = store.getCampaign(camp.campaignId);
        expect(before.player.resources.currency).toBe(115);
        const turnsBefore = before.memory.turnsSinceFlush;

        chat[1].mes = 'Inside are 20 gold coins.';
        await bridge.emit(ST_EVENTS.MESSAGE_EDITED, 1);

        const after = store.getCampaign(camp.campaignId);
        expect(after.player.resources.currency).toBe(55);
        expect(after.memory.turnsSinceFlush).toBe(turnsBefore);
        expect(store.listChipSummaries(camp.campaignId)[0].parts.join(' ')).toContain('20');
    });

    it('ignores edits that leave the text unchanged and edits of user messages', async () => {
        let calls = 0;
        const { bridge, store } = createHarness({
            initialChatId: 'chat_edit2',
            generateRaw: async () => {
                calls += 1;
                return JSON.stringify({ resourceDeltas: { currency: 5 }, summary: 'Tip' });
            },
        });
        await store.createCampaign({ title: 'Edit2' }, { bindToCurrentChat: true });
        const chat = bridge.ensureChat('chat_edit2').messages;
        chat.push({ is_user: true, mes: 'Hi.', send_date: 'f1' });
        chat.push({ is_user: false, mes: 'A coin.', swipe_id: 0, send_date: 'f2' });
        await bridge.emit(ST_EVENTS.MESSAGE_RECEIVED, 1, 'normal');
        await bridge.emit(ST_EVENTS.MESSAGE_EDITED, 1);
        await bridge.emit(ST_EVENTS.MESSAGE_EDITED, 0);
        expect(calls).toBe(1);
    });
});

describe('event chips survive a reload', () => {
    it('saves undo entries without snapshots in chat metadata and restores them into a new store', async () => {
        const { bridge, store } = createHarness({
            initialChatId: 'chat_persist',
            generateRaw: async () => JSON.stringify({ resourceDeltas: { currency: 40 }, summary: 'Loot' }),
        });
        const camp = await store.createCampaign({ title: 'Persist' }, { bindToCurrentChat: true });
        const chat = bridge.ensureChat('chat_persist').messages;
        chat.push({ is_user: true, mes: 'Loot the crate.', send_date: 'p1' });
        chat.push({ is_user: false, mes: 'You find 40 gold.', swipe_id: 0, send_date: 'p2' });
        await bridge.emit(ST_EVENTS.MESSAGE_RECEIVED, 1, 'normal');

        const saved = bridge.getChatMetadata()[EXTENSION_KEY].undo;
        expect(saved.campaignId).toBe(camp.campaignId);
        expect(saved.entries).toHaveLength(1);
        expect(JSON.stringify(saved)).not.toContain('snapshot');

        // A fresh store stands in for a page reload: same settings and chat, empty memory.
        const reloaded = createCampaignStore(bridge);
        expect(reloaded.hydrateUndoFromChat()).toBe(1);
        expect(reloaded.listChipSummaries(camp.campaignId)).toHaveLength(1);
        expect(reloaded.getCampaign(camp.campaignId).player.resources.currency).toBe(75);
        expect(reloaded.undoMessageDelta(camp.campaignId, 1)).toBe(true);
        expect(reloaded.getCampaign(camp.campaignId).player.resources.currency).toBe(35);
    });

    it('drops persisted entries whose message no longer exists and rejects hostile deltas', async () => {
        const { bridge, store } = createHarness({ initialChatId: 'chat_hostile' });
        const camp = await store.createCampaign({ title: 'Hostile' }, { bindToCurrentChat: true });
        const chat = bridge.ensureChat('chat_hostile').messages;
        chat.push({ is_user: false, mes: 'Still here.', swipe_id: 0, send_date: 'h1' });
        const { buildMessageKey } = await import('../src/state/undo-registry.js');
        bridge.getChatMetadata()[EXTENSION_KEY].undo = {
            campaignId: camp.campaignId,
            entries: [
                { messageKey: 'msg_gone_123', swipes: [{ swipeId: 0, delta: {}, applied: true }] },
                {
                    messageKey: buildMessageKey(chat[0], 0),
                    activeSwipeId: 0,
                    swipes: [{ swipeId: 0, delta: { npcDeltas: [{ npcId: '__proto__', trustDelta: 5 }] }, applied: true }],
                },
            ],
        };
        expect(store.hydrateUndoFromChat()).toBe(1);
        expect(({}).relationship).toBeUndefined();
    });
});

describe('lore budget', () => {
    it('keeps SillyTavern system prompts up to the budget and reports truncation', async () => {
        const { store } = createHarness();
        const camp = await store.createCampaign({ title: 'Lore' });
        const lore = 'L'.repeat(5000);
        const native = [
            { role: 'system', content: lore },
            { role: 'system', content: lore },
            { role: 'user', content: 'Go.' },
        ];
        const wide = assemblePromptStack(camp, native, {}, { preservedContextMaxChars: 20000 });
        expect(wide.preservedContext).toEqual({ truncated: false, totalChars: 10000, keptChars: 10000 });
        const narrow = assemblePromptStack(camp, native, {}, { preservedContextMaxChars: 6000 });
        expect(narrow.preservedContext.truncated).toBe(true);
        expect(narrow.preservedContext.keptChars).toBe(6000);
    });

    it('warns once per chat when lore is cut', async () => {
        const { bridge, store, toasts } = createHarness({ initialChatId: 'chat_lore' });
        await store.createCampaign({ title: 'Lore2' }, { bindToCurrentChat: true });
        store.updateSettings({ preservedContextMaxChars: 0 });
        for (let i = 0; i < 2; i += 1) {
            const evt = { dryRun: false, chat: [{ role: 'system', content: 'Lorebook entry' }, { role: 'user', content: 'Hi' }] };
            await bridge.emit(ST_EVENTS.CHAT_COMPLETION_PROMPT_READY, evt);
        }
        expect(toasts.filter((t) => String(t.message).includes('were cut'))).toHaveLength(1);
    });
});

describe('settings normalization', () => {
    it('clamps numbers, keeps booleans and drops unknown keys', () => {
        const s = normalizeSettings({
            epochTurnLimit: 9999,
            sidecarTimeoutMs: 'abc',
            maxCheckpoints: '7',
            autoSendChoiceChips: true,
            cacheControlMode: 'bogus',
            evil: 1,
        });
        expect(s.epochTurnLimit).toBe(100);
        expect(s.sidecarTimeoutMs).toBe(15000);
        expect(s.maxCheckpoints).toBe(7);
        expect(s.autoSendChoiceChips).toBe(true);
        expect(s.cacheControlMode).toBe('auto');
        expect('evil' in s).toBe(false);
    });
});

describe('sidecar structured output', () => {
    it('sends the schema first and repeats the call without it when the reply is an empty object', async () => {
        const requests = [];
        const res = await extractTurnDelta({
            campaign: { player: {}, npcs: {} },
            recentTurns: [{ role: 'assistant', content: 'You rest.' }],
            generateRaw: async (req) => {
                requests.push(req);
                return req.jsonSchema ? '{}' : JSON.stringify({ timeElapsedHours: 8, summary: 'Rested' });
            },
        });
        expect(res.ok).toBe(true);
        expect(requests).toHaveLength(2);
        expect(requests[0].jsonSchema.name).toBe('adventure_state_delta');
        expect(requests[1].jsonSchema).toBeUndefined();
    });
});

describe('checkpoint pool', () => {
    it('stores unchanged world slices once, rewinds exactly and exports full snapshots', async () => {
        const { createCheckpoint, rewindToCheckpoint } = await import('../src/state/checkpoints.js');
        const { createDefaultCampaign } = await import('../src/state/defaults.js');
        const { exportCampaignToJson, importCampaignFromJson } = await import('../src/state/migrations.js');
        const { compactCheckpoints } = await import('../src/state/checkpoint-pool.js');

        let camp = createDefaultCampaign({ title: 'Pool' });
        camp.npcs.npc_a = { npcId: 'npc_a', name: 'Ada', role: 'Smith', knownFacts: ['x'.repeat(2000)] };
        for (let i = 0; i < 10; i += 1) {
            camp.player.resources.currency = 100 + i;
            camp = createCheckpoint(camp, { messageIndex: i }).updatedCampaign;
        }
        const firstId = camp.checkpoints[0].checkpointId;
        expect(camp.checkpoints[0].snapshot.world.map).toHaveProperty('$pool');
        // Ten checkpoints, one shared copy of the map and of the NPC book.
        const mapKeys = new Set(camp.checkpoints.map((cp) => cp.snapshot.world.map.$pool));
        expect(mapKeys.size).toBe(1);
        expect(JSON.stringify(camp).split('x'.repeat(2000)).length - 1).toBe(2);

        camp.world.map.nodes[0].name = 'Changed';
        const rewound = rewindToCheckpoint(camp, firstId);
        expect(rewound.ok).toBe(true);
        expect(rewound.updatedCampaign.player.resources.currency).toBe(100);
        expect(rewound.updatedCampaign.world.map.nodes[0].name).toBe('Oakhaven Market Gate');

        const exported = JSON.parse(exportCampaignToJson(camp));
        expect(JSON.stringify(exported)).not.toContain('$pool');
        expect(exported.campaign.checkpoints[0].snapshot.world.map.nodes[0].name).toBe('Oakhaven Market Gate');

        const imported = importCampaignFromJson(JSON.stringify(exported), { regenerateId: true });
        expect(imported.ok).toBe(true);
        compactCheckpoints(imported.campaign);
        expect(imported.campaign.checkpoints[9].snapshot.world.map).toHaveProperty('$pool');
    });
});
