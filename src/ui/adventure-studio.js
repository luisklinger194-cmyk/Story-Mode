/**
 * @fileoverview Full Pre-Game Adventure & World Studio.
 * Gives direct, non-linear access to configure Theme/Genre/Tone/Premise, Power System,
 * World Contents (Factions/Laws, Map/Shops, Conflicts, Cast/Quests/Hook), Hero Persona & Gear,
 * and Feature Toggles + Global Engine Settings BEFORE the adventure begins (or anytime mid-campaign).
 */

import { getProgressionStrategy } from '../engine/progression/index.js';
import { generateWorldSeed } from '../prompt/generators.js';
import { SEASONS } from '../state/constants.js';
import { FEATURE_SPECS, isFeatureEnabled, THEME_PRESETS } from '../state/features.js';
import {
    createWorldContentsStudioRenderer,
    renderPowerSystemSection,
} from './adventure-studio-world.js';
import { createBagTabRenderer } from './tabs/bag-tab.js';
import { renderCharacterTab } from './tabs/character-tab.js';
import { renderGlobalSettingsForm } from './tabs/codex-settings.js';
import { mountPersonaWizard } from './wizards/persona-wizard.js';

const SECTIONS = [
    { id: 'theme', label: '1. Theme & Rules' },
    { id: 'power', label: '2. Power System' },
    { id: 'world', label: '3. World Contents' },
    { id: 'hero', label: '4. Hero & Gear' },
    { id: 'features', label: '5. Features & Engine' },
];

function makeField(labelText, value, onChange, multiline = false, placeholder = '') {
    const wrap = document.createElement('label');
    wrap.className = 'stam-field';
    const lbl = document.createElement('span');
    lbl.className = 'stam-muted';
    lbl.textContent = labelText;
    const input = multiline ? document.createElement('textarea') : document.createElement('input');
    input.className = multiline ? 'stam-textarea' : 'stam-input';
    input.value = String(value ?? '');
    if (placeholder) input.placeholder = placeholder;
    input.addEventListener('change', () => onChange(input.value));
    wrap.append(lbl, input);
    return wrap;
}

/**
 * Creates a stateful Pre-Game Adventure Studio renderer.
 */
export function createAdventureStudioRenderer() {
    let section = /** @type {'theme' | 'power' | 'world' | 'hero' | 'features'} */ ('theme');
    let heroSubTab = /** @type {'persona' | 'sheet' | 'bag'} */ ('persona');
    let conceptHint = '';
    let busy = false;
    const renderWorldContents = createWorldContentsStudioRenderer();
    const renderBag = createBagTabRenderer();

    return function renderStudio(container, deps) {
        const {
            campaign,
            store,
            bridge,
            connectionProfiles = [],
            onToast,
            onBackToLobby,
            onBeginAdventure,
        } = deps;
        if (!campaign) return;
        container.replaceChildren();

        const rerender = () => {
            const fresh = store.getCampaign(campaign.campaignId);
            if (fresh) renderStudio(container, { ...deps, campaign: fresh });
        };

        const shell = document.createElement('div');
        shell.className = 'stam-studio';

        // Header bar
        const topBar = document.createElement('header');
        topBar.className = 'stam-workspace-bar';
        const brand = document.createElement('div');
        brand.className = 'stam-workspace-brand';
        const titleEl = document.createElement('h2');
        titleEl.className = 'stam-workspace-title';
        titleEl.textContent = `🛠 Adventure Studio · ${campaign.title}`;
        const subEl = document.createElement('div');
        subEl.className = 'stam-muted';
        subEl.textContent =
            campaign.status === 'setup'
                ? 'Configure everything before starting — jump freely to any section'
                : 'Editing live adventure setup (rebuilds static prompt cleanly)';
        brand.append(titleEl, subEl);

        const backBtn = document.createElement('button');
        backBtn.type = 'button';
        backBtn.className = 'stam-btn stam-btn-ghost';
        backBtn.textContent = '← Lobby';
        backBtn.addEventListener('click', onBackToLobby);
        topBar.append(brand, backBtn);
        shell.append(topBar);

        // Non-linear Section Switcher
        const nav = document.createElement('nav');
        nav.className = 'stam-filter-bar stam-studio-nav';
        nav.setAttribute('aria-label', 'Adventure Studio Sections');
        for (const s of SECTIONS) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `stam-filter-btn${section === s.id ? ' stam-btn-active' : ''}`;
            btn.dataset.studioSection = s.id;
            btn.textContent = s.label;
            btn.addEventListener('click', () => {
                section = /** @type {any} */ (s.id);
                rerender();
            });
            nav.append(btn);
        }
        shell.append(nav);

        // Scrollable Studio Body
        const body = document.createElement('div');
        body.className = 'stam-studio-body';

        if (section === 'theme') {
            renderThemeSection(body, {
                campaign,
                store,
                bridge,
                conceptHint,
                setConceptHint: (v) => { conceptHint = v; },
                isBusy: () => busy,
                setBusy: (b) => { busy = b; },
                onToast,
                onRerender: rerender,
            });
        } else if (section === 'power') {
            renderPowerSystemSection(body, {
                campaign,
                store,
                bridge,
                onToast,
                onRerender: rerender,
                isBusy: () => busy,
                setBusy: (b) => { busy = b; },
            });
        } else if (section === 'world') {
            renderWorldContents(body, {
                campaign,
                store,
                bridge,
                onToast,
                onRerender: rerender,
                isBusy: () => busy,
                setBusy: (b) => { busy = b; },
            });
        } else if (section === 'hero') {
            const heroNav = document.createElement('div');
            heroNav.className = 'stam-filter-bar';
            for (const ht of [
                { id: 'persona', label: '✨ Persona Creator' },
                { id: 'sheet', label: '⚔ Stats, Abilities & Party' },
                { id: 'bag', label: '🎒 Starting Gear' },
            ]) {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = `stam-filter-btn${heroSubTab === ht.id ? ' stam-btn-active' : ''}`;
                b.textContent = ht.label;
                b.addEventListener('click', () => {
                    heroSubTab = /** @type {any} */ (ht.id);
                    rerender();
                });
                heroNav.append(b);
            }
            body.append(heroNav);

            const heroSlot = document.createElement('div');
            heroSlot.style.display = 'flex';
            heroSlot.style.flexDirection = 'column';
            heroSlot.style.gap = '12px';
            body.append(heroSlot);

            if (heroSubTab === 'persona') {
                mountPersonaWizard(heroSlot, {
                    campaign,
                    store,
                    bridge,
                    onToast,
                    onDone: () => {
                        heroSubTab = 'sheet';
                        rerender();
                    },
                });
            } else if (heroSubTab === 'sheet') {
                renderCharacterTab(heroSlot, {
                    campaign,
                    store,
                    onToast,
                    onStageRoll: (r) => store.setPendingRoll(r),
                    onOpenPersonaWizard: () => {
                        heroSubTab = 'persona';
                        rerender();
                    },
                });
            } else {
                renderBag(heroSlot, {
                    campaign,
                    store,
                    onReferenceInChat: () => onToast({ message: 'Available once you enter the Adventure Chat.', tone: 'info' }),
                    onToast,
                });
            }
        } else {
            renderFeaturesAndEngineSection(body, { campaign, store, connectionProfiles, onToast, onRerender: rerender });
        }

        shell.append(body);

        // Sticky Footer
        const footer = document.createElement('footer');
        footer.className = 'stam-stepper-footer stam-studio-footer';

        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'stam-btn';
        saveBtn.textContent = 'Save Draft';
        saveBtn.addEventListener('click', () => {
            store.updateCampaign(campaign.campaignId, () => {}, { rebuildTier0: true, rebuildTier1: true });
            onToast({ message: `Saved "${campaign.title}"`, tone: 'ok' });
        });

        const beginBtn = document.createElement('button');
        beginBtn.type = 'button';
        beginBtn.className = 'stam-btn stam-btn-primary';
        beginBtn.textContent = campaign.status === 'setup' ? '▶ Begin Adventure' : '▶ Return to Adventure Chat';
        beginBtn.addEventListener('click', () => {
            const wasSetup = campaign.status === 'setup';
            store.updateCampaign(
                campaign.campaignId,
                (d) => {
                    d.status = 'active';
                    if (d.openingHook?.trim() && d.memory.globalChronicle.length === 0) {
                        d.memory.globalChronicle.push({
                            epoch: 1,
                            day: d.calendar.day,
                            reason: 'opening_hook',
                            summary: d.openingHook.trim().slice(0, 480),
                        });
                    }
                },
                { rebuildTier0: true, rebuildTier1: true },
            );
            onBeginAdventure(campaign.campaignId, wasSetup);
        });

        footer.append(saveBtn, beginBtn);
        shell.append(footer);
        container.append(shell);
    };
}

function renderThemeSection(body, { campaign, store, bridge, conceptHint, setConceptHint, isBusy, setBusy, onToast, onRerender }) {
    // Quick Theme Presets Card
    const presetCard = document.createElement('section');
    presetCard.className = 'stam-card';
    const pTitle = document.createElement('h3');
    pTitle.className = 'stam-card-title';
    pTitle.textContent = 'Theme Presets (One-Tap Starting Blueprint)';
    const pRow = document.createElement('div');
    pRow.className = 'stam-roller-row';

    for (const preset of THEME_PRESETS) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `stam-btn${campaign.world?.seed?.genre === preset.genre ? ' stam-btn-active' : ''}`;
        b.textContent = preset.label;
        b.addEventListener('click', () => {
            store.updateCampaign(
                campaign.campaignId,
                (d) => {
                    d.title = preset.title;
                    d.playMode = preset.playMode;
                    d.world.seed = { genre: preset.genre, tone: preset.tone, summary: preset.summary };
                    d.openingHook = preset.startingHook;
                    d.calendar.era = preset.era;
                    d.calendar.season = preset.season;
                    if (d.world.map.nodes[0]) {
                        d.world.map.nodes[0].name = preset.startNodeName;
                        d.world.map.nodes[0].region = preset.startRegion;
                    }
                },
                { rebuildTier0: true, rebuildTier1: true },
            );
            onToast({ message: `Applied "${preset.label}" theme preset`, tone: 'ok' });
            onRerender();
        });
        pRow.append(b);
    }
    presetCard.append(pTitle, pRow);
    body.append(presetCard);

    // Core Identity, Premise & AI Seed Card
    const seedCard = document.createElement('section');
    seedCard.className = 'stam-card';
    const sHead = document.createElement('div');
    sHead.className = 'stam-card-header';
    const sTitle = document.createElement('h3');
    sTitle.className = 'stam-card-title';
    sTitle.textContent = 'World Theme, Premise & Rules';

    const aiBtn = document.createElement('button');
    aiBtn.type = 'button';
    aiBtn.className = 'stam-btn stam-btn-primary';
    aiBtn.disabled = isBusy();
    aiBtn.textContent = isBusy() ? 'Generating…' : '✨ AI Generate Seed';
    aiBtn.addEventListener('click', async () => {
        if (isBusy()) return;
        setBusy(true);
        onRerender();
        try {
            const settings = store.getSettings();
            const res = await generateWorldSeed({
                genre: campaign.world?.seed?.genre,
                tone: campaign.world?.seed?.tone,
                userPrompt: conceptHint,
                generateRaw: (req) => bridge.generateRaw(req),
                timeoutMs: settings.generatorTimeoutMs,
                maxTokens: settings.generatorMaxTokens,
                connectionProfile: settings.generatorConnectionProfile || settings.sidecarConnectionProfile,
            });
            if (!res.ok) {
                onToast({ message: `World Seed AI failed: ${res.error}`, tone: 'error' });
            } else {
                store.updateCampaign(
                    campaign.campaignId,
                    (d) => {
                        d.title = res.data.title;
                        d.world.seed = { genre: res.data.genre, tone: res.data.tone, summary: res.data.summary };
                    },
                    { rebuildTier0: true },
                );
                onToast({ message: `Generated "${res.data.title}"`, tone: 'ok' });
            }
        } finally {
            setBusy(false);
            onRerender();
        }
    });
    sHead.append(sTitle, aiBtn);
    seedCard.append(sHead);

    seedCard.append(
        makeField('AI Concept Prompt (optional)', conceptHint, (v) => setConceptHint(v), false, 'e.g. Floating islands powered by clockwork storms'),
        makeField('Adventure Title', campaign.title, (v) => store.updateCampaign(campaign.campaignId, (d) => { d.title = v.trim() || d.title; }, { rebuildTier0: true })),
        makeField('Genre / Setting Theme', campaign.world?.seed?.genre ?? '', (v) => store.updateCampaign(campaign.campaignId, (d) => { d.world.seed.genre = v.trim(); }, { rebuildTier0: true })),
        makeField('Tone & Atmosphere', campaign.world?.seed?.tone ?? '', (v) => store.updateCampaign(campaign.campaignId, (d) => { d.world.seed.tone = v.trim(); }, { rebuildTier0: true })),
        makeField('World Premise / Lore', campaign.world?.seed?.summary ?? '', (v) => store.updateCampaign(campaign.campaignId, (d) => { d.world.seed.summary = v; }, { rebuildTier0: true }), true),
        makeField('Custom GM Instructions (this adventure)', campaign.customInstructions ?? '', (v) => store.updateCampaign(campaign.campaignId, (d) => { d.customInstructions = v; }, { rebuildTier0: true }), true, 'Writing style, lethality, pacing, narration POV...'),
    );

    // Play Mode & Progression Selectors
    const modeLbl = document.createElement('span');
    modeLbl.className = 'stam-muted';
    modeLbl.textContent = 'Play Style';
    const modeRow = document.createElement('div');
    modeRow.className = 'stam-roller-row';
    for (const pm of [
        { id: 'ttrpg', label: 'TTRPG (Checks & Dice)' },
        { id: 'cyoa', label: 'CYOA (Choice Chips)' },
    ]) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `stam-btn${campaign.playMode === pm.id ? ' stam-btn-active' : ''}`;
        b.textContent = pm.label;
        b.addEventListener('click', () => {
            store.updateCampaign(campaign.campaignId, (d) => { d.playMode = pm.id; }, { rebuildTier0: true });
            onRerender();
        });
        modeRow.append(b);
    }

    const progLbl = document.createElement('span');
    progLbl.className = 'stam-muted';
    progLbl.textContent = 'Progression System';
    const progRow = document.createElement('div');
    progRow.className = 'stam-roller-row';
    for (const m of [
        { id: 'power_scaling', label: 'Power Scaling' },
        { id: 'stat_skill', label: 'Stat & Skill' },
        { id: 'simple_level', label: 'Simple Level' },
    ]) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `stam-btn${campaign.progressionMode === m.id ? ' stam-btn-active' : ''}`;
        b.textContent = m.label;
        b.addEventListener('click', () => {
            if (campaign.progressionMode === m.id) return;
            const strat = getProgressionStrategy(m.id);
            store.updateCampaign(
                campaign.campaignId,
                (d) => {
                    d.progressionMode = m.id;
                    d.player.progression = strat.createInitialState({ archetype: d.player.progression?.archetype || 'Wanderer' });
                },
                { rebuildTier0: true },
            );
            onRerender();
        });
        progRow.append(b);
    }

    // Calendar Era & Season
    const calRow = document.createElement('div');
    calRow.className = 'stam-row';
    const eraIn = document.createElement('input');
    eraIn.className = 'stam-input';
    eraIn.placeholder = 'Era (e.g., Year 412)';
    eraIn.value = campaign.calendar?.era ?? 'Year 1';
    eraIn.addEventListener('change', () => {
        store.updateCampaign(campaign.campaignId, (d) => { d.calendar.era = eraIn.value.trim() || 'Year 1'; });
    });
    const seasonSel = document.createElement('select');
    seasonSel.className = 'stam-select';
    for (const sea of SEASONS) {
        const o = document.createElement('option');
        o.value = sea;
        o.textContent = sea;
        o.selected = campaign.calendar?.season === sea;
        seasonSel.append(o);
    }
    seasonSel.addEventListener('change', () => {
        store.updateCampaign(campaign.campaignId, (d) => { d.calendar.season = seasonSel.value; });
    });
    calRow.append(eraIn, seasonSel);

    seedCard.append(modeLbl, modeRow, progLbl, progRow, calRow);
    body.append(seedCard);
}

function renderFeaturesAndEngineSection(body, { campaign, store, connectionProfiles, onToast, onRerender }) {
    const featCard = document.createElement('section');
    featCard.className = 'stam-card';
    const fTitle = document.createElement('h3');
    fTitle.className = 'stam-card-title';
    fTitle.textContent = `Enabled Features for "${campaign.title}"`;
    const fSub = document.createElement('div');
    fSub.className = 'stam-muted';
    fSub.textContent = 'Toggle which game systems are active in the UI, narrator prompt, and sidecar for this adventure.';
    const grid = document.createElement('div');
    grid.className = 'stam-feature-grid';

    for (const spec of FEATURE_SPECS) {
        const enabled = isFeatureEnabled(campaign, spec.key);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `stam-btn stam-feature-toggle${enabled ? ' stam-btn-active' : ''}`;
        btn.dataset.campaignFeatureKey = spec.key;
        btn.setAttribute('aria-pressed', String(enabled));
        btn.title = spec.description;
        btn.textContent = `${enabled ? '✓' : '✕'} ${spec.label}`;
        btn.addEventListener('click', () => {
            store.updateCampaign(
                campaign.campaignId,
                (d) => { d.features[spec.key] = !isFeatureEnabled(d, spec.key); },
                { rebuildTier0: true, rebuildTier1: true },
            );
            onRerender();
        });
        grid.append(btn);
    }
    featCard.append(fTitle, fSub, grid);
    body.append(featCard);

    renderGlobalSettingsForm(body, { store, connectionProfiles, onToast });
}
