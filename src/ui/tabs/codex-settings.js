/**
 * @fileoverview Shared Global Extension Settings UI used in both SillyTavern's Extensions Menu
 * (#extensions_settings2) and inside the Story / Adventure Mode workspace (Codex / Settings).
 */

import { FEATURE_SPECS, THEME_PRESETS } from '../../state/features.js';
import { NUMERIC_SETTING_SPECS } from '../../state/settings.js';

const PROFILE_SPECS = [
    { key: 'narratorConnectionProfile', label: 'Narrator Connection Profile' },
    { key: 'sidecarConnectionProfile', label: 'Sidecar Delta Profile' },
    { key: 'compactorConnectionProfile', label: 'Epoch Compactor Profile' },
    { key: 'generatorConnectionProfile', label: 'World / Persona Generator Profile' },
];

const TOGGLE_SPECS = [
    { key: 'streamResponses', label: 'Stream Narrator Replies' },
    { key: 'sidecarEnabled', label: 'Async Sidecar Extraction' },
    { key: 'autoGenerateOpening', label: 'Auto-Generate Opening Scene' },
    { key: 'stripChoicesFromDisplay', label: 'Hide <choices> in Chat' },
    { key: 'autoSendChoiceChips', label: 'Send Choice Chips Immediately' },
];

/**
 * @param {string} labelText
 * @param {HTMLElement} control
 */
function wrapField(labelText, control) {
    const field = document.createElement('label');
    field.className = 'stam-field';
    const lbl = document.createElement('span');
    lbl.className = 'stam-muted';
    lbl.textContent = labelText;
    field.append(lbl, control);
    return field;
}

/**
 * Renders the full configurable Global Settings cards (LLM Profiles, Behavior Toggles,
 * New Adventure Defaults, Feature Toggles, and Numeric Budgets/Timeouts).
 * @param {HTMLElement} container
 * @param {Object} deps
 * @param {Record<string, any>} deps.store
 * @param {Array<{ id: string, name: string }>} [deps.connectionProfiles]
 * @param {(toast: Record<string, any>) => void} [deps.onToast]
 */
export function renderGlobalSettingsForm(container, { store, connectionProfiles = [], onToast = () => {} }) {
    const settings = store.getSettings();

    // 1. Multi-Profile Routing & Narration
    const profileCard = document.createElement('section');
    profileCard.className = 'stam-card';
    const pTitle = document.createElement('h3');
    pTitle.className = 'stam-card-title';
    pTitle.textContent = 'AI Profiles & Prompt Caching';
    profileCard.append(pTitle);

    for (const spec of PROFILE_SPECS) {
        const sel = document.createElement('select');
        sel.className = 'stam-select';
        sel.dataset.settingKey = spec.key;
        const defOpt = document.createElement('option');
        defOpt.value = '';
        defOpt.textContent = 'Use Active SillyTavern Connection';
        defOpt.selected = !settings[spec.key];
        sel.append(defOpt);
        for (const prof of connectionProfiles) {
            const o = document.createElement('option');
            o.value = prof.id;
            o.textContent = prof.name;
            o.selected = settings[spec.key] === prof.id;
            sel.append(o);
        }
        sel.addEventListener('change', () => {
            store.updateSettings({ [spec.key]: sel.value });
            onToast({ message: `${spec.label} updated`, tone: 'info' });
        });
        profileCard.append(wrapField(spec.label, sel));
    }

    const modeSelect = document.createElement('select');
    modeSelect.className = 'stam-select';
    modeSelect.dataset.settingKey = 'cacheControlMode';
    for (const opt of [
        { v: 'auto', l: 'Auto-detect' },
        { v: 'anthropic', l: 'Anthropic Explicit Breakpoints' },
        { v: 'none', l: 'Plain Prefix Only' },
    ]) {
        const o = document.createElement('option');
        o.value = opt.v;
        o.textContent = opt.l;
        o.selected = settings.cacheControlMode === opt.v;
        modeSelect.append(o);
    }
    modeSelect.addEventListener('change', () => {
        store.updateSettings({ cacheControlMode: modeSelect.value });
        onToast({ message: `Cache mode set to ${modeSelect.value}`, tone: 'info' });
    });
    profileCard.append(wrapField('Cache Breakpoints', modeSelect));

    const gmNotes = document.createElement('textarea');
    gmNotes.className = 'stam-textarea';
    gmNotes.dataset.settingKey = 'defaultCustomInstructions';
    gmNotes.placeholder = 'Optional default Game Master style, pacing, or narrative rules applied to new adventures...';
    gmNotes.value = settings.defaultCustomInstructions ?? '';
    gmNotes.addEventListener('change', () => {
        store.updateSettings({ defaultCustomInstructions: gmNotes.value });
        onToast({ message: 'Default GM instructions saved', tone: 'info' });
    });
    profileCard.append(wrapField('Default GM Instructions', gmNotes));
    container.append(profileCard);

    // 2. New Adventure Defaults & Feature Toggles
    const defaultsCard = document.createElement('section');
    defaultsCard.className = 'stam-card';
    const dTitle = document.createElement('h3');
    dTitle.className = 'stam-card-title';
    dTitle.textContent = 'Default New Adventure Setup & Features';
    defaultsCard.append(dTitle);

    const playSel = document.createElement('select');
    playSel.className = 'stam-select';
    playSel.dataset.settingKey = 'defaultPlayMode';
    for (const opt of [
        { v: 'ttrpg', l: 'Structured TTRPG (Checks & Combat)' },
        { v: 'cyoa', l: 'CYOA (Narrative Choice Chips)' },
    ]) {
        const o = document.createElement('option');
        o.value = opt.v;
        o.textContent = opt.l;
        o.selected = settings.defaultPlayMode === opt.v;
        playSel.append(o);
    }
    playSel.addEventListener('change', () => store.updateSettings({ defaultPlayMode: playSel.value }));
    defaultsCard.append(wrapField('Default Play Mode', playSel));

    const progSel = document.createElement('select');
    progSel.className = 'stam-select';
    progSel.dataset.settingKey = 'defaultProgressionMode';
    for (const opt of [
        { v: 'power_scaling', l: 'Power Scaling (Tiers & Hidden Power)' },
        { v: 'stat_skill', l: 'Stat & Skill (Attributes & Skill Levels)' },
        { v: 'simple_level', l: 'Simple Level (Milestones & Traits)' },
    ]) {
        const o = document.createElement('option');
        o.value = opt.v;
        o.textContent = opt.l;
        o.selected = settings.defaultProgressionMode === opt.v;
        progSel.append(o);
    }
    progSel.addEventListener('change', () => store.updateSettings({ defaultProgressionMode: progSel.value }));
    defaultsCard.append(wrapField('Default Progression System', progSel));

    const themeSel = document.createElement('select');
    themeSel.className = 'stam-select';
    themeSel.dataset.settingKey = 'defaultThemePreset';
    for (const preset of THEME_PRESETS) {
        const o = document.createElement('option');
        o.value = preset.id;
        o.textContent = `${preset.label} (${preset.genre})`;
        o.selected = settings.defaultThemePreset === preset.id;
        themeSel.append(o);
    }
    themeSel.addEventListener('change', () => store.updateSettings({ defaultThemePreset: themeSel.value }));
    defaultsCard.append(wrapField('Default World Theme Preset', themeSel));

    const featHeading = document.createElement('div');
    featHeading.className = 'stam-muted';
    featHeading.textContent = 'Default Active Game Features (can also be changed per adventure):';
    defaultsCard.append(featHeading);

    const featGrid = document.createElement('div');
    featGrid.className = 'stam-feature-grid';
    const defFeat = settings.defaultFeatures ?? {};
    for (const spec of FEATURE_SPECS) {
        const active = defFeat[spec.key] !== false;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `stam-btn stam-feature-toggle${active ? ' stam-btn-active' : ''}`;
        btn.dataset.featureKey = spec.key;
        btn.setAttribute('aria-pressed', String(active));
        btn.title = spec.description;
        btn.textContent = `${active ? '✓' : '✕'} ${spec.label}`;
        btn.addEventListener('click', () => {
            const cur = store.getSettings().defaultFeatures ?? {};
            store.updateSettings({
                defaultFeatures: { ...cur, [spec.key]: cur[spec.key] === false },
            });
        });
        featGrid.append(btn);
    }
    defaultsCard.append(featGrid);
    container.append(defaultsCard);

    // 3. Engine Behavior & Numeric Budgets
    const engineCard = document.createElement('section');
    engineCard.className = 'stam-card';
    const eTitle = document.createElement('h3');
    eTitle.className = 'stam-card-title';
    eTitle.textContent = 'Engine Behavior & Limits';
    engineCard.append(eTitle);

    const toggleWrap = document.createElement('div');
    toggleWrap.className = 'stam-feature-grid';
    for (const spec of TOGGLE_SPECS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `stam-btn${settings[spec.key] ? ' stam-btn-active' : ''}`;
        btn.dataset.settingKey = spec.key;
        btn.textContent = `${spec.label}: ${settings[spec.key] ? 'ON' : 'OFF'}`;
        btn.setAttribute('aria-pressed', String(Boolean(settings[spec.key])));
        btn.addEventListener('click', () => {
            store.updateSettings({ [spec.key]: !store.getSettings()[spec.key] });
        });
        toggleWrap.append(btn);
    }
    engineCard.append(toggleWrap);

    for (const spec of NUMERIC_SETTING_SPECS) {
        const input = document.createElement('input');
        input.type = 'number';
        input.inputMode = 'numeric';
        input.className = 'stam-input';
        input.dataset.settingKey = spec.key;
        input.min = String(spec.min);
        input.max = String(spec.max);
        input.step = String(spec.step);
        input.value = String(settings[spec.key]);
        input.addEventListener('change', () => {
            const next = store.updateSettings({ [spec.key]: input.value });
            input.value = String(next[spec.key]);
        });
        const label = `${spec.label}${spec.unit ? ` (${spec.unit})` : ''} · ${spec.min}-${spec.max}`;
        engineCard.append(wrapField(label, input));
    }

    container.append(engineCard);
}

export { renderGlobalSettingsForm as renderSettingsCard };
