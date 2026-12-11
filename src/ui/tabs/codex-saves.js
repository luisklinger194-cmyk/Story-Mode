/**
 * @fileoverview Saves, Wizards, Branching Checkpoints, Export/Import & Multi-Chat Conflict UI
 * for the Codex Tab (B17, I2, U1, R2).
 */

/**
 * Renders the Saves & Setup sub-tab inside the Codex sheet.
 * @param {HTMLElement} container
 * @param {Record<string, any>} deps
 * @param {Function} renderCheckpoints
 * @param {() => void} rerender
 */
export function renderSavesSubTab(container, deps, renderCheckpoints, rerender) {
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

    /** @type {string | null} */
    let confirmDeleteId = deps.getConfirmDeleteId?.() ?? null;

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
        const conflictChat = store.getConflictingChatId?.(item.campaignId);
        const m = document.createElement('div');
        m.className = 'stam-muted';
        m.textContent = `${item.playerName} · ${item.progressionMode} · Day ${item.day}${conflictChat ? ' · Bound elsewhere' : ''}`;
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
            // I2: Offer Fork instead of silent shared binding when campaign is already bound to another chat
            bindBtn.textContent = conflictChat ? 'Fork Here' : 'Bind Here';
            bindBtn.addEventListener('click', async () => {
                bindBtn.disabled = true;
                try {
                    if (conflictChat) {
                        const forked = await store.forkCampaignForCurrentChat(item.campaignId);
                        onToast({ message: `Forked "${forked.title}" into this chat`, tone: 'ok' });
                    } else {
                        await store.bindCampaignToCurrentChat(item.campaignId);
                        onToast({ message: `Switched to ${item.title}`, tone: 'ok' });
                    }
                } catch (err) {
                    bindBtn.disabled = false;
                    onToast({ message: err instanceof Error ? err.message : String(err), tone: 'warn' });
                }
            });
            actions.append(bindBtn);
        }

        // B17: Catch validation errors cleanly inside Export click handler
        const exportBtn = document.createElement('button');
        exportBtn.type = 'button';
        exportBtn.className = 'stam-btn';
        exportBtn.textContent = 'Export JSON';
        exportBtn.addEventListener('click', () => {
            try {
                const json = store.exportCampaign(item.campaignId);
                triggerJsonDownload(`${item.campaignId}.json`, json);
                onToast({ message: `Exported ${item.title}`, tone: 'ok' });
            } catch (err) {
                onToast({
                    message: `Export failed: ${err instanceof Error ? err.message : String(err)}`,
                    tone: 'error',
                });
            }
        });

        // U1: Two-tap confirmation before permanent deletion
        const isConfirming = confirmDeleteId === item.campaignId;
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'stam-btn stam-btn-danger';
        delBtn.textContent = isConfirming ? 'Confirm Delete?' : 'Delete';
        delBtn.addEventListener('click', async () => {
            if (!isConfirming) {
                deps.setConfirmDeleteId?.(item.campaignId);
                rerender();
                return;
            }
            deps.setConfirmDeleteId?.(null);
            await store.deleteCampaign(item.campaignId);
            onToast({ message: `Deleted ${item.title}`, tone: 'warn' });
        });
        actions.append(exportBtn, delBtn);
        if (isConfirming) {
            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'stam-btn stam-btn-ghost';
            cancelBtn.textContent = 'Cancel';
            cancelBtn.addEventListener('click', () => {
                deps.setConfirmDeleteId?.(null);
                rerender();
            });
            actions.append(cancelBtn);
        }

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
        impBtn.disabled = true;
        try {
            const res = await store.importCampaign(impText.value, { bindToCurrentChat: true });
            if (!res.ok) {
                onToast({ message: `Import failed: ${res.errors.join(' ')}`, tone: 'error' });
                return;
            }
            impText.value = '';
            onToast({ message: `Imported "${res.campaign.title}"`, tone: 'ok' });
        } finally {
            impBtn.disabled = false;
        }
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
