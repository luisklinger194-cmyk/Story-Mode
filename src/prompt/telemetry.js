/**
 * @fileoverview Live Prompt-Cache Telemetry & Prefix-Mutation Drift Monitor (SPEC §6 Phase 4).
 * Estimates tokens per tier (Tier 0 / Tier 1 / Tier 2 / Tier 3), calculates estimated KV/prefix
 * cache hit ratio, counts turns until next Epoch Flush, and flags unexpected Tier 0/1 mutations.
 */

import { assemblePromptStack, fingerprintText } from './assembler.js';

const CHARS_PER_TOKEN = 3.6;

/**
 * Estimates token count deterministically using SillyTavern's ~3.6 chars/token baseline.
 * @param {string} text
 * @returns {number}
 */
export function estimateTokens(text) {
    if (typeof text !== 'string' || !text.length) return 0;
    return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/**
 * Measures raw character length of a prompt message's string or content-block array.
 * @param {string | Array<Record<string, any>>} content
 * @returns {number}
 */
function contentCharLength(content) {
    if (typeof content === 'string') return content.length;
    if (Array.isArray(content)) {
        return content.reduce((sum, block) => sum + (typeof block?.text === 'string' ? block.text.length : 0), 0);
    }
    return 0;
}

/**
 * Computes full live prompt-cache telemetry and detects any unexpected mid-epoch Tier 0/1 drift.
 * @param {Object} params
 * @param {Record<string, any>} params.campaign
 * @param {Array<{ role: string, content: any }>} [params.chatMessages]
 * @param {{ epochTurnLimit?: number }} [params.settings]
 * @param {{ tier0Hash?: string, tier1Hash?: string, epochCounter?: number } | null} [params.baseline]
 * @param {Record<string, any> | null} [params.assembledStack]
 */
export function computeCacheTelemetry({
    campaign,
    chatMessages = [],
    settings = {},
    baseline = null,
    assembledStack = null,
}) {
    const stack =
        assembledStack ??
        assemblePromptStack(campaign, chatMessages, {}, { cacheControlMode: 'none' });

    const tier0Tokens = estimateTokens(stack.tier0Text);
    const tier1Tokens = estimateTokens(stack.tier1Text);
    const tier3Tokens = estimateTokens(stack.tier3Text);

    // Tier 2 spans messages from index 2 up to (excluding) Tier 3 and trailing user turn
    const tier2Count = stack.stats.tier2Count ?? 0;
    const tier2Msgs = stack.messages.slice(2, 2 + tier2Count);
    const tier2Tokens = tier2Msgs.reduce(
        (sum, m) => sum + Math.ceil(contentCharLength(m.content) / CHARS_PER_TOKEN),
        0,
    );

    const trailingUser =
        stack.messages.length > 2 + tier2Count + 1
            ? stack.messages[stack.messages.length - 1]
            : null;
    const latestTurnTokens = trailingUser
        ? Math.ceil(contentCharLength(trailingUser.content) / CHARS_PER_TOKEN)
        : 0;

    const cachedPrefixTokens = tier0Tokens + tier1Tokens + tier2Tokens;
    const uncachedTailTokens = tier3Tokens + latestTurnTokens;
    const totalTokens = Math.max(1, cachedPrefixTokens + uncachedTailTokens);
    const estimatedCacheHitRatio = Math.round((cachedPrefixTokens / totalTokens) * 1000) / 1000;
    const estimatedCacheHitPercent = Math.round(estimatedCacheHitRatio * 100);

    const epochCounter = Number(campaign?.memory?.epochCounter ?? 1);
    const turnsSinceFlush = Number(campaign?.memory?.turnsSinceFlush ?? 0);
    const epochTurnLimit = Math.max(1, Math.floor(Number(settings.epochTurnLimit ?? 12)));
    const turnsUntilFlush = Math.max(0, epochTurnLimit - turnsSinceFlush);

    const tier0Hash = stack.tier0Hash ?? fingerprintText(stack.tier0Text);
    const tier1Hash = stack.tier1Hash ?? fingerprintText(stack.tier1Text);

    /** @type {Array<{ tier: 'tier0' | 'tier1', expectedHash: string, actualHash: string, message: string }>} */
    const mutationAlerts = [];
    if (baseline) {
        if (baseline.tier0Hash && baseline.tier0Hash !== tier0Hash) {
            mutationAlerts.push({
                tier: 'tier0',
                expectedHash: baseline.tier0Hash,
                actualHash: tier0Hash,
                message: `Unexpected Tier 0 prefix mutation (#${baseline.tier0Hash} → #${tier0Hash}).`,
            });
        }
        if (
            baseline.tier1Hash &&
            baseline.epochCounter === epochCounter &&
            baseline.tier1Hash !== tier1Hash
        ) {
            mutationAlerts.push({
                tier: 'tier1',
                expectedHash: baseline.tier1Hash,
                actualHash: tier1Hash,
                message: `Unexpected mid-epoch Tier 1 mutation in Epoch ${epochCounter} (#${baseline.tier1Hash} → #${tier1Hash}).`,
            });
        }
    }

    return {
        epochCounter,
        turnsSinceFlush,
        epochTurnLimit,
        turnsUntilFlush,
        tier0Hash,
        tier1Hash,
        tokens: {
            tier0: tier0Tokens,
            tier1: tier1Tokens,
            tier2: tier2Tokens,
            tier3: tier3Tokens,
            latestTurn: latestTurnTokens,
            cachedPrefix: cachedPrefixTokens,
            total: cachedPrefixTokens + uncachedTailTokens,
        },
        estimatedCacheHitRatio,
        estimatedCacheHitPercent,
        mutationAlerts,
        driftDetected: mutationAlerts.length > 0,
    };
}

/**
 * Stateful tracker observing consecutive prompt assemblies per campaign to detect mid-epoch drift.
 */
export function createTelemetryMonitor() {
    /** @type {Map<string, { tier0Hash: string, tier1Hash: string, epochCounter: number, lastReport: Record<string, any> }>} */
    const baselines = new Map();

    return {
        /**
         * Records an assembly snapshot, compares against prior baseline, and returns telemetry report.
         * @param {Record<string, any>} campaign
         * @param {Array<Record<string, any>>} chatMessages
         * @param {Record<string, any>} settings
         * @param {Record<string, any> | null} [assembledStack]
         */
        record(campaign, chatMessages = [], settings = {}, assembledStack = null) {
            const id = campaign?.campaignId ?? 'unknown';
            const prev = baselines.get(id) ?? null;
            const report = computeCacheTelemetry({
                campaign,
                chatMessages,
                settings,
                baseline: prev,
                assembledStack,
            });
            baselines.set(id, {
                tier0Hash: prev?.tier0Hash ?? report.tier0Hash,
                tier1Hash:
                    prev && prev.epochCounter === report.epochCounter
                        ? prev.tier1Hash
                        : report.tier1Hash,
                epochCounter: report.epochCounter,
                lastReport: report,
            });
            return report;
        },

        /**
         * Explicitly resets baseline after an intentional Tier 0 edit or Epoch Flush.
         * @param {Record<string, any>} campaign
         */
        acceptCurrentPrefix(campaign) {
            if (!campaign?.campaignId) return;
            baselines.set(campaign.campaignId, {
                tier0Hash: fingerprintText(campaign.memory?.cachedTier0 ?? ''),
                tier1Hash: fingerprintText(campaign.memory?.cachedTier1 ?? ''),
                epochCounter: Number(campaign.memory?.epochCounter ?? 1),
                lastReport: null,
            });
        },

        getLatest(campaignId) {
            return baselines.get(campaignId)?.lastReport ?? null;
        },
    };
}
