/**
 * @fileoverview Codex Tab (Characters Memory Books | Chronicle & Epoch Flush | Saves & Wizards)
 * plus Phase 1-2 lightweight World & Active Laws preview card (SPEC §5.2).
 */

import { fingerprintText, getActiveJurisdiction } from '../../prompt/assembler.js';
import { createCharactersSubTabRenderer } from './codex-characters.js';

/**
 * Renders the read-only World & Active Laws card (interactive SVG map & diplomacy arrive in Phase 3).
 * @param {HTMLElement} container
 * @param {{ campaign: Record<string, any> }} deps
 */
export function renderWorldPreviewTab(container, { campaign }) {
    container.replaceChildren();
    const { node, polity, activeLaws } = getActiveJurisdiction(campaign);

    const locCard = document.createElement('section');
    locCard.className = 'stam-card';
    const locTitle = document.createElement('h3');
    locTitle.className = 'stam-card-title';
    locTitle.textContent = node?.name ?? 'Starting Area';
    const locMeta = document.createElement('div');
    locMeta.className = 'stam-muted';
    locMeta.textContent = [
        node?.region || 'Frontier',
        polity ? `Controlled by ${polity.name}` : 'Unclaimed territory',
        `Day ${campaign.calendar.day}, ${String(campaign.calendar.hour).padStart(2, '0')}:00`,
    ].join(' · ');
    locCard.append(locTitle, locMeta);
    container.append(locCard);

    const lawCard = document.createElement('section');
    lawCard.className = 'stam-card';
    const lawTitle = document.createElement('h3');
    lawTitle.className = 'stam-card-title';
    lawTitle.textContent = polity ? `Active Laws — ${polity.name}` : 'Active Jurisdiction Laws';
    lawCard.append(lawTitle);
    if (activeLaws.length === 0) {
        const none = document.createElement('div');
        none.className = 'stam-muted';
        none.textContent = 'No enforced statutes in this jurisdiction.';
        lawCard.append(none);
    } else {
        for (const law of activeLaws) {
            const row = document.createElement('div');
            row.className = 'stam-row';
            const left = document.createElement('div');
            const t = document.createElement('div');
            t.style.fontWeight = '700';
            t.textContent = law.title || law.tag;
            const d = document.createElement('div');
            d.className = 'stam-muted';
            d.textContent = law.summary || `Tag: ${law.tag}`;
            left.append(t, d);
            const sev = document.createElement('span');
            sev.className =
                law.severity === 'imprisonment' || law.severity === 'execution'
                    ? 'stam-badge stam-badge-danger'
                    : 'stam-badge stam-badge-warn';
            sev.textContent = law.severity;
            row.append(left, sev);
            lawCard.append(row);
        }
    }
    container.append(lawCard);
}

/**
 * Creates a stateful Codex Tab renderer with Characters, Chronicle, and Saves sub-tabs (SPEC §5.2).
 */
export function createCodexTabRenderer() {
    let subTab = /** @type {'characters' | 'chronicle' | 'saves'} */ ('characters');
    const renderCharacters = createCharactersSubTabRenderer();

    /**
     * @param {HTMLElement} container
     * @param {Object} deps
     * @param {Record<string, any>} deps.campaign
     * @param {ReturnType<import('../../state/store.js').createCampaignStore>} deps.store
     * @param {(opts: Record<string, any>) => void} deps.onToast
     * @param {() => void} [deps.onManualEpochFlush]
     * @param {() => void} [deps.onOpenWorldWizard]
     * @param {() => void} [deps.onOpenPersonaWizard]
     */
    return function renderCodexTab(
        container,
        { campaign, store, onToast, onManualEpochFlush, onOpenWorldWizard, onOpenPersonaWizard },
    ) {
        container.replaceChildren();
        const rerender = () =>
            renderCodexTab(container, {
                campaign: store.getBoundCampaign() ?? campaign,
                store,
                onToast,
                onManualEpochFlush,
                onOpenWorldWizard,
                onOpenPersonaWizard,
            });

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
            renderCharacters(container, { campaign, store, onToast, onRerender: rerender });
            return;
        }
        if (subTab === 'chronicle') {
            renderChronicleSubTab(container, { campaign, store, onToast, onManualEpochFlush });
            return;
        }
        renderSavesSubTab(container, {
            campaign,
            store,
            onToast,
            onOpenWorldWizard,
            onOpenPersonaWizard,
        });
    };
}

function renderChronicleSubTab(container, { campaign, store, onToast, onManualEpochFlush }) {
    const settings = store.getSettings();
    const t0Hash = fingerprintText(campaign.memory.cachedTier0 || '');
    const t1Hash = fingerprintText(campaign.memory.cachedTier1 || '');

    const cacheCard = document.createElement('section');
    cacheCard.className = 'stam-card';
    const cHead = document.createElement('div');
    cHead.className = 'stam-card-header';
    const cTitle = document.createElement('h3');
    cTitle.className = 'stam-card-title';
    cTitle.textContent = `Epoch ${campaign.memory.epochCounter} · Cache Telemetry`;
    const flushBtn = document.createElement('button');
    flushBtn.type = 'button';
    flushBtn.className = 'stam-btn stam-btn-primary';
    flushBtn.textContent = 'Compact & Checkpoint';
    flushBtn.addEventListener('click', () => onManualEpochFlush?.());
    cHead.append(cTitle, flushBtn);

    const stats = document.createElement('div');
    stats.className = 'stam-muted';
    stats.textContent = `Turns since flush: ${campaign.memory.turnsSinceFlush}/${settings.epochTurnLimit} · Tier0 #${t0Hash} · Tier1 #${t1Hash} · Checkpoints: ${campaign.checkpoints.length}`;
    cacheCard.append(cHead, stats);
    container.append(cacheCard);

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
        empty.textContent = 'No compacted chronicle entries yet. Tap "Compact & Checkpoint" to fold turns.';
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

    // Cache & Sidecar Engine Controls
    const cfgCard = document.createElement('section');
    cfgCard.className = 'stam-card';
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

function renderSavesSubTab(
    container,
    { campaign, store, onToast, onOpenWorldWizard, onOpenPersonaWizard },
) {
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

    // 2. Active Bound Campaign Card
    const boundCard = document.createElement('section');
    boundCard.className = 'stam-card';
    const boundTop = document.createElement('div');
    boundTop.className = 'stam-card-header';
    const boundInfo = document.createElement('div');
    const bTitle = document.createElement('h3');
    bTitle.className = 'stam-card-title';
    bTitle.textContent = campaign.title;
    const bMeta = document.createElement('div');
    bMeta.className = 'stam-muted';
    bMeta.textContent = `${campaign.playMode.toUpperCase()} · ${campaign.progressionMode} · Day ${campaign.calendar.day}`;
    boundInfo.append(bTitle, bMeta);
    const unbindBtn = document.createElement('button');
    unbindBtn.type = 'button';
    unbindBtn.className = 'stam-btn stam-btn-danger';
    unbindBtn.textContent = 'Unbind Chat';
    unbindBtn.addEventListener('click', async () => {
        await store.unbindCurrentChat();
        onToast({ message: 'Chat unbound (Adventure Mode dormant).', tone: 'info' });
    });
    boundTop.append(boundInfo, unbindBtn);
    boundCard.append(boundTop);
    container.append(boundCard);

    // 3. Saved Campaigns Registry
    const listCard = document.createElement('section');
    listCard.className = 'stam-card';
    const listTitle = document.createElement('h3');
    listTitle.className = 'stam-card-title';
    listTitle.textContent = 'All Saved Campaigns';
    listCard.append(listTitle);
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
