/**
 * @fileoverview User-triggered campaign actions (travel, conflict ticks, time advance,
 * checkpoints with undo-registry clearing, and optional media generation hooks).
 */

import { applyRest } from '../engine/conditions.js';
import { processDueConflictTicks, tickConflictClock } from '../engine/conflicts.js';
import { getNode, resolveTravel } from '../engine/map-graph.js';
import { requestMapBackdrop, requestNpcPortrait } from '../prompt/media.js';
import { advanceCalendar } from '../prompt/sidecar.js';
import {
    createCheckpoint,
    forkCampaignFromCheckpoint,
    rewindToCheckpoint,
} from '../state/checkpoints.js';
import { isSafeIdentifier } from '../state/constants.js';

/**
 * Creates campaign action handlers bound to store, bridge, telemetryMonitor, and turnController.
 * @param {Object} deps
 * @param {Record<string, any>} deps.bridge
 * @param {Record<string, any>} deps.store
 * @param {Record<string, any>} deps.telemetryMonitor
 * @param {Record<string, any>} deps.turnController
 * @param {(toast: Record<string, any>) => void} deps.showToast
 */
export function createCampaignActions({
    bridge,
    store,
    telemetryMonitor,
    turnController,
    showToast,
}) {
    return {
        async handleTravelToNode(campaignId, targetNodeId) {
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
            await turnController.runEpochFlush(campaignId, 'travel', { previousDay: res.previousDay });
        },

        async handleTickConflict(campaignId, conflictId) {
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
                await turnController.runEpochFlush(campaignId, 'conflict_completed');
            }
        },

        async handleAdvanceDays(campaignId, days) {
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
                await turnController.runEpochFlush(campaignId, 'faction_turn');
            } else if (tickResult.tickedConflicts.length > 0) {
                showToast({ message: `Day ${nextDay}: ${tickResult.tickedConflicts.length} clock(s) ticked.`, tone: 'info' });
                await turnController.runEpochFlush(campaignId, 'faction_turn');
            } else {
                showToast({ message: `Advanced to Day ${nextDay}.`, tone: 'info' });
            }
        },

        /**
         * Rests, advances the clock and lets faction clocks tick for any day that passed.
         * Returns the summary so the caller can queue it for the narrator.
         * @param {string} campaignId
         * @param {'short' | 'long'} kind
         * @returns {Promise<string | null>}
         */
        async handleRest(campaignId, kind) {
            const campaign = store.getCampaign(campaignId);
            if (!campaign) return null;
            if (campaign.world?.encounter) {
                showToast({ message: 'You cannot rest during a fight.', tone: 'warn' });
                return null;
            }
            const rest = applyRest(campaign.player, kind);
            const next = structuredClone(campaign);
            next.player = rest.player;
            const prevDay = next.calendar.day;
            next.calendar = advanceCalendar(next.calendar, rest.hours);
            const ticks = processDueConflictTicks(next, prevDay, next.calendar.day);
            store.updateCampaign(campaignId, () => ticks.updatedCampaign);
            showToast({ message: rest.summary, tone: 'ok' });
            if (ticks.tickedConflicts.length > 0) await turnController.runEpochFlush(campaignId, 'faction_turn');
            return rest.summary;
        },

        handleSaveCheckpoint(campaignId) {
            const campaign = store.getCampaign(campaignId);
            if (!campaign) return;
            const msgIdx = Math.max(-1, bridge.getChatMessages().length - 1);
            const { updatedCampaign, checkpoint } = createCheckpoint(campaign, {
                messageIndex: msgIdx,
                label: `Day ${campaign.calendar.day} · Manual Checkpoint`,
                maxCheckpoints: store.getSettings().maxCheckpoints,
            });
            store.updateCampaign(campaignId, () => updatedCampaign, { touchCheckpoints: true });
            showToast({ message: `Saved checkpoint: ${checkpoint.label}`, tone: 'ok' });
        },

        handleRewindCheckpoint(campaignId, checkpointId) {
            const campaign = store.getCampaign(campaignId);
            if (!campaign) return;
            const res = rewindToCheckpoint(campaign, checkpointId);
            if (!res.ok) {
                showToast({ message: res.error, tone: 'error' });
                return;
            }
            // B7: Clear stale undo entries on rewind so old chips cannot partially undo the rewind
            store.updateCampaign(campaignId, () => res.updatedCampaign, {
                touchCheckpoints: true,
                clearUndo: true,
            });
            telemetryMonitor.acceptCurrentPrefix(res.updatedCampaign);
            showToast({ message: `Rewound to "${res.checkpoint.label}"`, tone: 'warn' });
        },

        async handleForkCheckpoint(campaignId, checkpointId) {
            const campaign = store.getCampaign(campaignId);
            if (!campaign) return;
            const res = forkCampaignFromCheckpoint(campaign, checkpointId);
            if (!res.ok) {
                showToast({ message: res.error, tone: 'error' });
                return;
            }
            store.clearUndoHistory(campaignId);
            await store.registerCampaignObject(res.forkedCampaign, { bindToCurrentChat: true });
            telemetryMonitor.acceptCurrentPrefix(res.forkedCampaign);
            showToast({ message: `Forked & bound "${res.forkedCampaign.title}"`, tone: 'ok' });
        },

        async handleGeneratePortrait(campaignId, npcId) {
            const campaign = store.getCampaign(campaignId);
            if (!campaign || !isSafeIdentifier(npcId) || !Object.hasOwn(campaign.npcs ?? {}, npcId)) return;
            const npcBook = campaign.npcs[npcId];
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
                if (d.npcs && Object.hasOwn(d.npcs, npcId)) d.npcs[npcId].portraitUrl = res.imageUrl;
            });
            showToast({ message: `Updated portrait for ${npcBook.name}`, tone: 'ok' });
        },

        async handleGenerateBackdrop(campaignId) {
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
        },
    };
}
