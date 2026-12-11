/**
 * @fileoverview Compact launcher card rendered inside SillyTavern's #extensions_settings2
 * so users can bind, fork, or start a campaign on an otherwise dormant unbound chat (I2, U1).
 */

/**
 * Renders or updates the Adventure Mode launcher inside ST's extension settings drawer.
 * @param {Element | null} settingsRoot
 * @param {Object} deps
 * @param {ReturnType<import('../state/store.js').createCampaignStore>} deps.store
 * @param {() => void} deps.onOpenSaves
 * @param {() => void} [deps.onOpenWorldWizard]
 * @param {(toast: Record<string, any>) => void} [deps.onToast]
 */
export function renderSettingsLauncher(settingsRoot, { store, onOpenSaves, onOpenWorldWizard, onToast }) {
    if (!settingsRoot) return;
    let card = settingsRoot.querySelector('.stam-settings-launcher');
    if (!card) {
        card = document.createElement('div');
        card.className = 'stam-settings-launcher';
        settingsRoot.append(card);
    }
    card.replaceChildren();

    const title = document.createElement('strong');
    title.textContent = 'Story / Adventure Mode';
    const bound = store.getBoundCampaign();
    const status = document.createElement('div');
    status.className = 'stam-muted';
    status.textContent = bound
        ? `Active in this chat: ${bound.title}`
        : 'Dormant in this chat (no campaign bound).';

    const btnRow = document.createElement('div');
    btnRow.className = 'stam-roller-row';

    if (!bound) {
        let creating = false;
        const startBtn = document.createElement('button');
        startBtn.type = 'button';
        startBtn.className = 'stam-btn stam-btn-primary';
        startBtn.textContent = 'Start New Adventure';
        startBtn.addEventListener('click', async () => {
            if (creating) return;
            creating = true;
            startBtn.disabled = true;
            startBtn.textContent = 'Starting...';
            try {
                await store.createCampaign({ title: 'New Adventure' }, { bindToCurrentChat: true });
            } finally {
                creating = false;
            }
        });
        btnRow.append(startBtn);

        if (onOpenWorldWizard) {
            const worldBtn = document.createElement('button');
            worldBtn.type = 'button';
            worldBtn.className = 'stam-btn';
            worldBtn.textContent = 'Build a World';
            worldBtn.title = 'Create a campaign with the World Builder and bind it to this chat';
            worldBtn.addEventListener('click', onOpenWorldWizard);
            btnRow.append(worldBtn);
        }

        for (const c of store.listCampaigns().slice(0, 3)) {
            const conflictChat = store.getConflictingChatId?.(c.campaignId);
            const bindBtn = document.createElement('button');
            bindBtn.type = 'button';
            bindBtn.className = 'stam-btn';
            bindBtn.textContent = conflictChat ? `Fork: ${c.title}` : `Bind: ${c.title}`;
            bindBtn.title = conflictChat
                ? `Bound to another chat (${conflictChat}). Click to fork cleanly into this chat.`
                : `Bind "${c.title}" to this chat`;
            bindBtn.addEventListener('click', async () => {
                bindBtn.disabled = true;
                try {
                    if (conflictChat) {
                        const forked = await store.forkCampaignForCurrentChat(c.campaignId);
                        onToast?.({ message: `Forked "${forked.title}" into this chat`, tone: 'ok' });
                    } else {
                        await store.bindCampaignToCurrentChat(c.campaignId);
                    }
                } catch (err) {
                    bindBtn.disabled = false;
                    onToast?.({ message: err instanceof Error ? err.message : String(err), tone: 'warn' });
                }
            });
            btnRow.append(bindBtn);
        }
    } else {
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'stam-btn';
        openBtn.textContent = 'Open Saves';
        openBtn.addEventListener('click', onOpenSaves);

        const unbindBtn = document.createElement('button');
        unbindBtn.type = 'button';
        unbindBtn.className = 'stam-btn stam-btn-danger';
        unbindBtn.textContent = 'Unbind Chat';
        unbindBtn.addEventListener('click', () => store.unbindCurrentChat());
        btnRow.append(openBtn, unbindBtn);
    }

    card.append(title, status, btnRow);
}

/**
 * Removes the Adventure Mode launcher card from SillyTavern's extensions panel.
 * @param {Element | null} settingsRoot
 */
export function removeSettingsLauncher(settingsRoot) {
    settingsRoot?.querySelector('.stam-settings-launcher')?.remove();
}
