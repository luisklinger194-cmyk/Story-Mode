/**
 * @fileoverview Standalone Adventure Chat Engine.
 * Drives send, stream, stop/abort, opening scene generation, regenerate, swipe delta
 * restoration, continue delta slicing, edit re-extraction, delete rollback, and Epoch Flush
 * completely independent of SillyTavern's character chat DOM or prompt hooks.
 */

import { hasDueConflictTicks } from '../engine/conflicts.js';
import { assemblePromptStack, fingerprintText, parseCyoaChoices } from '../prompt/assembler.js';
import { executeEpochFlush, shouldTriggerEpochFlush } from '../prompt/epoch-flush.js';
import { applyValidatedDelta, extractTurnDelta } from '../prompt/sidecar.js';
import { getActiveMessageText, toPromptMessage } from '../state/chat-schema.js';
import {
    applyScopedInverseDelta,
    buildMessageKey,
    getMessageSwipeId,
    restoreFullUndoSnapshot,
} from '../state/undo-registry.js';

/**
 * Creates the Standalone Adventure Chat Engine.
 * @param {Object} deps
 * @param {Record<string, any>} deps.bridge
 * @param {Record<string, any>} deps.store
 * @param {Record<string, any>} deps.telemetryMonitor
 * @param {(toast: Record<string, any>) => void} [deps.showToast]
 * @param {(state: { campaignId: string | null, busy: boolean, messageIndex: number, text: string }) => void} [deps.onStreamUpdate]
 * @param {(campaignId: string, busy: boolean) => void} [deps.onFlushBusyChange]
 */
export function createStandaloneChatEngine({
    bridge,
    store,
    telemetryMonitor,
    showToast = () => {},
    onStreamUpdate = () => {},
    onFlushBusyChange = () => {},
}) {
    /** @type {Set<string>} */
    const flushInProgress = new Set();
    /** @type {Map<string, Promise<any>>} */
    const campaignQueues = new Map();
    /** @type {{ campaignId: string, controller: AbortController, messageIndex: number, text: string } | null} */
    let activeStream = null;

    function enqueue(campaignId, task) {
        const prev = campaignQueues.get(campaignId) ?? Promise.resolve();
        const next = prev.then(task, task);
        const tail = next.finally(() => {
            if (campaignQueues.get(campaignId) === tail) campaignQueues.delete(campaignId);
        });
        campaignQueues.set(campaignId, tail);
        return next;
    }

    function getCacheMode(settings) {
        return settings.cacheControlMode === 'auto'
            ? bridge.detectCacheControlMode()
            : settings.cacheControlMode;
    }

    function buildPromptForCampaign(campaign, promptMessages, { pendingRoll = null, generationType = 'normal', extraNotes = [] } = {}) {
        const settings = store.getSettings();
        const cacheMode = getCacheMode(settings);
        const assembled = assemblePromptStack(
            campaign,
            promptMessages,
            { pendingRoll, extraNotes },
            {
                cacheControlMode: cacheMode === 'anthropic' ? 'anthropic' : 'none',
                fullChatMessages: promptMessages,
                generationType,
                preserveNativeSystem: false,
            },
        );
        const report = telemetryMonitor.record(campaign, promptMessages, settings, assembled);
        if (report.driftDetected) {
            showToast({ message: report.mutationAlerts[0].message, tone: 'warn' });
        }
        return assembled;
    }

    async function runEpochFlush(campaignId, reason = 'manual', flushOpts = {}) {
        if (!campaignId || flushInProgress.has(campaignId)) return { ok: false, skipped: true };
        const campaign = store.getCampaign(campaignId);
        if (!campaign) return { ok: false, skipped: true };

        flushInProgress.add(campaignId);
        onFlushBusyChange(campaignId, true);
        try {
            const settings = store.getSettings();
            const promptMsgs = store.getMessages(campaignId).map(toPromptMessage);
            const res = await executeEpochFlush({
                campaign,
                getLatestCampaign: () => store.getCampaign(campaignId),
                chatMessages: promptMsgs,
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

    function isMessageStillValid(expected) {
        const msg = store.getMessages(expected.campaignId)[expected.messageIndex];
        if (!msg || getMessageSwipeId(msg) !== expected.swipeId) return false;
        return fingerprintText(getActiveMessageText(msg)) === expected.textHash;
    }

    async function processAssistantReply({
        campaignId,
        messageIndex,
        rollSummary = null,
        isContinue = false,
        isEdit = false,
        countAsNewTurn = true,
        previousTextLength = 0,
    }) {
        const campaign = store.getCampaign(campaignId);
        if (!campaign) return { ok: false, dropped: true };
        const messages = store.getMessages(campaignId);
        const msg = messages[messageIndex];
        if (!msg) return { ok: false, dropped: true };

        const fullText = getActiveMessageText(msg);
        const swipeId = getMessageSwipeId(msg);
        const messageKey = buildMessageKey(msg, messageIndex);
        const textHash = fingerprintText(fullText);
        store.setLatestChoices(parseCyoaChoices(fullText).choices);

        const deltaText = isContinue && previousTextLength > 0 ? fullText.slice(previousTextLength).trim() : fullText;
        if (isContinue && !deltaText) return { ok: true };

        const settings = store.getSettings();
        if (!settings.sidecarEnabled) {
            if (isEdit) return { ok: true };
            let needsFlush = null;
            await enqueue(campaignId, () => {
                const latest = store.getCampaign(campaignId);
                if (!latest) return;
                const applied = applyValidatedDelta(latest, {}, {
                    messageIndex,
                    pendingRollSummary: rollSummary,
                    incrementTurn: !isContinue && countAsNewTurn,
                });
                store.updateCampaign(campaignId, () => applied.updatedCampaign);
                if (rollSummary) {
                    store.recordUndoEntry(campaignId, messageIndex, applied.undoSnapshot, applied.chipSummary, {
                        messageKey, swipeId, delta: {}, textLength: fullText.length, textHash,
                    });
                }
                const trigger = shouldTriggerEpochFlush(applied.updatedCampaign, settings);
                if (trigger.triggered) needsFlush = trigger.reason ?? 'turn_threshold';
            });
            if (needsFlush) await runEpochFlush(campaignId, needsFlush);
            return { ok: true };
        }

        const priorMsg = messageIndex > 0 ? messages[messageIndex - 1] : null;
        const recentTurns = [];
        if (priorMsg && !isContinue) {
            recentTurns.push({ role: priorMsg.role, content: getActiveMessageText(priorMsg) });
        }
        recentTurns.push({ role: 'assistant', content: deltaText });

        const expected = { campaignId, messageIndex, messageKey, swipeId, textHash, textLength: fullText.length };
        return runSidecar({
            campaignId,
            messageIndex,
            recentTurns,
            rollSummary,
            incrementTurn: !isContinue && (!isEdit || countAsNewTurn),
            expected,
        });
    }

    async function runSidecar({ campaignId, messageIndex, recentTurns, rollSummary, incrementTurn, expected }) {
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
                message: 'Sidecar state update failed. Story unaffected.',
                tone: 'error',
                actionLabel: 'Retry',
                onAction: () =>
                    void runSidecar({
                        campaignId,
                        messageIndex,
                        recentTurns: result.retryPayload.recentTurns,
                        rollSummary,
                        incrementTurn,
                        expected,
                    }),
            });
            return result;
        }

        if (expected && !isMessageStillValid(expected)) {
            return { ok: false, dropped: true, reason: 'stale_message' };
        }

        let flushTrigger = null;
        await enqueue(campaignId, () => {
            const latest = store.getCampaign(campaignId);
            if (!latest) return;
            const applied = applyValidatedDelta(latest, result.delta, {
                messageIndex,
                pendingRollSummary: rollSummary,
                incrementTurn,
            });
            store.updateCampaign(campaignId, () => applied.updatedCampaign);
            store.recordUndoEntry(campaignId, messageIndex, applied.undoSnapshot, applied.chipSummary, {
                messageKey: expected.messageKey,
                swipeId: expected.swipeId,
                delta: result.delta,
                textLength: expected.textLength,
                textHash: expected.textHash,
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

    async function invokeNarrator(campaignId, assembledMessages, targetMsgIndex, { baseText = '' } = {}) {
        const settings = store.getSettings();
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        activeStream = { campaignId, controller, messageIndex: targetMsgIndex, text: baseText };
        onStreamUpdate({ campaignId, busy: true, messageIndex: targetMsgIndex, text: baseText });

        try {
            const raw = await bridge.streamChatCompletion({
                messages: assembledMessages,
                maxTokens: settings.narratorMaxTokens,
                stream: settings.streamResponses,
                connectionProfile: settings.narratorConnectionProfile || undefined,
                signal: controller?.signal,
                onToken: (partial) => {
                    const combined = baseText ? `${baseText}${partial}` : partial;
                    if (activeStream) activeStream.text = combined;
                    onStreamUpdate({ campaignId, busy: true, messageIndex: targetMsgIndex, text: combined });
                },
            });
            return { ok: true, text: String(raw ?? '').trim() };
        } catch (err) {
            const aborted = controller?.signal?.aborted || err?.name === 'AbortError';
            if (aborted && activeStream?.text?.trim()) {
                return { ok: true, text: activeStream.text.trim(), aborted: true };
            }
            const msg = err instanceof Error ? err.message : String(err);
            return { ok: false, aborted: Boolean(aborted), error: msg };
        } finally {
            activeStream = null;
            onStreamUpdate({ campaignId, busy: false, messageIndex: -1, text: '' });
        }
    }

    async function sendUserMessage(campaignId, rawText) {
        const text = String(rawText ?? '').trim();
        if (!text || activeStream) return { ok: false, error: 'Busy or empty message.' };
        const campaign = store.getCampaign(campaignId);
        if (!campaign) return { ok: false, error: 'Campaign not found.' };

        const pendingRoll = store.consumePendingRoll();
        const rollSummary = pendingRoll?.mechanicalSummary ?? null;
        store.appendMessage(campaignId, {
            role: 'user',
            name: campaign.player?.name || 'Player',
            content: text,
            rollSummary,
        });

        const freshCampaign = store.getCampaign(campaignId);
        const promptMsgs = store.getMessages(campaignId).map(toPromptMessage);
        const assembled = buildPromptForCampaign(freshCampaign, promptMsgs, { pendingRoll, generationType: 'normal' });

        const gmPlaceholder = store.appendMessage(campaignId, {
            role: 'assistant',
            name: 'Game Master',
            content: '',
            rollSummary,
        });

        const gen = await invokeNarrator(campaignId, assembled.messages, gmPlaceholder.index);
        if (!gen.ok || !gen.text) {
            store.deleteMessageAt(campaignId, gmPlaceholder.index);
            if (pendingRoll) store.setPendingRoll(pendingRoll);
            if (!gen.aborted) {
                showToast({ message: `Narrator failed: ${gen.error || 'Empty reply'}`, tone: 'error' });
            }
            return { ok: false, error: gen.error || 'Empty reply' };
        }

        store.updateMessage(campaignId, gmPlaceholder.index, (m) => {
            m.content = gen.text;
            m.swipes = [gen.text];
            m.activeSwipeId = 0;
        });

        await processAssistantReply({ campaignId, messageIndex: gmPlaceholder.index, rollSummary });
        return { ok: true, messageIndex: gmPlaceholder.index, text: gen.text };
    }

    async function generateOpeningScene(campaignId) {
        if (activeStream) return { ok: false, error: 'Generation already in progress.' };
        const campaign = store.getCampaign(campaignId);
        if (!campaign) return { ok: false, error: 'Campaign not found.' };

        const hook = campaign.openingHook?.trim() || campaign.world?.seed?.summary || '';
        const openingRequest = [
            {
                role: 'user',
                is_user: true,
                content: hook
                    ? `Begin the adventure with an atmospheric opening scene incorporating this starting hook: ${hook}`
                    : 'Begin the adventure with an atmospheric opening scene at the starting location introducing the immediate situation.',
                mes: hook || 'Begin the adventure.',
            },
        ];
        const assembled = buildPromptForCampaign(campaign, openingRequest, { generationType: 'normal' });
        const gmSlot = store.appendMessage(campaignId, { role: 'assistant', name: 'Game Master', content: '' });

        const gen = await invokeNarrator(campaignId, assembled.messages, gmSlot.index);
        if (!gen.ok || !gen.text) {
            store.deleteMessageAt(campaignId, gmSlot.index);
            if (!gen.aborted) showToast({ message: `Opening scene failed: ${gen.error}`, tone: 'error' });
            return { ok: false, error: gen.error };
        }

        store.updateMessage(campaignId, gmSlot.index, (m) => {
            m.content = gen.text;
            m.swipes = [gen.text];
            m.activeSwipeId = 0;
        });
        store.setLatestChoices(parseCyoaChoices(gen.text).choices);
        return { ok: true, messageIndex: gmSlot.index, text: gen.text };
    }

    async function regenerateMessage(campaignId, messageIndex) {
        if (activeStream) return { ok: false, error: 'Busy.' };
        const campaign = store.getCampaign(campaignId);
        const messages = store.getMessages(campaignId);
        const target = messages[messageIndex];
        if (!campaign || !target || target.role !== 'assistant') return { ok: false, error: 'Cannot regenerate.' };

        const rec = store.getUndoRecord(campaignId, messageIndex);
        const prevSwipe = rec?.swipes?.get(getMessageSwipeId(target)) ?? null;
        const rollSummary = target.rollSummary ?? prevSwipe?.chipSummary?.rollSummary ?? null;
        let countAsNewTurn = false;
        if (prevSwipe?.applied && !prevSwipe.chipSummary?.reverted) {
            await enqueue(campaignId, () => {
                countAsNewTurn = store.revertMessageDelta(campaignId, messageIndex) === 'full';
            });
        }

        const priorHistory = messages.slice(0, messageIndex).map(toPromptMessage);
        const fresh = store.getCampaign(campaignId);
        const assembled = buildPromptForCampaign(fresh, priorHistory, { generationType: 'regenerate' });
        const gen = await invokeNarrator(campaignId, assembled.messages, messageIndex);
        if (!gen.ok || !gen.text) {
            if (!gen.aborted) showToast({ message: `Regenerate failed: ${gen.error}`, tone: 'error' });
            return { ok: false, error: gen.error };
        }

        store.updateMessage(campaignId, messageIndex, (m) => {
            if (!Array.isArray(m.swipes)) m.swipes = [m.content];
            m.swipes.push(gen.text);
            m.activeSwipeId = m.swipes.length - 1;
            m.content = gen.text;
        });

        await processAssistantReply({ campaignId, messageIndex, rollSummary, isEdit: true, countAsNewTurn });
        return { ok: true, text: gen.text };
    }

    function swipeMessage(campaignId, messageIndex, targetSwipeIndex) {
        if (activeStream) return false;
        const messages = store.getMessages(campaignId);
        const msg = messages[messageIndex];
        if (!msg || !Array.isArray(msg.swipes) || msg.swipes.length <= 1) return false;
        const clamped = ((targetSwipeIndex % msg.swipes.length) + msg.swipes.length) % msg.swipes.length;
        const prevSwipeId = getMessageSwipeId(msg);
        if (clamped === prevSwipeId) return false;

        const rec = store.getUndoRecord(campaignId, messageIndex);
        if (rec) {
            const prevSwipe = rec.swipes.get(prevSwipeId);
            if (prevSwipe && prevSwipe.applied && !prevSwipe.chipSummary?.reverted) {
                const entryView = store.getUndoEntry(campaignId, messageIndex);
                const useSnapshot = Boolean(prevSwipe.snapshot) && (entryView?.isLatest || !prevSwipe.delta);
                store.updateCampaign(campaignId, (draft) => {
                    if (useSnapshot) restoreFullUndoSnapshot(draft, prevSwipe.snapshot);
                    else if (prevSwipe.delta) applyScopedInverseDelta(draft, prevSwipe.delta);
                });
                prevSwipe.applied = false;
                prevSwipe.chipSummary.reverted = true;
            }
            rec.activeSwipeId = clamped;
            const nextSwipe = rec.swipes.get(clamped);
            if (nextSwipe && !nextSwipe.applied && nextSwipe.delta) {
                const latest = store.getCampaign(campaignId);
                if (latest) {
                    const reapplied = applyValidatedDelta(latest, nextSwipe.delta, {
                        messageIndex,
                        pendingRollSummary: nextSwipe.chipSummary?.rollSummary ?? null,
                    });
                    store.updateCampaign(campaignId, () => reapplied.updatedCampaign);
                    nextSwipe.snapshot = structuredClone(reapplied.undoSnapshot);
                    nextSwipe.chipSummary = structuredClone(reapplied.chipSummary);
                    nextSwipe.applied = true;
                }
            }
            store.persistUndo(campaignId);
        }

        store.updateMessage(campaignId, messageIndex, (m) => {
            m.activeSwipeId = clamped;
            m.content = m.swipes[clamped] ?? m.content;
        });
        store.setLatestChoices(parseCyoaChoices(msg.swipes[clamped] ?? '').choices);
        return true;
    }

    async function continueMessage(campaignId, messageIndex) {
        if (activeStream) return { ok: false, error: 'Busy.' };
        const campaign = store.getCampaign(campaignId);
        const messages = store.getMessages(campaignId);
        const target = messages[messageIndex];
        if (!campaign || !target || target.role !== 'assistant') return { ok: false, error: 'Cannot continue.' };

        const existingText = getActiveMessageText(target);
        const sliceHistory = messages.slice(0, messageIndex + 1).map(toPromptMessage);
        const assembled = buildPromptForCampaign(campaign, sliceHistory, {
            pendingRoll: store.getPendingRoll(),
            generationType: 'continue',
        });

        const gen = await invokeNarrator(campaignId, assembled.messages, messageIndex, {
            baseText: existingText ? `${existingText}\n\n` : '',
        });
        if (!gen.ok || !gen.text) {
            if (!gen.aborted) showToast({ message: `Continue failed: ${gen.error}`, tone: 'error' });
            return { ok: false, error: gen.error };
        }

        const combined = existingText
            ? gen.text.startsWith(existingText)
                ? gen.text
                : `${existingText}\n\n${gen.text}`
            : gen.text;

        store.updateMessage(campaignId, messageIndex, (m) => {
            m.content = combined;
            if (!Array.isArray(m.swipes)) m.swipes = [combined];
            else m.swipes[m.activeSwipeId ?? 0] = combined;
        });

        await processAssistantReply({
            campaignId,
            messageIndex,
            isContinue: true,
            previousTextLength: existingText.length,
        });
        return { ok: true, text: combined };
    }

    async function editMessage(campaignId, messageIndex, nextContent) {
        const trimmed = String(nextContent ?? '').trim();
        const messages = store.getMessages(campaignId);
        const target = messages[messageIndex];
        if (!target || !trimmed) return false;
        const prevText = getActiveMessageText(target);
        if (fingerprintText(prevText) === fingerprintText(trimmed)) return false;

        let countAsNewTurn = false;
        const rec = store.getUndoRecord(campaignId, messageIndex);
        const swipe = rec?.swipes?.get(getMessageSwipeId(target)) ?? null;
        const rollSummary = target.rollSummary ?? swipe?.chipSummary?.rollSummary ?? null;
        if (target.role === 'assistant' && swipe?.applied && !swipe.chipSummary?.reverted) {
            await enqueue(campaignId, () => {
                countAsNewTurn = store.revertMessageDelta(campaignId, messageIndex) === 'full';
            });
        }

        store.updateMessage(campaignId, messageIndex, (m) => {
            m.content = trimmed;
            if (!Array.isArray(m.swipes)) m.swipes = [trimmed];
            else m.swipes[m.activeSwipeId ?? 0] = trimmed;
        });

        if (target.role === 'assistant') {
            await processAssistantReply({ campaignId, messageIndex, rollSummary, isEdit: true, countAsNewTurn });
        }
        return true;
    }

    function deleteMessage(campaignId, messageIndex) {
        if (activeStream) return false;
        return store.deleteMessageAt(campaignId, messageIndex);
    }

    function stopGeneration() {
        activeStream?.controller?.abort();
    }

    return {
        sendUserMessage,
        generateOpeningScene,
        regenerateMessage,
        swipeMessage,
        continueMessage,
        editMessage,
        deleteMessage,
        stopGeneration,
        runEpochFlush,
        isGenerating: (campaignId) => Boolean(activeStream && (!campaignId || activeStream.campaignId === campaignId)),
        getStreamState: () =>
            activeStream
                ? { campaignId: activeStream.campaignId, messageIndex: activeStream.messageIndex, text: activeStream.text }
                : null,
        isFlushBusy: (campaignId) => flushInProgress.has(campaignId),
        destroy() {
            stopGeneration();
        },
    };
}
