import { describe, expect, it } from 'vitest';
import {
    addKnownFact,
    addSecretHeld,
    compressEpisodicHistory,
    createNpcMemoryBook,
    foldVolatileDeltasIntoBooks,
    getNpcKnowledgeScope,
    listNpcsSortedByProximity,
} from '../src/engine/memory-books.js';
import { buildTier1Prompt } from '../src/prompt/assembler.js';
import { createDefaultCampaign } from '../src/state/store.js';

describe('Per-NPC Memory Books & Information Asymmetry', () => {
    it('enforces strict information asymmetry: NPC A secret/fact never appears in NPC B knownFacts or Tier 1 secrets', () => {
        const npcA = createNpcMemoryBook({
            npcId: 'npc_krell',
            name: 'Inquisitor Krell',
            role: 'Border Magistrate',
            factionId: 'pol_01',
            currentNodeId: 'node_01',
            knownFacts: ['Saw Kael hide a glowing sigil dagger at Northgate.'],
            secretsHeld: ['Krell is secretly funneling border tariffs to rebel smugglers.'],
        });
        const npcB = createNpcMemoryBook({
            npcId: 'npc_mira',
            name: 'Mira the Archivist',
            role: 'Scholar',
            factionId: 'pol_01',
            currentNodeId: 'node_01',
            knownFacts: ['Knows Kael asked about old aqueduct maps.'],
            secretsHeld: ['Mira forged the council charter ten years ago.'],
        });

        const campaign = createDefaultCampaign({
            title: 'Asymmetry Chronicle',
            npcs: { [npcA.npcId]: npcA, [npcB.npcId]: npcB },
        });
        // Add a private fact exclusively to NPC A
        campaign.npcs.npc_krell = addKnownFact(
            campaign.npcs.npc_krell,
            'Kael used a forged southern merchant pass.',
        );
        campaign.npcs.npc_krell = addSecretHeld(
            campaign.npcs.npc_krell,
            'Krell plans to arrest the council speaker tonight.',
        );

        const scopeA = getNpcKnowledgeScope(campaign, 'npc_krell');
        const scopeB = getNpcKnowledgeScope(campaign, 'npc_mira');

        // NPC A knows its own knownFacts, NOT its private secretsHeld in scope, and NOT NPC B's facts
        expect(scopeA?.knownFacts).toContain('Kael used a forged southern merchant pass.');
        expect(scopeA?.knownFacts).not.toContain('Knows Kael asked about old aqueduct maps.');
        expect(JSON.stringify(scopeA)).not.toContain('funneling border tariffs');
        expect(JSON.stringify(scopeA)).not.toContain('arrest the council speaker');

        // NPC B MUST NOT contain ANY fact or secret belonging to NPC A
        expect(scopeB?.knownFacts).toContain('Knows Kael asked about old aqueduct maps.');
        expect(scopeB?.knownFacts).not.toContain('Kael used a forged southern merchant pass.');
        expect(scopeB?.knownFacts).not.toContain('Saw Kael hide a glowing sigil dagger at Northgate.');
        expect(JSON.stringify(scopeB)).not.toContain('funneling border tariffs');
        expect(JSON.stringify(scopeB)).not.toContain('forged the council charter');

        // Tier 1 serialized snapshot also omits secretsHeld completely
        const tier1 = buildTier1Prompt(campaign);
        expect(tier1).toContain('Saw Kael hide a glowing sigil dagger at Northgate.');
        expect(tier1).toContain('Knows Kael asked about old aqueduct maps.');
        expect(tier1).not.toContain('funneling border tariffs');
        expect(tier1).not.toContain('forged the council charter');
    });

    it('compresses episodicHistory deterministically when exceeding 12 entries', () => {
        let book = createNpcMemoryBook({ npcId: 'npc_01', name: 'Warden' });
        for (let day = 1; day <= 15; day += 1) {
            book.episodicHistory.push({ day, summary: `Encounter on day ${day}.` });
        }
        const compressed = compressEpisodicHistory(book, 12);
        expect(compressed.episodicHistory).toHaveLength(12);
        expect(compressed.episodicHistory[0].summary).toContain('[Earlier Days 1-4]');
        expect(compressed.episodicHistory[11].summary).toBe('Encounter on day 15.');
    });

    it('sorts NPCs by present -> nearby -> distant and promotes mid-epoch npc_stub deltas cleanly', () => {
        const campaign = createDefaultCampaign({
            title: 'Proximity Test',
            npcs: {
                npc_far: { npcId: 'npc_far', name: 'Aurelia', factionId: 'pol_99', currentNodeId: 'node_99' },
                npc_near: { npcId: 'npc_near', name: 'Bram', factionId: 'pol_01', currentNodeId: 'node_02' },
                npc_here: { npcId: 'npc_here', name: 'Zara', factionId: 'pol_01', currentNodeId: 'node_01' },
            },
        });
        const sorted = listNpcsSortedByProximity(campaign);
        expect(sorted.map((s) => s.book.npcId)).toEqual(['npc_here', 'npc_near', 'npc_far']);
        expect(sorted.map((s) => s.proximity)).toEqual(['present', 'nearby', 'distant']);

        const folded = foldVolatileDeltasIntoBooks(
            campaign.npcs,
            [
                {
                    kind: 'npc_stub',
                    npcId: 'npc_courier',
                    name: 'Hooded Courier',
                    role: 'Informant',
                    addedFact: 'Delivered wax-sealed letter to Kael.',
                    summary: 'Met Hooded Courier in the rain.',
                },
            ],
            { day: 3, currentNodeId: 'node_01' },
        );
        expect(folded.promotedNpcIds).toEqual(['npc_courier']);
        expect(folded.updatedNpcs.npc_courier.knownFacts).toContain('Delivered wax-sealed letter to Kael.');
        expect(folded.updatedNpcs.npc_here.knownFacts).not.toContain('Delivered wax-sealed letter to Kael.');
    });
});
