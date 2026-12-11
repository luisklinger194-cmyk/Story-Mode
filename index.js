/**
 * @fileoverview Entrypoint for st-adventure-mode (SillyTavern standalone Story / Adventure Mode).
 * Mounts:
 * 1. Dedicated top navigation bar tab in #top-settings-holder
 * 2. Full collapsible Extension Menu settings drawer in #extensions_settings2
 * 3. Full-screen standalone Story / Adventure Mode workspace (Lobby | Pre-Game Studio | Chat Mode)
 * completely independent of SillyTavern's regular character chats.
 */

import { computeCacheTelemetry, createTelemetryMonitor } from './src/prompt/telemetry.js';
import { createCampaignActions } from './src/runtime/campaign-actions.js';
import { createStandaloneChatEngine } from './src/runtime/standalone-chat-engine.js';
import { createSTBridge, EXTENSION_KEY, ST_EVENTS } from './src/st-bridge.js';
import { toPromptMessage } from './src/state/chat-schema.js';
import { getThemePreset } from './src/state/features.js';
import { createCampaignStore } from './src/state/store.js';
import { createActionStripController } from './src/ui/action-strip.js';
import { createAdventureLobbyRenderer } from './src/ui/adventure-lobby.js';
import { createAdventureStudioRenderer } from './src/ui/adventure-studio.js';
import { createBottomSheetController } from './src/ui/bottom-sheet.js';
import { createChatViewController } from './src/ui/chat-view.js';
import { stageSummary } from './src/ui/dom.js';
import { createExtensionSettingsController } from './src/ui/extension-settings.js';
import { createHudController } from './src/ui/hud.js';
import { createBagTabRenderer } from './src/ui/tabs/bag-tab.js';
import { renderCharacterTab } from './src/ui/tabs/character-tab.js';
import { createCodexTabRenderer } from './src/ui/tabs/codex-tab.js';
import { createWorldTabRenderer } from './src/ui/tabs/world-tab.js';
import { createTopNavTabController } from './src/ui/top-nav-tab.js';
import { mountPersonaWizard } from './src/ui/wizards/persona-wizard.js';

export function initAdventureMode(options = {}) {
    const bridge = options.bridge ?? createSTBridge();
    const store = createCampaignStore(bridge);
    const telemetryMonitor = createTelemetryMonitor();
    const mountParent =
        options.mountContainer ?? (typeof document !== 'undefined' ? document.body : null);

    const renderLobby = createAdventureLobbyRenderer();
    const renderStudio = createAdventureStudioRenderer();
    const renderBagTab = createBagTabRenderer();
    const renderCodexTab = createCodexTabRenderer();
    const renderWorldTab = createWorldTabRenderer();

    /** @type {'lobby' | 'studio' | 'chat'} */
    let activeView = 'lobby';
    let workspaceOpen = false;
    /** @type {'persona' | null} */
    let activeSheetOverlay = null;
    let deferredRefresh = false;

    /** @type {HTMLElement | null} */
    let workspaceEl = null;
    /** @type {HTMLElement | null} */
    let viewHostEl = null;
    /** @type {HTMLElement | null} */
    let toastFallbackEl = null;
    /** @type {ReturnType<typeof createHudController> | null} */
    let hud = null;
    /** @type {ReturnType<typeof createChatViewController> | null} */
    let chatView = null;
    /** @type {ReturnType<typeof createActionStripController> | null} */
    let actionStrip = null;
    /** @type {ReturnType<typeof createBottomSheetController> | null} */
    let sheet = null;

    function showToast(opts) {
        if (hud) {
            hud.showToast(opts);
            return;
        }
        if (typeof document === 'undefined' || !mountParent) return;
        if (!toastFallbackEl) {
            toastFallbackEl = document.createElement('div');
            toastFallbackEl.className = 'stam-toast-stack stam-toast-global';
            toastFallbackEl.setAttribute('aria-live', 'polite');
            mountParent.append(toastFallbackEl);
        }
        const t = document.createElement('div');
        t.className = `stam-toast stam-toast-${opts.tone ?? 'info'}`;
        t.textContent = opts.message;
        toastFallbackEl.append(t);
        setTimeout(() => t.remove(), opts.durationMs ?? 4500);
    }

    const chatEngine = createStandaloneChatEngine({
        bridge,
        store,
        telemetryMonitor,
        showToast,
        onStreamUpdate(st) {
            if (activeView !== 'chat' || !chatView) return;
            const active = store.getActiveCampaign();
            if (!active || (st.campaignId && st.campaignId !== active.campaignId)) return;
            const strip = Boolean(store.getSettings().stripChoicesFromDisplay);
            if (st.busy && st.messageIndex >= 0 && chatView.updateStreamingText(st.messageIndex, st.text, strip)) {
                return;
            }
            syncWorkspace();
        },
        onFlushBusyChange: () => syncWorkspace(),
    });

    const actions = createCampaignActions({
        bridge,
        store,
        telemetryMonitor,
        turnController: chatEngine,
        showToast,
    });

    function getLiveTelemetry(campaign) {
        if (!campaign) return null;
        const cached = telemetryMonitor.getLatest(campaign.campaignId);
        if (cached && cached.epochCounter === campaign.memory?.epochCounter) return cached;
        const promptMsgs = store.getMessages(campaign.campaignId).map(toPromptMessage);
        return computeCacheTelemetry({
            campaign,
            chatMessages: promptMsgs,
            settings: store.getSettings(),
        });
    }

    const anchors = bridge.getDomAnchors();
    const topNav = createTopNavTabController({
        topSettingsHolder: anchors.topSettingsHolder,
        onToggle: () => {
            if (workspaceOpen) closeWorkspace();
            else {
                const active = store.getActiveCampaign();
                openWorkspace(active ? (active.status === 'setup' ? 'studio' : 'chat') : 'lobby', active?.campaignId ?? null);
            }
        },
    });

    const extSettings = createExtensionSettingsController({
        settingsRoot: anchors.settingsContainer,
        store,
        getConnectionProfiles: () => bridge.listConnectionProfiles?.() ?? [],
        onOpenWorkspace: (view = 'lobby', campaignId = null) => openWorkspace(view, campaignId),
        onToast: showToast,
    });

    function isInputFocusedInWorkspace() {
        if (typeof document === 'undefined' || !workspaceEl) return false;
        const active = document.activeElement;
        if (!(active instanceof HTMLElement)) return false;
        const tag = active.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') return false;
        return Boolean(active.closest('.stam-sheet-content, .stam-studio-body, .stam-lobby-body'));
    }

    function teardownChatShell() {
        hud?.destroy();
        chatView?.destroy();
        actionStrip?.destroy();
        sheet?.destroy();
        hud = null;
        chatView = null;
        actionStrip = null;
        sheet = null;
        activeSheetOverlay = null;
    }

    function mountWorkspaceRoot() {
        if (!mountParent || workspaceEl) return;
        workspaceEl = document.createElement('div');
        workspaceEl.id = 'stam-workspace';
        workspaceEl.className = 'stam-root stam-workspace';
        workspaceEl.setAttribute('aria-label', 'Story / Adventure Mode Workspace');

        viewHostEl = document.createElement('div');
        viewHostEl.className = 'stam-workspace-view';
        workspaceEl.append(viewHostEl);
        mountParent.append(workspaceEl);

        workspaceEl.addEventListener('focusout', () => {
            if (deferredRefresh && !isInputFocusedInWorkspace()) {
                deferredRefresh = false;
                syncWorkspace();
            }
        });
    }

    function unmountWorkspaceRoot() {
        teardownChatShell();
        workspaceEl?.remove();
        workspaceEl = null;
        viewHostEl = null;
    }

    function mountChatShell() {
        if (!viewHostEl || chatView) return;
        viewHostEl.replaceChildren();
        const chatShell = document.createElement('div');
        chatShell.className = 'stam-chat-shell';
        viewHostEl.append(chatShell);

        hud = createHudController({
            rootEl: chatShell,
            onOpenTab(tabId) {
                activeSheetOverlay = null;
                sheet?.openTab(tabId, 'peek');
            },
            onOpenLobby: () => {
                activeView = 'lobby';
                teardownChatShell();
                syncWorkspace();
            },
        });

        const middleEl = document.createElement('div');
        middleEl.className = 'stam-chat-middle';
        chatShell.append(middleEl);

        chatView = createChatViewController({
            hostEl: middleEl,
            bridge,
            onSend: (text) => {
                const c = store.getActiveCampaign();
                if (c) void chatEngine.sendUserMessage(c.campaignId, text);
            },
            onStop: () => chatEngine.stopGeneration(),
            onGenerateOpening: () => {
                const c = store.getActiveCampaign();
                if (c) void chatEngine.generateOpeningScene(c.campaignId);
            },
            onPostOpeningHook: (hookText) => {
                const c = store.getActiveCampaign();
                if (!c) return;
                store.appendMessage(c.campaignId, { role: 'assistant', name: 'Game Master', content: hookText });
            },
            onRegenerate: (idx) => {
                const c = store.getActiveCampaign();
                if (c) void chatEngine.regenerateMessage(c.campaignId, idx);
            },
            onSwipe: (idx, nextSw) => {
                const c = store.getActiveCampaign();
                if (c) chatEngine.swipeMessage(c.campaignId, idx, nextSw);
            },
            onContinue: (idx) => {
                const c = store.getActiveCampaign();
                if (c) void chatEngine.continueMessage(c.campaignId, idx);
            },
            onEdit: (idx, text) => {
                const c = store.getActiveCampaign();
                if (c) void chatEngine.editMessage(c.campaignId, idx, text);
            },
            onDelete: (idx) => {
                const c = store.getActiveCampaign();
                if (c && chatEngine.deleteMessage(c.campaignId, idx)) {
                    showToast({ message: 'Deleted message and reverted its changes.', tone: 'info' });
                }
            },
            onUndoChip: (msgIdx) => {
                const c = store.getActiveCampaign();
                if (c && store.undoMessageDelta(c.campaignId, msgIdx)) {
                    showToast({ message: 'Reverted turn state changes.', tone: 'warn' });
                }
            },
            onOpenStudio: () => {
                const c = store.getActiveCampaign();
                void openStudioFor(c?.campaignId ?? null);
            },
        });

        actionStrip = createActionStripController({
            rootEl: middleEl,
            onSelectChoice: (text, autoSend) => chatView?.setInput(text, autoSend),
            onStageRoll(rollResult) {
                store.setPendingRoll(rollResult);
                showToast({ message: `Rolled: ${rollResult.mechanicalSummary}`, tone: 'ok' });
            },
            onClearRoll: () => store.setPendingRoll(null),
            onTogglePlayMode() {
                const active = store.getActiveCampaign();
                if (!active) return;
                const nextMode = active.playMode === 'cyoa' ? 'ttrpg' : 'cyoa';
                store.updateCampaign(active.campaignId, (d) => { d.playMode = nextMode; });
                showToast({ message: `Switched to ${nextMode.toUpperCase()} mode`, tone: 'info' });
            },
            onOpenTab(tabId) {
                activeSheetOverlay = null;
                sheet?.openTab(tabId, 'peek');
            },
        });
        // Place Action Strip cleanly between Chat Log and Composer
        middleEl.insertBefore(actionStrip.stripEl ?? middleEl.lastElementChild, chatView.composerForm);

        sheet = createBottomSheetController({
            rootEl: chatShell,
            onBeforeTabSelect() { activeSheetOverlay = null; },
            onRenderTab(tabId, contentEl) {
                const campaign = store.getActiveCampaign();
                if (!campaign) return;
                if (activeSheetOverlay === 'persona') {
                    mountPersonaWizard(contentEl, {
                        campaign,
                        store,
                        bridge,
                        onToast: showToast,
                        onDone: () => {
                            activeSheetOverlay = null;
                            telemetryMonitor.acceptCurrentPrefix(store.getActiveCampaign());
                            sheet?.openTab('character', 'peek');
                        },
                    });
                    return;
                }
                if (tabId === 'character') {
                    renderCharacterTab(contentEl, {
                        campaign,
                        store,
                        onToast: showToast,
                        onStageRoll: (roll) => store.setPendingRoll(roll),
                        onOpenPersonaWizard: () => {
                            activeSheetOverlay = 'persona';
                            sheet?.openTab('character', 'expanded');
                        },
                        onRest: (kind) => actions.handleRest(campaign.campaignId, kind),
                    });
                } else if (tabId === 'bag') {
                    renderBagTab(contentEl, {
                        campaign,
                        store,
                        onReferenceInChat: (text) => chatView?.setInput(text, false),
                        onToast: showToast,
                        onTrade: (summary) => stageSummary(store, (roll) => store.setPendingRoll(roll), summary),
                    });
                } else if (tabId === 'world') {
                    renderWorldTab(contentEl, {
                        campaign,
                        store,
                        onToast: showToast,
                        onTravel: (nodeId) => void actions.handleTravelToNode(campaign.campaignId, nodeId),
                        onTickConflict: (cId) => void actions.handleTickConflict(campaign.campaignId, cId),
                        onAdvanceDays: (days) => void actions.handleAdvanceDays(campaign.campaignId, days),
                        onGenerateBackdrop: () => void actions.handleGenerateBackdrop(campaign.campaignId),
                    });
                } else {
                    renderCodexTab(contentEl, {
                        campaign,
                        store,
                        connectionProfiles: bridge.listConnectionProfiles?.() ?? [],
                        telemetry: getLiveTelemetry(campaign),
                        isFlushBusy: chatEngine.isFlushBusy(campaign.campaignId),
                        onToast: showToast,
                        onManualEpochFlush: () => void chatEngine.runEpochFlush(campaign.campaignId, 'manual'),
                        onOpenStudio: (cid) => void openStudioFor(cid),
                        onOpenLobby: () => {
                            activeView = 'lobby';
                            teardownChatShell();
                            syncWorkspace();
                        },
                        onOpenPersonaWizard: () => {
                            activeSheetOverlay = 'persona';
                            sheet?.openTab('character', 'expanded');
                        },
                        onSaveCheckpoint: () => actions.handleSaveCheckpoint(campaign.campaignId),
                        onRewindCheckpoint: (id) => actions.handleRewindCheckpoint(campaign.campaignId, id),
                        onForkCheckpoint: (id) => void actions.handleForkCheckpoint(campaign.campaignId, id),
                        onGeneratePortrait: (npcId) => void actions.handleGeneratePortrait(campaign.campaignId, npcId),
                    });
                }
            },
        });
    }

    async function openStudioFor(campaignId = null) {
        let targetId = campaignId;
        if (!targetId) {
            const s = store.getSettings();
            const preset = getThemePreset(s.defaultThemePreset);
            const draft = await store.createCampaign({
                title: preset.title,
                status: 'setup',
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
            targetId = draft.campaignId;
        } else {
            store.setActiveCampaign(targetId);
        }
        activeView = 'studio';
        teardownChatShell();
        syncWorkspace();
    }

    function openWorkspace(view = 'lobby', campaignId = null) {
        bridge.closeOpenSTDrawers?.();
        workspaceOpen = true;
        topNav.setActive(true);
        mountWorkspaceRoot();
        if (view === 'studio') {
            void openStudioFor(campaignId);
            return;
        }
        if (campaignId) store.setActiveCampaign(campaignId);
        activeView = view === 'chat' && store.getActiveCampaign() ? 'chat' : 'lobby';
        if (activeView !== 'chat') teardownChatShell();
        syncWorkspace();
    }

    function closeWorkspace() {
        workspaceOpen = false;
        topNav.setActive(false);
        unmountWorkspaceRoot();
    }

    function syncWorkspace() {
        extSettings.render();
        if (!workspaceOpen || !viewHostEl) return;

        if (activeView === 'lobby') {
            if (isInputFocusedInWorkspace()) { deferredRefresh = true; return; }
            teardownChatShell();
            renderLobby(viewHostEl, {
                store,
                connectionProfiles: bridge.listConnectionProfiles?.() ?? [],
                onOpenChat: (cid) => {
                    store.setActiveCampaign(cid);
                    activeView = 'chat';
                    syncWorkspace();
                },
                onOpenStudio: (cid) => void openStudioFor(cid),
                onExitWorkspace: closeWorkspace,
                onToast: showToast,
            });
            return;
        }

        const campaign = store.getActiveCampaign();
        if (!campaign) {
            activeView = 'lobby';
            teardownChatShell();
            syncWorkspace();
            return;
        }

        if (activeView === 'studio') {
            if (isInputFocusedInWorkspace()) { deferredRefresh = true; return; }
            teardownChatShell();
            renderStudio(viewHostEl, {
                campaign,
                store,
                bridge,
                connectionProfiles: bridge.listConnectionProfiles?.() ?? [],
                onToast: showToast,
                onBackToLobby: () => {
                    activeView = 'lobby';
                    syncWorkspace();
                },
                onBeginAdventure: (cid, wasSetup) => {
                    store.setActiveCampaign(cid);
                    activeView = 'chat';
                    syncWorkspace();
                    const s = store.getSettings();
                    if (wasSetup && s.autoGenerateOpening && store.getMessages(cid).length === 0) {
                        void chatEngine.generateOpeningScene(cid);
                    }
                },
            });
            return;
        }

        // Active Standalone Adventure Chat Mode
        mountChatShell();
        const settings = store.getSettings();
        const streamState = chatEngine.getStreamState();
        hud?.render(campaign, getLiveTelemetry(campaign));
        chatView?.render({
            campaign,
            chips: store.listChipSummaries(campaign.campaignId),
            stripChoices: Boolean(settings.stripChoicesFromDisplay),
            busy: chatEngine.isGenerating(campaign.campaignId),
            streamState: streamState?.campaignId === campaign.campaignId ? streamState : null,
        });
        actionStrip?.update({
            campaign,
            choices: store.getLatestChoices(),
            pendingRoll: store.getPendingRoll(),
            autoSend: Boolean(settings.autoSendChoiceChips),
        });
        if (!activeSheetOverlay) {
            if (isInputFocusedInWorkspace()) deferredRefresh = true;
            else {
                deferredRefresh = false;
                sheet?.refreshActiveTab();
            }
        }
    }

    const unsubStore = store.subscribe(() => syncWorkspace());

    return {
        bridge,
        store,
        telemetryMonitor,
        chatEngine,
        openWorkspace,
        closeWorkspace,
        openStudio: (cid = null) => openWorkspace('studio', cid),
        isWorkspaceOpen: () => workspaceOpen,
        getActiveView: () => activeView,
        openTab: (tabId, stage = 'peek') => {
            activeSheetOverlay = null;
            sheet?.openTab(tabId, stage);
        },
        getSheetState: () => sheet?.getState() ?? { stage: 'closed', activeTab: 'character' },
        showToast,
        syncUi: syncWorkspace,
        destroy() {
            unsubStore();
            chatEngine.destroy();
            closeWorkspace();
            topNav.destroy();
            extSettings.destroy();
            toastFallbackEl?.remove();
            toastFallbackEl = null;
        },
    };
}

/** @type {ReturnType<typeof initAdventureMode> | null} */
let liveInstance = null;
/** @type {Array<() => void>} */
let bootUnsubs = [];
const autoBridge = createSTBridge();

function ensureLiveInstance() {
    if (!liveInstance && autoBridge.isConnected()) {
        liveInstance = initAdventureMode({ bridge: autoBridge });
    }
    return liveInstance;
}

export function onInstall() { ensureLiveInstance(); }
export function onEnable() { ensureLiveInstance(); }
export function onDisable() {
    for (const u of bootUnsubs) u();
    bootUnsubs = [];
    liveInstance?.destroy();
    liveInstance = null;
}
export function onDelete() { onDisable(); }
export function onClean() {
    delete autoBridge.getExtensionSettings()[EXTENSION_KEY];
    autoBridge.saveSettingsDebounced();
    onDisable();
}

// Reliable boot: initialize immediately if ST DOM is already mounted, plus hook APP_INITIALIZED / APP_READY
if (autoBridge.isConnected()) {
    const anchors = autoBridge.getDomAnchors();
    if (anchors.topSettingsHolder || anchors.settingsContainer) {
        ensureLiveInstance();
    } else {
        bootUnsubs.push(
            autoBridge.on(ST_EVENTS.APP_INITIALIZED, ensureLiveInstance),
            autoBridge.on(ST_EVENTS.APP_READY, ensureLiveInstance),
        );
    }
}
