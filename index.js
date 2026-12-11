/**
 * @fileoverview Entrypoint for st-adventure-mode (SillyTavern third-party extension).
 * Wires SillyTavern hooks via src/st-bridge.js across all 4 phases:
 * 4-tier prompt cache & live telemetry, async sidecar & Epoch Flush, map/geopolitics/conflicts,
 * branching checkpoints, multi-profile routing, optional media hooks, and mobile-first UI shell.
 */

import {
    hasDueConflictTicks,
    processDueConflictTicks,
    tickConflictClock,
} from './src/engine/conflicts.js';
import { getNode, resolveTravel } from './src/engine/map-graph.js';
import { assemblePromptStack, parseCyoaChoices } from './src/prompt/assembler.js';
import { executeEpochFlush, shouldTriggerEpochFlush } from './src/prompt/epoch-flush.js';
import { requestMapBackdrop, requestNpcPortrait } from './src/prompt/media.js';
import { applyValidatedDelta, extractTurnDelta } from './src/prompt/sidecar.js';
import { computeCacheTelemetry, createTelemetryMonitor } from './src/prompt/telemetry.js';
import { createSTBridge, EXTENSION_KEY, PROMPT_TYPES, ST_EVENTS } from './src/st-bridge.js';
import {
    createCheckpoint,
    forkCampaignFromCheckpoint,
    rewindToCheckpoint,
} from './src/state/checkpoints.js';
import { createCampaignStore } from './src/state/store.js';
import { createActionStripController } from './src/ui/action-strip.js';
import { createBottomSheetController } from './src/ui/bottom-sheet.js';
import { createHudController, renderEventChip } from './src/ui/hud.js';
import { renderSettingsLauncher } from './src/ui/settings-launcher.js';
import { createBagTabRenderer } from './src/ui/tabs/bag-tab.js';
import { renderCharacterTab } from './src/ui/tabs/character-tab.js';
import { createCodexTabRenderer } from './src/ui/tabs/codex-tab.js';
import { createWorldTabRenderer } from './src/ui/tabs/world-tab.js';
import { mountPersonaWizard } from './src/ui/wizards/persona-wizard.js';
import { mountWorldWizard } from './src/ui/wizards/world-wizard.js';

export function initAdventureMode(options = {}) {
    const bridge = options.bridge ?? createSTBridge();
    const store = createCampaignStore(bridge);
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
    /** @type {string | null} */
    let lastRollSummaryForNextMsg = null;
    /** @type {'world' | 'persona' | null} */
    let activeWizard = null;

    const showToast = (opts) => hud?.showToast(opts);

    function openWizard(kind) {
        activeWizard = kind;
        mountUiShell();
        sheet?.openTab(kind === 'world' ? 'codex' : 'character', 'expanded');
    }

    function getLiveTelemetry(campaign) {
        if (!campaign) return null;
        const cached = telemetryMonitor.getLatest(campaign.campaignId);
        if (cached && cached.epochCounter === campaign.memory?.epochCounter) {
            return cached;
        }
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

    async function runEpochFlush(campaignId, reason = 'manual', flushOpts = {}) {
        const campaign = store.getCampaign(campaignId);
        if (!campaign) return;
        const settings = store.getSettings();
        const res = await executeEpochFlush({
            campaign,
            chatMessages: bridge.getChatMessages(),
            generateRaw: (req) => bridge.generateRaw(req),
            settings,
            reason,
            previousDay: flushOpts.previousDay ?? null,
            allowDeterministicFallback:
                reason === 'manual' || reason === 'travel' || reason === 'faction_turn',
        });

        if (!res.ok) {
            console.warn('[st-adventure-mode] Epoch flush failed:', res.error);
            showToast({
                message: 'Epoch compaction failed. State preserved.',
                tone: 'error',
                actionLabel: 'Retry',
                onAction: () => void runEpochFlush(campaignId, reason, flushOpts),
            });
            return;
        }

        store.updateCampaign(campaignId, () => res.updatedCampaign);
        telemetryMonitor.acceptCurrentPrefix(res.updatedCampaign);
        const notes = [];
        if (res.promotedNpcIds.length) notes.push(`${res.promotedNpcIds.length} NPC book(s) promoted`);
        if (res.appliedConflictEffects?.length) notes.push(res.appliedConflictEffects[0]);
        showToast({
            message: `Epoch ${res.checkpoint.epoch} compacted${notes.length ? ` · ${notes.join(' · ')}` : ''}`,
            tone: 'ok',
        });
    }

    async function handleTravelToNode(campaignId, targetNodeId) {
        const campaign = store.getCampaign(campaignId);
        if (!campaign) return;
        const res = resolveTravel(campaign, targetNodeId);
        if (!res.ok) {
            showToast({ message: res.error, tone: 'warn' });
            return;
        }
        store.updateCampaign(campaignId, () => res.updatedCampaign);
        const warn = res.contraband.violations.length
            ? ` · ⚠ ${res.contraband.violations.length} contraband flagged!`
            : '';
        showToast({ message: `${res.travelSummary}${warn}`, tone: warn ? 'warn' : 'ok' });
        await runEpochFlush(campaignId, 'travel', { previousDay: res.previousDay });
    }

    async function handleTickConflict(campaignId, conflictId) {
        const campaign = store.getCampaign(campaignId);
        if (!campaign) return;
        const res = tickConflictClock(campaign, conflictId, 1);
        if (!res.ticked) return;
        store.updateCampaign(campaignId, () => res.updatedCampaign);
        if (res.completed) {
            showToast({
                message: `World Event: ${res.appliedEffects.join(' · ') || 'Conflict completed'}`,
                tone: 'warn',
            });
            await runEpochFlush(campaignId, 'conflict_completed');
        }
    }

    async function handleAdvanceDays(campaignId, days) {
        const campaign = store.getCampaign(campaignId);
        if (!campaign) return;
        const prevDay = campaign.calendar.day;
        const nextDay = prevDay + Math.max(1, Math.floor(days));
        const shifted = structuredClone(campaign);
        shifted.calendar.day = nextDay;
        const tickResult = processDueConflictTicks(shifted, prevDay, nextDay);
        store.updateCampaign(campaignId, () => tickResult.updatedCampaign);
        if (tickResult.completedConflicts.length > 0) {
            showToast({ message: `Day ${nextDay}: ${tickResult.appliedEffects.join(' · ')}`, tone: 'warn' });
            await runEpochFlush(campaignId, 'faction_turn');
        } else if (tickResult.tickedConflicts.length > 0) {
            showToast({ message: `Day ${nextDay}: ${tickResult.tickedConflicts.length} clock(s) ticked.`, tone: 'info' });
            await runEpochFlush(campaignId, 'faction_turn');
        } else {
            showToast({ message: `Advanced to Day ${nextDay}.`, tone: 'info' });
        }
    }

    function handleSaveCheckpoint(campaignId) {
        const campaign = store.getCampaign(campaignId);
        if (!campaign) return;
        const msgIdx = Math.max(-1, bridge.getChatMessages().length - 1);
        const { updatedCampaign, checkpoint } = createCheckpoint(campaign, {
            messageIndex: msgIdx,
            label: `Day ${campaign.calendar.day} · Manual Checkpoint`,
        });
        store.updateCampaign(campaignId, () => updatedCampaign);
        showToast({ message: `Saved checkpoint: ${checkpoint.label}`, tone: 'ok' });
    }

    function handleRewindCheckpoint(campaignId, checkpointId) {
        const campaign = store.getCampaign(campaignId);
        if (!campaign) return;
        const res = rewindToCheckpoint(campaign, checkpointId);
        if (!res.ok) {
            showToast({ message: res.error, tone: 'error' });
            return;
        }
        store.updateCampaign(campaignId, () => res.updatedCampaign);
        telemetryMonitor.acceptCurrentPrefix(res.updatedCampaign);
        showToast({ message: `Rewound to "${res.checkpoint.label}"`, tone: 'warn' });
    }

    async function handleForkCheckpoint(campaignId, checkpointId) {
        const campaign = store.getCampaign(campaignId);
        if (!campaign) return;
        const res = forkCampaignFromCheckpoint(campaign, checkpointId);
        if (!res.ok) {
            showToast({ message: res.error, tone: 'error' });
            return;
        }
        await store.registerCampaignObject(res.forkedCampaign, { bindToCurrentChat: true });
        telemetryMonitor.acceptCurrentPrefix(res.forkedCampaign);
        showToast({ message: `Forked & bound "${res.forkedCampaign.title}"`, tone: 'ok' });
    }

    async function handleGeneratePortrait(campaignId, npcId) {
        const campaign = store.getCampaign(campaignId);
        const npcBook = campaign?.npcs?.[npcId];
        if (!campaign || !npcBook) return;
        const res = await requestNpcPortrait({
            npcBook,
            worldSeed: campaign.world?.seed,
            generateImage: (req) => bridge.generateImage?.(req),
        });
        if (!res.ok) {
            showToast({ message: `Portrait skipped: ${res.error}`, tone: 'warn' });
            return;
        }
        store.updateCampaign(campaignId, (d) => {
            if (d.npcs?.[npcId]) d.npcs[npcId].portraitUrl = res.imageUrl;
        });
        showToast({ message: `Updated portrait for ${npcBook.name}`, tone: 'ok' });
    }

    async function handleGenerateBackdrop(campaignId) {
        const campaign = store.getCampaign(campaignId);
        if (!campaign) return;
        const activeNode = getNode(campaign.world?.map, campaign.world?.map?.currentNodeId);
        const res = await requestMapBackdrop({
            worldSeed: campaign.world?.seed,
            activeNode,
            generateImage: (req) => bridge.generateImage?.(req),
        });
        if (!res.ok) {
            showToast({ message: `Map backdrop skipped: ${res.error}`, tone: 'warn' });
            return;
        }
        store.updateCampaign(campaignId, (d) => {
            d.world.map.backdropUrl = res.imageUrl;
        });
        showToast({ message: 'Generated regional map backdrop', tone: 'ok' });
    }

    function mountUiShell() {
        if (!mountParent || rootEl) return;
        rootEl = document.createElement('div');
        rootEl.className = 'stam-root';
        mountParent.append(rootEl);
        if (typeof document !== 'undefined') document.body?.classList.add('stam-active-chat');

        const anchors = bridge.getDomAnchors();
        sheet = createBottomSheetController({
            rootEl,
            onBeforeTabSelect() {
                activeWizard = null;
            },
            onRenderTab(tabId, contentEl) {
                const campaign = store.getBoundCampaign();
                if (activeWizard === 'world') {
                    mountWorldWizard(contentEl, {
                        store,
                        bridge,
                        onToast: showToast,
                        onCancel: () => {
                            activeWizard = null;
                            sheet?.openTab('codex', 'peek');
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
                    });
                } else if (tabId === 'bag') {
                    renderBagTab(contentEl, {
                        campaign,
                        store,
                        onReferenceInChat: (text) => bridge.setChatInput(text, false),
                        onToast: showToast,
                    });
                } else if (tabId === 'world') {
                    renderWorldTab(contentEl, {
                        campaign,
                        onTravel: (nodeId) => void handleTravelToNode(campaign.campaignId, nodeId),
                        onTickConflict: (cId) => void handleTickConflict(campaign.campaignId, cId),
                        onAdvanceDays: (days) => void handleAdvanceDays(campaign.campaignId, days),
                        onGenerateBackdrop: () => void handleGenerateBackdrop(campaign.campaignId),
                    });
                } else {
                    renderCodexTab(contentEl, {
                        campaign,
                        store,
                        connectionProfiles: bridge.listConnectionProfiles?.() ?? [],
                        telemetry: getLiveTelemetry(campaign),
                        onToast: showToast,
                        onManualEpochFlush: () => void runEpochFlush(campaign.campaignId, 'manual'),
                        onOpenWorldWizard: () => openWizard('world'),
                        onOpenPersonaWizard: () => openWizard('persona'),
                        onSaveCheckpoint: () => handleSaveCheckpoint(campaign.campaignId),
                        onRewindCheckpoint: (id) => handleRewindCheckpoint(campaign.campaignId, id),
                        onForkCheckpoint: (id) => void handleForkCheckpoint(campaign.campaignId, id),
                        onGeneratePortrait: (npcId) => void handleGeneratePortrait(campaign.campaignId, npcId),
                    });
                }
            },
        });

        hud = createHudController({
            rootEl,
            scrollContainer: anchors.chatContainer,
            onOpenTab(tabId) {
                activeWizard = null;
                sheet?.openTab(tabId, 'peek');
            },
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
                store.updateCampaign(active.campaignId, (d) => {
                    d.playMode = nextMode;
                });
                showToast({ message: `Switched to ${nextMode.toUpperCase()} mode`, tone: 'info' });
            },
            onOpenTab(tabId) {
                activeWizard = null;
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
            onOpenSaves: () => {
                activeWizard = null;
                sheet?.openTab('codex', 'peek');
            },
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
        if (!activeWizard) sheet?.refreshActiveTab();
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
                onAction: () =>
                    void runSidecarForTurn(campaignId, messageIndex, result.retryPayload.recentTurns, rollSummary),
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
        if (applied.notifications.some((n) => n.startsWith('Level Up!') || n.startsWith('Breakthrough!'))) {
            showToast({ message: applied.notifications.join(' · '), tone: 'ok' });
        }

        const trigger = shouldTriggerEpochFlush(applied.updatedCampaign, settings);
        const dueConflict = hasDueConflictTicks(applied.updatedCampaign, applied.previousDay, applied.newDay);
        if (trigger.triggered || dueConflict || applied.conflictCompleted) {
            await runEpochFlush(
                campaignId,
                dueConflict ? 'faction_turn' : applied.conflictCompleted ? 'conflict_completed' : (trigger.reason ?? 'turn_threshold'),
                { previousDay: applied.previousDay },
            );
        }
    }

    const unsubStore = store.subscribe(() => syncUi());
    const unsubs = [
        bridge.on(ST_EVENTS.CHAT_CHANGED, () => {
            lastRollSummaryForNextMsg = null;
            activeWizard = null;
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
            const pendingRoll = eventData.dryRun ? store.getPendingRoll() : store.consumePendingRoll();
            if (!eventData.dryRun && pendingRoll) {
                lastRollSummaryForNextMsg = pendingRoll.mechanicalSummary;
            }
            const assembled = assemblePromptStack(
                campaign,
                eventData.chat,
                { pendingRoll },
                { cacheControlMode: cacheMode === 'anthropic' ? 'anthropic' : 'none' },
            );
            const report = telemetryMonitor.record(campaign, eventData.chat, settings, assembled);
            if (report.driftDetected) {
                showToast({ message: report.mutationAlerts[0].message, tone: 'warn' });
            }
            eventData.chat.splice(0, eventData.chat.length, ...assembled.messages);
        }),
        bridge.on(ST_EVENTS.MESSAGE_RECEIVED, async (messageIndex) => {
            const campaign = store.getBoundCampaign();
            if (!campaign) return;
            const chat = bridge.getChatMessages();
            const resolvedIndex =
                typeof messageIndex === 'number' ? messageIndex : Math.max(0, chat.length - 1);
            const msgText = String(chat[resolvedIndex]?.mes ?? chat[resolvedIndex]?.content ?? '');
            store.setLatestChoices(parseCyoaChoices(msgText).choices);
            const rollSummary = lastRollSummaryForNextMsg;
            lastRollSummaryForNextMsg = null;

            if (!store.getSettings().sidecarEnabled) {
                if (rollSummary) {
                    const applied = applyValidatedDelta(campaign, {}, {
                        messageIndex: resolvedIndex,
                        pendingRollSummary: rollSummary,
                    });
                    store.recordUndoEntry(campaign.campaignId, resolvedIndex, applied.undoSnapshot, applied.chipSummary);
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
        telemetryMonitor,
        syncUi,
        showToast,
        runEpochFlush,
        openWorldWizard: () => openWizard('world'),
        openPersonaWizard: () => openWizard('persona'),
        openTab: (tabId, stage = 'peek') => {
            activeWizard = null;
            sheet?.openTab(tabId, stage);
        },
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
    delete bridge.getExtensionSettings()[EXTENSION_KEY];
    bridge.saveSettingsDebounced();
    onDisable();
}

const autoBridge = createSTBridge();
if (autoBridge.isConnected()) {
    autoBridge.on(ST_EVENTS.APP_READY, () => {
        if (!liveInstance) liveInstance = initAdventureMode({ bridge: autoBridge });
    });
}
