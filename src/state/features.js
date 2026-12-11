/**
 * @fileoverview Feature toggles and Theme Presets for Story / Adventure Mode.
 * Pure, deterministic definitions shared across Extension Settings, Pre-Game Studio,
 * prompt assembly, sidecar gating, and UI tabs.
 */

/**
 * @typedef {Object} FeatureFlags
 * @property {boolean} combat
 * @property {boolean} inventory
 * @property {boolean} shops
 * @property {boolean} quests
 * @property {boolean} conditions
 * @property {boolean} abilities
 * @property {boolean} geopolitics
 * @property {boolean} conflicts
 * @property {boolean} worldMap
 * @property {boolean} npcMemory
 * @property {boolean} diceRoller
 * @property {boolean} mediaGeneration
 */

/** @type {Readonly<FeatureFlags>} */
export const DEFAULT_FEATURES = Object.freeze({
    combat: true,
    inventory: true,
    shops: true,
    quests: true,
    conditions: true,
    abilities: true,
    geopolitics: true,
    conflicts: true,
    worldMap: true,
    npcMemory: true,
    diceRoller: true,
    mediaGeneration: true,
});

/**
 * @typedef {Object} FeatureSpec
 * @property {keyof FeatureFlags} key
 * @property {string} label
 * @property {string} description
 */

/** @type {ReadonlyArray<FeatureSpec>} */
export const FEATURE_SPECS = Object.freeze([
    { key: 'combat', label: 'Tactical Combat & Initiative', description: 'Turn-based combat tracker, defense, and weapon damage dice.' },
    { key: 'inventory', label: 'Inventory & Encumbrance', description: 'Equipment slots, weight/slot load tracking, and item actions.' },
    { key: 'shops', label: 'Merchants & Local Shops', description: 'Location-based merchants with stock and buy/sell pricing.' },
    { key: 'quests', label: 'Quest Journal & Objectives', description: 'Active quests, checklists, rewards, and completion tracking.' },
    { key: 'conditions', label: 'Status Effects & Resting', description: 'Timed buffs/debuffs, check modifiers, and short/long rests.' },
    { key: 'abilities', label: 'Abilities & Energy Skills', description: 'Learnable powers spending energy with check bonuses.' },
    { key: 'geopolitics', label: 'Factions, Diplomacy & Laws', description: 'Polities, alliances, enforced laws, bounties, and contraband.' },
    { key: 'conflicts', label: 'Conflict Clocks & World Turns', description: 'Segmented progress clocks that reshape territory and laws.' },
    { key: 'worldMap', label: 'Interactive World Map & Travel', description: 'Pan/zoom node map, fog of war, routes, and travel time.' },
    { key: 'npcMemory', label: 'NPC Memory Books & Party', description: 'Per-NPC knowledge asymmetry, relationships, and companions.' },
    { key: 'diceRoller', label: 'Dice & Check Roller', description: 'Deterministic d20/custom dice roller and pre-rolled checks.' },
    { key: 'mediaGeneration', label: 'Portraits & Map Backdrops', description: 'Optional SillyTavern /sd image generation hooks.' },
]);

/**
 * Curated Theme Presets for one-tap world setup in the Pre-Game Studio and Extension Settings.
 * @type {ReadonlyArray<Record<string, any>>}
 */
export const THEME_PRESETS = Object.freeze([
    {
        id: 'dark_fantasy',
        label: 'Dark Fantasy',
        title: 'Ashes of the Iron Crown',
        genre: 'Dark Fantasy',
        tone: 'Gritty Political',
        summary: 'A rain-swept border province divided by rival regencies, licensed Aether guilds, and simmering succession wars.',
        playMode: 'ttrpg',
        progressionMode: 'power_scaling',
        era: 'Year 412',
        season: 'Autumn',
        startNodeName: 'Oakhaven Market Gate',
        startRegion: 'Northmarch',
        neighborNodeName: 'Ashen Ridge Watch',
        startingHook: 'Lanterns sway above the rain-slicked gatehouse as Crown wardens inspect every wagon for unlicensed relics.',
    },
    {
        id: 'high_fantasy',
        label: 'High Fantasy',
        title: 'Chronicles of the Dawnspire',
        genre: 'High Fantasy',
        tone: 'Heroic Adventure',
        summary: 'Ancient sky-spires awaken across sunlit kingdoms as guilds, dragon-riders, and wandering heroes race to chart lost vaults.',
        playMode: 'ttrpg',
        progressionMode: 'stat_skill',
        era: 'Third Age',
        season: 'Spring',
        startNodeName: 'Sunhaven Guildhall',
        startRegion: 'Verdant Vale',
        neighborNodeName: 'Starfall Ruins',
        startingHook: 'Bells chime across Sunhaven Square as a freshly sealed expedition charter is pinned to the brass board.',
    },
    {
        id: 'cyberpunk',
        label: 'Cyberpunk / Sci-Fi',
        title: 'Neon Meridian',
        genre: 'Cyberpunk Sci-Fi',
        tone: 'Noir Thriller',
        summary: 'Megacorporations rule orbital habitats and flooded megacities where illegal neural rigs and black-market data decide who survives.',
        playMode: 'ttrpg',
        progressionMode: 'stat_skill',
        era: '2149 CE',
        season: 'Monsoon',
        startNodeName: 'Sector 4 Night Market',
        startRegion: 'Lower Sprawl',
        neighborNodeName: 'Helios Skybridge',
        startingHook: 'Acid rain hisses on holographic signage while your burner comm vibrates with a high-risk extraction contract.',
    },
    {
        id: 'cultivation',
        label: 'Cultivation / Xianxia',
        title: 'Nine Heavens Path',
        genre: 'Xianxia Cultivation',
        tone: 'Mythic Martial',
        summary: 'Immortal sects contend over spirit-vein mountains while hidden masters conceal realm-shattering breakthroughs behind humble robes.',
        playMode: 'ttrpg',
        progressionMode: 'power_scaling',
        era: 'Jade Era',
        season: 'Winter',
        startNodeName: 'Cloudmist Outer Pavilion',
        startRegion: 'Azure Peaks',
        neighborNodeName: 'Crimson Pill Valley',
        startingHook: 'Incense curls across the stone courtyard as sect elders prepare to measure each disciple’s nascent spiritual roots.',
    },
    {
        id: 'litrpg',
        label: 'LitRPG / Dungeon',
        title: 'Labyrinth of the Obsidian Spire',
        genre: 'LitRPG Dungeon',
        tone: 'Tactical Progression',
        summary: 'A towering dungeon appeared overnight, granting explorers ranked skills, loot tiers, and guild charters on every cleared floor.',
        playMode: 'ttrpg',
        progressionMode: 'stat_skill',
        era: 'Spire Year 7',
        season: 'Summer',
        startNodeName: 'Basecamp Threshold',
        startRegion: 'Floor 0 Plaza',
        neighborNodeName: 'Floor 1 Catacombs',
        startingHook: 'The obsidian portal hums with pale light as delver teams check their packs before descending into the first stratum.',
    },
    {
        id: 'eldritch_noir',
        label: 'Eldritch Mystery',
        title: 'Fog Over Blackharbor',
        genre: 'Eldritch Noir',
        tone: 'Suspenseful Mystery',
        summary: 'Gaslamps flicker along salt-stained wharves where occult syndicates, corrupt constables, and impossible tides threaten sanity.',
        playMode: 'cyoa',
        progressionMode: 'simple_level',
        era: '1894',
        season: 'Autumn',
        startNodeName: 'Blackharbor Pier Seven',
        startRegion: 'Old Docks',
        neighborNodeName: 'Miskatonic Archive',
        startingHook: 'A derelict schooner drifts into Pier Seven without a crew, its brass logbook still wet with ink.',
    },
    {
        id: 'cozy_slice',
        label: 'Cozy Adventure',
        title: 'The Lantern Road',
        genre: 'Cozy Fantasy',
        tone: 'Warm & Whimsical',
        summary: 'Wandering artisans, tea-house spirits, and friendly river towns trade recipes, curiosities, and quiet roadside wonders.',
        playMode: 'cyoa',
        progressionMode: 'simple_level',
        era: 'Harvest Year 12',
        season: 'Spring',
        startNodeName: 'Willowbend Tea Inn',
        startRegion: 'Meadowbrook',
        neighborNodeName: 'Bramblewood Crossing',
        startingHook: 'Steam rises from spiced cider mugs as a traveling tinker unrolls a hand-painted map of forgotten orchard shrines.',
    },
]);

/**
 * Normalizes a partial feature-flag object against DEFAULT_FEATURES.
 * @param {unknown} raw
 * @param {Partial<FeatureFlags>} [fallback]
 * @returns {FeatureFlags}
 */
export function normalizeFeatures(raw, fallback = DEFAULT_FEATURES) {
    const src = raw && typeof raw === 'object' ? /** @type {Record<string, any>} */ (raw) : {};
    const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_FEATURES;
    /** @type {Record<string, boolean>} */
    const out = {};
    for (const spec of FEATURE_SPECS) {
        if (typeof src[spec.key] === 'boolean') {
            out[spec.key] = src[spec.key];
        } else if (typeof base[spec.key] === 'boolean') {
            out[spec.key] = Boolean(base[spec.key]);
        } else {
            out[spec.key] = Boolean(DEFAULT_FEATURES[spec.key]);
        }
    }
    return /** @type {FeatureFlags} */ (out);
}

/**
 * Checks whether a specific feature is enabled for a campaign (defaults to true if omitted).
 * @param {Record<string, any> | null | undefined} campaign
 * @param {keyof FeatureFlags} key
 * @returns {boolean}
 */
export function isFeatureEnabled(campaign, key) {
    const flags = campaign?.features;
    if (!flags || typeof flags !== 'object') return true;
    return flags[key] !== false;
}

/**
 * Returns the preset matching `id`, or the first preset as fallback.
 * @param {string} id
 */
export function getThemePreset(id) {
    return THEME_PRESETS.find((p) => p.id === id) ?? THEME_PRESETS[0];
}
