/**
 * @fileoverview Entrypoint for st-adventure-mode (SillyTavern third-party extension).
 * Wires SillyTavern hooks via src/st-bridge.js, src/runtime/turn-controller.js,
 * src/runtime/campaign-actions.js, and the mobile-first UI shell.
 */

import { computeCacheTelemetry, createTelemetryMonitor } from './src/prompt/telemetry.js';
import { createCampaignActions } from './src/runtime/campaign-actions.js';
import { createTurnController } from './src/runtime/turn-controller.js';
import { createSTBridge, EXTENSION_KEY, PROMPT_TYPES, ST_EVENTS } from './src/st-bridge.js';
import { createCampaignStore } from './src/state/store.js';
import { createActionStripController } from './src/ui/action-strip.js';
import { createBottomSheetController } from './src/ui/bottom-sheet.js';
import { stageSummary } from './src/ui/dom.js';
import { createHudController, renderEventChip } from './src/ui/hud.js';
import { removeSettingsLauncher, renderSettingsLauncher } from './src/ui/settings-launcher.js';
import { createBagTabRenderer } from './src/ui/tabs/bag-tab.js';
import { renderCharacterTab } from './src/ui/tabs/character-tab.js';
import { createCodexTabRenderer } from './src/ui/tabs/codex-tab.js';
import { createWorldTabRenderer } from './src/ui/tabs/world-tab.js';
import { mountPersonaWizard } from './src/ui/wizards/persona-wizard.js';
import { mountWorldWizard } from './src/ui/wizards/world-wizard.js';

export function initAdventureMode(options = {}) {
    const bridge = options.bridge ?? createSTBridge();
    const store = createCampaignStore(bridge);
    store.hydrateUndoFromChat();
    const telemetryMonitor = createTelemetryMonitor();
    const mountParent =
        options.mountContainer ?? (typeof document !== 'undefined' ? document.body : null);

    const renderBagTab = createBagTabRenderer();
    const renderCodexTab = createCodexTabRenderer();
    const renderWorldTab = createWorldTabRenderer();

    /** @type {HTMLElement | null} */
    let rootEl = null;
    /** @type {ReturnType<typeof createHudController> | null} */
    let hud = null;
    /** @type {ReturnType<typeof createActionStripController> | null} */
    let actionStrip = null;
    /** @type {ReturnType<typeof createBottomSheetController> | null} */
    let sheet = null;
    /** @type {'world' | 'persona' | null} */
    let activeWizard = null;
    let deferredSheetRefresh = false;

    const showToast = (opts) => hud?.showToast(opts);

    const turnController = createTurnController({
        bridge,
        store,
        telemetryMonitor,
        showToast,
        onChatChangedUi: () => { activeWizard = null; },
        onFlushBusyChange: () => syncUi(),
    });

    const actions = createCampaignActions({
        bridge,
        store,
        telemetryMonitor,
        turnController,
        showToast,
    });

    function openWizard(kind) {
        activeWizard = kind;
        mountUiShell();
        sheet?.openTab(kind === 'world' ? 'codex' : 'character', 'expanded');
    }

    function getLiveTelemetry(campaign) {
        if (!campaign) return null;
        const cached = telemetryMonitor.getLatest(campaign.campaignId);
        if (cached && cached.epochCounter === campaign.memory?.epochCounter) return cached;
        const chatMsgs = bridge.getChatMessages().map((m) => ({
            role: m.is_user ? 'user' : (m.role ?? 'assistant'),
            content: String(m.mes ?? m.content ?? ''),
        }));
        return computeCacheTelemetry({
            campaign,
            chatMessages: chatMsgs,
            settings: store.getSettings(),
        });
    }

    function unmountUiShell() {
        hud?.destroy();
        actionStrip?.destroy();
        sheet?.destroy();
        rootEl?.remove();
        hud = null;
        actionStrip = null;
        sheet = null;
        rootEl = null;
        activeWizard = null;
        if (typeof document !== 'undefined') {
            document.body?.classList.remove('stam-active-chat');
            document.querySelectorAll('.stam-event-chip').forEach((el) => el.remove());
        }
        bridge.setExtensionPrompt(EXTENSION_KEY, '', PROMPT_TYPES.NONE);
    }

    /** Returns true if a text input inside the open bottom sheet currently holds focus (P2). */
    function isSheetInputFocused() {
        if (typeof document === 'undefined' || !rootEl) return false;
        const active = document.activeElement;
        if (!(active instanceof HTMLElement)) return false;
        const tag = active.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') return false;
        return Boolean(active.closest('.stam-sheet-content'));
    }

    function mountUiShell() {
        if (!mountParent || rootEl) return;
        rootEl = document.createElement('div');
        rootEl.className = 'stam-root';
        mountParent.append(rootEl);
        if (typeof document !== 'undefined') document.body?.classList.add('stam-active-chat');

        // P2: When a focused input inside the sheet blurs after a deferred store update, refresh cleanly
        rootEl.addEventListener('focusout', () => {
            if (deferredSheetRefresh && !isSheetInputFocused()) {
                deferredSheetRefresh = false;
                if (!activeWizard) sheet?.refreshActiveTab();
            }
        });

        const anchors = bridge.getDomAnchors();
        sheet = createBottomSheetController({
            rootEl,
            onBeforeTabSelect() { activeWizard = null; },
            onRenderTab(tabId, contentEl) {
                const campaign = store.getBoundCampaign();
                if (activeWizard === 'world') {
                    mountWorldWizard(contentEl, {
                        store,
                        bridge,
                        onToast: showToast,
                        onCancel: () => {
                            activeWizard = null;
                            // Opened from the extension card on an unbound chat: close the shell again.
                            if (store.getBoundCampaign()) sheet?.openTab('codex', 'peek');
                            else syncUi();
                        },
                        onComplete: (_created, openPersona) => {
                            activeWizard = openPersona ? 'persona' : null;
                            sheet?.openTab(openPersona ? 'character' : 'codex', openPersona ? 'expanded' : 'peek');
                        },
                    });
                    return;
                }
                if (!campaign) return;
                if (activeWizard === 'persona') {
                    mountPersonaWizard(contentEl, {
                        campaign,
                        store,
                        bridge,
                        onToast: showToast,
                        onDone: () => {
                            activeWizard = null;
                            telemetryMonitor.acceptCurrentPrefix(store.getBoundCampaign());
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
                        onOpenPersonaWizard: () => openWizard('persona'),
                        onRest: (kind) => actions.handleRest(campaign.campaignId, kind),
                        groupMembers: bridge.getGroupMembers?.() ?? [],
                    });
                } else if (tabId === 'bag') {
                    renderBagTab(contentEl, {
                        campaign,
                        store,
                        onReferenceInChat: (text) => bridge.setChatInput(text, false),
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
                        isFlushBusy: turnController.isFlushBusy(campaign.campaignId),
                        onToast: showToast,
                        onManualEpochFlush: () => void turnController.runEpochFlush(campaign.campaignId, 'manual'),
                        onOpenWorldWizard: () => openWizard('world'),
                        onOpenPersonaWizard: () => openWizard('persona'),
                        onSaveCheckpoint: () => actions.handleSaveCheckpoint(campaign.campaignId),
                        onRewindCheckpoint: (id) => actions.handleRewindCheckpoint(campaign.campaignId, id),
                        onForkCheckpoint: (id) => void actions.handleForkCheckpoint(campaign.campaignId, id),
                        onGeneratePortrait: (npcId) => void actions.handleGeneratePortrait(campaign.campaignId, npcId),
                    });
                }
            },
        });

        hud = createHudController({
            rootEl,
            scrollContainer: anchors.chatContainer,
            onOpenTab(tabId) { activeWizard = null; sheet?.openTab(tabId, 'peek'); },
        });

        actionStrip = createActionStripController({
            rootEl,
            onSelectChoice: (text, autoSend) => bridge.setChatInput(text, autoSend),
            onStageRoll(rollResult) {
                store.setPendingRoll(rollResult);
                showToast({ message: `Rolled: ${rollResult.mechanicalSummary}`, tone: 'ok' });
            },
            onClearRoll: () => store.setPendingRoll(null),
            onTogglePlayMode() {
                const active = store.getBoundCampaign();
                if (!active) return;
                const nextMode = active.playMode === 'cyoa' ? 'ttrpg' : 'cyoa';
                store.updateCampaign(active.campaignId, (d) => { d.playMode = nextMode; });
                showToast({ message: `Switched to ${nextMode.toUpperCase()} mode`, tone: 'info' });
            },
            onOpenTab(tabId) { activeWizard = null; sheet?.openTab(tabId, 'peek'); },
        });
    }

    function syncEventChipsForBoundCampaign() {
        const campaign = store.getBoundCampaign();
        if (!campaign) return;
        const anchors = bridge.getDomAnchors();
        for (const chip of store.listChipSummaries(campaign.campaignId)) {
            const msgEl = anchors.getMessageElement(chip.messageIndex);
            if (!msgEl) continue;
            renderEventChip(msgEl, chip, {
                onUndo(msgIdx) {
                    if (store.undoMessageDelta(campaign.campaignId, msgIdx)) {
                        showToast({ message: 'Reverted turn state changes.', tone: 'warn' });
                    }
                },
            });
        }
    }

    function syncSendBarOffset() {
        if (typeof document === 'undefined') return;
        const sendForm = bridge.getDomAnchors().sendForm;
        if (!sendForm) return;
        const h = Math.round(sendForm.getBoundingClientRect().height);
        if (h >= 36) document.documentElement.style.setProperty('--stam-send-bar-height', `${h}px`);
    }

    function syncUi() {
        const campaign = store.getBoundCampaign();
        renderSettingsLauncher(bridge.getDomAnchors().settingsContainer, {
            store,
            onToast: showToast,
            onOpenSaves: () => { activeWizard = null; sheet?.openTab('codex', 'peek'); },
            onOpenWorldWizard: () => openWizard('world'),
        });
        if (!campaign && activeWizard !== 'world') {
            unmountUiShell();
            return;
        }
        mountUiShell();
        syncSendBarOffset();
        if (campaign) {
            const settings = store.getSettings();
            hud?.render(campaign, getLiveTelemetry(campaign));
            actionStrip?.update({
                campaign,
                choices: store.getLatestChoices(),
                pendingRoll: store.getPendingRoll(),
                autoSend: Boolean(settings.autoSendChoiceChips),
            });
            syncEventChipsForBoundCampaign();
        }
        if (!activeWizard) {
            if (isSheetInputFocused()) {
                deferredSheetRefresh = true;
            } else {
                deferredSheetRefresh = false;
                sheet?.refreshActiveTab();
            }
        }
    }

    const unsubStore = store.subscribe(() => syncUi());
    syncUi();

    return {
        bridge,
        store,
        telemetryMonitor,
        turnController,
        syncUi,
        showToast,
        runEpochFlush: turnController.runEpochFlush,
        openWorldWizard: () => openWizard('world'),
        openPersonaWizard: () => openWizard('persona'),
        openTab: (tabId, stage = 'peek') => { activeWizard = null; sheet?.openTab(tabId, stage); },
        getSheetState: () => sheet?.getState() ?? { stage: 'closed', activeTab: 'character' },
        destroy() {
            unsubStore();
            turnController.destroy();
            unmountUiShell();
            removeSettingsLauncher(bridge.getDomAnchors().settingsContainer);
        },
    };
}

/** @type {ReturnType<typeof initAdventureMode> | null} */
let liveInstance = null;
/** @type {(() => void) | null} */
let unsubAppReady = null;
const autoBridge = createSTBridge();

function ensureLiveInstance() {
    if (!liveInstance && autoBridge.isConnected()) liveInstance = initAdventureMode({ bridge: autoBridge });
    return liveInstance;
}
export function onInstall() { ensureLiveInstance(); }
export function onEnable() { ensureLiveInstance(); }
export function onDisable() {
    unsubAppReady?.();
    unsubAppReady = null;
    liveInstance?.destroy();
    liveInstance = null;
}
export function onDelete() { onDisable(); }
export function onClean() {
    delete autoBridge.getExtensionSettings()[EXTENSION_KEY];
    autoBridge.saveSettingsDebounced();
    onDisable();
}
if (autoBridge.isConnected()) unsubAppReady = autoBridge.on(ST_EVENTS.APP_READY, ensureLiveInstance);
