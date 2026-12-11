import { describe, expect, it } from 'vitest';
import { applyValidatedDelta } from '../src/prompt/sidecar.js';
import { createMockSTAdapter, EXTENSION_KEY } from '../src/st-bridge.js';
import { createCampaignStore } from '../src/state/store.js';

describe('Standalone Campaign Store, Schema v1->v2 Migration & Undo Rollback', () => {
    it('strictly isolates standalone campaigns and switches active campaign cleanly without touching regular ST chats', async () => {
        const bridge = createMockSTAdapter();
        const store = createCampaignStore(bridge);

        const campA = await store.createCampaign({ title: 'Northern Reach', playerName: 'Kael' });
        expect(store.getActiveCampaign()?.campaignId).toBe(campA.campaignId);
        expect(campA.schemaVersion).toBe(2);
        expect(campA.chat.messages).toEqual([]);

        const campB = await store.createCampaign({ title: 'Sunken Isles', playerName: 'Lyra', playMode: 'cyoa' });
        expect(store.getActiveCampaign()?.campaignId).toBe(campB.campaignId);

        store.updateCampaign(campB.campaignId, (d) => {
            d.player.resources.hp = 7;
            d.player.resources.currency = 999;
        });
        store.appendMessage(campB.campaignId, { role: 'user', name: 'Lyra', content: 'Dive beneath the reef.' });

        // Switch back to Campaign A -> Campaign A state & chat transcript remain completely untouched
        store.setActiveCampaign(campA.campaignId);
        const activeAlpha = store.getActiveCampaign();
        expect(activeAlpha?.campaignId).toBe(campA.campaignId);
        expect(activeAlpha?.player.name).toBe('Kael');
        expect(activeAlpha?.player.resources.hp).toBe(30);
        expect(activeAlpha?.player.resources.currency).toBe(35);
        expect(store.getMessages(campA.campaignId)).toHaveLength(0);
        expect(store.getMessages(campB.campaignId)).toHaveLength(1);
    });

    it('auto-migrates legacy schema v1 campaigns stored in extensionSettings to schema v2', () => {
        const bridge = createMockSTAdapter({
            extensionSettings: {
                [EXTENSION_KEY]: {
                    schemaVersion: 1,
                    settings: { sidecarEnabled: true },
                    campaigns: {
                        camp_legacy: {
                            schemaVersion: 1,
                            campaignId: 'camp_legacy',
                            title: 'Legacy Realm',
                            playMode: 'ttrpg',
                            progressionMode: 'simple_level',
                            meta: { boundChatId: 'old_chat_123' },
                            player: { name: 'Rowan', resources: { hp: 22, maxHp: 30, energy: 8, maxEnergy: 10, currency: 50 } },
                            world: { seed: { genre: 'Dark Fantasy', tone: 'Gritty', summary: 'Old world.' } },
                        },
                    },
                },
            },
        });
        const store = createCampaignStore(bridge);
        const migrated = store.getCampaign('camp_legacy');
        expect(migrated).not.toBeNull();
        expect(migrated.schemaVersion).toBe(2);
        expect(migrated.status).toBe('active');
        expect(migrated.chat.messages).toEqual([]);
        expect(migrated.features.combat).toBe(true);
        expect(migrated.player.name).toBe('Rowan');
        expect(migrated.memory.cachedTier0).toContain('Legacy Realm');
    });

    it('exports and imports standalone campaigns with chat history while rejecting invalid or hostile JSON', async () => {
        const bridge = createMockSTAdapter();
        const store = createCampaignStore(bridge);
        const original = await store.createCampaign({
            title: 'Crownfall',
            playerName: 'Torin',
            traits: ['Iron Will'],
            customInstructions: 'Keep prose concise and atmospheric.',
        });
        store.appendMessage(original.campaignId, { role: 'user', name: 'Torin', content: 'Approach the gate.' });
        store.appendMessage(original.campaignId, { role: 'assistant', name: 'Game Master', content: 'Iron hinges groan.' });

        const exportedJson = store.exportCampaign(original.campaignId);
        const imported = await store.importCampaign(exportedJson);
        expect(imported.ok).toBe(true);
        if (imported.ok) {
            expect(imported.renamedId).toBe(true);
            expect(imported.campaign.campaignId).not.toBe(original.campaignId);
            expect(imported.campaign.title).toBe('Crownfall');
            expect(imported.campaign.customInstructions).toBe('Keep prose concise and atmospheric.');
            expect(imported.campaign.chat.messages).toHaveLength(2);
            expect(imported.campaign.player.progression.traits).toContain('Iron Will');
        }

        expect((await store.importCampaign('{ broken json')).ok).toBe(false);

        const futureBundle = JSON.stringify({
            format: 'st-adventure-mode',
            schemaVersion: 99,
            campaign: { schemaVersion: 99, campaignId: 'camp_future', title: 'Future' },
        });
        expect((await store.importCampaign(futureBundle)).ok).toBe(false);

        const hostileJson =
            '{"campaignId":"camp_hostile","title":"Safe Title","__proto__":{"polluted":true},"player":{"name":"Safe"}}';
        const hostileRes = await store.importCampaign(hostileJson);
        expect(hostileRes.ok).toBe(true);
        expect(({}).polluted).toBeUndefined();
    });

    it('reverts turn state accurately via Undo snapshot and standalone deleteMessageAt rollback', async () => {
        const bridge = createMockSTAdapter();
        const store = createCampaignStore(bridge);
        const camp = await store.createCampaign({ title: 'Undo Chronicle', playerName: 'Vex' });

        const preHp = camp.player.resources.hp;
        const preGold = camp.player.resources.currency;
        const preT0 = camp.memory.cachedTier0;
        const preT1 = camp.memory.cachedTier1;

        store.appendMessage(camp.campaignId, { role: 'user', name: 'Vex', content: 'Enter the sewers.' });
        const gm = store.appendMessage(camp.campaignId, { role: 'assistant', name: 'Game Master', content: 'Rats ambush you!' });

        const applied = applyValidatedDelta(
            store.getCampaign(camp.campaignId),
            {
                resourceDeltas: { hp: -9, currency: -20 },
                inventoryOps: [{ op: 'add', item: { name: 'Rusty Key', category: 'key' } }],
                timeElapsedHours: 4,
                summary: 'Fought sewer rats.',
            },
            { messageIndex: gm.index },
        );
        store.updateCampaign(camp.campaignId, () => applied.updatedCampaign);
        store.recordUndoEntry(camp.campaignId, gm.index, applied.undoSnapshot, applied.chipSummary, {
            messageKey: `id_${gm.message.id}`,
            delta: { resourceDeltas: { hp: -9, currency: -20 } },
        });

        expect(store.getCampaign(camp.campaignId).player.resources.hp).toBe(preHp - 9);
        expect(store.getCampaign(camp.campaignId).player.resources.currency).toBe(preGold - 20);
        expect(store.getCampaign(camp.campaignId).memory.cachedTier0).toBe(preT0);
        expect(store.getCampaign(camp.campaignId).memory.cachedTier1).toBe(preT1);

        // Undo reverts exact HP/gold/inventory
        expect(store.undoMessageDelta(camp.campaignId, gm.index)).toBe(true);
        expect(store.getCampaign(camp.campaignId).player.resources.hp).toBe(preHp);
        expect(store.getCampaign(camp.campaignId).player.resources.currency).toBe(preGold);
        expect(store.getCampaign(camp.campaignId).player.inventory.items).toHaveLength(0);

        // Deleting a message reverts its active delta and removes it from campaign.chat.messages
        const gm2 = store.appendMessage(camp.campaignId, { role: 'assistant', name: 'Game Master', content: 'Trap springs!' });
        const cur = store.getCampaign(camp.campaignId);
        const applied2 = applyValidatedDelta(cur, { resourceDeltas: { hp: -5 }, summary: 'Trap.' }, { messageIndex: gm2.index });
        store.updateCampaign(camp.campaignId, () => applied2.updatedCampaign);
        store.recordUndoEntry(camp.campaignId, gm2.index, applied2.undoSnapshot, applied2.chipSummary, {
            messageKey: `id_${gm2.message.id}`,
            delta: { resourceDeltas: { hp: -5 } },
        });
        expect(store.getCampaign(camp.campaignId).player.resources.hp).toBe(preHp - 5);

        expect(store.deleteMessageAt(camp.campaignId, gm2.index)).toBe(true);
        expect(store.getCampaign(camp.campaignId).player.resources.hp).toBe(preHp);
        expect(store.getMessages(camp.campaignId)).toHaveLength(2);
    });
});
