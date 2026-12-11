/**
 * @fileoverview Multi-campaign state store, chat-binding isolation, JSON import/export,
 * per-message/swipe Undo registry, and reactive subscription bus (SPEC §2.2, §3.1, AGENTS.md #5).
 */

import { buildTier0Prompt, buildTier1Prompt } from '../prompt/assembler.js';
import { compactCheckpoints } from './checkpoint-pool.js';
import { compareCodePoint, EXTENSION_KEY } from './constants.js';
import { createDefaultCampaign } from './defaults.js';
import { DEFAULT_EXTENSION_SETTINGS, normalizeSettings } from './settings.js';
import {
    CURRENT_SCHEMA_VERSION,
    exportCampaignToJson,
    generateCampaignId,
    importCampaignFromJson,
} from './migrations.js';
import {
    applyScopedInverseDelta,
    createUndoRegistry,
    restoreFullUndoSnapshot,
} from './undo-registry.js';

export { createDefaultCampaign };

export { DEFAULT_EXTENSION_SETTINGS };

/**
 * Shallow-clones campaign top-level and deep-clones active mutable slices without
 * redundantly cloning up to 50 checkpoint snapshots on every turn (P1).
 * @param {Record<string, any>} existing
 * @param {boolean} cloneCheckpoints
 */
function cloneCampaignForUpdate(existing, cloneCheckpoints) {
    return {
        ...existing,
        meta: structuredClone(existing.meta ?? { boundChatId: null }),
        calendar: structuredClone(existing.calendar),
        world: structuredClone(existing.world),
        player: structuredClone(existing.player),
        npcs: structuredClone(existing.npcs),
        memory: structuredClone(existing.memory),
        checkpoints: cloneCheckpoints
            ? structuredClone(existing.checkpoints ?? [])
            : (existing.checkpoints ?? []),
        checkpointPool: cloneCheckpoints
            ? structuredClone(existing.checkpointPool ?? {})
            : (existing.checkpointPool ?? {}),
    };
}

/**
 * Creates a Campaign Store bound to an injected STBridge adapter.
 * @param {Record<string, any>} bridge
 */
export function createCampaignStore(bridge) {
    /** @type {Set<(event: { type: string, campaignId: string | null }) => void>} */
    const listeners = new Set();
    const undoReg = createUndoRegistry();

    /** @type {Record<string, any> | null} */
    let pendingRoll = null;
    /** @type {string[]} */
    let latestChoices = [];

    function ensureRoot() {
        const rootSettings = bridge.getExtensionSettings();
        if (!rootSettings[EXTENSION_KEY] || typeof rootSettings[EXTENSION_KEY] !== 'object') {
            rootSettings[EXTENSION_KEY] = {
                schemaVersion: CURRENT_SCHEMA_VERSION,
                settings: normalizeSettings({}),
                campaigns: {},
            };
        }
        const bucket = rootSettings[EXTENSION_KEY];
        bucket.settings = normalizeSettings(bucket.settings);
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

    /** Writes the undo entries of the bound campaign into chat metadata so chips survive a reload. */
    function persistUndo(campaignId) {
        const meta = bridge.getChatMetadata();
        const binding = meta?.[EXTENSION_KEY];
        if (!binding || binding.campaignId !== campaignId) return;
        binding.undo = { campaignId, entries: undoReg.exportEntries(campaignId) };
        if (typeof bridge.saveMetadataDebounced === 'function') bridge.saveMetadataDebounced();
        else void bridge.saveMetadata();
    }

    /**
     * Reverts one message's applied delta. A full snapshot is only used for the latest turn and only
     * while it is still in memory; otherwise the stored delta is inverted (B7).
     * @returns {'full' | 'inverse' | null}
     */
    function revertUndoEntry(store, campaignId, messageIndex) {
        const entry = undoReg.get(campaignId, messageIndex);
        if (!entry || entry.chipSummary.reverted) return null;
        const useSnapshot = Boolean(entry.snapshot) && (entry.isLatest || !entry.delta);
        if (!useSnapshot && !entry.delta) return null;
        const updated = store.updateCampaign(campaignId, (draft) => {
            if (useSnapshot) restoreFullUndoSnapshot(draft, entry.snapshot);
            else applyScopedInverseDelta(draft, entry.delta);
        });
        if (!updated) return null;
        const rec = undoReg.getRecord(campaignId, messageIndex);
        const activeSwipe = rec?.swipes.get(rec.activeSwipeId);
        if (activeSwipe) {
            activeSwipe.applied = false;
            activeSwipe.chipSummary.reverted = true;
        }
        persistUndo(campaignId);
        return useSnapshot ? 'full' : 'inverse';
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
            root.settings = normalizeSettings({ ...root.settings, ...partial });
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
                    level: c.player?.progression?.level ?? c.player?.progression?.mainLevel ?? 1,
                    day: c.calendar?.day ?? 1,
                    boundChatId: c.meta?.boundChatId ?? null,
                }))
                .sort((a, b) => compareCodePoint(a.title, b.title));
        },

        getCampaign(campaignId) {
            if (!campaignId) return null;
            const map = ensureRoot().campaigns;
            return Object.hasOwn(map, campaignId) ? map[campaignId] : null;
        },

        getBoundCampaignId() {
            const meta = bridge.getChatMetadata();
            const binding = meta?.[EXTENSION_KEY];
            if (!binding || typeof binding.campaignId !== 'string' || !binding.campaignId) return null;
            return binding.campaignId;
        },

        getBoundCampaign() {
            const id = this.getBoundCampaignId();
            return id ? this.getCampaign(id) : null;
        },

        /**
         * Returns the other chatId if this campaign is already bound to a different chat (I2).
         * @param {string} campaignId
         * @returns {string | null}
         */
        getConflictingChatId(campaignId) {
            const camp = this.getCampaign(campaignId);
            const curChat = bridge.getCurrentChatId();
            const owner = camp?.meta?.boundChatId ?? null;
            if (owner && curChat && owner !== curChat) return owner;
            return null;
        },

        async createCampaign(config = {}, options = {}) {
            const root = ensureRoot();
            const campaign = createDefaultCampaign(config);
            root.campaigns[campaign.campaignId] = campaign;
            bridge.saveSettingsDebounced();
            if (options.bindToCurrentChat) {
                await this.bindCampaignToCurrentChat(campaign.campaignId, { force: true });
            } else {
                notify('campaign_created', campaign.campaignId);
            }
            return campaign;
        },

        async registerCampaignObject(campaign, options = {}) {
            const root = ensureRoot();
            const clone = structuredClone(campaign);
            if (!clone.meta || typeof clone.meta !== 'object') clone.meta = { boundChatId: null };
            root.campaigns[clone.campaignId] = clone;
            bridge.saveSettingsDebounced();
            if (options.bindToCurrentChat) {
                await this.bindCampaignToCurrentChat(clone.campaignId, { force: true });
            } else {
                notify('campaign_created', clone.campaignId);
            }
            return clone;
        },

        /**
         * Clones a campaign into a brand-new isolated campaignId and binds it to the current chat (I2).
         * @param {string} sourceCampaignId
         * @param {{ titleSuffix?: string }} [options]
         */
        async forkCampaignForCurrentChat(sourceCampaignId, options = {}) {
            const source = this.getCampaign(sourceCampaignId);
            if (!source) throw new Error(`Campaign "${sourceCampaignId}" does not exist.`);
            const copy = structuredClone(source);
            copy.campaignId = generateCampaignId('camp');
            copy.title = `${source.title}${options.titleSuffix ?? ' (Branch)'}`.slice(0, 120);
            copy.meta = { boundChatId: null };
            copy.memory.branchName = `chat_${String(bridge.getCurrentChatId() ?? 'branch').slice(-12)}`;
            return this.registerCampaignObject(copy, { bindToCurrentChat: true });
        },

        /**
         * Replaces or mutates a campaign safely and saves via saveSettingsDebounced.
         * Skips deep-cloning checkpoints unless `options.touchCheckpoints` is set (P1).
         * @param {string} campaignId
         * @param {(draft: Record<string, any>) => Record<string, any> | void} updater
         * @param {{ rebuildTier0?: boolean, rebuildTier1?: boolean, touchCheckpoints?: boolean, clearUndo?: boolean }} [options]
         */
        updateCampaign(campaignId, updater, options = {}) {
            const root = ensureRoot();
            const existing = Object.hasOwn(root.campaigns, campaignId) ? root.campaigns[campaignId] : null;
            if (!existing) return null;
            const draft = cloneCampaignForUpdate(existing, Boolean(options.touchCheckpoints));
            const result = updater(draft);
            const next = result && typeof result === 'object' ? result : draft;

            if (options.rebuildTier0) next.memory.cachedTier0 = buildTier0Prompt(next);
            if (options.rebuildTier1) next.memory.cachedTier1 = buildTier1Prompt(next);
            root.campaigns[campaignId] = next;
            if (options.clearUndo) {
                undoReg.clear(campaignId);
                persistUndo(campaignId);
            }

            bridge.saveSettingsDebounced();
            notify('campaign_updated', campaignId);
            return next;
        },

        async deleteCampaign(campaignId) {
            const root = ensureRoot();
            if (!Object.hasOwn(root.campaigns, campaignId)) return false;
            delete root.campaigns[campaignId];
            undoReg.clear(campaignId);
            bridge.saveSettingsDebounced();
            if (this.getBoundCampaignId() === campaignId) {
                await this.unbindCurrentChat();
            } else {
                notify('campaign_deleted', campaignId);
            }
            return true;
        },

        /**
         * Binds a campaign to the active SillyTavern chat. Refuses silent multi-chat sharing
         * unless `options.force` is true (I2).
         * @param {string} campaignId
         * @param {{ force?: boolean }} [options]
         */
        async bindCampaignToCurrentChat(campaignId, options = {}) {
            const root = ensureRoot();
            if (!Object.hasOwn(root.campaigns, campaignId)) {
                throw new Error(`Campaign "${campaignId}" does not exist.`);
            }
            const curChatId = bridge.getCurrentChatId();
            const camp = root.campaigns[campaignId];
            const prevOwner = camp?.meta?.boundChatId ?? null;
            if (prevOwner && curChatId && prevOwner !== curChatId && !options.force) {
                const err = /** @type {any} */ (
                    new Error(`Campaign "${camp.title}" is already bound to chat "${prevOwner}". Fork it or confirm moving binding.`)
                );
                err.code = 'CAMPAIGN_ALREADY_BOUND';
                err.boundChatId = prevOwner;
                throw err;
            }
            if (!camp.meta || typeof camp.meta !== 'object') camp.meta = {};
            camp.meta.boundChatId = curChatId;
            const meta = bridge.getChatMetadata();
            meta[EXTENSION_KEY] = { campaignId, activeSnapshotId: null };
            pendingRoll = null;
            latestChoices = [];
            bridge.saveSettingsDebounced();
            await bridge.saveMetadata();
            notify('chat_bound', campaignId);
            return camp;
        },

        async unbindCurrentChat() {
            const boundId = this.getBoundCampaignId();
            const curChatId = bridge.getCurrentChatId();
            if (boundId) {
                const camp = this.getCampaign(boundId);
                if (camp?.meta && camp.meta.boundChatId === curChatId) {
                    camp.meta.boundChatId = null;
                    bridge.saveSettingsDebounced();
                }
            }
            const meta = bridge.getChatMetadata();
            if (meta && EXTENSION_KEY in meta) delete meta[EXTENSION_KEY];
            pendingRoll = null;
            latestChoices = [];
            await bridge.saveMetadata();
            notify('chat_unbound', null);
        },

        handleChatChanged() {
            pendingRoll = null;
            latestChoices = [];
            this.hydrateUndoFromChat();
            notify('chat_changed', this.getBoundCampaignId());
        },

        /** Loads persisted event chips for the bound campaign from chat metadata. */
        hydrateUndoFromChat() {
            const campaignId = this.getBoundCampaignId();
            if (!campaignId) return 0;
            const saved = bridge.getChatMetadata()?.[EXTENSION_KEY]?.undo;
            if (!saved || saved.campaignId !== campaignId) return 0;
            return undoReg.hydrate(campaignId, saved.entries, bridge.getChatMessages());
        },

        /** Saves the undo registry after code outside the store changed a record in place. */
        persistUndo(campaignId) {
            persistUndo(campaignId);
        },

        exportCampaign(campaignId) {
            const campaign = this.getCampaign(campaignId);
            if (!campaign) throw new Error(`Campaign "${campaignId}" not found.`);
            return exportCampaignToJson(campaign);
        },

        async importCampaign(jsonText, options = {}) {
            const root = ensureRoot();
            const result = importCampaignFromJson(jsonText, {
                existingIds: Object.keys(root.campaigns),
                regenerateId: Boolean(options.regenerateId),
            });
            if (!result.ok) return result;
            const campaign = result.campaign;
            // S3: Always rebuild cachedTier0 and cachedTier1 from validated state; never trust imported prompt text
            campaign.memory.cachedTier0 = buildTier0Prompt(campaign);
            campaign.memory.cachedTier1 = buildTier1Prompt(campaign);
            campaign.meta = { boundChatId: null };
            compactCheckpoints(campaign);
            root.campaigns[campaign.campaignId] = campaign;
            bridge.saveSettingsDebounced();
            if (options.bindToCurrentChat) {
                await this.bindCampaignToCurrentChat(campaign.campaignId, { force: true });
            } else {
                notify('campaign_imported', campaign.campaignId);
            }
            return { ok: true, campaign, renamedId: result.renamedId };
        },

        clearUndoHistory(campaignId) {
            undoReg.clear(campaignId);
            if (campaignId) persistUndo(campaignId);
            notify('undo_cleared', campaignId ?? null);
        },

        recordUndoEntry(campaignId, messageIndex, snapshot, chipSummary, meta = {}) {
            undoReg.record(campaignId, messageIndex, snapshot, chipSummary, meta);
            persistUndo(campaignId);
            notify('undo_recorded', campaignId);
        },

        getUndoEntry(campaignId, messageIndex) {
            return undoReg.get(campaignId, messageIndex);
        },

        getUndoRecord(campaignId, messageIndex) {
            return undoReg.getRecord(campaignId, messageIndex);
        },

        listChipSummaries(campaignId) {
            return undoReg.listChipSummaries(campaignId);
        },

        /**
         * Undoes a turn's mechanical changes safely (B7):
         * - Latest turn restores full snapshot (including world/map/polities/conflicts).
         * - Earlier turn applies a scoped inverse delta so later turns are NOT wiped!
         * @param {string} campaignId
         * @param {number} messageIndex
         */
        undoMessageDelta(campaignId, messageIndex) {
            const mode = revertUndoEntry(this, campaignId, messageIndex);
            if (!mode) return false;
            notify('delta_reverted', campaignId);
            return true;
        },

        /**
         * Same as `undoMessageDelta` but reports how the turn was reverted, which the edit
         * handler needs to decide whether the re-run counts as a new turn.
         * @returns {'full' | 'inverse' | null}
         */
        revertMessageDelta(campaignId, messageIndex) {
            return revertUndoEntry(this, campaignId, messageIndex);
        },

        /**
         * Handles MESSAGE_DELETED safely whether ST passes the deleted index or the new chat length (B7).
         * Also kept backward-compatible with direct index calls in tests.
         * @param {number} [eventArg]
         */
        handleMessageDeletedOrSwiped(eventArg) {
            const campaignId = this.getBoundCampaignId();
            if (!campaignId) return false;
            const deletedEntries = undoReg.findDeletedEntries(
                campaignId,
                bridge.getChatMessages(),
                eventArg,
            );
            let anyReverted = false;
            for (const item of deletedEntries) {
                const active = item.record?.swipes?.get(item.record.activeSwipeId);
                if (active && active.applied && !active.chipSummary?.reverted) {
                    const updated = this.updateCampaign(campaignId, (draft) => {
                        if (active.delta) applyScopedInverseDelta(draft, active.delta);
                        else if (active.snapshot) restoreFullUndoSnapshot(draft, active.snapshot);
                    });
                    if (updated) anyReverted = true;
                }
            }
            if (deletedEntries.length > 0) persistUndo(campaignId);
            if (anyReverted) notify('delta_reverted', campaignId);
            return anyReverted;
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
