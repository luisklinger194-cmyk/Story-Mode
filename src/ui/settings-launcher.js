/**
 * @fileoverview Compact launcher card rendered inside SillyTavern's #extensions_settings2
 * so users can bind or start a campaign on an otherwise dormant unbound chat.
 */

/**
 * Renders or updates the Adventure Mode launcher inside ST's extension settings drawer.
 * @param {Element | null} settingsRoot
 * @param {Object} deps
 * @param {ReturnType<import('../state/store.js').createCampaignStore>} deps.store
 * @param {() => void} deps.onOpenSaves
 */
export function renderSettingsLauncher(settingsRoot, { store, onOpenSaves }) {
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
        const startBtn = document.createElement('button');
        startBtn.type = 'button';
        startBtn.className = 'stam-btn stam-btn-primary';
        startBtn.textContent = 'Start New Adventure';
        startBtn.addEventListener('click', async () => {
            await store.createCampaign({ title: 'New Adventure' }, { bindToCurrentChat: true });
        });
        btnRow.append(startBtn);

        for (const c of store.listCampaigns().slice(0, 3)) {
            const bindBtn = document.createElement('button');
            bindBtn.type = 'button';
            bindBtn.className = 'stam-btn';
            bindBtn.textContent = `Bind: ${c.title}`;
            bindBtn.addEventListener('click', async () => {
                await store.bindCampaignToCurrentChat(c.campaignId);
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
