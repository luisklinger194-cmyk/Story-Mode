/**
 * @fileoverview Quest journal: quests with objectives, status changes and rewards.
 * Pure functions over `player.quests`; the sidecar and the Codex Quests tab both go through them.
 */

import { isSafeIdentifier, toSafeSlug } from '../state/constants.js';
import { cleanString, isPlainObject } from '../state/validators.js';

export const QUEST_STATUSES = Object.freeze(['active', 'completed', 'failed']);
const MAX_QUESTS = 60;
const MAX_OBJECTIVES = 12;

/**
 * @typedef {Object} QuestObjective
 * @property {string} id
 * @property {string} text
 * @property {boolean} done
 */

/**
 * @typedef {Object} Quest
 * @property {string} id
 * @property {string} title
 * @property {'active'|'completed'|'failed'} status
 * @property {string | null} giverNpcId
 * @property {string} reward
 * @property {string} notes
 * @property {QuestObjective[]} objectives
 */

/**
 * @param {Array<{ id: string }>} existing
 * @param {string} base
 */
function uniqueId(existing, base) {
    const taken = new Set(existing.map((e) => e.id));
    if (!taken.has(base)) return base;
    let n = 2;
    while (taken.has(`${base}_${n}`)) n += 1;
    return `${base}_${n}`.slice(0, 80);
}

/**
 * Normalizes one quest; returns null when it has no usable title.
 * @param {unknown} raw
 * @returns {Quest | null}
 */
export function normalizeQuest(raw) {
    if (!isPlainObject(raw)) return null;
    const title = cleanString(raw.title, '', 120);
    if (!title) return null;
    const id = isSafeIdentifier(raw.id) ? raw.id.trim() : toSafeSlug(title, 'q_') || 'q_quest';
    /** @type {QuestObjective[]} */
    const objectives = [];
    for (const o of Array.isArray(raw.objectives) ? raw.objectives : []) {
        const text = cleanString(isPlainObject(o) ? o.text : o, '', 200);
        if (!text) continue;
        const oid = isPlainObject(o) && isSafeIdentifier(o.id) ? o.id.trim() : uniqueId(objectives, `o${objectives.length + 1}`);
        objectives.push({ id: oid, text, done: Boolean(isPlainObject(o) && o.done) });
        if (objectives.length >= MAX_OBJECTIVES) break;
    }
    const giver = cleanString(raw.giverNpcId, '', 80);
    return {
        id,
        title,
        status: QUEST_STATUSES.includes(raw.status) ? raw.status : 'active',
        giverNpcId: isSafeIdentifier(giver) ? giver : null,
        reward: cleanString(raw.reward, '', 200),
        notes: cleanString(raw.notes, '', 600),
        objectives,
    };
}

/**
 * @param {unknown} raw
 * @returns {Quest[]}
 */
export function validateQuests(raw) {
    const out = [];
    for (const q of Array.isArray(raw) ? raw : []) {
        const quest = normalizeQuest(q);
        if (!quest) continue;
        quest.id = uniqueId(out, quest.id);
        out.push(quest);
        if (out.length >= MAX_QUESTS) break;
    }
    return out;
}

/**
 * Finds a quest by id, or by case-insensitive title when the model only knows the name.
 * @param {Quest[]} quests
 * @param {string} [questId]
 * @param {string} [title]
 */
export function findQuest(quests, questId, title) {
    if (questId) {
        const byId = quests.find((q) => q.id === questId);
        if (byId) return byId;
    }
    const t = String(title ?? '').trim().toLowerCase();
    return t ? (quests.find((q) => q.title.toLowerCase() === t) ?? null) : null;
}

/**
 * Validates untrusted quest operations from the sidecar. Bad entries are dropped, not fatal.
 * @param {unknown} raw
 */
export function validateQuestOps(raw) {
    const ops = [];
    for (const op of Array.isArray(raw) ? raw.slice(0, 10) : []) {
        if (!isPlainObject(op)) continue;
        const kind = op.op;
        const questId = isSafeIdentifier(op.questId) ? op.questId.trim() : '';
        const title = cleanString(op.title, '', 120);
        if (kind === 'start') {
            if (!title) continue;
            ops.push({
                op: 'start',
                title,
                giverNpcId: isSafeIdentifier(op.giverNpcId) ? op.giverNpcId.trim() : null,
                reward: cleanString(op.reward, '', 200),
                objectives: (Array.isArray(op.objectives) ? op.objectives : [])
                    .map((o) => cleanString(o, '', 200))
                    .filter(Boolean)
                    .slice(0, MAX_OBJECTIVES),
            });
        } else if (kind === 'add_objective' || kind === 'complete_objective') {
            const text = cleanString(op.objective, '', 200);
            if ((!questId && !title) || !text) continue;
            ops.push({ op: kind, questId, title, objective: text });
        } else if (kind === 'complete' || kind === 'fail') {
            if (!questId && !title) continue;
            ops.push({ op: kind, questId, title });
        }
    }
    return ops;
}

/**
 * Applies validated quest ops. Returns a new array and chip notes.
 * @param {Quest[]} quests
 * @param {Array<Record<string, any>>} ops
 * @returns {{ quests: Quest[], notes: string[] }}
 */
export function applyQuestOps(quests, ops) {
    const next = validateQuests(structuredClone(quests ?? []));
    const notes = [];
    for (const op of ops ?? []) {
        if (op.op === 'start') {
            if (findQuest(next, '', op.title)) continue;
            const quest = normalizeQuest({ ...op, status: 'active', objectives: op.objectives.map((text) => ({ text })) });
            if (!quest) continue;
            quest.id = uniqueId(next, quest.id);
            next.push(quest);
            notes.push(`New quest: ${quest.title}`);
            continue;
        }
        const quest = findQuest(next, op.questId, op.title);
        if (!quest) continue;
        if (op.op === 'add_objective') {
            if (quest.objectives.length >= MAX_OBJECTIVES) continue;
            if (quest.objectives.some((o) => o.text.toLowerCase() === op.objective.toLowerCase())) continue;
            quest.objectives.push({ id: uniqueId(quest.objectives, `o${quest.objectives.length + 1}`), text: op.objective, done: false });
            notes.push(`${quest.title}: new objective`);
        } else if (op.op === 'complete_objective') {
            const needle = op.objective.toLowerCase();
            const obj =
                quest.objectives.find((o) => o.id === op.objective) ??
                quest.objectives.find((o) => !o.done && o.text.toLowerCase().includes(needle)) ??
                quest.objectives.find((o) => !o.done && needle.includes(o.text.toLowerCase()));
            if (obj && !obj.done) {
                obj.done = true;
                notes.push(`${quest.title}: objective done`);
            }
        } else if ((op.op === 'complete' || op.op === 'fail') && quest.status === 'active') {
            quest.status = op.op === 'complete' ? 'completed' : 'failed';
            notes.push(`Quest ${quest.status}: ${quest.title}`);
        }
    }
    return { quests: next, notes };
}

/**
 * Compact Tier 3 line for active quests: title plus the next open objective.
 * @param {Quest[]} quests
 * @returns {string | null}
 */
export function formatActiveQuests(quests) {
    const active = (quests ?? []).filter((q) => q.status === 'active').slice(0, 5);
    if (active.length === 0) return null;
    return active
        .map((q) => {
            const next = q.objectives.find((o) => !o.done);
            return next ? `${q.title} -> ${next.text}` : q.title;
        })
        .join(' | ');
}
