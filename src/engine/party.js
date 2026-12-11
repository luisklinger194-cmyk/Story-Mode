/**
 * @fileoverview Companions: NPCs that travel with the player. Membership lives in `player.party`;
 * each companion's NPC book keeps its own `currentNodeId`, which follows the player on travel.
 */

import { isSafeIdentifier, toSafeSlug } from '../state/constants.js';
import { clampNumber, cleanString, isPlainObject } from '../state/validators.js';
import { createNpcMemoryBook } from './memory-books.js';

const MAX_PARTY = 6;

/**
 * @typedef {Object} PartyMember
 * @property {string} npcId
 * @property {number} joinedDay
 */

/**
 * @param {unknown} raw
 * @param {Record<string, any>} [npcs] When given, members without an NPC book are dropped.
 * @returns {PartyMember[]}
 */
export function validateParty(raw, npcs) {
    const out = [];
    for (const m of Array.isArray(raw) ? raw : []) {
        if (!isPlainObject(m) || !isSafeIdentifier(m.npcId)) continue;
        const npcId = m.npcId.trim();
        if (npcs && !Object.hasOwn(npcs, npcId)) continue;
        if (out.some((o) => o.npcId === npcId)) continue;
        out.push({ npcId, joinedDay: Math.floor(clampNumber(m.joinedDay, 1, 1, 999999)) });
        if (out.length >= MAX_PARTY) break;
    }
    return out;
}

/**
 * Finds an NPC by id or by name (case-insensitive), as the sidecar and the UI may use either.
 * @param {Record<string, any>} npcs
 * @param {string} idOrName
 */
export function findNpc(npcs, idOrName) {
    const key = String(idOrName ?? '').trim();
    if (!key || !npcs) return null;
    if (Object.hasOwn(npcs, key)) return npcs[key];
    const lower = key.toLowerCase();
    return Object.values(npcs).find((n) => String(n?.name ?? '').toLowerCase() === lower) ?? null;
}

/**
 * Adds a companion and moves them to the player's location.
 * @param {Record<string, any>} campaign
 * @param {string} idOrName
 * @returns {{ ok: true, campaign: Record<string, any>, note: string } | { ok: false, error: string }}
 */
export function joinParty(campaign, idOrName) {
    const npc = findNpc(campaign.npcs, idOrName);
    if (!npc) return { ok: false, error: 'No such character.' };
    if (npc.status === 'dead') return { ok: false, error: `${npc.name} is dead.` };
    const party = validateParty(campaign.player?.party, campaign.npcs);
    if (party.some((m) => m.npcId === npc.npcId)) return { ok: false, error: `${npc.name} is already with you.` };
    if (party.length >= MAX_PARTY) return { ok: false, error: `A party holds at most ${MAX_PARTY} companions.` };
    const next = structuredClone(campaign);
    next.player.party = [...party, { npcId: npc.npcId, joinedDay: next.calendar?.day ?? 1 }];
    next.npcs[npc.npcId].currentNodeId = next.world?.map?.currentNodeId ?? next.npcs[npc.npcId].currentNodeId;
    return { ok: true, campaign: next, note: `${npc.name} joins the party` };
}

/**
 * Brings the characters of a SillyTavern group chat into the party. A member without a Memory
 * Book gets a fresh one at the player's location; members already in the party are skipped.
 * @param {Record<string, any>} campaign
 * @param {Array<{ name: string }>} members
 * @returns {{ campaign: Record<string, any>, notes: string[] }}
 */
export function addGroupCompanions(campaign, members) {
    let current = structuredClone(campaign);
    const notes = [];
    for (const m of members ?? []) {
        const name = cleanString(m?.name, '', 80);
        if (!name) continue;
        if (!findNpc(current.npcs, name)) {
            const base = toSafeSlug(name, 'npc_') || 'npc_companion';
            let npcId = base;
            for (let n = 2; Object.hasOwn(current.npcs, npcId); n += 1) npcId = `${base}_${n}`.slice(0, 80);
            current.npcs[npcId] = createNpcMemoryBook({
                npcId,
                name,
                role: 'Companion',
                status: 'alive',
                currentNodeId: current.world?.map?.currentNodeId ?? null,
            });
        }
        const res = joinParty(current, name);
        if (res.ok) {
            current = res.campaign;
            notes.push(res.note);
        }
    }
    return { campaign: current, notes };
}

/**
 * Removes a companion; they stay at the current location.
 * @param {Record<string, any>} campaign
 * @param {string} idOrName
 */
export function leaveParty(campaign, idOrName) {
    const npc = findNpc(campaign.npcs, idOrName);
    const party = validateParty(campaign.player?.party);
    if (!npc || !party.some((m) => m.npcId === npc.npcId)) return { ok: false, error: 'Not in the party.' };
    const next = structuredClone(campaign);
    next.player.party = party.filter((m) => m.npcId !== npc.npcId);
    return { ok: true, campaign: next, note: `${npc.name} leaves the party` };
}

/**
 * Moves every living companion to the given node. Mutates the passed (already cloned) campaign.
 * @param {Record<string, any>} campaign
 * @param {string} nodeId
 */
export function moveCompanionsTo(campaign, nodeId) {
    for (const m of validateParty(campaign.player?.party, campaign.npcs)) {
        const npc = campaign.npcs[m.npcId];
        if (npc && npc.status !== 'dead') npc.currentNodeId = nodeId;
    }
}

/**
 * Companions as `{ npcId, name }` for combat and prompts.
 * @param {Record<string, any>} campaign
 */
export function listCompanions(campaign) {
    return validateParty(campaign?.player?.party, campaign?.npcs ?? {})
        .map((m) => campaign.npcs[m.npcId])
        .filter((n) => n && n.status !== 'dead')
        .map((n) => ({ npcId: n.npcId, name: n.name ?? n.npcId }));
}

/**
 * @param {unknown} raw
 */
export function validatePartyOps(raw) {
    const ops = [];
    for (const op of Array.isArray(raw) ? raw.slice(0, 4) : []) {
        if (!isPlainObject(op) || (op.op !== 'join' && op.op !== 'leave')) continue;
        const who = cleanString(op.npcId ?? op.name, '', 80);
        if (who) ops.push({ op: op.op, who });
    }
    return ops;
}

/**
 * Applies party ops to a cloned campaign. Unknown NPCs are skipped: a companion must already
 * have a Memory Book (from the World Builder, the codex or an earlier npc stub).
 * @param {Record<string, any>} campaign
 * @param {Array<{ op: 'join'|'leave', who: string }>} ops
 */
export function applyPartyOps(campaign, ops) {
    let current = campaign;
    const notes = [];
    for (const op of ops ?? []) {
        const res = op.op === 'join' ? joinParty(current, op.who) : leaveParty(current, op.who);
        if (res.ok) {
            current = res.campaign;
            notes.push(res.note);
        }
    }
    return { campaign: current, notes };
}

/**
 * @param {Record<string, any>} campaign
 * @returns {string | null}
 */
export function formatParty(campaign) {
    const list = listCompanions(campaign);
    return list.length ? list.map((c) => c.name).join(', ') : null;
}
