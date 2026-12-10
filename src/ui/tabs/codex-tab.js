/**
 * @fileoverview Phase 1 Codex (Saves, JSON Export/Import, Cache Settings) & lightweight
 * World Preview (Current Location & Active Jurisdiction Laws) tabs for the Bottom Sheet Drawer.
 */

import { fingerprintText, getActiveJurisdiction } from '../../prompt/assembler.js';

/**
 * Renders the Phase 1 lightweight read-only World & Laws card (full interactive SVG map arrives in Phase 3).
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

    const note = document.createElement('div');
    note.className = 'stam-card stam-muted';
    note.textContent =
        'Phase 1 Preview: Interactive SVG world map, travel preview, diplomacy matrix, and conflict clocks unlock in Phase 3.';
    container.append(note);
}

/**
 * Creates a stateful Codex Tab renderer (Saves & Cache/Settings sub-views in Phase 1).
 */
export function createCodexTabRenderer() {
    let subTab = /** @type {'saves' | 'settings'} */ ('saves');

    /**
     * @param {HTMLElement} container
     * @param {Object} deps
     * @param {Record<string, any>} deps.campaign
     * @param {ReturnType<import('../../state/store.js').createCampaignStore>} deps.store
     * @param {(opts: Record<string, any>) => void} deps.onToast
     */
    return function renderCodexTab(container, { campaign, store, onToast }) {
        container.replaceChildren();

        const switcher = document.createElement('div');
        switcher.className = 'stam-filter-bar';
        for (const entry of [
            { id: 'saves', label: 'Saves & Campaigns' },
            { id: 'settings', label: 'Cache & Engine' },
        ]) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `stam-filter-btn${subTab === entry.id ? ' stam-btn-active' : ''}`;
            btn.textContent = entry.label;
            btn.addEventListener('click', () => {
                subTab = /** @type {'saves' | 'settings'} */ (entry.id);
                renderCodexTab(container, { campaign, store, onToast });
            });
            switcher.append(btn);
        }
        container.append(switcher);

        if (subTab === 'settings') {
            renderCacheSettingsSection(container, { campaign, store, onToast });
            return;
        }

        // 1. Active Bound Campaign Card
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
        bMeta.textContent = `Bound to this chat · ${campaign.playMode.toUpperCase()} · Day ${campaign.calendar.day}`;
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

        // 2. Saved Campaigns Registry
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
            m.textContent = `${item.playerName} · Lv.${item.level} · Day ${item.day}`;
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
                const json = store.exportCampaign(item.campaignId);
                triggerJsonDownload(`${item.campaignId}.json`, json);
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

        // 3. Create New Campaign Form
        const createForm = document.createElement('form');
        createForm.className = 'stam-card';
        const cTitle = document.createElement('h3');
        cTitle.className = 'stam-card-title';
        cTitle.textContent = 'New Campaign';
        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.className = 'stam-input';
        nameInput.placeholder = 'Campaign title';
        nameInput.required = true;
        const heroInput = document.createElement('input');
        heroInput.type = 'text';
        heroInput.className = 'stam-input';
        heroInput.placeholder = 'Player name (default: Kael)';
        const createBtn = document.createElement('button');
        createBtn.type = 'submit';
        createBtn.className = 'stam-btn stam-btn-primary';
        createBtn.textContent = 'Create & Bind';
        createForm.append(cTitle, nameInput, heroInput, createBtn);
        createForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const created = await store.createCampaign(
                { title: nameInput.value.trim(), playerName: heroInput.value.trim() || 'Kael' },
                { bindToCurrentChat: true },
            );
            onToast({ message: `Created "${created.title}"`, tone: 'ok' });
        });
        container.append(createForm);

        // 4. JSON Import Card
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
    };
}

/**
 * Renders the Prompt-Cache telemetry & Sidecar engine settings sub-view.
 * @param {HTMLElement} container
 * @param {{ campaign: Record<string, any>, store: any, onToast: Function }} deps
 */
function renderCacheSettingsSection(container, { campaign, store, onToast }) {
    const settings = store.getSettings();

    const cacheCard = document.createElement('section');
    cacheCard.className = 'stam-card';
    const cTitle = document.createElement('h3');
    cTitle.className = 'stam-card-title';
    cTitle.textContent = 'Prompt-Cache Status';
    const t0Hash = fingerprintText(campaign.memory.cachedTier0 || '');
    const t1Hash = fingerprintText(campaign.memory.cachedTier1 || '');
    const info = document.createElement('div');
    info.className = 'stam-muted';
    info.textContent = `Epoch ${campaign.memory.epochCounter} · Turns since flush: ${campaign.memory.turnsSinceFlush}/${settings.epochTurnLimit} · Tier0 #${t0Hash} · Tier1 #${t1Hash}`;
    cacheCard.append(cTitle, info);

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
    cacheCard.append(modeSelect);

    const sidecarBtn = document.createElement('button');
    sidecarBtn.type = 'button';
    sidecarBtn.className = `stam-btn${settings.sidecarEnabled ? ' stam-btn-active' : ''}`;
    sidecarBtn.textContent = settings.sidecarEnabled
        ? 'Async Sidecar Extraction: ON'
        : 'Async Sidecar Extraction: OFF';
    sidecarBtn.addEventListener('click', () => {
        store.updateSettings({ sidecarEnabled: !settings.sidecarEnabled });
    });

    const autoSendBtn = document.createElement('button');
    autoSendBtn.type = 'button';
    autoSendBtn.className = `stam-btn${settings.autoSendChoiceChips ? ' stam-btn-active' : ''}`;
    autoSendBtn.textContent = settings.autoSendChoiceChips
        ? 'CYOA Chip Tap: Auto-Send'
        : 'CYOA Chip Tap: Fill Input';
    autoSendBtn.addEventListener('click', () => {
        store.updateSettings({ autoSendChoiceChips: !settings.autoSendChoiceChips });
    });

    cacheCard.append(sidecarBtn, autoSendBtn);
    container.append(cacheCard);
}

/**
 * Triggers a browser file download for an exported JSON string.
 * @param {string} filename
 * @param {string} jsonText
 */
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
