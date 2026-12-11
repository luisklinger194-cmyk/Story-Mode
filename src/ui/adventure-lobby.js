/**
 * @fileoverview Standalone Adventure Lobby / Hub view inside the Story / Adventure Mode workspace.
 * Lists all saved standalone adventures, launches the Pre-Game Studio, Quick Start, Global Settings,
 * and JSON Import/Export — completely independent of SillyTavern character chats.
 */

import { getThemePreset } from '../state/features.js';
import { renderGlobalSettingsForm } from './tabs/codex-settings.js';

function triggerDownload(filename, jsonText) {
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

/**
 * Creates a stateful Adventure Lobby renderer.
 */
export function createAdventureLobbyRenderer() {
    let showSettings = false;
    /** @type {string | null} */
    let confirmDeleteId = null;

    /**
     * @param {HTMLElement} container
     * @param {Object} deps
     * @param {Record<string, any>} deps.store
     * @param {Array<{ id: string, name: string }>} [deps.connectionProfiles]
     * @param {(campaignId: string) => void} deps.onOpenChat
     * @param {(campaignId: string | null) => void} deps.onOpenStudio
     * @param {() => void} deps.onExitWorkspace
     * @param {(toast: Record<string, any>) => void} deps.onToast
     */
    return function renderLobby(container, deps) {
        const {
            store,
            connectionProfiles = [],
            onOpenChat,
            onOpenStudio,
            onExitWorkspace,
            onToast,
        } = deps;
        container.replaceChildren();

        const shell = document.createElement('div');
        shell.className = 'stam-lobby';

        // Top Bar inside workspace
        const topBar = document.createElement('header');
        topBar.className = 'stam-workspace-bar';
        const brand = document.createElement('div');
        brand.className = 'stam-workspace-brand';
        const heading = document.createElement('h2');
        heading.className = 'stam-workspace-title';
        heading.textContent = '🧭 Story / Adventure Mode';
        const subtitle = document.createElement('div');
        subtitle.className = 'stam-muted';
        subtitle.textContent = 'Standalone interactive worlds — independent of regular chats';
        brand.append(heading, subtitle);

        const topActions = document.createElement('div');
        topActions.className = 'stam-row';
        const settingsToggle = document.createElement('button');
        settingsToggle.type = 'button';
        settingsToggle.className = `stam-btn${showSettings ? ' stam-btn-active' : ''}`;
        settingsToggle.textContent = showSettings ? '← Adventures' : '⚙ Settings';
        settingsToggle.addEventListener('click', () => {
            showSettings = !showSettings;
            renderLobby(container, deps);
        });

        const exitBtn = document.createElement('button');
        exitBtn.type = 'button';
        exitBtn.className = 'stam-btn stam-btn-ghost';
        exitBtn.textContent = '✕ ST Chat';
        exitBtn.title = 'Return to regular SillyTavern chat';
        exitBtn.addEventListener('click', onExitWorkspace);
        topActions.append(settingsToggle, exitBtn);
        topBar.append(brand, topActions);
        shell.append(topBar);

        const body = document.createElement('div');
        body.className = 'stam-lobby-body';

        if (showSettings) {
            renderGlobalSettingsForm(body, { store, connectionProfiles, onToast });
            shell.append(body);
            container.append(shell);
            return;
        }

        // Hero CTA Card
        const hero = document.createElement('section');
        hero.className = 'stam-card stam-lobby-hero';
        const heroTitle = document.createElement('h3');
        heroTitle.className = 'stam-card-title';
        heroTitle.textContent = 'Start a New Adventure';
        const heroDesc = document.createElement('p');
        heroDesc.className = 'stam-muted';
        heroDesc.style.margin = '0';
        heroDesc.textContent =
            'Design your world, theme, power system, factions, map, cast, hero persona, and active game features before turn one — or jump straight in.';

        const heroBtns = document.createElement('div');
        heroBtns.className = 'stam-roller-row';

        const createBtn = document.createElement('button');
        createBtn.type = 'button';
        createBtn.className = 'stam-btn stam-btn-primary';
        createBtn.textContent = '✨ Create World & Configure';
        createBtn.addEventListener('click', () => onOpenStudio(null));

        const quickBtn = document.createElement('button');
        quickBtn.type = 'button';
        quickBtn.className = 'stam-btn';
        quickBtn.textContent = '▶ Quick Start Default';
        quickBtn.addEventListener('click', async () => {
            const s = store.getSettings();
            const preset = getThemePreset(s.defaultThemePreset);
            const created = await store.createCampaign({
                title: preset.title,
                status: 'active',
                genre: preset.genre,
                tone: preset.tone,
                worldSummary: preset.summary,
                openingHook: preset.startingHook,
                playMode: s.defaultPlayMode,
                progressionMode: s.defaultProgressionMode,
                calendar: { day: 1, hour: 8, season: preset.season, era: preset.era },
                features: s.defaultFeatures,
                customInstructions: s.defaultCustomInstructions,
            });
            onToast({ message: `Started "${created.title}"`, tone: 'ok' });
            onOpenChat(created.campaignId);
        });

        heroBtns.append(createBtn, quickBtn);
        hero.append(heroTitle, heroDesc, heroBtns);
        body.append(hero);

        // Saved Adventures List
        const campaigns = store.listCampaigns();
        const listCard = document.createElement('section');
        listCard.className = 'stam-card';
        const listTitle = document.createElement('h3');
        listTitle.className = 'stam-card-title';
        listTitle.textContent = `Your Adventures (${campaigns.length})`;
        listCard.append(listTitle);

        if (campaigns.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'stam-muted';
            empty.textContent = 'No saved adventures yet. Create a custom world above or import an adventure JSON below.';
            listCard.append(empty);
        } else {
            for (const item of campaigns) {
                const card = document.createElement('article');
                card.className = 'stam-item-card';

                const top = document.createElement('div');
                top.className = 'stam-card-header';
                const info = document.createElement('div');
                const title = document.createElement('strong');
                title.textContent = item.title;
                const meta = document.createElement('div');
                meta.className = 'stam-muted';
                meta.textContent = `${item.genre} · ${item.playerName} · Day ${item.day} · ${item.messageCount} message(s)`;
                info.append(title, meta);

                const badgeRow = document.createElement('div');
                badgeRow.className = 'stam-row';
                const statusBadge = document.createElement('span');
                statusBadge.className = `stam-badge ${item.status === 'setup' ? 'stam-badge-warn' : 'stam-badge-ok'}`;
                statusBadge.textContent = item.status === 'setup' ? 'Setup Draft' : item.playMode.toUpperCase();
                badgeRow.append(statusBadge);
                top.append(info, badgeRow);

                const actions = document.createElement('div');
                actions.className = 'stam-item-actions';

                const playBtn = document.createElement('button');
                playBtn.type = 'button';
                playBtn.className = 'stam-btn stam-btn-primary';
                playBtn.textContent = item.status === 'setup' ? 'Configure & Start' : 'Resume Story';
                playBtn.addEventListener('click', () => {
                    store.setActiveCampaign(item.campaignId);
                    if (item.status === 'setup') onOpenStudio(item.campaignId);
                    else onOpenChat(item.campaignId);
                });

                const setupBtn = document.createElement('button');
                setupBtn.type = 'button';
                setupBtn.className = 'stam-btn';
                setupBtn.textContent = '⚙ Edit World';
                setupBtn.addEventListener('click', () => {
                    store.setActiveCampaign(item.campaignId);
                    onOpenStudio(item.campaignId);
                });

                const dupBtn = document.createElement('button');
                dupBtn.type = 'button';
                dupBtn.className = 'stam-btn';
                dupBtn.textContent = 'Duplicate';
                dupBtn.addEventListener('click', async () => {
                    const copy = await store.duplicateCampaign(item.campaignId);
                    onToast({ message: `Duplicated as "${copy.title}"`, tone: 'ok' });
                });

                const expBtn = document.createElement('button');
                expBtn.type = 'button';
                expBtn.className = 'stam-btn';
                expBtn.textContent = 'Export';
                expBtn.addEventListener('click', () => {
                    try {
                        triggerDownload(`${item.campaignId}.json`, store.exportCampaign(item.campaignId));
                        onToast({ message: `Exported "${item.title}"`, tone: 'ok' });
                    } catch (err) {
                        onToast({ message: err instanceof Error ? err.message : String(err), tone: 'error' });
                    }
                });

                const confirming = confirmDeleteId === item.campaignId;
                const delBtn = document.createElement('button');
                delBtn.type = 'button';
                delBtn.className = 'stam-btn stam-btn-danger';
                delBtn.textContent = confirming ? 'Confirm Delete?' : 'Delete';
                delBtn.addEventListener('click', async () => {
                    if (!confirming) {
                        confirmDeleteId = item.campaignId;
                        renderLobby(container, deps);
                        return;
                    }
                    confirmDeleteId = null;
                    await store.deleteCampaign(item.campaignId);
                    onToast({ message: `Deleted "${item.title}"`, tone: 'warn' });
                });

                actions.append(playBtn, setupBtn, dupBtn, expBtn, delBtn);
                card.append(top, actions);
                listCard.append(card);
            }
        }
        body.append(listCard);

        // Import Campaign JSON Card
        const importCard = document.createElement('section');
        importCard.className = 'stam-card';
        const impTitle = document.createElement('h3');
        impTitle.className = 'stam-card-title';
        impTitle.textContent = 'Import Adventure JSON';
        const impInput = document.createElement('textarea');
        impInput.className = 'stam-textarea';
        impInput.placeholder = 'Paste exported Story / Adventure Mode JSON bundle here...';
        const impBtn = document.createElement('button');
        impBtn.type = 'button';
        impBtn.className = 'stam-btn';
        impBtn.textContent = 'Import & Open';
        impBtn.addEventListener('click', async () => {
            const res = await store.importCampaign(impInput.value, { activate: true });
            if (!res.ok) {
                onToast({ message: `Import failed: ${res.errors.join(' ')}`, tone: 'error' });
                return;
            }
            impInput.value = '';
            onToast({ message: `Imported "${res.campaign.title}"`, tone: 'ok' });
            onOpenChat(res.campaign.campaignId);
        });
        importCard.append(impTitle, impInput, impBtn);
        body.append(importCard);

        shell.append(body);
        container.append(shell);
    };
}
