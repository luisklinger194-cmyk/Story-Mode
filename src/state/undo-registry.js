/**
 * @fileoverview Per-message & per-swipe Undo Registry (B4, B5, B6, B7).
 * - Tracks per-swipe deltas so swiping back to an earlier swipe restores its state (B6).
 * - Uses full snapshot restore (including world/map/polities/conflicts) for the latest turn
 *   and scoped inverse deltas for earlier turns so later turns are never wiped (B7).
 * - Reconciles MESSAGE_DELETED safely whether ST passes the new chat length or deleted index (B7).
 * - Clears cleanly on Rewind, Fork, Epoch Flush, and Chat Change (B7).
 */

import { removeItem, addItem } from '../engine/inventory.js';
import { clampRelationshipScore } from '../engine/memory-books.js';
import { fingerprintText } from '../prompt/formatters.js';
import { isSafeIdentifier } from './constants.js';
import { validateSidecarDelta } from './delta-validator.js';

const MAX_UNDO_ENTRIES = 30;

/**
 * Computes a stable message fingerprint that survives index shifts when earlier messages are deleted.
 * @param {Record<string, any> | null | undefined} msg
 * @param {number} fallbackIndex
 * @returns {string}
 */
export function buildMessageKey(msg, fallbackIndex = -1) {
    if (!msg || typeof msg !== 'object') return `idx_${fallbackIndex}`;
    if (typeof msg.id === 'string' && msg.id.trim()) return `id_${msg.id.trim()}`;
    const sendDate = msg.send_date ? String(msg.send_date) : '';
    const role = msg.role === 'user' || msg.is_user ? 'u' : 'a';
    const firstSwipe = Array.isArray(msg.swipes) && typeof msg.swipes[0] === 'string'
        ? msg.swipes[0]
        : String(msg.content ?? msg.mes ?? '');
    const sig = fingerprintText(`${role}|${sendDate}|${firstSwipe.slice(0, 160)}`);
    return sendDate ? `msg_${sendDate}_${sig}` : `msg_${fallbackIndex}_${sig}`;
}

/**
 * Extracts active swipe identifier from a message.
 * @param {Record<string, any> | null | undefined} msg
 * @returns {number}
 */
export function getMessageSwipeId(msg) {
    if (!msg || typeof msg !== 'object') return 0;
    if (typeof msg.activeSwipeId === 'number' && Number.isFinite(msg.activeSwipeId)) {
        return msg.activeSwipeId;
    }
    return typeof msg.swipe_id === 'number' && Number.isFinite(msg.swipe_id) ? msg.swipe_id : 0;
}

/**
 * Applies a scoped inverse delta for a non-latest turn so undoing turn N does not erase turns N+1..M (B7).
 * @param {Record<string, any>} draft
 * @param {Record<string, any>} delta
 */
export function applyScopedInverseDelta(draft, delta) {
    if (!delta || typeof delta !== 'object') return;
    const rd = delta.resourceDeltas ?? {};
    const res = draft.player?.resources;
    if (res) {
        if (typeof rd.maxHp === 'number' && rd.maxHp !== 0) res.maxHp = Math.max(1, res.maxHp - Math.trunc(rd.maxHp));
        if (typeof rd.hp === 'number' && rd.hp !== 0) {
            res.hp = Math.max(0, Math.min(res.maxHp, res.hp - Math.trunc(rd.hp)));
        }
        if (typeof rd.maxEnergy === 'number' && rd.maxEnergy !== 0) {
            res.maxEnergy = Math.max(0, res.maxEnergy - Math.trunc(rd.maxEnergy));
        }
        if (typeof rd.energy === 'number' && rd.energy !== 0) {
            res.energy = Math.max(0, Math.min(res.maxEnergy, res.energy - Math.trunc(rd.energy)));
        }
        if (typeof rd.currency === 'number' && rd.currency !== 0) {
            res.currency = Math.max(0, res.currency - Math.trunc(rd.currency));
        }
    }

    // Reverse inventory adds/removes where possible
    if (Array.isArray(delta.inventoryOps) && draft.player?.inventory) {
        let inv = draft.player.inventory;
        for (const op of [...delta.inventoryOps].reverse()) {
            if (op.op === 'add' && op.item) {
                const r = removeItem(inv, { itemId: op.item.id, name: op.item.name }, op.item.quantity ?? 1);
                inv = r.updatedInventory;
            } else if ((op.op === 'remove' || op.op === 'consume') && op.name) {
                const r = addItem(inv, { id: op.itemId || undefined, name: op.name, quantity: op.quantity ?? 1 });
                inv = r.updatedInventory;
            }
        }
        draft.player.inventory = inv;
    }

    // Reverse NPC relationship deltas
    for (const nd of delta.npcDeltas ?? []) {
        if (!isSafeIdentifier(nd?.npcId) || !draft.npcs || !Object.hasOwn(draft.npcs, nd.npcId)) continue;
        const npc = draft.npcs[nd.npcId];
        if (npc?.relationship) {
            npc.relationship.trust = clampRelationshipScore((npc.relationship.trust ?? 0) - (nd.trustDelta ?? 0));
            npc.relationship.fear = clampRelationshipScore((npc.relationship.fear ?? 0) - (nd.fearDelta ?? 0));
            npc.relationship.affinity = clampRelationshipScore((npc.relationship.affinity ?? 0) - (nd.affinityDelta ?? 0));
        }
    }

    // Reverse bounties
    for (const [polId, amt] of Object.entries(delta.lawAndConflictOps?.bountyDeltas ?? {})) {
        if (!isSafeIdentifier(polId) || !amt || !draft.player?.bounties) continue;
        const cur = Object.hasOwn(draft.player.bounties, polId) ? draft.player.bounties[polId] : 0;
        const nextVal = Math.max(0, cur - Math.trunc(amt));
        if (nextVal === 0) delete draft.player.bounties[polId];
        else draft.player.bounties[polId] = nextVal;
    }
}

/**
 * Restores a full pre-turn snapshot onto a campaign draft (including full world state for conflict clocks, B7).
 * @param {Record<string, any>} draft
 * @param {Record<string, any>} snap
 */
export function restoreFullUndoSnapshot(draft, snap) {
    draft.player = structuredClone(snap.player);
    draft.calendar = structuredClone(snap.calendar);
    draft.npcs = structuredClone(snap.npcs);
    if (snap.world) {
        draft.world = structuredClone(snap.world);
    } else if (snap.conflicts) {
        draft.world.conflicts = structuredClone(snap.conflicts);
    }
    draft.memory.volatileDeltas = structuredClone(snap.volatileDeltas ?? []);
    draft.memory.turnsSinceFlush = Number(snap.turnsSinceFlush ?? 0);
}

/**
 * Creates a campaign-scoped Undo & Swipe Registry.
 */
export function createUndoRegistry() {
    /**
     * campaignId -> Map<number, {
     *   messageKey: string,
     *   messageIndex: number,
     *   activeSwipeId: number,
     *   orderSeq: number,
     *   swipes: Map<number, { snapshot: Record<string, any>, delta: Record<string, any> | null, chipSummary: Record<string, any>, textLength: number, textHash: string, applied: boolean }>
     * }>
     */
    const byCampaign = new Map();
    let seqCounter = 0;

    function getMap(campaignId) {
        if (!byCampaign.has(campaignId)) byCampaign.set(campaignId, new Map());
        return byCampaign.get(campaignId);
    }

    function getLatestAppliedOrder(campaignId) {
        const map = byCampaign.get(campaignId);
        if (!map) return -1;
        let maxSeq = -1;
        for (const rec of map.values()) {
            const active = rec.swipes.get(rec.activeSwipeId);
            if (active && active.applied && !active.chipSummary?.reverted && rec.orderSeq > maxSeq) {
                maxSeq = rec.orderSeq;
            }
        }
        return maxSeq;
    }

    return {
        clear(campaignId) {
            if (campaignId) byCampaign.delete(campaignId);
            else byCampaign.clear();
        },

        /**
         * Records or updates an undo entry for a specific message + swipe.
         * @param {string} campaignId
         * @param {number} messageIndex
         * @param {Record<string, any>} snapshot
         * @param {Record<string, any>} chipSummary
         * @param {{ messageKey?: string, swipeId?: number, delta?: Record<string, any> | null, textLength?: number, textHash?: string }} [meta]
         */
        record(campaignId, messageIndex, snapshot, chipSummary, meta = {}) {
            const map = getMap(campaignId);
            const swipeId = typeof meta.swipeId === 'number' ? meta.swipeId : 0;
            const existing = map.get(messageIndex);
            const rec = existing ?? {
                messageKey: meta.messageKey || `idx_${messageIndex}`,
                messageIndex,
                activeSwipeId: swipeId,
                orderSeq: ++seqCounter,
                swipes: new Map(),
            };
            rec.activeSwipeId = swipeId;
            rec.orderSeq = ++seqCounter;
            if (meta.messageKey) rec.messageKey = meta.messageKey;
            rec.swipes.set(swipeId, {
                snapshot: structuredClone(snapshot),
                delta: meta.delta ? structuredClone(meta.delta) : (snapshot?.appliedDelta ? structuredClone(snapshot.appliedDelta) : null),
                chipSummary: structuredClone(chipSummary),
                textLength: Number(meta.textLength ?? 0),
                textHash: String(meta.textHash ?? ''),
                applied: true,
            });
            map.set(messageIndex, rec);

            if (map.size > MAX_UNDO_ENTRIES) {
                const oldestKey = map.keys().next().value;
                if (oldestKey !== undefined) map.delete(oldestKey);
            }
        },

        get(campaignId, messageIndex) {
            const rec = byCampaign.get(campaignId)?.get(messageIndex);
            if (!rec) return null;
            const active = rec.swipes.get(rec.activeSwipeId);
            if (!active) return null;
            return {
                ...active,
                messageKey: rec.messageKey,
                activeSwipeId: rec.activeSwipeId,
                isLatest: rec.orderSeq === getLatestAppliedOrder(campaignId),
                getSwipe: (sid) => rec.swipes.get(sid) ?? null,
                setActiveSwipe: (sid) => { rec.activeSwipeId = sid; },
            };
        },

        /**
         * Serializes the campaign's entries for chat metadata. Full snapshots stay in memory only:
         * they hold the whole player and world and would bloat the chat file.
         * @param {string} campaignId
         */
        exportEntries(campaignId) {
            const map = byCampaign.get(campaignId);
            if (!map) return [];
            return [...map.values()].map((rec) => ({
                messageKey: rec.messageKey,
                messageIndex: rec.messageIndex,
                activeSwipeId: rec.activeSwipeId,
                orderSeq: rec.orderSeq,
                swipes: [...rec.swipes.entries()].map(([swipeId, sw]) => ({
                    swipeId,
                    delta: sw.delta,
                    chipSummary: sw.chipSummary,
                    textLength: sw.textLength,
                    textHash: sw.textHash,
                    applied: sw.applied,
                })),
            }));
        },

        /**
         * Restores entries saved by `exportEntries`. Chat metadata is untrusted (chats can be imported),
         * so every delta goes through the sidecar validator again and entries are re-indexed by
         * message key against the live chat; entries whose message is gone are dropped.
         * @param {string} campaignId
         * @param {unknown} rawEntries
         * @param {Array<Record<string, any>>} liveChatMessages
         */
        hydrate(campaignId, rawEntries, liveChatMessages = []) {
            const keyToIndex = new Map();
            liveChatMessages.forEach((msg, idx) => keyToIndex.set(buildMessageKey(msg, idx), idx));
            const map = new Map();
            for (const raw of Array.isArray(rawEntries) ? rawEntries.slice(-MAX_UNDO_ENTRIES) : []) {
                if (!raw || typeof raw !== 'object' || typeof raw.messageKey !== 'string') continue;
                const idx = keyToIndex.get(raw.messageKey);
                if (typeof idx !== 'number') continue;
                const swipes = new Map();
                for (const sw of Array.isArray(raw.swipes) ? raw.swipes : []) {
                    if (!sw || typeof sw !== 'object' || !Number.isInteger(sw.swipeId) || sw.swipeId < 0) continue;
                    const checked = sw.delta ? validateSidecarDelta(sw.delta) : null;
                    const chip = sw.chipSummary && typeof sw.chipSummary === 'object' ? sw.chipSummary : {};
                    const parts = Array.isArray(chip.parts) ? chip.parts.filter((p) => typeof p === 'string').slice(0, 20) : [];
                    swipes.set(sw.swipeId, {
                        snapshot: null,
                        delta: checked?.ok ? checked.value : null,
                        chipSummary: {
                            messageIndex: idx,
                            parts: parts.length ? parts : ['No mechanical changes'],
                            details: Array.isArray(chip.details) ? chip.details.filter((p) => typeof p === 'string').slice(0, 20) : parts,
                            rollSummary: typeof chip.rollSummary === 'string' ? chip.rollSummary.slice(0, 300) : null,
                            reverted: Boolean(chip.reverted),
                        },
                        textLength: Math.max(0, Math.floor(Number(sw.textLength) || 0)),
                        textHash: typeof sw.textHash === 'string' ? sw.textHash.slice(0, 16) : '',
                        applied: Boolean(sw.applied),
                    });
                }
                if (swipes.size === 0) continue;
                const orderSeq = Math.max(0, Math.floor(Number(raw.orderSeq) || 0));
                seqCounter = Math.max(seqCounter, orderSeq);
                const activeSwipeId = Number.isInteger(raw.activeSwipeId) ? raw.activeSwipeId : [...swipes.keys()][0];
                map.set(idx, { messageKey: raw.messageKey, messageIndex: idx, activeSwipeId, orderSeq, swipes });
            }
            byCampaign.set(campaignId, map);
            return map.size;
        },

        getRecord(campaignId, messageIndex) {
            return byCampaign.get(campaignId)?.get(messageIndex) ?? null;
        },

        delete(campaignId, messageIndex) {
            byCampaign.get(campaignId)?.delete(messageIndex);
        },

        listChipSummaries(campaignId) {
            const map = byCampaign.get(campaignId);
            if (!map) return [];
            const out = [];
            for (const rec of map.values()) {
                const active = rec.swipes.get(rec.activeSwipeId);
                if (active?.chipSummary) out.push(active.chipSummary);
            }
            return out;
        },

        /**
         * Reconciles tracked entries against the live chat array after MESSAGE_DELETED.
         * Works regardless of whether SillyTavern passes the deleted index OR the new chat length (B7).
         * @param {string} campaignId
         * @param {Array<Record<string, any>>} liveChatMessages
         * @param {number} [eventArg]
         * @returns {Array<{ messageIndex: number, entry: Record<string, any> }>} Entries whose messages disappeared
         */
        findDeletedEntries(campaignId, liveChatMessages, eventArg) {
            const map = byCampaign.get(campaignId);
            if (!map || map.size === 0) return [];

            // When live chat messages are available, match by stable messageKey first
            if (Array.isArray(liveChatMessages) && liveChatMessages.length > 0) {
                const keyToNewIndex = new Map();
                liveChatMessages.forEach((msg, idx) => {
                    keyToNewIndex.set(buildMessageKey(msg, idx), idx);
                });

                const removed = [];
                const reindexed = new Map();
                for (const [oldIdx, rec] of map.entries()) {
                    const hasRealKey = rec.messageKey && !rec.messageKey.startsWith('idx_');
                    if (hasRealKey) {
                        if (keyToNewIndex.has(rec.messageKey)) {
                            const newIdx = keyToNewIndex.get(rec.messageKey);
                            rec.messageIndex = newIdx;
                            for (const sw of rec.swipes.values()) {
                                if (sw.chipSummary) sw.chipSummary.messageIndex = newIdx;
                            }
                            reindexed.set(newIdx, rec);
                        } else {
                            removed.push({ messageIndex: oldIdx, record: rec });
                        }
                    } else if (oldIdx >= liveChatMessages.length || oldIdx === eventArg) {
                        removed.push({ messageIndex: oldIdx, record: rec });
                    } else {
                        reindexed.set(oldIdx, rec);
                    }
                }
                if (removed.length > 0) {
                    byCampaign.set(campaignId, reindexed);
                    return removed;
                }
            }

            // Fallback when chat array is empty (unit tests calling handleMessageDeletedOrSwiped(idx) directly)
            if (typeof eventArg === 'number' && map.has(eventArg)) {
                const rec = map.get(eventArg);
                map.delete(eventArg);
                return [{ messageIndex: eventArg, record: rec }];
            }
            return [];
        },
    };
}
