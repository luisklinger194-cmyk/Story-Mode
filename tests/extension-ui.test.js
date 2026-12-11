import { describe, expect, it } from 'vitest';
import { initAdventureMode } from '../index.js';
import { createMockSTAdapter } from '../src/st-bridge.js';

/**
 * Minimal lightweight DOM shim? No — we test pure wiring and also test real DOM controllers
 * via Node-safe assertions on the exported APIs + controller state.
 * Full DOM rendering & 390x844 layout are additionally verified in a real browser against mobile-harness.html.
 */
describe('Standalone Extension Entrypoint & Pre-Game Configuration API', () => {
    it('starts closed without hijacking regular chats and opens cleanly into Lobby, Studio, and Chat views', async () => {
        const bridge = createMockSTAdapter({
            streamChatCompletion: async () => 'The lanterns flicker in the autumn wind.',
            generateRaw: async () => JSON.stringify({ summary: 'Calm evening.' }),
        });

        const app = initAdventureMode({ bridge });
        try {
            expect(app.isWorkspaceOpen()).toBe(false);

            // Configure extension settings BEFORE any adventure exists
            const updated = app.store.updateSettings({
                narratorConnectionProfile: 'prof_narrator_claude',
                defaultPlayMode: 'cyoa',
                defaultProgressionMode: 'stat_skill',
                defaultThemePreset: 'cyberpunk',
                defaultFeatures: { combat: false, shops: false },
            });
            expect(updated.narratorConnectionProfile).toBe('prof_narrator_claude');
            expect(updated.defaultFeatures.combat).toBe(false);
            expect(updated.defaultFeatures.shops).toBe(false);
            expect(updated.defaultFeatures.quests).toBe(true);

            // Open Pre-Game Studio -> creates a 'setup' draft inheriting all configured defaults
            app.openWorkspace('studio', null);
            await Promise.resolve();
            expect(app.isWorkspaceOpen()).toBe(true);
            expect(app.getActiveView()).toBe('studio');

            const draft = app.store.getActiveCampaign();
            expect(draft).not.toBeNull();
            expect(draft.status).toBe('setup');
            expect(draft.playMode).toBe('cyoa');
            expect(draft.progressionMode).toBe('stat_skill');
            expect(draft.world.seed.genre).toBe('Cyberpunk Sci-Fi');
            expect(draft.features.combat).toBe(false);
            expect(draft.features.shops).toBe(false);
            expect(draft.features.quests).toBe(true);

            // Transition to active chat and send a standalone message
            app.store.updateCampaign(draft.campaignId, (d) => { d.status = 'active'; }, { rebuildTier0: true, rebuildTier1: true });
            app.openWorkspace('chat', draft.campaignId);
            expect(app.getActiveView()).toBe('chat');

            const res = await app.chatEngine.sendUserMessage(draft.campaignId, 'Scan the skyline.');
            expect(res.ok).toBe(true);
            expect(app.store.getMessages(draft.campaignId)).toHaveLength(2);

            // Closing workspace returns cleanly without destroying campaign data
            app.closeWorkspace();
            expect(app.isWorkspaceOpen()).toBe(false);
            expect(app.store.getMessages(draft.campaignId)).toHaveLength(2);
        } finally {
            app.destroy();
        }
    });
});
