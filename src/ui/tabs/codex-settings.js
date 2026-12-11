/**
 * @fileoverview Settings card for the Codex Chronicle sub-tab: connection profile routing,
 * cache breakpoints, toggles and every numeric limit (SPEC §6 Phase 4).
 */

import { NUMERIC_SETTING_SPECS } from '../../state/settings.js';

const PROFILE_SPECS = [
    { key: 'sidecarConnectionProfile', label: 'Sidecar Delta Profile' },
    { key: 'compactorConnectionProfile', label: 'Epoch Compactor Profile' },
    { key: 'generatorConnectionProfile', label: 'World / Persona Generator Profile' },
];

const TOGGLE_SPECS = [
    { key: 'sidecarEnabled', label: 'Async Sidecar Extraction' },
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
 * Renders the settings card.
 * @param {HTMLElement} container
 * @param {Object} deps
 * @param {Record<string, any>} deps.store
 * @param {Array<{ id: string, name: string }>} [deps.connectionProfiles]
 * @param {(toast: Record<string, any>) => void} deps.onToast
 */
export function renderSettingsCard(container, { store, connectionProfiles = [], onToast }) {
    const settings = store.getSettings();
    const card = document.createElement('section');
    card.className = 'stam-card';
    const title = document.createElement('h3');
    title.className = 'stam-card-title';
    title.textContent = 'Multi-Profile Routing & Engine';
    card.append(title);

    for (const spec of PROFILE_SPECS) {
        const sel = document.createElement('select');
        sel.className = 'stam-select';
        const defOpt = document.createElement('option');
        defOpt.value = '';
        defOpt.textContent = 'Use Active SillyTavern Profile';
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
        card.append(wrapField(spec.label, sel));
    }

    const modeSelect = document.createElement('select');
    modeSelect.className = 'stam-select';
    for (const opt of [
        { v: 'auto', l: 'Auto-detect' },
        { v: 'anthropic', l: 'Anthropic Explicit' },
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
    card.append(wrapField('Cache Breakpoints', modeSelect));

    for (const spec of TOGGLE_SPECS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `stam-btn${settings[spec.key] ? ' stam-btn-active' : ''}`;
        btn.textContent = `${spec.label}: ${settings[spec.key] ? 'ON' : 'OFF'}`;
        btn.setAttribute('aria-pressed', String(Boolean(settings[spec.key])));
        btn.addEventListener('click', () => {
            store.updateSettings({ [spec.key]: !settings[spec.key] });
        });
        card.append(btn);
    }

    for (const spec of NUMERIC_SETTING_SPECS) {
        const input = document.createElement('input');
        input.type = 'number';
        input.inputMode = 'numeric';
        input.className = 'stam-input';
        input.min = String(spec.min);
        input.max = String(spec.max);
        input.step = String(spec.step);
        input.value = String(settings[spec.key]);
        // 'change' fires on blur or Enter, so a half-typed number is never saved and clamped.
        input.addEventListener('change', () => {
            const next = store.updateSettings({ [spec.key]: input.value });
            input.value = String(next[spec.key]);
        });
        const label = `${spec.label}${spec.unit ? ` (${spec.unit})` : ''} · ${spec.min}-${spec.max}`;
        card.append(wrapField(label, input));
    }

    container.append(card);
}
