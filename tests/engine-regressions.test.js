import { describe, expect, it } from 'vitest';
import { diplomacyKey } from '../src/engine/geopolitics.js';
import { applyInventoryOps } from '../src/engine/inventory.js';
import { statSkillStrategy } from '../src/engine/progression/stat-skill.js';
import { buildTier1Prompt, buildTier3EphemeralBlock } from '../src/prompt/assembler.js';
import { executeEpochFlush } from '../src/prompt/epoch-flush.js';
import { advanceCalendar, applyValidatedDelta } from '../src/prompt/sidecar.js';
import { createMockSTAdapter } from '../src/st-bridge.js';
import { createCheckpoint } from '../src/state/checkpoints.js';
import { createCampaignStore, createDefaultCampaign } from '../src/state/store.js';
import { validateSidecarDelta } from '../src/state/validators.js';

describe('Engine & Data-Loss Regressions (B9, B10, B11, B12, B13, B15, R1)', () => {
    it('B9 & B10: preserves portraitUrl, activeCheckpointId, branchName, >10 traits, and normalized NPC status across flush & export/import', async () => {
        const bridge = createMockSTAdapter({ initialChatId: 'chat_rt' });
        const store = createCampaignStore(bridge);
        const traits = Array.from({ length: 14 }, (_, i) => `Trait ${i + 1}`);
        const camp = await store.createCampaign(
            {
                title: 'Round Trip Realm',
                traits,
                npcs: {
                    npc_serra: {
                        npcId: 'npc_serra',
                        name: 'Serra',
                        role: 'Scout',
                        currentNodeId: 'node_01',
                        portraitUrl: '/user/images/serra.png',
                    },
                },
            },
            { bindToCurrentChat: true },
        );

        // Apply sidecar delta with synonym "deceased" -> must normalize to "dead" and survive Epoch Flush
        const validated = validateSidecarDelta({
            npcDeltas: [{ npcId: 'npc_serra', newStatus: 'deceased', trustDelta: 15, summary: 'Fell in battle.' }],
        });
        expect(validated.ok).toBe(true);
        if (!validated.ok) return;
        expect(validated.value.npcDeltas[0].newStatus).toBe('dead');

        const applied = applyValidatedDelta(camp, validated.value, { messageIndex: 1 });
        applied.updatedCampaign.memory.branchName = 'iron_path';

        const flushed = await executeEpochFlush({
            campaign: applied.updatedCampaign,
            chatMessages: [],
            reason: 'manual',
        });
        expect(flushed.ok).toBe(true);
        if (!flushed.ok) return;

        // Portrait & normalized status MUST survive Epoch Flush (B9, B10)
        expect(flushed.updatedCampaign.npcs.npc_serra.portraitUrl).toBe('/user/images/serra.png');
        expect(flushed.updatedCampaign.npcs.npc_serra.status).toBe('dead');
        const activeCpId = flushed.updatedCampaign.memory.activeCheckpointId;
        expect(activeCpId).toBeTruthy();

        store.updateCampaign(camp.campaignId, () => flushed.updatedCampaign, { touchCheckpoints: true });
        const exported = store.exportCampaign(camp.campaignId);
        const imported = await store.importCampaign(exported);
        expect(imported.ok).toBe(true);
        if (!imported.ok) return;

        // Export -> Import round-trip preserves every field (B9)
        expect(imported.campaign.npcs.npc_serra.portraitUrl).toBe('/user/images/serra.png');
        expect(imported.campaign.npcs.npc_serra.status).toBe('dead');
        expect(imported.campaign.memory.activeCheckpointId).toBe(activeCpId);
        expect(imported.campaign.memory.branchName).toBe('iron_path');
        expect(imported.campaign.player.progression.traits).toHaveLength(14);
    });

    it('B11: creates strictly unique checkpoint IDs even after exceeding the 50-checkpoint cap', () => {
        let camp = createDefaultCampaign({ title: 'Many Saves' });
        for (let i = 0; i < 55; i += 1) {
            const res = createCheckpoint(camp, { epoch: 1, messageIndex: 4, label: `Save ${i + 1}` });
            camp = res.updatedCampaign;
        }
        expect(camp.checkpoints).toHaveLength(50);
        const uniqueIds = new Set(camp.checkpoints.map((c) => c.checkpointId));
        expect(uniqueIds.size).toBe(50);
    });

    it('B12: consume inventory op removes op.quantity items rather than hardcoding 1', () => {
        const inv = {
            encumbranceMode: 'slots',
            maxSlots: 12,
            maxWeight: 50,
            items: [{ id: 'item_arrows', name: 'Iron Arrows', category: 'consumable', quantity: 10, slots: 1, weight: 0.1, rarity: 'common', equippedSlot: null, legalityTags: [] }],
        };
        const res = applyInventoryOps(inv, [{ op: 'consume', itemId: 'item_arrows', quantity: 3 }]);
        expect(res.updatedInventory.items[0].quantity).toBe(7);
        expect(res.notifications[0]).toContain('3x');
    });

    it('B13: sidecar-created skill without name gets a clean title-cased name instead of empty string', () => {
        const validated = validateSidecarDelta({
            progressionOps: { skillTicks: [{ skillId: 'lockpicking', ticks: 1 }] },
        });
        expect(validated.ok).toBe(true);
        if (!validated.ok) return;
        expect(validated.value.progressionOps.skillTicks[0].name).toBeUndefined();

        const camp = createDefaultCampaign({ title: 'Skill Test', progressionMode: 'stat_skill' });
        const applied = statSkillStrategy.applyDelta(camp.player, validated.value.progressionOps);
        expect(applied.updatedState.progression.skills.lockpicking.name).toBe('Lockpicking');
        expect(applied.notifications[0]).toBe('Lockpicking +25 XP');
    });

    it('B15 & R1: accumulates fractional hours, rotates season, clamps mid-epoch NPC trust, uses code-point diplomacy keys, and keeps live scores out of Tier 1', () => {
        // Fractional hours carry remainder & 90 days rotates season
        let cal = { day: 1, hour: 8, hourRemainder: 0, season: 'Autumn', era: 'Year 1' };
        cal = advanceCalendar(cal, 0.5);
        expect(cal.hour).toBe(8);
        expect(cal.hourRemainder).toBe(0.5);
        cal = advanceCalendar(cal, 0.5);
        expect(cal.hour).toBe(9);
        expect(cal.hourRemainder).toBe(0);
        cal = advanceCalendar(cal, 24 * 90);
        expect(cal.day).toBe(91);
        expect(cal.season).toBe('Winter');

        // Code-point sorting for diplomacyKey ('Z' < 'a' in UTF-16 code points, independent of locale)
        expect(diplomacyKey('a_pol', 'Z_pol')).toBe('Z_pol::a_pol');

        // Mid-epoch relationship clamped to [-100, 100] & R1 Tier 1 vs Tier 3 separation
        let camp = createDefaultCampaign({
            title: 'Standing Test',
            npcs: {
                npc_vane: {
                    npcId: 'npc_vane',
                    name: 'Captain Vane',
                    role: 'Warden',
                    currentNodeId: 'node_01',
                    relationship: { trust: 90, fear: 0, affinity: 80, debts: [] },
                },
            },
        });
        const applied = applyValidatedDelta(camp, {
            npcDeltas: [{ npcId: 'npc_vane', trustDelta: 40, affinityDelta: 40 }],
        });
        expect(applied.updatedCampaign.npcs.npc_vane.relationship.trust).toBe(100);
        expect(applied.updatedCampaign.npcs.npc_vane.relationship.affinity).toBe(100);

        const tier1 = buildTier1Prompt(applied.updatedCampaign);
        const tier3 = buildTier3EphemeralBlock(applied.updatedCampaign);
        expect(tier1).toContain('"relationshipBand":"devoted"');
        expect(tier1).not.toContain('"trust":100');
        expect(tier3).toContain('npc_standings: Captain Vane[alive] trust:100');
    });
});
