/**
 * @fileoverview Standalone Adventure Chat message schema and strict validator (Schema v2).
 * Each campaign owns its own message transcript, swipe variants, and persisted undo chips.
 */

import { isSafeIdentifier } from './constants.js';

const VALID_ROLES = new Set(['user', 'assistant', 'system']);
const MAX_MESSAGES = 2000;
const MAX_SWIPES = 24;
const MAX_CONTENT_LEN = 32000;

/**
 * @typedef {Object} AdventureMessage
 * @property {string} id
 * @property {'user' | 'assistant' | 'system'} role
 * @property {string} name
 * @property {string} content
 * @property {string[]} swipes
 * @property {number} activeSwipeId
 * @property {string} createdAt
 * @property {string | null} rollSummary
 */

/**
 * Generates a compact safe message identifier.
 * @returns {string}
 */
export function generateMessageId() {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
        return `msg_${globalThis.crypto.randomUUID().slice(0, 12)}`;
    }
    return `msg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Creates a normalized standalone AdventureMessage.
 * @param {Object} params
 * @param {'user' | 'assistant' | 'system'} params.role
 * @param {string} params.content
 * @param {string} [params.name]
 * @param {string} [params.id]
 * @param {string[]} [params.swipes]
 * @param {number} [params.activeSwipeId]
 * @param {string | null} [params.rollSummary]
 * @param {string} [params.createdAt]
 * @returns {AdventureMessage}
 */
export function createAdventureMessage({
    role,
    content,
    name,
    id,
    swipes,
    activeSwipeId = 0,
    rollSummary = null,
    createdAt,
}) {
    const safeRole = VALID_ROLES.has(role) ? role : 'assistant';
    const text = String(content ?? '').slice(0, MAX_CONTENT_LEN);
    const swipeList =
        Array.isArray(swipes) && swipes.length > 0
            ? swipes.slice(0, MAX_SWIPES).map((s) => String(s ?? '').slice(0, MAX_CONTENT_LEN))
            : [text];
    const safeSwipeIdx = Math.max(0, Math.min(swipeList.length - 1, Math.floor(Number(activeSwipeId) || 0)));
    const activeText = swipeList[safeSwipeIdx] ?? text;

    return {
        id: isSafeIdentifier(id) ? String(id) : generateMessageId(),
        role: /** @type {'user' | 'assistant' | 'system'} */ (safeRole),
        name: String(name ?? (safeRole === 'user' ? 'Player' : safeRole === 'system' ? 'System' : 'Game Master'))
            .trim()
            .slice(0, 80) || 'Game Master',
        content: activeText,
        swipes: swipeList,
        activeSwipeId: safeSwipeIdx,
        createdAt: typeof createdAt === 'string' && createdAt.trim() ? createdAt.trim().slice(0, 60) : new Date().toISOString(),
        rollSummary: typeof rollSummary === 'string' && rollSummary.trim() ? rollSummary.trim().slice(0, 400) : null,
    };
}

/**
 * Returns the active text content of a standalone message.
 * @param {Record<string, any> | null | undefined} msg
 * @returns {string}
 */
export function getActiveMessageText(msg) {
    if (!msg || typeof msg !== 'object') return '';
    if (Array.isArray(msg.swipes) && msg.swipes.length > 0) {
        const idx = Math.max(0, Math.min(msg.swipes.length - 1, Number(msg.activeSwipeId ?? 0)));
        if (typeof msg.swipes[idx] === 'string') return msg.swipes[idx];
    }
    return String(msg.content ?? msg.mes ?? '');
}

/**
 * Converts a standalone AdventureMessage to the prompt-compatible shape used by assembler & epoch flush.
 * @param {AdventureMessage} msg
 */
export function toPromptMessage(msg) {
    return {
        role: msg.role,
        is_user: msg.role === 'user',
        is_system: msg.role === 'system',
        name: msg.name,
        content: getActiveMessageText(msg),
        mes: getActiveMessageText(msg),
        swipe_id: msg.activeSwipeId ?? 0,
        send_date: msg.id,
    };
}

/**
 * Validates and normalizes a campaign's standalone `chat` container.
 * @param {unknown} rawChat
 * @returns {{ messages: AdventureMessage[], undoEntries: Array<Record<string, any>> }}
 */
export function validateCampaignChat(rawChat) {
    const src = rawChat && typeof rawChat === 'object' ? /** @type {Record<string, any>} */ (rawChat) : {};
    /** @type {AdventureMessage[]} */
    const messages = [];
    const seenIds = new Set();

    if (Array.isArray(src.messages)) {
        for (const rawMsg of src.messages.slice(-MAX_MESSAGES)) {
            if (!rawMsg || typeof rawMsg !== 'object') continue;
            const role = VALID_ROLES.has(rawMsg.role)
                ? rawMsg.role
                : rawMsg.is_user
                  ? 'user'
                  : rawMsg.is_system
                    ? 'system'
                    : 'assistant';
            const msg = createAdventureMessage({
                id: isSafeIdentifier(rawMsg.id) && !seenIds.has(rawMsg.id) ? rawMsg.id : undefined,
                role,
                name: rawMsg.name,
                content: rawMsg.content ?? rawMsg.mes ?? '',
                swipes: Array.isArray(rawMsg.swipes) ? rawMsg.swipes : undefined,
                activeSwipeId: rawMsg.activeSwipeId ?? rawMsg.swipe_id ?? 0,
                rollSummary: rawMsg.rollSummary ?? null,
                createdAt: rawMsg.createdAt,
            });
            seenIds.add(msg.id);
            messages.push(msg);
        }
    }

    /** @type {Array<Record<string, any>>} */
    const undoEntries = [];
    if (Array.isArray(src.undoEntries)) {
        for (const entry of src.undoEntries.slice(-200)) {
            if (!entry || typeof entry !== 'object') continue;
            if (typeof entry.messageIndex !== 'number' || !Number.isFinite(entry.messageIndex)) continue;
            undoEntries.push({
                messageIndex: Math.max(0, Math.floor(entry.messageIndex)),
                messageKey: typeof entry.messageKey === 'string' ? entry.messageKey.slice(0, 120) : '',
                activeSwipeId: Math.max(0, Math.floor(Number(entry.activeSwipeId) || 0)),
                swipes: Array.isArray(entry.swipes) ? entry.swipes.slice(0, MAX_SWIPES) : [],
            });
        }
    }

    return { messages, undoEntries };
}
