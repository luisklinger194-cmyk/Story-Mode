/**
 * @fileoverview Full collapsible Extension Menu settings drawer rendered inside
 * SillyTavern's #extensions_settings2 (#extensions_settings fallback).
 * Gives direct pre-game access to ALL global settings, default feature toggles,
 * saved campaigns, and one-click launch into the Top-Bar Story / Adventure Mode tab.
 */

import { renderGlobalSettingsForm } from './tabs/codex-settings.js';

/**
 * Triggers a client-side JSON file download safely.
 * @param {string} filename
 * @param {string} jsonText
 */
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
 * Creates a stateful Extension Settings controller mounted in SillyTavern's Extensions drawer.
 * @param {Object} deps
 * @param {Element | null} deps.settingsRoot
 * @param {Record<string, any>} deps.store
 * @param {() => Array<{ id: string, name: string }>} [deps.getConnectionProfiles]
 * @param {(view?: 'lobby' | 'studio' | 'chat', campaignId?: string | null) => void} deps.onOpenWorkspace
 * @param {(toast: Record<string, any>) => void} [deps.onToast]
 */
export function createExtensionSettingsController({
    settingsRoot,
    store,
    getConnectionProfiles = () => [],
    onOpenWorkspace,
    onToast = () => {},
}) {
    let drawerOpen = false;
    let confirmDeleteId = /** @type {string | null} */ (null);
    /** @type {HTMLElement | null} */
    let hostEl = null;

    function isInputFocusedInside() {
        if (typeof document === 'undefined' || !hostEl) return false;
        const active = document.activeElement;
        if (!(active instanceof HTMLElement)) return false;
        const tag = active.tagName;
        return (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') && hostEl.contains(active);
    }

    function render(force = false) {
        if (!settingsRoot) return;
        if (!force && isInputFocusedInside()) return;

        if (!hostEl || !settingsRoot.contains(hostEl)) {
            settingsRoot.querySelector('.stam-ext-settings')?.remove();
            hostEl = document.createElement('div');
            hostEl.className = 'stam-ext-settings';
            settingsRoot.append(hostEl);
        }

        hostEl.replaceChildren();

        // Native SillyTavern inline-drawer structure
        const drawer = document.createElement('div');
        drawer.className = 'inline-drawer';

        const header = document.createElement('div');
        header.className = 'inline-drawer-toggle inline-drawer-header stam-ext-drawer-header';
        header.setAttribute('role', 'button');
        header.setAttribute('tabindex', '0');
        header.setAttribute('aria-expanded', String(drawerOpen));

        const titleBold = document.createElement('b');
        titleBold.textContent = 'Story / Adventure Mode';
        const icon = document.createElement('div');
        icon.className = `fa-solid ${drawerOpen ? 'fa-circle-chevron-up up' : 'fa-circle-chevron-down down'} inline-drawer-icon interactable`;
        header.append(titleBold, icon);

        const content = document.createElement('div');
        content.className = 'inline-drawer-content stam-ext-drawer-body';
        content.style.display = drawerOpen ? 'flex' : 'none';

        const toggleDrawer = (e) => {
            e?.stopPropagation?.();
            drawerOpen = !drawerOpen;
            render(true);
        };
        header.addEventListener('click', toggleDrawer);
        header.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                toggleDrawer(e);
            }
        });

        // Quick Launch Bar (visible inside drawer)
        const campaigns = store.listCampaigns();
        const activeCamp = store.getActiveCampaign();

        const launchCard = document.createElement('section');
        launchCard.className = 'stam-card';
        const status = document.createElement('div');
        status.className = 'stam-muted';
        status.textContent = activeCamp
            ? `${campaigns.length} adventure(s) · Active: ${activeCamp.title}`
            : `${campaigns.length} saved adventure(s) · Standalone top-bar chat mode`;

        const launchRow = document.createElement('div');
        launchRow.className = 'stam-roller-row';

        const openModeBtn = document.createElement('button');
        openModeBtn.type = 'button';
        openModeBtn.className = 'stam-btn stam-btn-primary';
        openModeBtn.textContent = '🧭 Open Story Mode';
        openModeBtn.addEventListener('click', () => onOpenWorkspace(activeCamp ? 'chat' : 'lobby', activeCamp?.campaignId ?? null));

        const newStudioBtn = document.createElement('button');
        newStudioBtn.type = 'button';
        newStudioBtn.className = 'stam-btn';
        newStudioBtn.textContent = '✨ New Adventure Studio';
        newStudioBtn.addEventListener('click', () => onOpenWorkspace('studio', null));

        launchRow.append(openModeBtn, newStudioBtn);
        launchCard.append(status, launchRow);
        content.append(launchCard);

        // Full Global Settings (Profiles, Cache, Defaults, 12 Feature Toggles, Budgets)
        renderGlobalSettingsForm(content, {
            store,
            connectionProfiles: getConnectionProfiles(),
            onToast,
        });

        // Saved Adventures Library inside Extension Menu
        const libCard = document.createElement('section');
        libCard.className = 'stam-card';
        const libTitle = document.createElement('h3');
        libTitle.className = 'stam-card-title';
        libTitle.textContent = `Saved Adventures (${campaigns.length})`;
        libCard.append(libTitle);

        if (campaigns.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'stam-muted';
            empty.textContent = 'No adventures yet. Tap "New Adventure Studio" or click the compass icon in the top bar.';
            libCard.append(empty);
        } else {
            for (const item of campaigns) {
                const row = document.createElement('div');
                row.className = 'stam-item-card';
                const top = document.createElement('div');
                top.className = 'stam-card-header';
                const info = document.createElement('div');
                const nm = document.createElement('strong');
                nm.textContent = item.title;
                const meta = document.createElement('div');
                meta.className = 'stam-muted';
                meta.textContent = `${item.genre} · ${item.playMode.toUpperCase()} · Day ${item.day} · ${item.messageCount} msgs`;
                info.append(nm, meta);
                top.append(info);

                const actions = document.createElement('div');
                actions.className = 'stam-item-actions';

                const openBtn = document.createElement('button');
                openBtn.type = 'button';
                openBtn.className = 'stam-btn stam-btn-primary';
                openBtn.textContent = item.status === 'setup' ? 'Setup' : 'Play';
                openBtn.addEventListener('click', () => {
                    store.setActiveCampaign(item.campaignId);
                    onOpenWorkspace(item.status === 'setup' ? 'studio' : 'chat', item.campaignId);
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
                delBtn.textContent = confirming ? 'Confirm?' : 'Delete';
                delBtn.addEventListener('click', async () => {
                    if (!confirming) {
                        confirmDeleteId = item.campaignId;
                        render(true);
                        return;
                    }
                    confirmDeleteId = null;
                    await store.deleteCampaign(item.campaignId);
                    onToast({ message: `Deleted "${item.title}"`, tone: 'warn' });
                });

                actions.append(openBtn, expBtn, delBtn);
                row.append(top, actions);
                libCard.append(row);
            }
        }
        content.append(libCard);

        // Quick JSON Import
        const impCard = document.createElement('section');
        impCard.className = 'stam-card';
        const impTitle = document.createElement('h3');
        impTitle.className = 'stam-card-title';
        impTitle.textContent = 'Import Adventure JSON';
        const impArea = document.createElement('textarea');
        impArea.className = 'stam-textarea';
        impArea.placeholder = 'Paste exported adventure JSON here...';
        const impBtn = document.createElement('button');
        impBtn.type = 'button';
        impBtn.className = 'stam-btn';
        impBtn.textContent = 'Import Adventure';
        impBtn.addEventListener('click', async () => {
            const res = await store.importCampaign(impArea.value, { activate: true });
            if (!res.ok) {
                onToast({ message: `Import failed: ${res.errors.join(' ')}`, tone: 'error' });
                return;
            }
            impArea.value = '';
            onToast({ message: `Imported "${res.campaign.title}"`, tone: 'ok' });
            render(true);
        });
        impCard.append(impTitle, impArea, impBtn);
        content.append(impCard);

        drawer.append(header, content);
        hostEl.append(drawer);
    }

    render(true);

    return {
        render,
        setOpen(open) {
            drawerOpen = Boolean(open);
            render(true);
        },
        destroy() {
            hostEl?.remove();
            hostEl = null;
        },
    };
}
