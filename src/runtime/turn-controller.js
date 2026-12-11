/**
 * @fileoverview Core runtime Turn & SillyTavern Event Controller (B1-B8, I1, I2, R2, R3, T1).
 * Orchestrates serialized campaign mutations, flush concurrency guards, stale sidecar guards,
 * Continue delta slicing, and SillyTavern lifecycle events.
 */

import { hasDueConflictTicks } from '../engine/conflicts.js';
import { fingerprintText, parseCyoaChoices } from '../prompt/assembler.js';
import { executeEpochFlush, shouldTriggerEpochFlush } from '../prompt/epoch-flush.js';
import { applyValidatedDelta, extractTurnDelta } from '../prompt/sidecar.js';
import { ST_EVENTS } from '../st-bridge.js';
import { buildMessageKey, getMessageSwipeId } from '../state/undo-registry.js';
import {
    applyChatCompletionPrompt,
    clearTextCompletionPrompts,
    hideChoicesInMessageElement,
    processMessageSwipe,
    syncTextCompletionFallback,
} from './prompt-hooks.js';

export { hideChoicesInMessageElement };

/**
 * Creates the SillyTavern event & turn lifecycle controller.
 * @param {Object} deps
 * @param {Record<string, any>} deps.bridge
 * @param {Record<string, any>} deps.store
 * @param {Record<string, any>} deps.telemetryMonitor
 * @param {(toast: Record<string, any>) => void} [deps.showToast]
 * @param {() => void} [deps.onChatChangedUi]
 * @param {(campaignId: string, busy: boolean) => void} [deps.onFlushBusyChange]
 */
export function createTurnController({
    bridge,
    store,
    telemetryMonitor,
    showToast = () => {},
    onChatChangedUi = () => {},
    onFlushBusyChange = () => {},
}) {
    /** @type {string | null} */
    let lastRollSummaryForNextMsg = null;
    /** @type {string} */
    let activeGenerationType = 'normal';
    /** @type {Set<string>} */
    const flushInProgress = new Set();
    /** @type {Map<string, Promise<any>>} */
    const campaignQueues = new Map();
    /** Chats already warned that lore was cut, so the toast does not repeat every turn. */
    const truncationWarnedChats = new Set();

    /** Serializes state-mutating async operations per campaign (B3, B5). */
    function enqueue(campaignId, task) {
        const prev = campaignQueues.get(campaignId) ?? Promise.resolve();
        const next = prev.then(task, task);
        const tail = next.finally(() => {
            if (campaignQueues.get(campaignId) === tail) campaignQueues.delete(campaignId);
        });
        campaignQueues.set(campaignId, tail);
        return next;
    }

    /**
     * Runs Epoch Flush with concurrency guard (B3), re-reading latest live campaign state
     * after the async compactor awaits so mid-flight mutations are NEVER overwritten.
     */
    async function runEpochFlush(campaignId, reason = 'manual', flushOpts = {}) {
        if (!campaignId || flushInProgress.has(campaignId)) {
            return { ok: false, skipped: true };
        }
        const campaign = store.getCampaign(campaignId);
        if (!campaign) return { ok: false, skipped: true };

        flushInProgress.add(campaignId);
        onFlushBusyChange(campaignId, true);
        try {
            const settings = store.getSettings();
            const res = await executeEpochFlush({
                campaign,
                getLatestCampaign: () => store.getCampaign(campaignId),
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
                return res;
            }

            await enqueue(campaignId, () => {
                store.updateCampaign(campaignId, () => res.updatedCampaign, {
                    touchCheckpoints: true,
                    clearUndo: true,
                });
                telemetryMonitor.acceptCurrentPrefix(res.updatedCampaign);
            });

            const notes = [];
            if (res.promotedNpcIds.length) notes.push(`${res.promotedNpcIds.length} NPC book(s) promoted`);
            if (res.appliedConflictEffects?.length) notes.push(res.appliedConflictEffects[0]);
            showToast({
                message: `Epoch ${res.checkpoint.epoch} compacted${notes.length ? ` · ${notes.join(' · ')}` : ''}`,
                tone: 'ok',
            });
            return res;
        } finally {
            flushInProgress.delete(campaignId);
            onFlushBusyChange(campaignId, false);
        }
    }

    /** Verifies chat message captured before async sidecar is still intact (B5). */
    function isMessageStillValid(expected) {
        if (bridge.getCurrentChatId() !== expected.chatId) return false;
        if (store.getBoundCampaignId() !== expected.campaignId) return false;
        const msg = bridge.getChatMessages()[expected.messageIndex];
        if (!msg || getMessageSwipeId(msg) !== expected.swipeId) return false;
        return fingerprintText(String(msg.mes ?? msg.content ?? '')) === expected.textHash;
    }

    async function runSidecarForTurn(params) {
        const {
            campaignId,
            messageIndex,
            recentTurns,
            rollSummary,
            expected,
            isContinueExtension = false,
        } = params;
        const campaign = store.getCampaign(campaignId);
        if (!campaign) return { ok: false, dropped: true };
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
                    void runSidecarForTurn({ ...params, recentTurns: result.retryPayload.recentTurns }),
            });
            return result;
        }

        if (expected && !isMessageStillValid(expected)) {
            return { ok: false, dropped: true, reason: 'stale_message' };
        }

        let flushTrigger = null;
        await enqueue(campaignId, () => {
            const latestCampaign = store.getCampaign(campaignId);
            if (!latestCampaign) return;
            const applied = applyValidatedDelta(latestCampaign, result.delta, {
                messageIndex,
                pendingRollSummary: rollSummary,
                incrementTurn: !isContinueExtension,
            });
            store.updateCampaign(campaignId, () => applied.updatedCampaign);
            store.recordUndoEntry(campaignId, messageIndex, applied.undoSnapshot, applied.chipSummary, {
                messageKey: expected?.messageKey,
                swipeId: expected?.swipeId ?? 0,
                delta: result.delta,
                textLength: expected?.textLength ?? 0,
                textHash: expected?.textHash ?? '',
            });
            if (applied.notifications.some((n) => n.startsWith('Level Up!') || n.startsWith('Breakthrough!'))) {
                showToast({ message: applied.notifications.join(' · '), tone: 'ok' });
            }
            const trigger = shouldTriggerEpochFlush(applied.updatedCampaign, settings);
            const dueConflict = hasDueConflictTicks(applied.updatedCampaign, applied.previousDay, applied.newDay);
            if (trigger.triggered || dueConflict || applied.conflictCompleted) {
                flushTrigger = {
                    reason: dueConflict
                        ? 'faction_turn'
                        : applied.conflictCompleted
                          ? 'conflict_completed'
                          : (trigger.reason ?? 'turn_threshold'),
                    previousDay: applied.previousDay,
                };
            }
        });

        if (flushTrigger) {
            await runEpochFlush(campaignId, flushTrigger.reason, { previousDay: flushTrigger.previousDay });
        }
        return { ok: true };
    }

    function handleGenerateInterceptor(_chat, _contextSize, _abort, type) {
        activeGenerationType = typeof type === 'string' && type ? type : 'normal';
        const consumed = syncTextCompletionFallback({ bridge, store, genType: activeGenerationType });
        if (consumed) lastRollSummaryForNextMsg = consumed;
    }

    function handleGenerationStarted(type, _options, dryRun) {
        if (dryRun) return;
        activeGenerationType = typeof type === 'string' && type ? type : 'normal';
        const consumed = syncTextCompletionFallback({ bridge, store, genType: activeGenerationType });
        if (consumed) lastRollSummaryForNextMsg = consumed;
    }

    function handleChatCompletionPromptReady(eventData) {
        const consumed = applyChatCompletionPrompt({
            bridge,
            store,
            telemetryMonitor,
            eventData,
            genType: activeGenerationType || 'normal',
            showToast,
            onContextTruncated({ totalChars, keptChars }) {
                const chatId = String(bridge.getCurrentChatId() ?? '');
                if (truncationWarnedChats.has(chatId)) return;
                truncationWarnedChats.add(chatId);
                showToast({
                    message: `World Info and other prompts were cut to ${keptChars} of ${totalChars} characters. Raise "Lore budget" in Codex settings to keep more.`,
                    tone: 'warn',
                });
            },
        });
        if (consumed) lastRollSummaryForNextMsg = consumed;
    }

    /**
     * @param {number} messageIndex
     * @param {string} [eventType]
     * @param {{ isEdit?: boolean, rollSummary?: string | null, countAsNewTurn?: boolean }} [opts]
     */
    async function handleMessageReceived(messageIndex, eventType, opts = {}) {
        const campaign = store.getBoundCampaign();
        if (!campaign) return;
        const chat = bridge.getChatMessages();
        const resolvedIndex = typeof messageIndex === 'number' ? messageIndex : Math.max(0, chat.length - 1);
        const msg = chat[resolvedIndex];
        if (!msg) return;

        const fullText = String(msg.mes ?? msg.content ?? '');
        const swipeId = getMessageSwipeId(msg);
        const messageKey = buildMessageKey(msg, resolvedIndex);
        const textHash = fingerprintText(fullText);
        store.setLatestChoices(parseCyoaChoices(fullText).choices);

        const isEdit = Boolean(opts.isEdit);
        const rollSummary = isEdit ? (opts.rollSummary ?? null) : lastRollSummaryForNextMsg;
        if (!isEdit) lastRollSummaryForNextMsg = null;

        const genType = isEdit ? 'edit' : (typeof eventType === 'string' && eventType ? eventType : activeGenerationType);
        if (!isEdit) activeGenerationType = 'normal';

        // B4: Send ONLY newly appended text on Continue so earlier deltas are never double-applied
        const existingSwipe = store.getUndoRecord(campaign.campaignId, resolvedIndex)?.swipes?.get(swipeId) ?? null;
        const isContinue =
            !isEdit &&
            (genType === 'continue' ||
                (Boolean(existingSwipe?.applied) && existingSwipe.textLength > 0 && fullText.length > existingSwipe.textLength));
        const assistantDeltaText =
            isContinue && existingSwipe?.textLength > 0 ? fullText.slice(existingSwipe.textLength).trim() : fullText;
        if (isContinue && !assistantDeltaText) return;

        // B8: Increment turn counter & trigger Epoch Flush even when sidecar is disabled
        const settings = store.getSettings();
        if (!settings.sidecarEnabled) {
            if (isEdit) return;
            let needsFlush = null;
            await enqueue(campaign.campaignId, () => {
                const latest = store.getCampaign(campaign.campaignId);
                if (!latest) return;
                const applied = applyValidatedDelta(latest, {}, {
                    messageIndex: resolvedIndex,
                    pendingRollSummary: rollSummary,
                    incrementTurn: !isContinue,
                });
                store.updateCampaign(campaign.campaignId, () => applied.updatedCampaign);
                if (rollSummary) {
                    store.recordUndoEntry(campaign.campaignId, resolvedIndex, applied.undoSnapshot, applied.chipSummary, {
                        messageKey, swipeId, delta: {}, textLength: fullText.length, textHash,
                    });
                }
                const trigger = shouldTriggerEpochFlush(applied.updatedCampaign, settings);
                if (trigger.triggered) needsFlush = trigger.reason ?? 'turn_threshold';
            });
            if (needsFlush) await runEpochFlush(campaign.campaignId, needsFlush);
            return;
        }

        const priorUserMsg = resolvedIndex > 0 ? chat[resolvedIndex - 1] : null;
        const recentTurns = [];
        if (priorUserMsg && !isContinue) {
            recentTurns.push({
                role: priorUserMsg.is_user ? 'user' : (priorUserMsg.role ?? 'assistant'),
                content: String(priorUserMsg.mes ?? priorUserMsg.content ?? ''),
            });
        }
        recentTurns.push({ role: 'assistant', content: assistantDeltaText });

        await runSidecarForTurn({
            campaignId: campaign.campaignId,
            messageIndex: resolvedIndex,
            recentTurns,
            rollSummary,
            isContinueExtension: isContinue || (isEdit && !opts.countAsNewTurn),
            expected: {
                chatId: bridge.getCurrentChatId(),
                campaignId: campaign.campaignId,
                messageIndex: resolvedIndex,
                messageKey,
                swipeId,
                textHash,
                textLength: fullText.length,
            },
        });
    }

    /**
     * Re-reads a narrator reply after the user edits it: reverts the delta taken from the old text and
     * runs the sidecar on the new text. Edits that leave the text unchanged are ignored.
     * @param {number} messageIndex
     */
    async function handleMessageEdited(messageIndex) {
        const campaign = store.getBoundCampaign();
        if (!campaign || typeof messageIndex !== 'number') return;
        const msg = bridge.getChatMessages()[messageIndex];
        if (!msg || msg.is_user || msg.is_system) return;
        const text = String(msg.mes ?? msg.content ?? '');
        const rec = store.getUndoRecord(campaign.campaignId, messageIndex);
        const swipe = rec?.swipes?.get(getMessageSwipeId(msg)) ?? null;
        if (swipe && swipe.textHash === fingerprintText(text)) return;

        const rollSummary = swipe?.chipSummary?.rollSummary ?? null;
        let countAsNewTurn = false;
        if (swipe?.applied && !swipe.chipSummary?.reverted) {
            // A full-snapshot revert also rolled back the turn counter, so the re-run must count again.
            await enqueue(campaign.campaignId, () => {
                countAsNewTurn = store.revertMessageDelta(campaign.campaignId, messageIndex) === 'full';
            });
        }
        await handleMessageReceived(messageIndex, 'edit', { isEdit: true, rollSummary, countAsNewTurn });
    }

    function handleMessageUpdated(messageIndex) {
        handleMessageRendered(messageIndex);
    }

    function handleMessageSwiped(messageIndex) {
        return processMessageSwipe({ bridge, store, messageIndex });
    }

    function handleChatChanged() {
        lastRollSummaryForNextMsg = null;
        activeGenerationType = 'normal';
        clearTextCompletionPrompts(bridge);
        store.handleChatChanged();
        onChatChangedUi();

        const bound = store.getBoundCampaign();
        if (bound && store.getConflictingChatId(bound.campaignId)) {
            showToast({
                message: `"${bound.title}" is bound to another chat. Fork to isolate this branch?`,
                tone: 'warn',
                actionLabel: 'Fork Branch',
                onAction: () => {
                    void store.forkCampaignForCurrentChat(bound.campaignId).then((forked) => {
                        telemetryMonitor.acceptCurrentPrefix(forked);
                        showToast({ message: `Isolated branch "${forked.title}"`, tone: 'ok' });
                    });
                },
            });
        }
    }

    function handleMessageRendered(messageIndex) {
        if (!store.getBoundCampaign() || !store.getSettings().stripChoicesFromDisplay) return;
        hideChoicesInMessageElement(bridge.getDomAnchors().getMessageElement(messageIndex));
    }

    const unsubs = [
        bridge.on(ST_EVENTS.CHAT_CHANGED, handleChatChanged),
        bridge.on(ST_EVENTS.GENERATION_STARTED, handleGenerationStarted),
        bridge.on(ST_EVENTS.CHAT_COMPLETION_PROMPT_READY, handleChatCompletionPromptReady),
        bridge.on(ST_EVENTS.MESSAGE_RECEIVED, handleMessageReceived),
        bridge.on(ST_EVENTS.MESSAGE_DELETED, (arg) => store.handleMessageDeletedOrSwiped(arg)),
        bridge.on(ST_EVENTS.MESSAGE_SWIPED, handleMessageSwiped),
        bridge.on(ST_EVENTS.MESSAGE_EDITED, handleMessageEdited),
        bridge.on(ST_EVENTS.MESSAGE_UPDATED, handleMessageUpdated),
        bridge.on(ST_EVENTS.CHARACTER_MESSAGE_RENDERED, handleMessageRendered),
    ];

    if (typeof globalThis !== 'undefined') {
        globalThis.stAdventureGenerateInterceptor = handleGenerateInterceptor;
    }

    return {
        runEpochFlush,
        isFlushBusy: (campaignId) => flushInProgress.has(campaignId),
        handleGenerateInterceptor,
        handleChatCompletionPromptReady,
        handleMessageReceived,
        handleMessageSwiped,
        handleMessageEdited,
        handleChatChanged,
        destroy() {
            for (const unsub of unsubs) unsub();
            clearTextCompletionPrompts(bridge);
            if (typeof globalThis !== 'undefined' && globalThis.stAdventureGenerateInterceptor === handleGenerateInterceptor) {
                delete globalThis.stAdventureGenerateInterceptor;
            }
        },
    };
}
