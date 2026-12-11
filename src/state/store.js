/**
 * @fileoverview Multi-campaign state store, chat-binding isolation, JSON import/export,
 * per-message Undo stack, and reactive subscription bus (SPEC §2.2, §3.1, AGENTS.md #5).
 */

import { buildTier0Prompt, buildTier1Prompt } from '../prompt/assembler.js';
import { EXTENSION_KEY } from '../st-bridge.js';
import { createDefaultCampaign } from './defaults.js';
import {
    CURRENT_SCHEMA_VERSION,
    exportCampaignToJson,
    importCampaignFromJson,
} from './migrations.js';

export { createDefaultCampaign };

export const DEFAULT_EXTENSION_SETTINGS = Object.freeze({
    cacheControlMode: 'auto', // 'auto' | 'anthropic' | 'none'
    sidecarEnabled: true,
    sidecarTimeoutMs: 15000,
    stripChoicesFromDisplay: false,
    autoSendChoiceChips: false,
    epochTurnLimit: 12,
    slidingWindowTurns: 6,
    sidecarConnectionProfile: '',
    compactorConnectionProfile: '',
    generatorConnectionProfile: '',
});

const MAX_UNDO_ENTRIES = 30;

/**
 * Creates a Campaign Store bound to an injected STBridge adapter.
 * @param {import('../st-bridge.js').STBridge} bridge
 */
export function createCampaignStore(bridge) {
    /** @type {Set<(event: { type: string, campaignId: string | null }) => void>} */
    const listeners = new Set();

    /** @type {Map<string, Map<number, { snapshot: Record<string, any>, chipSummary: Record<string, any> }>>} */
    const undoRegistry = new Map();

    /** @type {Record<string, any> | null} */
    let pendingRoll = null;
    /** @type {string[]} */
    let latestChoices = [];

    /**
     * Ensures the extension_settings.st_adventure_mode root exists cleanly.
     * @returns {{ schemaVersion: number, settings: Record<string, any>, campaigns: Record<string, Record<string, any>> }}
     */
    function ensureRoot() {
        const rootSettings = bridge.getExtensionSettings();
        if (!rootSettings[EXTENSION_KEY] || typeof rootSettings[EXTENSION_KEY] !== 'object') {
            rootSettings[EXTENSION_KEY] = {
                schemaVersion: CURRENT_SCHEMA_VERSION,
                settings: { ...DEFAULT_EXTENSION_SETTINGS },
                campaigns: {},
            };
        }
        const bucket = rootSettings[EXTENSION_KEY];
        if (!bucket.settings || typeof bucket.settings !== 'object') {
            bucket.settings = { ...DEFAULT_EXTENSION_SETTINGS };
        } else {
            bucket.settings = { ...DEFAULT_EXTENSION_SETTINGS, ...bucket.settings };
        }
        if (!bucket.campaigns || typeof bucket.campaigns !== 'object') {
            bucket.campaigns = {};
        }
        return bucket;
    }

    function notify(type, campaignId = null) {
        for (const fn of [...listeners]) {
            fn({ type, campaignId });
        }
    }

    function getUndoMap(campaignId) {
        if (!undoRegistry.has(campaignId)) {
            undoRegistry.set(campaignId, new Map());
        }
        return /** @type {Map<number, { snapshot: Record<string, any>, chipSummary: Record<string, any> }>} */ (
            undoRegistry.get(campaignId)
        );
    }

    return {
        /** @param {(event: { type: string, campaignId: string | null }) => void} listener */
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },

        getSettings() {
            return { ...ensureRoot().settings };
        },

        updateSettings(partial) {
            const root = ensureRoot();
            root.settings = { ...root.settings, ...partial };
            bridge.saveSettingsDebounced();
            notify('settings_updated', this.getBoundCampaignId());
            return { ...root.settings };
        },

        listCampaigns() {
            const { campaigns } = ensureRoot();
            return Object.values(campaigns)
                .map((c) => ({
                    campaignId: c.campaignId,
                    title: c.title,
                    playMode: c.playMode,
                    progressionMode: c.progressionMode,
                    playerName: c.player?.name ?? 'Wanderer',
                    level: c.player?.progression?.level ?? 1,
                    day: c.calendar?.day ?? 1,
                }))
                .sort((a, b) => a.title.localeCompare(b.title));
        },

        getCampaign(campaignId) {
            if (!campaignId) return null;
            return ensureRoot().campaigns[campaignId] ?? null;
        },

        getBoundCampaignId() {
            const meta = bridge.getChatMetadata();
            const binding = meta?.[EXTENSION_KEY];
            if (!binding || typeof binding.campaignId !== 'string' || !binding.campaignId) {
                return null;
            }
            return binding.campaignId;
        },

        /**
         * Returns the active campaign bound to the current chat, or null if unbound (dormant).
         * @returns {Record<string, any> | null}
         */
        getBoundCampaign() {
            const id = this.getBoundCampaignId();
            if (!id) return null;
            return this.getCampaign(id);
        },

        async createCampaign(config = {}, options = {}) {
            const root = ensureRoot();
            const campaign = createDefaultCampaign(config);
            root.campaigns[campaign.campaignId] = campaign;
            bridge.saveSettingsDebounced();
            if (options.bindToCurrentChat) {
                await this.bindCampaignToCurrentChat(campaign.campaignId);
            } else {
                notify('campaign_created', campaign.campaignId);
            }
            return campaign;
        },

        async registerCampaignObject(campaign, options = {}) {
            const root = ensureRoot();
            const clone = structuredClone(campaign);
            root.campaigns[clone.campaignId] = clone;
            bridge.saveSettingsDebounced();
            if (options.bindToCurrentChat) {
                await this.bindCampaignToCurrentChat(clone.campaignId);
            } else {
                notify('campaign_created', clone.campaignId);
            }
            return clone;
        },

        /**
         * Replaces or mutates a campaign safely and saves via saveSettingsDebounced.
         * @param {string} campaignId
         * @param {(draft: Record<string, any>) => Record<string, any> | void} updater
         * @param {{ rebuildTier0?: boolean, rebuildTier1?: boolean }} [options]
         */
        updateCampaign(campaignId, updater, options = {}) {
            const root = ensureRoot();
            const existing = root.campaigns[campaignId];
            if (!existing) return null;
            const draft = structuredClone(existing);
            const result = updater(draft);
            const next = result && typeof result === 'object' ? result : draft;

            if (options.rebuildTier0) {
                next.memory.cachedTier0 = buildTier0Prompt(next);
            }
            if (options.rebuildTier1) {
                next.memory.cachedTier1 = buildTier1Prompt(next);
            }

            root.campaigns[campaignId] = next;
            bridge.saveSettingsDebounced();
            notify('campaign_updated', campaignId);
            return next;
        },

        async deleteCampaign(campaignId) {
            const root = ensureRoot();
            if (!root.campaigns[campaignId]) return false;
            delete root.campaigns[campaignId];
            undoRegistry.delete(campaignId);
            bridge.saveSettingsDebounced();
            if (this.getBoundCampaignId() === campaignId) {
                await this.unbindCurrentChat();
            } else {
                notify('campaign_deleted', campaignId);
            }
            return true;
        },

        async bindCampaignToCurrentChat(campaignId) {
            const root = ensureRoot();
            if (!root.campaigns[campaignId]) {
                throw new Error(`Campaign "${campaignId}" does not exist.`);
            }
            const meta = bridge.getChatMetadata();
            meta[EXTENSION_KEY] = { campaignId, activeSnapshotId: null };
            pendingRoll = null;
            latestChoices = [];
            await bridge.saveMetadata();
            notify('chat_bound', campaignId);
            return root.campaigns[campaignId];
        },

        async unbindCurrentChat() {
            const meta = bridge.getChatMetadata();
            if (meta && EXTENSION_KEY in meta) {
                delete meta[EXTENSION_KEY];
            }
            pendingRoll = null;
            latestChoices = [];
            await bridge.saveMetadata();
            notify('chat_unbound', null);
        },

        handleChatChanged() {
            pendingRoll = null;
            latestChoices = [];
            notify('chat_changed', this.getBoundCampaignId());
        },

        exportCampaign(campaignId) {
            const campaign = this.getCampaign(campaignId);
            if (!campaign) {
                throw new Error(`Campaign "${campaignId}" not found.`);
            }
            return exportCampaignToJson(campaign);
        },

        async importCampaign(jsonText, options = {}) {
            const root = ensureRoot();
            const result = importCampaignFromJson(jsonText, {
                existingIds: Object.keys(root.campaigns),
                regenerateId: Boolean(options.regenerateId),
            });
            if (!result.ok) {
                return result;
            }
            const campaign = result.campaign;
            if (!campaign.memory.cachedTier0) {
                campaign.memory.cachedTier0 = buildTier0Prompt(campaign);
            }
            if (!campaign.memory.cachedTier1) {
                campaign.memory.cachedTier1 = buildTier1Prompt(campaign);
            }
            root.campaigns[campaign.campaignId] = campaign;
            bridge.saveSettingsDebounced();
            if (options.bindToCurrentChat) {
                await this.bindCampaignToCurrentChat(campaign.campaignId);
            } else {
                notify('campaign_imported', campaign.campaignId);
            }
            return { ok: true, campaign, renamedId: result.renamedId };
        },

        recordUndoEntry(campaignId, messageIndex, snapshot, chipSummary) {
            const map = getUndoMap(campaignId);
            map.set(messageIndex, {
                snapshot: structuredClone(snapshot),
                chipSummary: structuredClone(chipSummary),
            });
            if (map.size > MAX_UNDO_ENTRIES) {
                const oldestKey = map.keys().next().value;
                if (oldestKey !== undefined) map.delete(oldestKey);
            }
            notify('undo_recorded', campaignId);
        },

        getUndoEntry(campaignId, messageIndex) {
            return undoRegistry.get(campaignId)?.get(messageIndex) ?? null;
        },

        listChipSummaries(campaignId) {
            const map = undoRegistry.get(campaignId);
            if (!map) return [];
            return [...map.values()].map((entry) => entry.chipSummary);
        },

        undoMessageDelta(campaignId, messageIndex) {
            const entry = this.getUndoEntry(campaignId, messageIndex);
            if (!entry || entry.chipSummary.reverted) return false;
            const snap = entry.snapshot;
            const updated = this.updateCampaign(campaignId, (draft) => {
                draft.player = structuredClone(snap.player);
                draft.calendar = structuredClone(snap.calendar);
                draft.npcs = structuredClone(snap.npcs);
                draft.world.conflicts = structuredClone(snap.conflicts);
                draft.memory.volatileDeltas = structuredClone(snap.volatileDeltas);
                draft.memory.turnsSinceFlush = snap.turnsSinceFlush;
            });
            if (!updated) return false;
            entry.chipSummary.reverted = true;
            notify('delta_reverted', campaignId);
            return true;
        },

        handleMessageDeletedOrSwiped(messageIndex) {
            const campaignId = this.getBoundCampaignId();
            if (!campaignId) return false;
            const entry = this.getUndoEntry(campaignId, messageIndex);
            if (!entry) return false;
            const reverted = !entry.chipSummary.reverted
                ? this.undoMessageDelta(campaignId, messageIndex)
                : false;
            undoRegistry.get(campaignId)?.delete(messageIndex);
            return reverted;
        },

        getPendingRoll() {
            return pendingRoll ? structuredClone(pendingRoll) : null;
        },

        setPendingRoll(rollResult) {
            pendingRoll = rollResult ? structuredClone(rollResult) : null;
            notify('pending_roll_changed', this.getBoundCampaignId());
        },

        consumePendingRoll() {
            const current = pendingRoll;
            pendingRoll = null;
            if (current) notify('pending_roll_changed', this.getBoundCampaignId());
            return current;
        },

        getLatestChoices() {
            return [...latestChoices];
        },

        setLatestChoices(choices) {
            latestChoices = Array.isArray(choices) ? [...choices] : [];
            notify('choices_changed', this.getBoundCampaignId());
        },
    };
}
