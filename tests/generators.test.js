import { describe, expect, it } from 'vitest';
import {
    generateCastAndHook,
    generatePolitiesAndConflicts,
    generatePowerSystem,
    generatePersona,
    generateWorldSeed,
} from '../src/prompt/generators.js';

describe('Validated World, Power System, Cast & 3-Way Persona Generators', () => {
    it('validates and sanitizes AI-generated World Seed, Power System, Polities, and Cast Memory Books', async () => {
        const seedRes = await generateWorldSeed({
            genre: 'Arcane Punk',
            tone: 'Noir',
            generateRaw: async () =>
                '```json\n{"title":"Cinderhold","genre":"Arcane Punk","tone":"Noir","summary":"A soot-choked citadel powered by ley condensers.","__proto__":{"evil":true}}\n```',
        });
        expect(seedRes.ok).toBe(true);
        if (!seedRes.ok) return;
        expect(seedRes.data.title).toBe('Cinderhold');
        expect(({}).evil).toBeUndefined();

        const psRes = await generatePowerSystem({
            worldSeed: seedRes.data,
            generateRaw: async () =>
                JSON.stringify({
                    name: 'Cinder Resonance',
                    source: 'Condensed furnace aether',
                    acquisition: 'Guild brand ritual',
                    tiers: [
                        { rank: 2, label: 'Furnace', powerRange: [51, 200], description: 'Heat arcs' },
                        { rank: 1, label: 'Ember', powerRange: [10, 50], description: 'Sparks' },
                    ],
                    drawbacks: 'Ash lung',
                    legalityTags: ['unlicensed_cinder'],
                }),
        });
        expect(psRes.ok).toBe(true);
        if (!psRes.ok) return;
        // Tiers sorted canonically by rank!
        expect(psRes.data.tiers.map((t) => t.rank)).toEqual([1, 2]);
        expect(psRes.data.legalityTags).toEqual(['unlicensed_cinder']);

        const polRes = await generatePolitiesAndConflicts({
            worldSeed: seedRes.data,
            powerSystem: psRes.data,
            generateRaw: async () =>
                JSON.stringify({
                    polities: [
                        {
                            id: 'pol_guild',
                            name: 'Foundry Guild',
                            type: 'guild',
                            politicalSystem: 'Oligarchy',
                            stability: 70,
                            resources: 85,
                            laws: [
                                {
                                    id: 'law_cinder',
                                    category: 'magic',
                                    tag: 'unlicensed_cinder',
                                    title: 'Guild Brand Mandate',
                                    severity: 'imprisonment',
                                },
                            ],
                        },
                    ],
                    conflicts: [
                        { id: 'conf_strike', title: 'Dockyard Strike', segments: 6, filled: 2 },
                    ],
                }),
        });
        expect(polRes.ok).toBe(true);
        if (!polRes.ok) return;
        expect(polRes.data.polities[0].laws[0].tag).toBe('unlicensed_cinder');

        const castRes = await generateCastAndHook({
            worldSeed: seedRes.data,
            polities: polRes.data.polities,
            startingNodeId: 'node_01',
            generateRaw: async () =>
                JSON.stringify({
                    npcs: [
                        {
                            npcId: 'npc_warden',
                            name: 'Warden Tusk',
                            role: 'Gate Inspector',
                            factionId: 'pol_guild',
                            knownFacts: ['Checks every brand stamp at dawn.'],
                            secretsHeld: ['Takes bribes from ash runners.'],
                        },
                    ],
                    startingHook: 'Steam hisses over the iron bridge as inspection bells toll.',
                }),
        });
        expect(castRes.ok).toBe(true);
        if (!castRes.ok) return;
        expect(castRes.data.npcs.npc_warden.currentNodeId).toBe('node_01');
        expect(castRes.data.npcs.npc_warden.secretsHeld).toContain('Takes bribes from ash runners.');
    });

    it('generates validated Auto and Prompt-Guided Personas for power_scaling and fails gracefully on corrupt JSON', async () => {
        const personaRes = await generatePersona({
            mode: 'guided',
            userPrompt: 'Hidden Tier 3 mage disguised as a dock courier',
            worldSeed: { title: 'Cinderhold', genre: 'Arcane Punk' },
            polities: [{ id: 'pol_guild', name: 'Foundry Guild' }],
            progressionMode: 'power_scaling',
            generateRaw: async () =>
                JSON.stringify({
                    name: 'Nyx Harlan',
                    archetype: 'Disguised Conduit',
                    originPolityId: 'pol_guild',
                    personaSummary: 'A quiet courier concealing terrifying furnace resonance.',
                    progressionConfig: { trueTier: 3, perceivedTier: 1, affinities: ['Cinder', 'Shadow'] },
                    startingItems: [
                        {
                            name: 'Cracked Brand Medallion',
                            category: 'key',
                            legalityTags: ['unlicensed_cinder'],
                        },
                    ],
                }),
        });
        expect(personaRes.ok).toBe(true);
        if (personaRes.ok) {
            expect(personaRes.data.name).toBe('Nyx Harlan');
            expect(personaRes.data.progression.trueTier).toBe(3);
            expect(personaRes.data.progression.perceivedTier).toBe(1);
            expect(personaRes.data.startingItems[0].name).toBe('Cracked Brand Medallion');
        }

        const failRes = await generatePersona({
            mode: 'auto',
            worldSeed: { title: 'Cinderhold' },
            generateRaw: async () => 'Not valid JSON at all!',
        });
        expect(failRes.ok).toBe(false);
    });
});
