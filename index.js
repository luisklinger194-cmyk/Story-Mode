/**
 * @fileoverview Entrypoint for st-adventure-mode (SillyTavern third-party extension).
 * Wires SillyTavern hooks through src/st-bridge.js, enforces dormant unbound-chat isolation,
 * runs 4-tier prompt assembly, async sidecar extraction with fallback retry, and mobile UI shell.
 */

import { assemblePromptStack, parseCyoaChoices } from './src/prompt/assembler.js';
import { applyValidatedDelta, extractTurnDelta } from './src/prompt/sidecar.js';
import { createSTBridge, EXTENSION_KEY, PROMPT_TYPES, ST_EVENTS } from './src/st-bridge.js';
import { createCampaignStore } from './src/state/store.js';
import { createActionStripController } from './src/ui/action-strip.js';
import { createBottomSheetController } from './src/ui/bottom-sheet.js';
import { createHudController, renderEventChip } from './src/ui/hud.js';
import { renderSettingsLauncher } from './src/ui/settings-launcher.js';
import { createBagTabRenderer } from './src/ui/tabs/bag-tab.js';
import { renderCharacterTab } from './src/ui/tabs/character-tab.js';
import { createCodexTabRenderer, renderWorldPreviewTab } from './src/ui/tabs/codex-tab.js';

/**
 * Bootstraps an isolated instance of Adventure Mode against a live or mock STBridge.
 * @param {Object} [options]
 * @param {import('./src/st-bridge.js').STBridge} [options.bridge]
 * @param {HTMLElement} [options.mountContainer]
 */
export function initAdventureMode(options = {}) {
    const bridge = options.bridge ?? createSTBridge();
    const store = createCampaignStore(bridge);
    const mountParent =
        options.mountContainer ?? (typeof document !== 'undefined' ? document.body : null);

    const renderBagTab = createBagTabRenderer();
    const renderCodexTab = createCodexTabRenderer();

    /** @type {HTMLElement | null} */
    let rootEl = null;
    /** @type {ReturnType<typeof createHudController> | null} */
    let hud = null;
    /** @type {ReturnType<typeof createActionStripController> | null} */
    let actionStrip = null;
    /** @type {ReturnType<typeof createBottomSheetController> | null} */
    let sheet = null;
    /** @type {string | null} */
    let lastRollSummaryForNextMsg = null;

    function showToast(opts) {
        if (hud) {
            hud.showToast(opts);
        }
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
        if (typeof document !== 'undefined') {
            document.body?.classList.remove('stam-active-chat');
            document.querySelectorAll('.stam-event-chip').forEach((el) => el.remove());
        }
        bridge.setExtensionPrompt(EXTENSION_KEY, '', PROMPT_TYPES.NONE);
    }

    function mountUiShell() {
        if (!mountParent || rootEl) return;
        rootEl = document.createElement('div');
        rootEl.className = 'stam-root';
        mountParent.append(rootEl);
        if (typeof document !== 'undefined') {
            document.body?.classList.add('stam-active-chat');
        }

        const anchors = bridge.getDomAnchors();

        sheet = createBottomSheetController({
            rootEl,
            onRenderTab(tabId, contentEl) {
                const campaign = store.getBoundCampaign();
                if (!campaign) return;
                if (tabId === 'character') {
                    renderCharacterTab(contentEl, {
                        campaign,
                        store,
                        onToast: showToast,
                        onStageRoll: (roll) => store.setPendingRoll(roll),
                    });
                } else if (tabId === 'bag') {
                    renderBagTab(contentEl, {
                        campaign,
                        store,
                        onReferenceInChat: (text) => bridge.setChatInput(text, false),
                        onToast: showToast,
                    });
                } else if (tabId === 'world') {
                    renderWorldPreviewTab(contentEl, { campaign });
                } else {
                    renderCodexTab(contentEl, { campaign, store, onToast: showToast });
                }
            },
        });

        hud = createHudController({
            rootEl,
            scrollContainer: anchors.chatContainer,
            onOpenTab(tabId) {
                sheet?.openTab(tabId, 'peek');
            },
        });

        actionStrip = createActionStripController({
            rootEl,
            onSelectChoice(text, autoSend) {
                bridge.setChatInput(text, autoSend);
            },
            onStageRoll(rollResult) {
                store.setPendingRoll(rollResult);
                showToast({ message: `Rolled: ${rollResult.mechanicalSummary}`, tone: 'ok' });
            },
            onClearRoll() {
                store.setPendingRoll(null);
            },
            onTogglePlayMode() {
                const active = store.getBoundCampaign();
                if (!active) return;
                const nextMode = active.playMode === 'cyoa' ? 'ttrpg' : 'cyoa';
                store.updateCampaign(active.campaignId, (d) => {
                    d.playMode = nextMode;
                });
                showToast({ message: `Switched to ${nextMode.toUpperCase()} mode`, tone: 'info' });
            },
            onOpenTab(tabId) {
                sheet?.openTab(tabId, 'peek');
            },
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
                    const ok = store.undoMessageDelta(campaign.campaignId, msgIdx);
                    if (ok) {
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
        if (h >= 36) {
            document.documentElement.style.setProperty('--stam-send-bar-height', `${h}px`);
        }
    }

    function syncUi() {
        const campaign = store.getBoundCampaign();
        renderSettingsLauncher(bridge.getDomAnchors().settingsContainer, {
            store,
            onOpenSaves: () => sheet?.openTab('codex', 'peek'),
        });
        if (!campaign) {
            unmountUiShell();
            return;
        }
        mountUiShell();
        syncSendBarOffset();
        const settings = store.getSettings();
        hud?.render(campaign);
        actionStrip?.update({
            campaign,
            choices: store.getLatestChoices(),
            pendingRoll: store.getPendingRoll(),
            autoSend: Boolean(settings.autoSendChoiceChips),
        });
        sheet?.refreshActiveTab();
        syncEventChipsForBoundCampaign();
    }

    async function runSidecarForTurn(campaignId, messageIndex, recentTurns, rollSummary) {
        const campaign = store.getCampaign(campaignId);
        if (!campaign) return;
        const settings = store.getSettings();
        const result = await extractTurnDelta({
            campaign,
            recentTurns,
            generateRaw: (req) => bridge.generateRaw(req),
            timeoutMs: settings.sidecarTimeoutMs,
            connectionProfile: settings.sidecarConnectionProfile,
        });

        if (!result.ok) {
            console.warn('[st-adventure-mode]', result.error);
            showToast({
                message: 'Sidecar state update failed. Chat unaffected.',
                tone: 'error',
                actionLabel: 'Retry',
                onAction: () => {
                    void runSidecarForTurn(
                        campaignId,
                        messageIndex,
                        result.retryPayload.recentTurns,
                        rollSummary,
                    );
                },
            });
            return;
        }

        const latestCampaign = store.getCampaign(campaignId);
        if (!latestCampaign) return;
        const applied = applyValidatedDelta(latestCampaign, result.delta, {
            messageIndex,
            pendingRollSummary: rollSummary,
        });
        store.updateCampaign(campaignId, () => applied.updatedCampaign);
        store.recordUndoEntry(campaignId, messageIndex, applied.undoSnapshot, applied.chipSummary);
        if (applied.notifications.some((n) => n.startsWith('Level Up!'))) {
            showToast({ message: applied.notifications.join(' · '), tone: 'ok' });
        }
    }

    // Subscribe to reactive store updates
    const unsubStore = store.subscribe(() => syncUi());

    // Subscribe to SillyTavern lifecycle hooks via st-bridge
    const unsubs = [
        bridge.on(ST_EVENTS.CHAT_CHANGED, () => {
            lastRollSummaryForNextMsg = null;
            store.handleChatChanged();
        }),

        bridge.on(ST_EVENTS.CHAT_COMPLETION_PROMPT_READY, (eventData) => {
            const campaign = store.getBoundCampaign();
            if (!campaign || !eventData || !Array.isArray(eventData.chat)) return;

            const settings = store.getSettings();
            const cacheMode =
                settings.cacheControlMode === 'auto'
                    ? bridge.detectCacheControlMode()
                    : settings.cacheControlMode;
            const pendingRoll = eventData.dryRun
                ? store.getPendingRoll()
                : store.consumePendingRoll();
            if (!eventData.dryRun && pendingRoll) {
                lastRollSummaryForNextMsg = pendingRoll.mechanicalSummary;
            }

            const assembled = assemblePromptStack(
                campaign,
                eventData.chat,
                { pendingRoll },
                { cacheControlMode: cacheMode === 'anthropic' ? 'anthropic' : 'none' },
            );
            eventData.chat.splice(0, eventData.chat.length, ...assembled.messages);
        }),

        bridge.on(ST_EVENTS.MESSAGE_RECEIVED, async (messageIndex) => {
            const campaign = store.getBoundCampaign();
            if (!campaign) return;
            const chat = bridge.getChatMessages();
            const resolvedIndex =
                typeof messageIndex === 'number' ? messageIndex : Math.max(0, chat.length - 1);
            const latestMsg = chat[resolvedIndex];
            const msgText = String(latestMsg?.mes ?? latestMsg?.content ?? '');

            const parsedChoices = parseCyoaChoices(msgText);
            store.setLatestChoices(parsedChoices.choices);

            const rollSummary = lastRollSummaryForNextMsg;
            lastRollSummaryForNextMsg = null;

            const settings = store.getSettings();
            if (!settings.sidecarEnabled) {
                if (rollSummary) {
                    const applied = applyValidatedDelta(campaign, {}, {
                        messageIndex: resolvedIndex,
                        pendingRollSummary: rollSummary,
                    });
                    store.recordUndoEntry(
                        campaign.campaignId,
                        resolvedIndex,
                        applied.undoSnapshot,
                        applied.chipSummary,
                    );
                }
                return;
            }

            const recentTurns = chat.slice(Math.max(0, resolvedIndex - 1), resolvedIndex + 1).map((m) => ({
                role: m.is_user ? 'user' : (m.role ?? 'assistant'),
                content: String(m.mes ?? m.content ?? ''),
            }));
            await runSidecarForTurn(campaign.campaignId, resolvedIndex, recentTurns, rollSummary);
        }),

        bridge.on(ST_EVENTS.MESSAGE_DELETED, (idx) => typeof idx === 'number' && store.handleMessageDeletedOrSwiped(idx)),
        bridge.on(ST_EVENTS.MESSAGE_SWIPED, (idx) => typeof idx === 'number' && store.handleMessageDeletedOrSwiped(idx)),
    ];

    syncUi();

    return {
        bridge,
        store,
        syncUi,
        showToast,
        openTab: (tabId, stage = 'peek') => sheet?.openTab(tabId, stage),
        getSheetState: () => sheet?.getState() ?? { stage: 'closed', activeTab: 'character' },
        destroy() {
            unsubStore();
            for (const unsub of unsubs) unsub();
            unmountUiShell();
        },
    };
}

/** @type {ReturnType<typeof initAdventureMode> | null} */
let liveInstance = null;

export function onDisable() {
    liveInstance?.destroy();
    liveInstance = null;
}

export function onClean() {
    const bridge = createSTBridge();
    const root = bridge.getExtensionSettings();
    delete root[EXTENSION_KEY];
    bridge.saveSettingsDebounced();
    onDisable();
}

// Auto-initialize when loaded inside a live SillyTavern runtime (detected via st-bridge)
const autoBridge = createSTBridge();
if (autoBridge.isConnected()) {
    autoBridge.on(ST_EVENTS.APP_READY, () => {
        if (!liveInstance) {
            liveInstance = initAdventureMode({ bridge: autoBridge });
        }
    });
}
