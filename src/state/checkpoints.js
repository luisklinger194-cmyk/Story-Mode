/**
 * @fileoverview Message-indexed Branching Checkpoints, State-Diff Preview,
 * Exact Rewind Restoration, and Campaign Branch Forking (SPEC §2, §6 Phase 4).
 */

import { buildTier1Prompt } from '../prompt/assembler.js';
import { compactCheckpoints, resolveCheckpointSnapshot } from './checkpoint-pool.js';
import { generateCampaignId } from './migrations.js';
import { validateCampaignCoreSlice } from './validators.js';

const DEFAULT_MAX_CHECKPOINTS = 50;

/**
 * Captures a complete, self-contained message-indexed Checkpoint snapshot of CampaignState.
 * Uses a monotonic sequence counter stored in `memory.nextCheckpointSeq` so IDs never collide
 * even after trimming to max checkpoints (B11), and stores `chronicleCount` to avoid O(N^2)
 * chronicle duplication across checkpoints (P1).
 * @param {Record<string, any>} campaign
 * @param {Object} [options]
 * @param {string} [options.label]
 * @param {number} [options.epoch]
 * @param {number} [options.messageIndex]
 * @param {string | null} [options.parentCheckpointId]
 * @param {string} [options.branchName]
 * @param {number} [options.maxCheckpoints]
 * @returns {{ updatedCampaign: Record<string, any>, checkpoint: Record<string, any> }}
 */
export function createCheckpoint(campaign, options = {}) {
    const next = structuredClone(campaign);
    if (!Array.isArray(next.checkpoints)) next.checkpoints = [];
    if (!next.memory || typeof next.memory !== 'object') next.memory = {};

    const memoryEpoch = Number(next.memory.epochCounter ?? 1);
    const epoch =
        typeof options.epoch === 'number' && Number.isFinite(options.epoch)
            ? Math.floor(options.epoch)
            : memoryEpoch;
    const day = Number(next.calendar?.day ?? 1);
    const messageIndex =
        typeof options.messageIndex === 'number'
            ? options.messageIndex
            : Number(next.memory.lastFlushedMessageIndex ?? -1);
    const parentCheckpointId =
        options.parentCheckpointId !== undefined
            ? options.parentCheckpointId
            : (next.memory.activeCheckpointId ??
              next.checkpoints[next.checkpoints.length - 1]?.checkpointId ??
              null);
    const branchName = String(options.branchName ?? next.memory.branchName ?? 'main').trim() || 'main';

    // Monotonic sequence counter guarantees unique checkpoint IDs beyond the 50-entry trim cap (B11)
    const maxExistingSeq = next.checkpoints.reduce((acc, cp) => {
        const m = /_(\d+)$/.exec(String(cp?.checkpointId ?? ''));
        return Math.max(acc, m ? Number(m[1]) : 0);
    }, next.checkpoints.length);
    const storedNext = Number(next.memory.nextCheckpointSeq ?? 0);
    const seq = Math.max(maxExistingSeq + 1, Number.isFinite(storedNext) && storedNext > 0 ? Math.floor(storedNext) : 1);
    const checkpointId = `chk_ep${epoch}_m${Math.max(0, messageIndex + 1)}_${seq}`;

    const chronicleLen = Array.isArray(next.memory.globalChronicle) ? next.memory.globalChronicle.length : 0;
    const checkpoint = {
        checkpointId,
        parentCheckpointId,
        branchName,
        epoch,
        day,
        messageIndex,
        label: String(options.label ?? `Day ${day} · Epoch ${epoch} Checkpoint`).trim().slice(0, 120),
        createdAt: new Date().toISOString(),
        snapshot: {
            calendar: structuredClone(next.calendar),
            player: structuredClone(next.player),
            npcs: structuredClone(next.npcs),
            world: structuredClone(next.world),
            memory: {
                chronicleCount: chronicleLen,
                epochCounter: memoryEpoch,
                turnsSinceFlush: Number(next.memory.turnsSinceFlush ?? 0),
                lastFlushedMessageIndex: Number(next.memory.lastFlushedMessageIndex ?? -1),
                volatileDeltas: structuredClone(next.memory.volatileDeltas ?? []),
            },
        },
    };

    const maxKeep = Math.max(5, Math.min(50, Math.floor(Number(options.maxCheckpoints ?? DEFAULT_MAX_CHECKPOINTS))));
    next.checkpoints.push(checkpoint);
    if (next.checkpoints.length > maxKeep) {
        next.checkpoints = next.checkpoints.slice(-maxKeep);
    }
    next.memory.activeCheckpointId = checkpointId;
    next.memory.branchName = branchName;
    next.memory.nextCheckpointSeq = seq + 1;
    compactCheckpoints(next);

    return { updatedCampaign: next, checkpoint };
}

/**
 * Computes a deterministic State-Diff Preview comparing current CampaignState against a target Checkpoint.
 * @param {Record<string, any>} currentCampaign
 * @param {Record<string, any>} checkpoint
 */
export function computeCheckpointDiff(currentCampaign, checkpoint) {
    const snap = checkpoint?.snapshot ? resolveCheckpointSnapshot(currentCampaign, checkpoint) : {};
    const curCal = currentCampaign?.calendar ?? { day: 1 };
    const tgtCal = snap.calendar ?? { day: checkpoint?.day ?? 1 };
    const curRes = currentCampaign?.player?.resources ?? { hp: 0, energy: 0, currency: 0 };
    const tgtRes = snap.player?.resources ?? curRes;

    const curNodeId = currentCampaign?.world?.map?.currentNodeId ?? '';
    const tgtNodeId = snap.world?.map?.currentNodeId ?? curNodeId;
    const curNodeName =
        (currentCampaign?.world?.map?.nodes ?? []).find((n) => n.id === curNodeId)?.name ?? curNodeId;
    const tgtNodeName =
        (snap.world?.map?.nodes ?? []).find((n) => n.id === tgtNodeId)?.name ?? tgtNodeId;

    // Inventory diff (what rewinding will restore vs drop)
    const curItems = new Map(
        (currentCampaign?.player?.inventory?.items ?? []).map((i) => [i.id, `${i.name} (x${i.quantity})`]),
    );
    const tgtItems = new Map(
        (snap.player?.inventory?.items ?? []).map((i) => [i.id, `${i.name} (x${i.quantity})`]),
    );
    const itemsRestored = [];
    const itemsDropped = [];
    for (const [id, label] of tgtItems.entries()) {
        if (curItems.get(id) !== label) itemsRestored.push(label);
    }
    for (const [id, label] of curItems.entries()) {
        if (!tgtItems.has(id)) itemsDropped.push(label);
    }

    // Map node ownership diffs
    const mapOwnerDiffs = [];
    const tgtNodes = snap.world?.map?.nodes ?? [];
    for (const curNode of currentCampaign?.world?.map?.nodes ?? []) {
        const tgtNode = tgtNodes.find((n) => n.id === curNode.id);
        if (tgtNode && tgtNode.ownerPolityId !== curNode.ownerPolityId) {
            mapOwnerDiffs.push({
                nodeId: curNode.id,
                nodeName: curNode.name,
                fromPolity: curNode.ownerPolityId ?? 'unclaimed',
                toPolity: tgtNode.ownerPolityId ?? 'unclaimed',
            });
        }
    }

    // Conflict clock diffs
    const conflictDiffs = [];
    const tgtConflicts = snap.world?.conflicts ?? [];
    for (const curC of currentCampaign?.world?.conflicts ?? []) {
        const tgtC = tgtConflicts.find((c) => c.id === curC.id);
        if (tgtC && (tgtC.filled !== curC.filled || Boolean(tgtC.completed) !== Boolean(curC.completed))) {
            conflictDiffs.push({
                id: curC.id,
                title: curC.title,
                fromFilled: curC.filled,
                toFilled: tgtC.filled,
                segments: curC.segments,
            });
        }
    }

    // NPC Memory Book diffs
    const npcDiffs = [];
    const allNpcIds = new Set([
        ...Object.keys(currentCampaign?.npcs ?? {}),
        ...Object.keys(snap.npcs ?? {}),
    ]);
    for (const id of allNpcIds) {
        const curNpc = currentCampaign?.npcs?.[id];
        const tgtNpc = snap.npcs?.[id];
        const curFacts = curNpc?.knownFacts?.length ?? 0;
        const tgtFacts = tgtNpc?.knownFacts?.length ?? 0;
        if (!curNpc || !tgtNpc || curFacts !== tgtFacts || curNpc.status !== tgtNpc.status) {
            npcDiffs.push({
                npcId: id,
                name: (tgtNpc ?? curNpc)?.name ?? id,
                fromFacts: curFacts,
                toFacts: tgtFacts,
                removedOnRewind: !tgtNpc,
            });
        }
    }

    /** @type {string[]} */
    const summaryLines = [];
    if (curCal.day !== tgtCal.day) summaryLines.push(`Calendar: Day ${curCal.day} → Day ${tgtCal.day}`);
    if (curNodeId !== tgtNodeId) summaryLines.push(`Location: ${curNodeName} → ${tgtNodeName}`);
    if (curRes.hp !== tgtRes.hp || curRes.currency !== tgtRes.currency) {
        summaryLines.push(
            `Resources: HP ${curRes.hp}→${tgtRes.hp}, Currency ${curRes.currency}g→${tgtRes.currency}g`,
        );
    }
    if (itemsRestored.length || itemsDropped.length) {
        summaryLines.push(
            `Inventory: ${itemsRestored.length} restored, ${itemsDropped.length} removed`,
        );
    }
    if (mapOwnerDiffs.length) {
        summaryLines.push(
            `Territory: ${mapOwnerDiffs.map((m) => `${m.nodeName} (${m.fromPolity}→${m.toPolity})`).join(', ')}`,
        );
    }
    if (conflictDiffs.length) {
        summaryLines.push(
            `Conflicts: ${conflictDiffs.map((c) => `${c.title} ${c.fromFilled}→${c.toFilled}/${c.segments}`).join(', ')}`,
        );
    }
    if (npcDiffs.length) {
        summaryLines.push(`NPC Memory Books changed: ${npcDiffs.map((n) => n.name).join(', ')}`);
    }
    if (summaryLines.length === 0) {
        summaryLines.push('Matches current campaign state.');
    }

    return {
        calendarDiff: { fromDay: curCal.day, toDay: tgtCal.day },
        locationDiff: { fromNode: curNodeName, toNode: tgtNodeName },
        resourceDiff: {
            hpDelta: tgtRes.hp - curRes.hp,
            energyDelta: tgtRes.energy - curRes.energy,
            currencyDelta: tgtRes.currency - curRes.currency,
        },
        inventoryDiff: { itemsRestored, itemsDropped },
        mapOwnerDiffs,
        conflictDiffs,
        npcDiffs,
        summaryLines,
    };
}

/**
 * Rewinds a campaign cleanly to the exact state stored in `checkpointId` (SPEC §6 Phase 4).
 * Restores inventory, map ownership, edges, laws, conflict clocks, and NPC memory books exactly,
 * preserves frozen Tier 0, and rebuilds deterministic Tier 1.
 * @param {Record<string, any>} campaign
 * @param {string} checkpointId
 * @returns {{ ok: true, updatedCampaign: Record<string, any>, checkpoint: Record<string, any> } | { ok: false, error: string }}
 */
export function rewindToCheckpoint(campaign, checkpointId) {
    const checkpoints = Array.isArray(campaign?.checkpoints) ? campaign.checkpoints : [];
    const target = checkpoints.find((c) => c && c.checkpointId === checkpointId);
    if (!target || !target.snapshot) {
        return { ok: false, error: `Checkpoint "${checkpointId}" not found.` };
    }

    const next = structuredClone(campaign);
    const snap = resolveCheckpointSnapshot(campaign, target);
    const validatedCore = validateCampaignCoreSlice(snap, campaign?.progressionMode ?? 'simple_level');

    next.calendar = validatedCore.calendar;
    next.player = validatedCore.player;
    next.npcs = validatedCore.npcs;
    next.world = validatedCore.world;

    if (snap.memory) {
        if (Array.isArray(snap.memory.globalChronicle)) {
            next.memory.globalChronicle = structuredClone(snap.memory.globalChronicle);
        } else if (typeof snap.memory.chronicleCount === 'number' && Number.isFinite(snap.memory.chronicleCount)) {
            next.memory.globalChronicle = (next.memory.globalChronicle ?? []).slice(
                0,
                Math.max(0, Math.floor(snap.memory.chronicleCount)),
            );
        }
        next.memory.epochCounter = Number(snap.memory.epochCounter ?? target.epoch ?? 1);
        next.memory.turnsSinceFlush = Number(snap.memory.turnsSinceFlush ?? 0);
        next.memory.lastFlushedMessageIndex = Number(
            snap.memory.lastFlushedMessageIndex ?? target.messageIndex ?? -1,
        );
        next.memory.volatileDeltas = structuredClone(snap.memory.volatileDeltas ?? []);
    } else if (typeof snap.globalChronicleLength === 'number') {
        next.memory.globalChronicle = (next.memory.globalChronicle ?? []).slice(0, snap.globalChronicleLength);
        next.memory.epochCounter = Number(target.epoch ?? 1) + 1;
        next.memory.turnsSinceFlush = 0;
        next.memory.lastFlushedMessageIndex = Number(target.messageIndex ?? -1);
        next.memory.volatileDeltas = [];
    }

    // Preserve frozen Tier 0 byte-for-byte; deterministically rebuild Tier 1 to match restored world/NPCs
    next.memory.cachedTier0 = campaign.memory.cachedTier0;
    next.memory.cachedTier1 = buildTier1Prompt(next);
    next.memory.activeCheckpointId = target.checkpointId;

    // Synchronize standalone chat transcript to the checkpoint's message index
    if (next.chat && Array.isArray(next.chat.messages)) {
        if (typeof target.messageIndex === 'number' && target.messageIndex >= -1) {
            const keepCount = Math.max(0, Math.floor(target.messageIndex) + 1);
            if (next.chat.messages.length > keepCount) {
                next.chat.messages = next.chat.messages.slice(0, keepCount);
            }
        }
        next.chat.undoEntries = [];
    }

    return { ok: true, updatedCampaign: next, checkpoint: target };
}

/**
 * Forks a brand-new isolated Campaign branch starting from an earlier Checkpoint.
 * @param {Record<string, any>} campaign
 * @param {string} checkpointId
 * @param {{ newTitle?: string, branchName?: string }} [options]
 * @returns {{ ok: true, forkedCampaign: Record<string, any> } | { ok: false, error: string }}
 */
export function forkCampaignFromCheckpoint(campaign, checkpointId, options = {}) {
    const rewound = rewindToCheckpoint(campaign, checkpointId);
    if (!rewound.ok) return rewound;

    const forked = rewound.updatedCampaign;
    const branchName = String(options.branchName ?? `fork_day${rewound.checkpoint.day}`).trim();
    forked.campaignId = generateCampaignId('camp');
    forked.title =
        String(options.newTitle ?? `${campaign.title} (${branchName})`).trim().slice(0, 120);
    forked.memory.branchName = branchName;
    forked.updatedAt = new Date().toISOString();
    delete forked.meta;

    // Keep ancestor chain up to the forked checkpoint cleanly
    const byId = new Map((campaign.checkpoints ?? []).map((c) => [c.checkpointId, c]));
    /** @type {Array<Record<string, any>>} */
    const lineage = [];
    let cursor = byId.get(checkpointId);
    const guard = new Set();
    while (cursor && !guard.has(cursor.checkpointId)) {
        guard.add(cursor.checkpointId);
        lineage.unshift(structuredClone(cursor));
        cursor = cursor.parentCheckpointId ? byId.get(cursor.parentCheckpointId) : null;
    }
    forked.checkpoints = lineage;
    return { ok: true, forkedCampaign: forked };
}

/**
 * Organizes checkpoints into a depth-annotated tree order for mobile Branching Checkpoint UI.
 * @param {Array<Record<string, any>>} checkpoints
 * @returns {Array<{ checkpoint: Record<string, any>, depth: number, isBranchPoint: boolean }>}
 */
export function buildCheckpointTree(checkpoints = []) {
    const list = Array.isArray(checkpoints) ? checkpoints.filter((c) => c && c.checkpointId) : [];
    /** @type {Map<string, Array<Record<string, any>>>} */
    const childrenMap = new Map();
    const idSet = new Set(list.map((c) => c.checkpointId));
    /** @type {Array<Record<string, any>>} */
    const roots = [];

    for (const chk of list) {
        const pid = chk.parentCheckpointId;
        if (pid && idSet.has(pid) && pid !== chk.checkpointId) {
            if (!childrenMap.has(pid)) childrenMap.set(pid, []);
            childrenMap.get(pid)?.push(chk);
        } else {
            roots.push(chk);
        }
    }

    /** @type {Array<{ checkpoint: Record<string, any>, depth: number, isBranchPoint: boolean }>} */
    const ordered = [];
    const visited = new Set();

    function walk(node, depth) {
        if (visited.has(node.checkpointId)) return;
        visited.add(node.checkpointId);
        const kids = childrenMap.get(node.checkpointId) ?? [];
        ordered.push({ checkpoint: node, depth, isBranchPoint: kids.length > 1 });
        for (const child of kids) {
            walk(child, depth + 1);
        }
    }

    for (const r of roots) walk(r, 0);
    return ordered;
}
