/**
 * @fileoverview Prompt hook helpers for SillyTavern generation types, Text Completion fallback (I1),
 * swipe delta restoration (B6), and visual `<choices>` stripping (R3).
 */

import {
    assemblePromptStack,
    buildTier0Prompt,
    buildTier1Prompt,
    buildTier3EphemeralBlock,
    parseCyoaChoices,
} from '../prompt/assembler.js';
import { applyValidatedDelta } from '../prompt/sidecar.js';
import { EXTENSION_KEY, PROMPT_ROLES, PROMPT_TYPES } from '../st-bridge.js';
import {
    applyScopedInverseDelta,
    getMessageSwipeId,
    restoreFullUndoSnapshot,
} from '../state/undo-registry.js';

export const SKIPPED_GEN_TYPES = Object.freeze(new Set(['quiet', 'impersonate']));

/**
 * Strips `<choices>...</choices>` visually from a rendered `.mes_text` node without mutating chat history (R3).
 * @param {Element | null} msgEl
 */
export function hideChoicesInMessageElement(msgEl) {
    if (!msgEl) return;
    const textEl = msgEl.querySelector('.mes_text');
    if (!textEl || !textEl.textContent || !/<choices>[\s\S]*?<\/choices>/i.test(textEl.innerHTML)) {
        return;
    }
    textEl.innerHTML = textEl.innerHTML
        .replace(/&lt;choices&gt;[\s\S]*?&lt;\/choices&gt;|<choices>[\s\S]*?<\/choices>/gi, '')
        .trim();
}

/**
 * Clears any temporary Text Completion extension prompts registered by Adventure Mode.
 * @param {Record<string, any>} bridge
 */
export function clearTextCompletionPrompts(bridge) {
    bridge.setExtensionPrompt(`${EXTENSION_KEY}_prefix`, '', PROMPT_TYPES.NONE);
    bridge.setExtensionPrompt(`${EXTENSION_KEY}_turn`, '', PROMPT_TYPES.NONE);
    bridge.setExtensionPrompt(EXTENSION_KEY, '', PROMPT_TYPES.NONE);
}

/**
 * Injects Tier 0+1 and Tier 3 via `setExtensionPrompt` when SillyTavern uses a Text Completion
 * backend (KoboldCpp, llama.cpp, text-generation-webui, etc.) instead of Chat Completion (I1).
 * Returns any consumed roll summary for the next incoming assistant message.
 * @param {Object} params
 * @param {Record<string, any>} params.bridge
 * @param {Record<string, any>} params.store
 * @param {string} params.genType
 * @returns {string | null}
 */
export function syncTextCompletionFallback({ bridge, store, genType }) {
    const campaign = store.getBoundCampaign();
    const mainApi = typeof bridge.getMainApi === 'function' ? bridge.getMainApi() : 'openai';
    if (!campaign || mainApi === 'openai' || SKIPPED_GEN_TYPES.has(genType)) {
        clearTextCompletionPrompts(bridge);
        return null;
    }
    const pendingRoll = genType === 'continue' ? store.getPendingRoll() : store.consumePendingRoll();
    const tier0 = campaign.memory?.cachedTier0 || buildTier0Prompt(campaign);
    const tier1 = campaign.memory?.cachedTier1 || buildTier1Prompt(campaign);
    const tier3 = buildTier3EphemeralBlock(campaign, { pendingRoll });
    bridge.setExtensionPrompt(
        `${EXTENSION_KEY}_prefix`,
        `${tier0}\n\n${tier1}`,
        PROMPT_TYPES.IN_PROMPT,
        0,
        false,
        PROMPT_ROLES.SYSTEM,
    );
    bridge.setExtensionPrompt(
        `${EXTENSION_KEY}_turn`,
        tier3,
        PROMPT_TYPES.IN_CHAT,
        0,
        false,
        PROMPT_ROLES.SYSTEM,
    );
    return genType !== 'continue' && pendingRoll ? pendingRoll.mechanicalSummary : null;
}

/**
 * Applies the 4-Tier Prompt Stack onto `eventData.chat` during CHAT_COMPLETION_PROMPT_READY.
 * Leaves `quiet` and `impersonate` untouched (B2) and uses `bridge.getChatMessages()` for Tier 2 (B1).
 * @param {Object} params
 * @param {Record<string, any>} params.bridge
 * @param {Record<string, any>} params.store
 * @param {Record<string, any>} params.telemetryMonitor
 * @param {Record<string, any>} params.eventData
 * @param {string} params.genType
 * @param {(toast: Record<string, any>) => void} params.showToast
 * @param {(info: { totalChars: number, keptChars: number }) => void} [params.onContextTruncated]
 * @returns {string | null} Consumed roll summary if a roll was consumed
 */
export function applyChatCompletionPrompt({
    bridge,
    store,
    telemetryMonitor,
    eventData,
    genType,
    showToast,
    onContextTruncated,
}) {
    const campaign = store.getBoundCampaign();
    if (!campaign || !eventData || !Array.isArray(eventData.chat)) return null;
    if (SKIPPED_GEN_TYPES.has(genType)) return null;

    const settings = store.getSettings();
    const cacheMode =
        settings.cacheControlMode === 'auto'
            ? bridge.detectCacheControlMode()
            : settings.cacheControlMode;
    const shouldConsumeRoll = !eventData.dryRun && genType !== 'continue';
    const pendingRoll = shouldConsumeRoll ? store.consumePendingRoll() : store.getPendingRoll();

    const assembled = assemblePromptStack(
        campaign,
        eventData.chat,
        { pendingRoll },
        {
            cacheControlMode: cacheMode === 'anthropic' ? 'anthropic' : 'none',
            fullChatMessages: bridge.getChatMessages(),
            generationType: genType,
            preservedContextMaxChars: settings.preservedContextMaxChars,
        },
    );
    if (assembled.preservedContext.truncated && !eventData.dryRun) {
        onContextTruncated?.(assembled.preservedContext);
    }
    const report = telemetryMonitor.record(campaign, eventData.chat, settings, assembled);
    if (report.driftDetected) {
        showToast({ message: report.mutationAlerts[0].message, tone: 'warn' });
    }
    eventData.chat.splice(0, eventData.chat.length, ...assembled.messages);
    return shouldConsumeRoll && pendingRoll ? pendingRoll.mechanicalSummary : null;
}

/**
 * Reverts the outgoing swipe's delta without deleting it and deterministically re-applies
 * any stored delta when swiping back to a previously processed swipe (B6).
 * @param {{ bridge: Record<string, any>, store: Record<string, any>, messageIndex: number }} params
 */
export function processMessageSwipe({ bridge, store, messageIndex }) {
    const campaignId = store.getBoundCampaignId();
    if (!campaignId || typeof messageIndex !== 'number') return false;
    const rec = store.getUndoRecord(campaignId, messageIndex);
    if (!rec) return false;

    const chat = bridge.getChatMessages();
    const msg = chat[messageIndex];
    const newSwipeId = msg ? getMessageSwipeId(msg) : rec.activeSwipeId + 1;
    const prevSwipeId = rec.activeSwipeId;
    if (msg && newSwipeId === prevSwipeId) return false;

    const prevSwipe = rec.swipes.get(prevSwipeId);
    let changed = false;
    if (prevSwipe && prevSwipe.applied && !prevSwipe.chipSummary?.reverted) {
        const entryView = store.getUndoEntry(campaignId, messageIndex);
        // Hydrated entries have no snapshot (it is never persisted), so fall back to the inverse delta.
        const useSnapshot = Boolean(prevSwipe.snapshot) && (entryView?.isLatest || !prevSwipe.delta);
        store.updateCampaign(campaignId, (draft) => {
            if (useSnapshot) restoreFullUndoSnapshot(draft, prevSwipe.snapshot);
            else if (prevSwipe.delta) applyScopedInverseDelta(draft, prevSwipe.delta);
        });
        prevSwipe.applied = false;
        prevSwipe.chipSummary.reverted = true;
        changed = true;
    }

    rec.activeSwipeId = newSwipeId;

    const targetSwipe = rec.swipes.get(newSwipeId);
    if (targetSwipe && !targetSwipe.applied && targetSwipe.delta) {
        const latest = store.getCampaign(campaignId);
        if (latest) {
            const reapplied = applyValidatedDelta(latest, targetSwipe.delta, {
                messageIndex,
                pendingRollSummary: targetSwipe.chipSummary?.rollSummary ?? null,
            });
            store.updateCampaign(campaignId, () => reapplied.updatedCampaign);
            targetSwipe.snapshot = structuredClone(reapplied.undoSnapshot);
            targetSwipe.chipSummary = structuredClone(reapplied.chipSummary);
            targetSwipe.applied = true;
            changed = true;
        }
    }

    if (msg) {
        store.setLatestChoices(parseCyoaChoices(String(msg.mes ?? '')).choices);
    }
    store.persistUndo?.(campaignId);
    return changed;
}
