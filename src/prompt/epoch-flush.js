/**
 * @fileoverview Epoch Flush & Compaction Engine (SPEC §4.3, AGENTS.md Invariants #2 & #6).
 * Rebuilds Tier 1 ONLY on Epoch Flush, folds volatileDeltas into per-NPC Memory Books,
 * compacts older Tier 2 turns into globalChronicle while preserving a sliding verbatim window,
 * preserves frozen Tier 0 byte-for-byte, and merges safely onto latest live campaign state (B3).
 */

import { processDueConflictTicks } from '../engine/conflicts.js';
import { foldVolatileDeltasIntoBooks } from '../engine/memory-books.js';
import { createCheckpoint } from '../state/checkpoints.js';
import { extractJsonPayload, isPlainObject } from '../state/validators.js';
import { buildTier1Prompt } from './assembler.js';

const COMPACTOR_SYSTEM_PROMPT = [
    'You are an RPG chronicle compactor.',
    'Summarize the provided story turns and state deltas into 1-3 concise factual sentences.',
    'Return ONLY a valid JSON object: { "chronicleSummary": "..." }.',
].join('\n');

/**
 * Evaluates whether an Epoch Flush trigger condition is currently met.
 * @param {Record<string, any>} campaign
 * @param {{ epochTurnLimit?: number }} [settings]
 * @returns {{ triggered: boolean, reason: string | null }}
 */
export function shouldTriggerEpochFlush(campaign, settings = {}) {
    const limit = Math.max(1, Math.floor(Number(settings.epochTurnLimit ?? 12)));
    const turns = Number(campaign?.memory?.turnsSinceFlush ?? 0);
    if (turns >= limit) {
        return { triggered: true, reason: `turn_threshold (${turns}/${limit})` };
    }
    return { triggered: false, reason: null };
}

/**
 * Builds a deterministic chronicle summary purely from volatileDeltas and turn excerpts.
 * @param {Record<string, any>} campaign
 * @param {Array<Record<string, any>>} turnsToSummarize
 * @returns {string}
 */
export function buildDeterministicChronicleEntry(campaign, turnsToSummarize = []) {
    const deltas = Array.isArray(campaign?.memory?.volatileDeltas) ? campaign.memory.volatileDeltas : [];
    const highlights = deltas
        .map((d) => (typeof d === 'string' ? d : d?.summary))
        .filter((s) => typeof s === 'string' && s.trim())
        .slice(-5);
    if (highlights.length > 0) {
        return `Epoch ${campaign.memory.epochCounter} (Day ${campaign.calendar.day}): ${highlights.join('; ')}.`.slice(
            0,
            480,
        );
    }
    if (turnsToSummarize.length > 0) {
        return `Epoch ${campaign.memory.epochCounter} (Day ${campaign.calendar.day}): Consolidated ${turnsToSummarize.length} narrative turns.`.slice(
            0,
            480,
        );
    }
    return `Epoch ${campaign.memory.epochCounter} (Day ${campaign.calendar.day}): World state checkpointed.`;
}

/**
 * Summarizes older Tier 2 turns via Compactor LLM under strict timeout & JSON validation.
 * @param {Object} params
 * @param {Record<string, any>} params.campaign
 * @param {Array<Record<string, any>>} params.turnsToSummarize
 * @param {(req: Record<string, any>) => Promise<string>} params.generateRaw
 * @param {number} [params.timeoutMs]
 * @param {string} [params.connectionProfile]
 * @param {number} [params.maxTokens]
 */
async function summarizeViaSidecar({
    campaign,
    turnsToSummarize,
    generateRaw,
    timeoutMs = 25000,
    connectionProfile = '',
    maxTokens = 1536,
}) {
    const deltas = (campaign.memory?.volatileDeltas ?? [])
        .map((d) => (typeof d === 'string' ? d : d?.summary ?? ''))
        .filter(Boolean);
    const turnLines = turnsToSummarize.slice(-16).map((m) => {
        const role = m.is_user ? 'USER' : String(m.role ?? 'ASSISTANT').toUpperCase();
        const text = String(m.mes ?? m.content ?? '').slice(0, 600);
        return `[${role}]: ${text}`;
    });
    const prompt = [
        `Campaign: ${campaign.title} | Day ${campaign.calendar.day} | Epoch ${campaign.memory.epochCounter}`,
        deltas.length ? `Volatile Deltas:\n- ${deltas.join('\n- ')}` : '',
        turnLines.length ? `Turns To Fold:\n${turnLines.join('\n')}` : '',
        'Return ONLY { "chronicleSummary": "..." }.',
    ]
        .filter(Boolean)
        .join('\n\n');

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timerId = null;

    try {
        const timeoutPromise = new Promise((_, reject) => {
            timerId = setTimeout(() => {
                controller?.abort();
                reject(new Error(`Epoch compactor timed out after ${timeoutMs}ms.`));
            }, Math.max(50, timeoutMs));
        });

        const rawText = await Promise.race([
            generateRaw({
                prompt,
                systemPrompt: COMPACTOR_SYSTEM_PROMPT,
                connectionProfile: connectionProfile || undefined,
                maxTokens,
                signal: controller?.signal,
            }),
            timeoutPromise,
        ]);

        const extracted = extractJsonPayload(rawText);
        if (!extracted.ok) return { ok: false, error: extracted.error };
        if (
            !isPlainObject(extracted.data) ||
            typeof extracted.data.chronicleSummary !== 'string' ||
            !extracted.data.chronicleSummary.trim()
        ) {
            return { ok: false, error: 'Compactor JSON missing non-empty chronicleSummary string.' };
        }
        return { ok: true, summary: extracted.data.chronicleSummary.trim().slice(0, 480) };
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: `Epoch compaction failed: ${msg}` };
    } finally {
        if (timerId !== null) clearTimeout(timerId);
    }
}

/**
 * Executes the full SPEC §4.3 Epoch Flush sequence.
 * Re-reads the latest live campaign via `getLatestCampaign()` AFTER the async compactor call
 * so any HP/inventory/travel/clock mutations arriving mid-flight are preserved (B3).
 * @param {Object} params
 * @param {Record<string, any>} params.campaign
 * @param {() => Record<string, any> | null} [params.getLatestCampaign]
 * @param {Array<Record<string, any>>} [params.chatMessages]
 * @param {((req: Record<string, any>) => Promise<string>) | null} [params.generateRaw]
 * @param {Record<string, any>} [params.settings]
 * @param {string} [params.reason]
 * @param {number | null} [params.previousDay]
 * @param {boolean} [params.allowDeterministicFallback]
 * @param {((draft: Record<string, any>) => void) | null} [params.onBeforeFlushHook]
 */
export async function executeEpochFlush({
    campaign,
    getLatestCampaign = null,
    chatMessages = [],
    generateRaw = null,
    settings = {},
    reason = 'manual',
    previousDay = null,
    allowDeterministicFallback = false,
    onBeforeFlushHook = null,
}) {
    const retryPayload = { reason, chatMessages: structuredClone(chatMessages) };
    const keepWindow = Math.max(0, Math.floor(Number(settings.slidingWindowTurns ?? 6)));
    const lastFlushed = Number(campaign?.memory?.lastFlushedMessageIndex ?? -1);
    const eligible = chatMessages.slice(Math.max(0, lastFlushed + 1));
    const cutCount = Math.max(0, eligible.length - keepWindow);
    const turnsToSummarize = eligible.slice(0, cutCount);
    const nextLastFlushed = cutCount > 0 ? lastFlushed + cutCount : lastFlushed;
    const snapshotVolatileCount = Array.isArray(campaign?.memory?.volatileDeltas)
        ? campaign.memory.volatileDeltas.length
        : 0;
    const snapshotTurnsSinceFlush = Number(campaign?.memory?.turnsSinceFlush ?? 0);

    // Step 3a: Generate chronicle summary BEFORE mutating state so failures leave state untouched
    let summaryText = '';
    if (typeof generateRaw === 'function') {
        const llmRes = await summarizeViaSidecar({
            campaign,
            turnsToSummarize,
            generateRaw,
            timeoutMs: settings.compactorTimeoutMs ?? settings.sidecarTimeoutMs ?? 25000,
            connectionProfile:
                settings.compactorConnectionProfile || settings.sidecarConnectionProfile || '',
            maxTokens: settings.compactorMaxTokens ?? 1536,
        });
        if (llmRes.ok) {
            summaryText = llmRes.summary;
        } else if (allowDeterministicFallback) {
            summaryText = buildDeterministicChronicleEntry(campaign, turnsToSummarize);
        } else {
            return { ok: false, error: llmRes.error, retryPayload };
        }
    } else {
        summaryText = buildDeterministicChronicleEntry(campaign, turnsToSummarize);
    }

    // Re-read the latest live campaign state AFTER awaiting LLM so concurrent mutations are never lost (B3)
    const latestCampaign =
        typeof getLatestCampaign === 'function' ? (getLatestCampaign() ?? campaign) : campaign;
    let next = structuredClone(latestCampaign);
    /** @type {string[]} */
    let appliedConflictEffects = [];

    // Step 1: Run any due Conflict Clock ticks & apply world-altering onCompleteEffects (SPEC §4.3)
    if (typeof previousDay === 'number' && previousDay < (next.calendar?.day ?? 1)) {
        const conflictResult = processDueConflictTicks(next, previousDay, next.calendar.day);
        next = conflictResult.updatedCampaign;
        appliedConflictEffects = conflictResult.appliedEffects;
    }
    if (typeof onBeforeFlushHook === 'function') {
        onBeforeFlushHook(next);
    }

    // Step 2: Fold all volatileDeltas captured up to snapshot boundary; preserve any deltas added mid-flight (B3)
    const liveVolatiles = Array.isArray(next.memory.volatileDeltas) ? next.memory.volatileDeltas : [];
    const deltasToFold = liveVolatiles.slice(0, Math.min(snapshotVolatileCount, liveVolatiles.length));
    const arrivedMidFlight = liveVolatiles.slice(Math.min(snapshotVolatileCount, liveVolatiles.length));
    const folded = foldVolatileDeltasIntoBooks(next.npcs, deltasToFold, {
        day: next.calendar.day,
        currentNodeId: next.world?.map?.currentNodeId ?? null,
    });
    next.npcs = folded.updatedNpcs;

    // Step 3b: Append Chronicle entry & advance sliding window marker monotonically
    const completedEpoch = Number(next.memory.epochCounter ?? 1);
    const chronicleEntry = {
        epoch: completedEpoch,
        day: next.calendar.day,
        reason,
        summary: summaryText,
    };
    if (!Array.isArray(next.memory.globalChronicle)) next.memory.globalChronicle = [];
    next.memory.globalChronicle.push(chronicleEntry);
    next.memory.lastFlushedMessageIndex = Math.max(
        Number(next.memory.lastFlushedMessageIndex ?? -1),
        nextLastFlushed,
    );

    // Step 5a: Increment epoch & subtract only flushed turns (preserve turns arriving mid-flight)
    next.memory.epochCounter = completedEpoch + 1;
    next.memory.volatileDeltas = arrivedMidFlight;
    const liveTurns = Number(next.memory.turnsSinceFlush ?? 0);
    next.memory.turnsSinceFlush = Math.max(0, liveTurns - snapshotTurnsSinceFlush);

    // Step 4: Rebuild and cache-serialize Tier 1 deterministically (Tier 0 stays frozen!)
    next.memory.cachedTier0 = latestCampaign.memory.cachedTier0;
    next.memory.cachedTier1 = buildTier1Prompt(next);

    // Step 5b: Save automatic Checkpoint snapshot linked into the branching checkpoint tree
    const chkResult = createCheckpoint(next, {
        epoch: completedEpoch,
        label: `Epoch ${completedEpoch} Flush (${reason})`,
        messageIndex: next.memory.lastFlushedMessageIndex,
        maxCheckpoints: settings.maxCheckpoints,
    });
    next = chkResult.updatedCampaign;

    return {
        ok: true,
        updatedCampaign: next,
        checkpoint: chkResult.checkpoint,
        chronicleEntry,
        promotedNpcIds: folded.promotedNpcIds,
        appliedConflictEffects,
    };
}
