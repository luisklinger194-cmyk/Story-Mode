import { describe, expect, it } from 'vitest';
import { applyValidatedDelta } from '../src/prompt/sidecar.js';
import { createMockSTAdapter } from '../src/st-bridge.js';
import { createCampaignStore } from '../src/state/store.js';

describe('Campaign Store, Multi-Chat Isolation & Undo Snapshots', () => {
    it('strictly isolates campaigns across SillyTavern chats and keeps unbound chats dormant', async () => {
        const bridge = createMockSTAdapter({
            initialChatId: 'chat_alpha',
            chats: {
                chat_alpha: { metadata: {}, messages: [] },
                chat_beta: { metadata: {}, messages: [] },
                chat_unbound: { metadata: {}, messages: [] },
            },
        });
        const store = createCampaignStore(bridge);

        // Chat Alpha creates & binds Campaign A
        const campA = await store.createCampaign(
            { title: 'Northern Reach', playerName: 'Kael' },
            { bindToCurrentChat: true },
        );
        expect(store.getBoundCampaign()?.campaignId).toBe(campA.campaignId);

        // Switch to Chat Beta -> unbound until explicitly bound
        await bridge.switchChat('chat_beta');
        store.handleChatChanged();
        expect(store.getBoundCampaign()).toBeNull();

        const campB = await store.createCampaign(
            { title: 'Sunken Isles', playerName: 'Lyra', playMode: 'cyoa' },
            { bindToCurrentChat: true },
        );
        expect(store.getBoundCampaign()?.campaignId).toBe(campB.campaignId);

        // Mutate Campaign B heavily
        store.updateCampaign(campB.campaignId, (d) => {
            d.player.resources.hp = 7;
            d.player.resources.currency = 999;
        });

        // Switch back to Chat Alpha -> Campaign A must be completely untouched
        await bridge.switchChat('chat_alpha');
        store.handleChatChanged();
        const activeAlpha = store.getBoundCampaign();
        expect(activeAlpha?.campaignId).toBe(campA.campaignId);
        expect(activeAlpha?.player.name).toBe('Kael');
        expect(activeAlpha?.player.resources.hp).toBe(30);
        expect(activeAlpha?.player.resources.currency).toBe(35);

        // Switch to Chat Unbound -> must return null (dormant, zero HUD)
        await bridge.switchChat('chat_unbound');
        store.handleChatChanged();
        expect(store.getBoundCampaign()).toBeNull();
        expect(store.getBoundCampaignId()).toBeNull();
    });

    it('exports and imports campaigns cleanly while rejecting invalid or hostile JSON', async () => {
        const bridge = createMockSTAdapter({ initialChatId: 'chat_1' });
        const store = createCampaignStore(bridge);
        const original = await store.createCampaign(
            { title: 'Crownfall', playerName: 'Torin', traits: ['Iron Will'] },
            { bindToCurrentChat: true },
        );

        const exportedJson = store.exportCampaign(original.campaignId);
        // Importing into the same registry should detect ID collision and assign a fresh campaignId
        const imported = await store.importCampaign(exportedJson);
        expect(imported.ok).toBe(true);
        if (imported.ok) {
            expect(imported.renamedId).toBe(true);
            expect(imported.campaign.campaignId).not.toBe(original.campaignId);
            expect(imported.campaign.title).toBe('Crownfall');
            expect(imported.campaign.player.progression.traits).toContain('Iron Will');
        }

        // Malformed JSON rejected safely
        const badJson = await store.importCampaign('{ broken json');
        expect(badJson.ok).toBe(false);

        // Unsupported future schemaVersion rejected safely
        const futureBundle = JSON.stringify({
            format: 'st-adventure-mode',
            schemaVersion: 99,
            campaign: { schemaVersion: 99, campaignId: 'camp_future', title: 'Future' },
        });
        const futureRes = await store.importCampaign(futureBundle);
        expect(futureRes.ok).toBe(false);

        // Prototype-pollution keys stripped safely on import
        const hostileJson =
            '{"campaignId":"camp_hostile","title":"Safe Title","__proto__":{"polluted":true},"player":{"name":"Safe"}}';
        const hostileRes = await store.importCampaign(hostileJson);
        expect(hostileRes.ok).toBe(true);
        expect(({}).polluted).toBeUndefined();
    });

    it('reverts turn state accurately via Undo snapshot and MESSAGE_DELETED rollback', async () => {
        const bridge = createMockSTAdapter({ initialChatId: 'chat_undo' });
        const store = createCampaignStore(bridge);
        const camp = await store.createCampaign(
            { title: 'Undo Chronicle', playerName: 'Vex' },
            { bindToCurrentChat: true },
        );

        const preHp = camp.player.resources.hp;
        const preGold = camp.player.resources.currency;
        const preT0 = camp.memory.cachedTier0;
        const preT1 = camp.memory.cachedTier1;

        const applied = applyValidatedDelta(
            camp,
            {
                resourceDeltas: { hp: -9, currency: -20 },
                inventoryOps: [{ op: 'add', item: { name: 'Rusty Key', category: 'key' } }],
                timeElapsedHours: 4,
                summary: 'Fought sewer rats.',
            },
            { messageIndex: 2 },
        );
        store.updateCampaign(camp.campaignId, () => applied.updatedCampaign);
        store.recordUndoEntry(camp.campaignId, 2, applied.undoSnapshot, applied.chipSummary);

        const mutated = store.getCampaign(camp.campaignId);
        expect(mutated.player.resources.hp).toBe(preHp - 9);
        expect(mutated.player.resources.currency).toBe(preGold - 20);
        expect(mutated.player.inventory.items).toHaveLength(1);

        // Trigger Undo
        const didUndo = store.undoMessageDelta(camp.campaignId, 2);
        expect(didUndo).toBe(true);
        const restored = store.getCampaign(camp.campaignId);
        expect(restored.player.resources.hp).toBe(preHp);
        expect(restored.player.resources.currency).toBe(preGold);
        expect(restored.player.inventory.items).toHaveLength(0);
        expect(restored.memory.turnsSinceFlush).toBe(0);
        expect(restored.memory.cachedTier0).toBe(preT0);
        expect(restored.memory.cachedTier1).toBe(preT1);

        // Apply again on msg 3 and verify MESSAGE_DELETED rollback
        const applied3 = applyValidatedDelta(
            restored,
            { resourceDeltas: { hp: -5 } },
            { messageIndex: 3 },
        );
        store.updateCampaign(camp.campaignId, () => applied3.updatedCampaign);
        store.recordUndoEntry(camp.campaignId, 3, applied3.undoSnapshot, applied3.chipSummary);
        expect(store.getCampaign(camp.campaignId).player.resources.hp).toBe(preHp - 5);

        const rolledBack = store.handleMessageDeletedOrSwiped(3);
        expect(rolledBack).toBe(true);
        expect(store.getCampaign(camp.campaignId).player.resources.hp).toBe(preHp);
    });
});
