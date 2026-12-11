/**
 * @fileoverview Codex Tab (Characters Memory Books | Chronicle, Live Cache Telemetry & Multi-Profile Routing |
 * Saves, Branching Checkpoints & Wizards) (SPEC §5.2, §6 Phase 4).
 */

import { computeCacheTelemetry } from '../../prompt/telemetry.js';
import { createCharactersSubTabRenderer } from './codex-characters.js';
import { createCheckpointsUiRenderer } from './codex-checkpoints.js';

/**
 * Creates a stateful Codex Tab renderer with Characters, Chronicle, and Saves sub-tabs.
 */
export function createCodexTabRenderer() {
    let subTab = /** @type {'characters' | 'chronicle' | 'saves'} */ ('characters');
    const renderCharacters = createCharactersSubTabRenderer();
    const renderCheckpoints = createCheckpointsUiRenderer();

    /**
     * @param {HTMLElement} container
     * @param {Object} deps
     * @param {Record<string, any>} deps.campaign
     * @param {ReturnType<import('../../state/store.js').createCampaignStore>} deps.store
     * @param {Array<{ id: string, name: string }>} [deps.connectionProfiles]
     * @param {Record<string, any> | null} [deps.telemetry]
     * @param {(opts: Record<string, any>) => void} deps.onToast
     * @param {() => void} [deps.onManualEpochFlush]
     * @param {() => void} [deps.onOpenWorldWizard]
     * @param {() => void} [deps.onOpenPersonaWizard]
     * @param {() => void} [deps.onSaveCheckpoint]
     * @param {(checkpointId: string) => void} [deps.onRewindCheckpoint]
     * @param {(checkpointId: string) => void} [deps.onForkCheckpoint]
     * @param {(npcId: string) => void} [deps.onGeneratePortrait]
     */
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
        renderSavesSubTab(container, deps, renderCheckpoints, rerender);
    };
}

function renderChronicleSubTab(container, deps) {
    const { campaign, store, onToast, onManualEpochFlush, connectionProfiles = [] } = deps;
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

    // Visual 4-tier token proportion bar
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

    const flushBtn = document.createElement('button');
    flushBtn.type = 'button';
    flushBtn.className = 'stam-btn stam-btn-primary';
    flushBtn.textContent = 'Compact & Checkpoint';
    flushBtn.addEventListener('click', () => onManualEpochFlush?.());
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
    cfgCard.append(modeSelect, sidecarBtn);
    container.append(cfgCard);
}

function renderSavesSubTab(container, deps, renderCheckpoints, rerender) {
    const {
        campaign,
        store,
        onToast,
        onOpenWorldWizard,
        onOpenPersonaWizard,
        onSaveCheckpoint,
        onRewindCheckpoint,
        onForkCheckpoint,
    } = deps;

    // 1. Mobile Wizards Launcher Card
    const wizCard = document.createElement('section');
    wizCard.className = 'stam-card';
    const wizTitle = document.createElement('h3');
    wizTitle.className = 'stam-card-title';
    wizTitle.textContent = 'Campaign Wizards';
    const wizRow = document.createElement('div');
    wizRow.className = 'stam-roller-row';
    if (typeof onOpenWorldWizard === 'function') {
        const wBtn = document.createElement('button');
        wBtn.type = 'button';
        wBtn.className = 'stam-btn stam-btn-primary';
        wBtn.textContent = '🌍 World Builder';
        wBtn.addEventListener('click', onOpenWorldWizard);
        wizRow.append(wBtn);
    }
    if (typeof onOpenPersonaWizard === 'function') {
        const pBtn = document.createElement('button');
        pBtn.type = 'button';
        pBtn.className = 'stam-btn';
        pBtn.textContent = '✨ Persona Creator';
        pBtn.addEventListener('click', onOpenPersonaWizard);
        wizRow.append(pBtn);
    }
    wizCard.append(wizTitle, wizRow);
    container.append(wizCard);

    // 2. Branching Checkpoints Tree & State-Diff Preview
    renderCheckpoints(container, {
        campaign,
        onSaveCheckpoint: () => onSaveCheckpoint?.(),
        onRewind: (id) => onRewindCheckpoint?.(id),
        onFork: (id) => onForkCheckpoint?.(id),
        onRerender: rerender,
    });

    // 3. Saved Campaigns Registry
    const listCard = document.createElement('section');
    listCard.className = 'stam-card';
    const listHead = document.createElement('div');
    listHead.className = 'stam-card-header';
    const listTitle = document.createElement('h3');
    listTitle.className = 'stam-card-title';
    listTitle.textContent = 'All Saved Campaigns';
    const unbindBtn = document.createElement('button');
    unbindBtn.type = 'button';
    unbindBtn.className = 'stam-btn stam-btn-danger';
    unbindBtn.textContent = 'Unbind Chat';
    unbindBtn.addEventListener('click', async () => {
        await store.unbindCurrentChat();
        onToast({ message: 'Chat unbound (Adventure Mode dormant).', tone: 'info' });
    });
    listHead.append(listTitle, unbindBtn);
    listCard.append(listHead);

    for (const item of store.listCampaigns()) {
        const row = document.createElement('div');
        row.className = 'stam-item-card';
        const top = document.createElement('div');
        top.className = 'stam-card-header';
        const info = document.createElement('div');
        const t = document.createElement('div');
        t.style.fontWeight = '700';
        t.textContent = item.title;
        const m = document.createElement('div');
        m.className = 'stam-muted';
        m.textContent = `${item.playerName} · ${item.progressionMode} · Day ${item.day}`;
        info.append(t, m);
        top.append(info);
        if (item.campaignId === campaign.campaignId) {
            const badge = document.createElement('span');
            badge.className = 'stam-badge stam-badge-ok';
            badge.textContent = 'Active';
            top.append(badge);
        }
        const actions = document.createElement('div');
        actions.className = 'stam-item-actions';
        if (item.campaignId !== campaign.campaignId) {
            const bindBtn = document.createElement('button');
            bindBtn.type = 'button';
            bindBtn.className = 'stam-btn stam-btn-primary';
            bindBtn.textContent = 'Bind Here';
            bindBtn.addEventListener('click', async () => {
                await store.bindCampaignToCurrentChat(item.campaignId);
                onToast({ message: `Switched to ${item.title}`, tone: 'ok' });
            });
            actions.append(bindBtn);
        }
        const exportBtn = document.createElement('button');
        exportBtn.type = 'button';
        exportBtn.className = 'stam-btn';
        exportBtn.textContent = 'Export JSON';
        exportBtn.addEventListener('click', () => {
            triggerJsonDownload(`${item.campaignId}.json`, store.exportCampaign(item.campaignId));
            onToast({ message: `Exported ${item.title}`, tone: 'ok' });
        });
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'stam-btn stam-btn-danger';
        delBtn.textContent = 'Delete';
        delBtn.addEventListener('click', async () => {
            await store.deleteCampaign(item.campaignId);
            onToast({ message: `Deleted ${item.title}`, tone: 'warn' });
        });
        actions.append(exportBtn, delBtn);
        row.append(top, actions);
        listCard.append(row);
    }
    container.append(listCard);

    // 4. Import Campaign JSON
    const importCard = document.createElement('section');
    importCard.className = 'stam-card';
    const impTitle = document.createElement('h3');
    impTitle.className = 'stam-card-title';
    impTitle.textContent = 'Import Campaign JSON';
    const impText = document.createElement('textarea');
    impText.className = 'stam-textarea';
    impText.placeholder = 'Paste exported campaign JSON here...';
    const impBtn = document.createElement('button');
    impBtn.type = 'button';
    impBtn.className = 'stam-btn';
    impBtn.textContent = 'Import & Bind';
    impBtn.addEventListener('click', async () => {
        const res = await store.importCampaign(impText.value, { bindToCurrentChat: true });
        if (!res.ok) {
            onToast({ message: `Import failed: ${res.errors.join(' ')}`, tone: 'error' });
            return;
        }
        impText.value = '';
        onToast({ message: `Imported "${res.campaign.title}"`, tone: 'ok' });
    });
    importCard.append(impTitle, impText, impBtn);
    container.append(importCard);
}

function triggerJsonDownload(filename, jsonText) {
    if (typeof document === 'undefined' || typeof URL === 'undefined') return;
    const blob = new Blob([jsonText], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
