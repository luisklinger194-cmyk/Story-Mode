/**
 * @fileoverview Codex Tab (Characters Memory Books | Chronicle, Live Cache Telemetry & Multi-Profile Routing |
 * Saves, Branching Checkpoints & Wizards) (SPEC §5.2, §6 Phase 4).
 */

import { computeCacheTelemetry } from '../../prompt/telemetry.js';
import { createCharactersSubTabRenderer } from './codex-characters.js';
import { createCheckpointsUiRenderer } from './codex-checkpoints.js';
import { renderSavesSubTab } from './codex-saves.js';

/**
 * Creates a stateful Codex Tab renderer with Characters, Chronicle, and Saves sub-tabs.
 */
export function createCodexTabRenderer() {
    let subTab = /** @type {'characters' | 'chronicle' | 'saves'} */ ('characters');
    /** @type {string | null} */
    let confirmDeleteId = null;
    const renderCharacters = createCharactersSubTabRenderer();
    const renderCheckpoints = createCheckpointsUiRenderer();

    return function renderCodexTab(container, deps) {
        const { campaign, store, onToast } = deps;
        container.replaceChildren();
        const rerender = () =>
            renderCodexTab(container, { ...deps, campaign: store.getBoundCampaign() ?? campaign });

        const switcher = document.createElement('div');
        switcher.className = 'stam-filter-bar';
        for (const entry of [
            { id: 'characters', label: 'Characters' },
            { id: 'chronicle', label: 'Chronicle' },
            { id: 'saves', label: 'Saves & Setup' },
        ]) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `stam-filter-btn${subTab === entry.id ? ' stam-btn-active' : ''}`;
            btn.textContent = entry.label;
            btn.addEventListener('click', () => {
                subTab = /** @type {'characters' | 'chronicle' | 'saves'} */ (entry.id);
                confirmDeleteId = null;
                rerender();
            });
            switcher.append(btn);
        }
        container.append(switcher);

        if (subTab === 'characters') {
            renderCharacters(container, {
                campaign,
                store,
                onToast,
                onGeneratePortrait: deps.onGeneratePortrait,
                onRerender: rerender,
            });
            return;
        }
        if (subTab === 'chronicle') {
            renderChronicleSubTab(container, deps);
            return;
        }
        renderSavesSubTab(
            container,
            {
                ...deps,
                getConfirmDeleteId: () => confirmDeleteId,
                setConfirmDeleteId: (id) => { confirmDeleteId = id; },
            },
            renderCheckpoints,
            rerender,
        );
    };
}

function renderChronicleSubTab(container, deps) {
    const {
        campaign,
        store,
        onToast,
        onManualEpochFlush,
        connectionProfiles = [],
        isFlushBusy = false,
    } = deps;
    const settings = store.getSettings();
    const telemetry =
        deps.telemetry ?? computeCacheTelemetry({ campaign, chatMessages: [], settings });

    // 1. Live Cache Telemetry & Prefix Integrity Card
    const cacheCard = document.createElement('section');
    cacheCard.className = 'stam-card';
    const cHead = document.createElement('div');
    cHead.className = 'stam-card-header';
    const cTitle = document.createElement('h3');
    cTitle.className = 'stam-card-title';
    cTitle.textContent = `Epoch ${telemetry.epochCounter} · Cache Telemetry`;
    const hitBadge = document.createElement('span');
    hitBadge.className = telemetry.driftDetected
        ? 'stam-badge stam-badge-danger'
        : telemetry.estimatedCacheHitPercent >= 70
          ? 'stam-badge stam-badge-ok'
          : 'stam-badge stam-badge-warn';
    hitBadge.textContent = telemetry.driftDetected
        ? '⚠ Prefix Drift'
        : `${telemetry.estimatedCacheHitPercent}% Cached`;
    cHead.append(cTitle, hitBadge);
    cacheCard.append(cHead);

    const total = Math.max(1, telemetry.tokens.total);
    const bar = document.createElement('div');
    bar.className = 'stam-tier-bar';
    for (const [cls, tok] of [
        ['stam-t0', telemetry.tokens.tier0],
        ['stam-t1', telemetry.tokens.tier1],
        ['stam-t2', telemetry.tokens.tier2],
        ['stam-t3', telemetry.tokens.tier3 + telemetry.tokens.latestTurn],
    ]) {
        const seg = document.createElement('div');
        seg.className = `stam-tier-seg ${cls}`;
        seg.style.width = `${Math.max(tok > 0 ? 4 : 0, Math.round((tok / total) * 100))}%`;
        bar.append(seg);
    }
    cacheCard.append(bar);

    const tokenBreakdown = document.createElement('div');
    tokenBreakdown.className = 'stam-muted';
    tokenBreakdown.textContent = `T0: ~${telemetry.tokens.tier0}t · T1: ~${telemetry.tokens.tier1}t · T2: ~${telemetry.tokens.tier2}t · T3: ~${telemetry.tokens.tier3}t (Total ~${telemetry.tokens.total}t)`;
    const hashMeta = document.createElement('div');
    hashMeta.className = 'stam-muted';
    hashMeta.textContent = `Next Flush in ${telemetry.turnsUntilFlush} turn(s) (${telemetry.turnsSinceFlush}/${telemetry.epochTurnLimit}) · T0 #${telemetry.tier0Hash} · T1 #${telemetry.tier1Hash}`;
    cacheCard.append(tokenBreakdown, hashMeta);

    if (telemetry.driftDetected) {
        for (const alert of telemetry.mutationAlerts) {
            const warn = document.createElement('div');
            warn.className = 'stam-badge stam-badge-danger';
            warn.textContent = `⚠ ${alert.message}`;
            cacheCard.append(warn);
        }
    }

    // U1: Busy state prevents overlapping manual flushes
    const flushBtn = document.createElement('button');
    flushBtn.type = 'button';
    flushBtn.className = 'stam-btn stam-btn-primary';
    flushBtn.disabled = Boolean(isFlushBusy);
    flushBtn.textContent = isFlushBusy ? 'Compacting...' : 'Compact & Checkpoint';
    flushBtn.addEventListener('click', () => {
        if (flushBtn.disabled) return;
        flushBtn.disabled = true;
        flushBtn.textContent = 'Compacting...';
        onManualEpochFlush?.();
    });
    cacheCard.append(flushBtn);
    container.append(cacheCard);

    // 2. Global Plot Chronicle Timeline
    const timeline = document.createElement('section');
    timeline.className = 'stam-card';
    const tlTitle = document.createElement('h3');
    tlTitle.className = 'stam-card-title';
    tlTitle.textContent = 'Global Plot Chronicle';
    timeline.append(tlTitle);

    const entries = Array.isArray(campaign.memory.globalChronicle) ? campaign.memory.globalChronicle : [];
    if (entries.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'stam-muted';
        empty.textContent = 'No compacted chronicle entries yet. Tap "Compact & Checkpoint" above.';
        timeline.append(empty);
    } else {
        for (const entry of [...entries].reverse()) {
            const item = document.createElement('div');
            item.className = 'stam-item-card';
            if (typeof entry === 'string') {
                item.textContent = entry;
            } else {
                const meta = document.createElement('div');
                meta.className = 'stam-muted';
                meta.textContent = `Epoch ${entry.epoch ?? 1} · Day ${entry.day ?? 1}`;
                const txt = document.createElement('div');
                txt.textContent = entry.summary ?? '';
                item.append(meta, txt);
            }
            timeline.append(item);
        }
    }
    container.append(timeline);

    // 3. Multi-Profile Routing & Cache Engine Controls
    const cfgCard = document.createElement('section');
    cfgCard.className = 'stam-card';
    const cfgTitle = document.createElement('h3');
    cfgTitle.className = 'stam-card-title';
    cfgTitle.textContent = 'Multi-Profile Routing & Engine';
    cfgCard.append(cfgTitle);

    const profileSpecs = [
        { key: 'sidecarConnectionProfile', label: 'Sidecar Delta Profile' },
        { key: 'compactorConnectionProfile', label: 'Epoch Compactor Profile' },
        { key: 'generatorConnectionProfile', label: 'World / Persona Generator Profile' },
    ];
    for (const spec of profileSpecs) {
        const field = document.createElement('label');
        field.className = 'stam-field';
        const lbl = document.createElement('span');
        lbl.className = 'stam-muted';
        lbl.textContent = spec.label;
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
        field.append(lbl, sel);
        cfgCard.append(field);
    }

    const modeSelect = document.createElement('select');
    modeSelect.className = 'stam-select';
    for (const opt of [
        { v: 'auto', l: 'Cache Breakpoints: Auto-detect' },
        { v: 'anthropic', l: 'Cache Breakpoints: Anthropic Explicit' },
        { v: 'none', l: 'Cache Breakpoints: Plain Prefix Only' },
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

    const sidecarBtn = document.createElement('button');
    sidecarBtn.type = 'button';
    sidecarBtn.className = `stam-btn${settings.sidecarEnabled ? ' stam-btn-active' : ''}`;
    sidecarBtn.textContent = settings.sidecarEnabled
        ? 'Async Sidecar Extraction: ON'
        : 'Async Sidecar Extraction: OFF';
    sidecarBtn.addEventListener('click', () => {
        store.updateSettings({ sidecarEnabled: !settings.sidecarEnabled });
    });

    const stripBtn = document.createElement('button');
    stripBtn.type = 'button';
    stripBtn.className = `stam-btn${settings.stripChoicesFromDisplay ? ' stam-btn-active' : ''}`;
    stripBtn.textContent = settings.stripChoicesFromDisplay
        ? 'Hide <choices> in Chat: ON'
        : 'Hide <choices> in Chat: OFF';
    stripBtn.addEventListener('click', () => {
        store.updateSettings({ stripChoicesFromDisplay: !settings.stripChoicesFromDisplay });
    });

    cfgCard.append(modeSelect, sidecarBtn, stripBtn);
    container.append(cfgCard);
}
