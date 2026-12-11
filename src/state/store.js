/**
 * @fileoverview Standalone multi-campaign state store, schema v2 auto-migration,
 * per-campaign chat transcript & Undo persistence, JSON import/export, and reactive subscription bus.
 */

import { buildTier0Prompt, buildTier1Prompt } from '../prompt/assembler.js';
import { compactCheckpoints } from './checkpoint-pool.js';
import { createAdventureMessage, validateCampaignChat } from './chat-schema.js';
import { compareCodePoint, EXTENSION_KEY } from './constants.js';
import { createDefaultCampaign } from './defaults.js';
import { normalizeFeatures } from './features.js';
import {
    CURRENT_SCHEMA_VERSION,
    exportCampaignToJson,
    generateCampaignId,
    importCampaignFromJson,
    migrateCampaignState,
} from './migrations.js';
import { DEFAULT_EXTENSION_SETTINGS, normalizeSettings } from './settings.js';
import {
    applyScopedInverseDelta,
    createUndoRegistry,
    restoreFullUndoSnapshot,
} from './undo-registry.js';

export { createDefaultCampaign, DEFAULT_EXTENSION_SETTINGS };

/**
 * Shallow-clones campaign top-level and deep-clones active mutable slices without
 * redundantly cloning up to 50 checkpoint snapshots on every turn (P1).
 * @param {Record<string, any>} existing
 * @param {boolean} cloneCheckpoints
 */
function cloneCampaignForUpdate(existing, cloneCheckpoints) {
    return {
        ...existing,
        features: normalizeFeatures(existing.features),
        calendar: structuredClone(existing.calendar),
        world: structuredClone(existing.world),
        player: structuredClone(existing.player),
        npcs: structuredClone(existing.npcs),
        chat: existing.chat ? structuredClone(existing.chat) : { messages: [], undoEntries: [] },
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
 * Creates a standalone Campaign Store backed by `extensionSettings[EXTENSION_KEY]`.
 * Never reads or writes SillyTavern `chatMetadata` or intercepts regular ST chats.
 * @param {Record<string, any>} bridge
 */
export function createCampaignStore(bridge) {
    /** @type {Set<(event: { type: string, campaignId: string | null }) => void>} */
    const listeners = new Set();
    const undoReg = createUndoRegistry();
    /** @type {Set<string>} */
    const hydratedUndoCampaigns = new Set();

    /** @type {Record<string, any> | null} */
    let pendingRoll = null;
    /** @type {string[]} */
    let latestChoices = [];

    function ensureRoot() {
        const rootSettings = bridge.getExtensionSettings();
        let migratedAny = false;
        if (!rootSettings[EXTENSION_KEY] || typeof rootSettings[EXTENSION_KEY] !== 'object') {
            rootSettings[EXTENSION_KEY] = {
                schemaVersion: CURRENT_SCHEMA_VERSION,
                activeCampaignId: null,
                settings: normalizeSettings({}),
                campaigns: {},
            };
        }
        const bucket = rootSettings[EXTENSION_KEY];
        bucket.settings = normalizeSettings(bucket.settings);
        if (!bucket.campaigns || typeof bucket.campaigns !== 'object') {
            bucket.campaigns = {};
        }
        if (typeof bucket.activeCampaignId !== 'string' || !Object.hasOwn(bucket.campaigns, bucket.activeCampaignId)) {
            bucket.activeCampaignId = null;
        }
        // Seamlessly forward-migrate any stored schema v1 campaigns to schema v2
        for (const [id, rawCamp] of Object.entries(bucket.campaigns)) {
            if (!rawCamp || typeof rawCamp !== 'object') {
                delete bucket.campaigns[id];
                migratedAny = true;
                continue;
            }
            if ((rawCamp.schemaVersion ?? 1) < CURRENT_SCHEMA_VERSION || !rawCamp.chat || !rawCamp.features) {
                const res = migrateCampaignState(rawCamp);
                if (res.ok) {
                    const camp = res.value;
                    if (!camp.memory.cachedTier0) camp.memory.cachedTier0 = buildTier0Prompt(camp);
                    if (!camp.memory.cachedTier1) camp.memory.cachedTier1 = buildTier1Prompt(camp);
                    bucket.campaigns[id] = camp;
                    migratedAny = true;
                }
            }
        }
        if (bucket.schemaVersion !== CURRENT_SCHEMA_VERSION) {
            bucket.schemaVersion = CURRENT_SCHEMA_VERSION;
            migratedAny = true;
        }
        if (migratedAny) bridge.saveSettingsDebounced();
        return bucket;
    }

    function notify(type, campaignId = null) {
        for (const fn of [...listeners]) {
            fn({ type, campaignId });
        }
    }

    function ensureUndoHydrated(campaignId) {
        if (!campaignId || hydratedUndoCampaigns.has(campaignId)) return;
        const camp = ensureRoot().campaigns[campaignId];
        if (!camp) return;
        hydratedUndoCampaigns.add(campaignId);
        const entries = camp.chat?.undoEntries;
        if (Array.isArray(entries) && entries.length > 0) {
            undoReg.hydrate(campaignId, entries, camp.chat?.messages ?? []);
        }
    }

    /** Persists undo entries directly inside `campaign.chat.undoEntries` so chips survive reload & export. */
    function persistUndo(campaignId) {
        const root = ensureRoot();
        const camp = Object.hasOwn(root.campaigns, campaignId) ? root.campaigns[campaignId] : null;
        if (!camp) return;
        if (!camp.chat || typeof camp.chat !== 'object') camp.chat = { messages: [], undoEntries: [] };
        camp.chat.undoEntries = undoReg.exportEntries(campaignId);
        bridge.saveSettingsDebounced();
    }

    /**
     * Reverts one message's applied delta. Full snapshot for latest turn, inverse delta otherwise.
     * @returns {'full' | 'inverse' | null}
     */
    function revertUndoEntry(store, campaignId, messageIndex) {
        ensureUndoHydrated(campaignId);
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
            const s = ensureRoot().settings;
            return { ...s, defaultFeatures: { ...s.defaultFeatures } };
        },

        updateSettings(partial) {
            const root = ensureRoot();
            const merged = { ...root.settings, ...partial };
            if (partial?.defaultFeatures && typeof partial.defaultFeatures === 'object') {
                merged.defaultFeatures = { ...root.settings.defaultFeatures, ...partial.defaultFeatures };
            }
            root.settings = normalizeSettings(merged);
            bridge.saveSettingsDebounced();
            notify('settings_updated', root.activeCampaignId);
            return this.getSettings();
        },

        listCampaigns() {
            const { campaigns } = ensureRoot();
            return Object.values(campaigns)
                .map((c) => ({
                    campaignId: c.campaignId,
                    title: c.title,
                    status: c.status ?? 'active',
                    genre: c.world?.seed?.genre ?? 'Fantasy',
                    tone: c.world?.seed?.tone ?? '',
                    playMode: c.playMode,
                    progressionMode: c.progressionMode,
                    playerName: c.player?.name ?? 'Wanderer',
                    level: c.player?.progression?.level ?? c.player?.progression?.mainLevel ?? c.player?.progression?.trueTier ?? 1,
                    day: c.calendar?.day ?? 1,
                    messageCount: Array.isArray(c.chat?.messages) ? c.chat.messages.length : 0,
                    updatedAt: c.updatedAt ?? '',
                }))
                .sort((a, b) => compareCodePoint(b.updatedAt || '', a.updatedAt || '') || compareCodePoint(a.title, b.title));
        },

        getCampaign(campaignId) {
            if (!campaignId) return null;
            const map = ensureRoot().campaigns;
            return Object.hasOwn(map, campaignId) ? map[campaignId] : null;
        },

        getActiveCampaignId() {
            return ensureRoot().activeCampaignId ?? null;
        },

        getActiveCampaign() {
            const id = this.getActiveCampaignId();
            return id ? this.getCampaign(id) : null;
        },

        setActiveCampaign(campaignId) {
            const root = ensureRoot();
            const nextId = campaignId && Object.hasOwn(root.campaigns, campaignId) ? campaignId : null;
            root.activeCampaignId = nextId;
            pendingRoll = null;
            latestChoices = [];
            if (nextId) ensureUndoHydrated(nextId);
            bridge.saveSettingsDebounced();
            notify('active_campaign_changed', nextId);
            return nextId ? root.campaigns[nextId] : null;
        },

        async createCampaign(config = {}, options = {}) {
            const root = ensureRoot();
            const settings = root.settings;
            const mergedConfig = {
                playMode: settings.defaultPlayMode,
                progressionMode: Array.isArray(config.traits) ? 'simple_level' : settings.defaultProgressionMode,
                customInstructions: settings.defaultCustomInstructions,
                features: settings.defaultFeatures,
                ...config,
            };
            const campaign = createDefaultCampaign(mergedConfig);
            root.campaigns[campaign.campaignId] = campaign;
            if (options.activate !== false) {
                root.activeCampaignId = campaign.campaignId;
                pendingRoll = null;
                latestChoices = [];
            }
            bridge.saveSettingsDebounced();
            notify('campaign_created', campaign.campaignId);
            return campaign;
        },

        async registerCampaignObject(campaign, options = {}) {
            const root = ensureRoot();
            const clone = structuredClone(campaign);
            clone.updatedAt = new Date().toISOString();
            if (!clone.chat) clone.chat = { messages: [], undoEntries: [] };
            if (!clone.features) clone.features = normalizeFeatures(null);
            root.campaigns[clone.campaignId] = clone;
            if (options.activate) {
                root.activeCampaignId = clone.campaignId;
                pendingRoll = null;
                latestChoices = [];
                hydratedUndoCampaigns.delete(clone.campaignId);
                ensureUndoHydrated(clone.campaignId);
            }
            bridge.saveSettingsDebounced();
            notify('campaign_created', clone.campaignId);
            return clone;
        },

        async duplicateCampaign(sourceCampaignId, options = {}) {
            const source = this.getCampaign(sourceCampaignId);
            if (!source) throw new Error(`Campaign "${sourceCampaignId}" does not exist.`);
            const copy = structuredClone(source);
            copy.campaignId = generateCampaignId('camp');
            copy.title = `${source.title}${options.titleSuffix ?? ' (Copy)'}`.slice(0, 120);
            copy.memory.branchName = `copy_${Date.now().toString(36).slice(-6)}`;
            return this.registerCampaignObject(copy, { activate: Boolean(options.activate) });
        },

        /**
         * Replaces or mutates a campaign safely and saves via saveSettingsDebounced.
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
            next.updatedAt = new Date().toISOString();

            if (options.rebuildTier0) next.memory.cachedTier0 = buildTier0Prompt(next);
            if (options.rebuildTier1) next.memory.cachedTier1 = buildTier1Prompt(next);
            root.campaigns[campaignId] = next;
            if (options.clearUndo) {
                undoReg.clear(campaignId);
                hydratedUndoCampaigns.add(campaignId);
                if (next.chat) next.chat.undoEntries = [];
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
            hydratedUndoCampaigns.delete(campaignId);
            if (root.activeCampaignId === campaignId) {
                root.activeCampaignId = null;
                pendingRoll = null;
                latestChoices = [];
            }
            bridge.saveSettingsDebounced();
            notify('campaign_deleted', campaignId);
            return true;
        },

        getMessages(campaignId) {
            const camp = this.getCampaign(campaignId);
            return Array.isArray(camp?.chat?.messages) ? camp.chat.messages : [];
        },

        appendMessage(campaignId, msgInput) {
            const msg = createAdventureMessage(msgInput);
            let index = -1;
            this.updateCampaign(campaignId, (draft) => {
                if (!draft.chat) draft.chat = { messages: [], undoEntries: [] };
                index = draft.chat.messages.length;
                draft.chat.messages.push(msg);
            });
            return { message: msg, index };
        },

        updateMessage(campaignId, messageIndex, updater) {
            let updatedMsg = null;
            this.updateCampaign(campaignId, (draft) => {
                const list = draft.chat?.messages;
                if (!Array.isArray(list) || messageIndex < 0 || messageIndex >= list.length) return;
                const res = updater(list[messageIndex]);
                if (res && typeof res === 'object') list[messageIndex] = res;
                updatedMsg = list[messageIndex];
            });
            return updatedMsg;
        },

        deleteMessageAt(campaignId, messageIndex) {
            ensureUndoHydrated(campaignId);
            const camp = this.getCampaign(campaignId);
            if (!camp || !Array.isArray(camp.chat?.messages)) return false;
            if (messageIndex < 0 || messageIndex >= camp.chat.messages.length) return false;

            const rec = undoReg.getRecord(campaignId, messageIndex);
            const activeSwipe = rec?.swipes?.get(rec.activeSwipeId);
            this.updateCampaign(campaignId, (draft) => {
                if (activeSwipe && activeSwipe.applied && !activeSwipe.chipSummary?.reverted) {
                    const entryView = undoReg.get(campaignId, messageIndex);
                    const useSnapshot = Boolean(activeSwipe.snapshot) && (entryView?.isLatest || !activeSwipe.delta);
                    if (useSnapshot) restoreFullUndoSnapshot(draft, activeSwipe.snapshot);
                    else if (activeSwipe.delta) applyScopedInverseDelta(draft, activeSwipe.delta);
                }
                draft.chat.messages.splice(messageIndex, 1);
                if (draft.memory.lastFlushedMessageIndex >= messageIndex) {
                    draft.memory.lastFlushedMessageIndex = Math.max(-1, draft.memory.lastFlushedMessageIndex - 1);
                }
            });

            const after = this.getMessages(campaignId);
            undoReg.findDeletedEntries(campaignId, after, messageIndex);
            persistUndo(campaignId);
            notify('message_deleted', campaignId);
            return true;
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
            campaign.chat = validateCampaignChat(campaign.chat);
            compactCheckpoints(campaign);
            root.campaigns[campaign.campaignId] = campaign;
            if (options.activate) {
                root.activeCampaignId = campaign.campaignId;
                pendingRoll = null;
                latestChoices = [];
                hydratedUndoCampaigns.delete(campaign.campaignId);
                ensureUndoHydrated(campaign.campaignId);
            }
            bridge.saveSettingsDebounced();
            notify('campaign_imported', campaign.campaignId);
            return { ok: true, campaign, renamedId: result.renamedId };
        },

        clearUndoHistory(campaignId) {
            undoReg.clear(campaignId);
            if (campaignId) {
                hydratedUndoCampaigns.add(campaignId);
                persistUndo(campaignId);
            }
            notify('undo_cleared', campaignId ?? null);
        },

        recordUndoEntry(campaignId, messageIndex, snapshot, chipSummary, meta = {}) {
            ensureUndoHydrated(campaignId);
            undoReg.record(campaignId, messageIndex, snapshot, chipSummary, meta);
            persistUndo(campaignId);
            notify('undo_recorded', campaignId);
        },

        getUndoEntry(campaignId, messageIndex) {
            ensureUndoHydrated(campaignId);
            return undoReg.get(campaignId, messageIndex);
        },

        getUndoRecord(campaignId, messageIndex) {
            ensureUndoHydrated(campaignId);
            return undoReg.getRecord(campaignId, messageIndex);
        },

        listChipSummaries(campaignId) {
            ensureUndoHydrated(campaignId);
            return undoReg.listChipSummaries(campaignId);
        },

        persistUndo(campaignId) {
            persistUndo(campaignId);
        },

        undoMessageDelta(campaignId, messageIndex) {
            const mode = revertUndoEntry(this, campaignId, messageIndex);
            if (!mode) return false;
            notify('delta_reverted', campaignId);
            return true;
        },

        revertMessageDelta(campaignId, messageIndex) {
            return revertUndoEntry(this, campaignId, messageIndex);
        },

        getPendingRoll() {
            return pendingRoll ? structuredClone(pendingRoll) : null;
        },

        setPendingRoll(rollResult) {
            pendingRoll = rollResult ? structuredClone(rollResult) : null;
            notify('pending_roll_changed', this.getActiveCampaignId());
        },

        consumePendingRoll() {
            const current = pendingRoll;
            pendingRoll = null;
            if (current) notify('pending_roll_changed', this.getActiveCampaignId());
            return current;
        },

        getLatestChoices() {
            return [...latestChoices];
        },

        setLatestChoices(choices) {
            latestChoices = Array.isArray(choices) ? [...choices] : [];
            notify('choices_changed', this.getActiveCampaignId());
        },
    };
}
