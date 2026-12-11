/**
 * @fileoverview Default schema-v2 CampaignState factory with frozen Tier 0 & Tier 1 caches
 * and standalone chat history.
 */

import { getProgressionStrategy } from '../engine/progression/index.js';
import { buildTier0Prompt, buildTier1Prompt } from '../prompt/assembler.js';
import { createAdventureMessage } from './chat-schema.js';
import { normalizeFeatures } from './features.js';
import { CURRENT_SCHEMA_VERSION, generateCampaignId } from './migrations.js';
import { validateCampaignState } from './validators.js';

/**
 * Creates a fresh schema-v2 CampaignState with pre-built frozen Tier 0 and epoch-locked Tier 1.
 * @param {Object} [config]
 * @param {string} [config.campaignId]
 * @param {string} [config.title]
 * @param {'setup'|'active'} [config.status]
 * @param {'ttrpg'|'cyoa'} [config.playMode]
 * @param {'simple_level'|'stat_skill'|'power_scaling'} [config.progressionMode]
 * @param {string} [config.customInstructions]
 * @param {string} [config.openingHook]
 * @param {Record<string, boolean>} [config.features]
 * @param {Record<string, any>} [config.calendar]
 * @param {string} [config.playerName]
 * @param {string} [config.archetype]
 * @param {string[]} [config.traits]
 * @param {string} [config.personaSummary]
 * @param {Record<string, any>} [config.resources]
 * @param {string} [config.genre]
 * @param {string} [config.tone]
 * @param {string} [config.worldSummary]
 * @param {Record<string, any>} [config.world]
 * @param {Record<string, any>} [config.powerSystem]
 * @param {Array<Record<string, any>>} [config.startingItems]
 * @param {Record<string, any>} [config.npcs]
 * @param {Array<Record<string, any>>} [config.initialMessages]
 * @returns {Record<string, any>}
 */
export function createDefaultCampaign(config = {}) {
    const progressionMode =
        config.progressionMode === 'power_scaling' || config.progressionMode === 'stat_skill'
            ? config.progressionMode
            : 'simple_level';
    const strategy = getProgressionStrategy(progressionMode);
    const campaignId = config.campaignId || generateCampaignId();
    const defaultNodeId = config.world?.map?.currentNodeId ?? 'node_01';

    const messages = Array.isArray(config.initialMessages)
        ? config.initialMessages.map((m) => createAdventureMessage(m))
        : [];

    const raw = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        campaignId,
        title: config.title || 'New Adventure',
        status: config.status === 'setup' ? 'setup' : 'active',
        playMode: config.playMode === 'cyoa' ? 'cyoa' : 'ttrpg',
        progressionMode,
        customInstructions: config.customInstructions || '',
        openingHook: config.openingHook || '',
        features: normalizeFeatures(config.features),
        updatedAt: new Date().toISOString(),
        calendar: {
            day: 1,
            hour: 8,
            season: 'Autumn',
            era: 'Year 1',
            ...(config.calendar && typeof config.calendar === 'object' ? config.calendar : {}),
        },
        world: config.world ?? {
            seed: {
                genre: config.genre || 'Dark Fantasy',
                tone: config.tone || 'Grounded Adventure',
                summary:
                    config.worldSummary ||
                    'A fractured realm of walled cities, uncertain alliances, and ancient frontiers.',
            },
            powerSystem: config.powerSystem ?? {},
            polities: [
                {
                    id: 'pol_01',
                    name: 'Freehold of Oakhaven',
                    type: 'city_state',
                    politicalSystem: 'Merchant Council',
                    stability: 68,
                    resources: 62,
                    capitalNodeId: defaultNodeId,
                    laws: [
                        {
                            id: 'law_01',
                            category: 'contraband',
                            tag: 'concealed_weapon',
                            title: 'Gate Weapons Ban',
                            severity: 'confiscation',
                            summary: 'Concealed blades inside the inner ward are confiscated.',
                        },
                    ],
                },
            ],
            diplomacy: {},
            conflicts: [],
            map: {
                nodes: [
                    {
                        id: defaultNodeId,
                        name: 'Oakhaven Market Gate',
                        region: 'Heartlands',
                        x: 50,
                        y: 50,
                        parentNodeId: null,
                        ownerPolityId: 'pol_01',
                        discovery: 'discovered',
                        status: 'normal',
                        localPoiIds: [],
                        presentNpcIds: [],
                    },
                ],
                edges: [],
                currentNodeId: defaultNodeId,
                backdropUrl: null,
            },
        },
        player: {
            name: config.playerName || 'Kael',
            originPolityId: config.world?.polities?.[0]?.id ?? 'pol_01',
            personaSummary:
                config.personaSummary || 'A pragmatic traveler with sharp eyes and a quiet past.',
            progression: strategy.createInitialState({
                archetype: config.archetype || 'Scout',
                traits: config.traits,
                ...(config.progressionConfig ?? {}),
            }),
            resources: {
                hp: 30,
                maxHp: 30,
                energy: 10,
                maxEnergy: 10,
                currency: 35,
                ...(config.resources && typeof config.resources === 'object' ? config.resources : {}),
            },
            inventory: {
                encumbranceMode: 'slots',
                maxSlots: 12,
                maxWeight: 50,
                items: Array.isArray(config.startingItems) ? config.startingItems : [],
            },
            bounties: {},
        },
        npcs: config.npcs ?? {},
        chat: {
            messages,
            undoEntries: [],
        },
        memory: {
            globalChronicle: [],
            epochCounter: 1,
            turnsSinceFlush: 0,
            lastFlushedMessageIndex: -1,
            cachedTier0: '',
            cachedTier1: '',
            volatileDeltas: [],
        },
        checkpoints: [],
    };

    const validated = validateCampaignState(raw);
    if (!validated.ok) {
        throw new Error(`Invalid default campaign: ${validated.errors.join('; ')}`);
    }
    const campaign = validated.value;
    campaign.memory.cachedTier0 = buildTier0Prompt(campaign, strategy);
    campaign.memory.cachedTier1 = buildTier1Prompt(campaign);
    return campaign;
}
