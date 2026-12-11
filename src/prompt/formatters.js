/**
 * @fileoverview Deterministic serialization, FNV-1a fingerprinting, jurisdiction lookup,
 * and CYOA `<choices>` parsing utilities shared by the prompt pipeline and UI.
 */

/**
 * Recursively produces a new value whose plain objects have sorted keys.
 * @param {unknown} value
 * @returns {any}
 */
function sortKeysDeep(value) {
    if (Array.isArray(value)) {
        return value.map((entry) => sortKeysDeep(entry));
    }
    if (value !== null && typeof value === 'object') {
        /** @type {Record<string, any>} */
        const sorted = {};
        for (const key of Object.keys(value).sort()) {
            const v = /** @type {Record<string, any>} */ (value)[key];
            if (v !== undefined) sorted[key] = sortKeysDeep(v);
        }
        return sorted;
    }
    return value;
}

/**
 * Deterministically serializes JSON-compatible values with lexicographically sorted keys.
 * Prevents key-insertion-order drift from ever invalidating prompt caches.
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalSerialize(value) {
    return JSON.stringify(sortKeysDeep(value));
}

/**
 * Fast deterministic 32-bit FNV-1a hex fingerprint for cache prefix verification.
 * @param {string} text
 * @returns {string}
 */
export function fingerprintText(text) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Resolves the current map node, owning polity, and active jurisdiction laws.
 * @param {Record<string, any>} campaign
 * @returns {{ node: Record<string, any> | null, polity: Record<string, any> | null, activeLaws: Array<Record<string, any>> }}
 */
export function getActiveJurisdiction(campaign) {
    const nodes = Array.isArray(campaign?.world?.map?.nodes) ? campaign.world.map.nodes : [];
    const currentNodeId = campaign?.world?.map?.currentNodeId ?? '';
    const node = nodes.find((n) => n.id === currentNodeId) ?? null;
    const polities = Array.isArray(campaign?.world?.polities) ? campaign.world.polities : [];
    const ownerId = node?.ownerPolityId ?? campaign?.player?.originPolityId ?? null;
    const polity = ownerId ? (polities.find((p) => p.id === ownerId) ?? null) : null;
    const activeLaws = Array.isArray(polity?.laws) ? polity.laws : [];
    return { node, polity, activeLaws };
}

/**
 * Extracts CYOA `<choices>...</choices>` items from GM output and returns cleaned prose.
 * @param {string} messageText
 * @returns {{ choices: string[], cleanedText: string, hasChoices: boolean }}
 */
export function parseCyoaChoices(messageText) {
    if (typeof messageText !== 'string' || !messageText) {
        return { choices: [], cleanedText: '', hasChoices: false };
    }
    const match = /<choices>([\s\S]*?)<\/choices>/i.exec(messageText);
    if (!match) {
        return { choices: [], cleanedText: messageText, hasChoices: false };
    }
    const rawBlock = match[1] ?? '';
    const choices = rawBlock
        .split(/\r?\n/)
        .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
        .filter((line) => line.length > 0 && line.length <= 160)
        .slice(0, 6);

    const cleanedText = messageText.replace(match[0], '').trim();
    return { choices, cleanedText, hasChoices: choices.length > 0 };
}

/**
 * Formats message content with optional Anthropic ephemeral cache_control marker.
 * @param {string | Array<Record<string, any>>} content
 * @param {boolean} withBreakpoint
 */
export function formatMessageContent(content, withBreakpoint) {
    if (!withBreakpoint) return content;
    if (typeof content === 'string') {
        return [{ type: 'text', text: content, cache_control: { type: 'ephemeral' } }];
    }
    if (Array.isArray(content) && content.length > 0) {
        const cloned = content.map((part) => (part && typeof part === 'object' ? { ...part } : part));
        const last = cloned[cloned.length - 1];
        if (last && typeof last === 'object') last.cache_control = { type: 'ephemeral' };
        return cloned;
    }
    return content;
}

/**
 * Extracts Tier 2 chat turns accurately without index mismatch bugs (B1).
 * Uses `fullChatMessages` (same index space as `executeEpochFlush`) when available,
 * and guarantees the latest turn is NEVER sliced away even when prompts are trimmed or messages deleted.
 * @param {Array<Record<string, any>>} nativeMessages
 * @param {Array<Record<string, any>> | null} fullChatMessages
 * @param {number} lastFlushed
 */
export function selectTier2Turns(nativeMessages, fullChatMessages, lastFlushed) {
    const safeNativeTurns = nativeMessages
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
        .map((m) => ({
            role: m.role,
            content: typeof m.content === 'string' ? m.content : structuredClone(m.content),
            ...(m.name ? { name: m.name } : {}),
        }));

    if (Array.isArray(fullChatMessages) && fullChatMessages.length > 0) {
        const clampedStart =
            lastFlushed >= fullChatMessages.length
                ? Math.max(0, fullChatMessages.length - 1)
                : Math.max(0, lastFlushed + 1);
        const rawSlice = fullChatMessages
            .slice(clampedStart)
            .filter((m) => m && !m.is_system && !m.extra?.is_hidden && typeof m.mes === 'string')
            .map((m) => ({
                role: m.is_user ? 'user' : 'assistant',
                content: m.mes,
                ...(m.name ? { name: m.name } : {}),
            }));

        const nativeLast = safeNativeTurns[safeNativeTurns.length - 1];
        const sliceLast = rawSlice[rawSlice.length - 1];
        if (nativeLast && (!sliceLast || sliceLast.role !== nativeLast.role || sliceLast.content !== nativeLast.content)) {
            rawSlice.push(nativeLast);
        }
        return rawSlice;
    }

    if (safeNativeTurns.length === 0) return [];
    const startIdx = Math.max(0, lastFlushed + 1);
    if (startIdx >= safeNativeTurns.length) {
        return safeNativeTurns.slice(-Math.min(safeNativeTurns.length, 6));
    }
    return safeNativeTurns.slice(startIdx);
}

export const DEFAULT_PRESERVED_CONTEXT_MAX_CHARS = 12000;

/**
 * Collects non-Adventure-Mode system messages from SillyTavern's native prompt (World Info,
 * Author's Note, Character Card, other extensions) so binding a campaign never drops them (B2).
 * Blocks are kept in prompt order until the character budget runs out; the block that crosses
 * the budget is cut and later blocks are dropped, and `truncated` reports that.
 * @param {Array<Record<string, any>>} nativeMessages
 * @param {number} [maxChars]
 * @returns {{ blocks: string[], truncated: boolean, totalChars: number, keptChars: number }}
 */
export function collectPreservedSystemContext(nativeMessages, maxChars = DEFAULT_PRESERVED_CONTEXT_MAX_CHARS) {
    const budget = Math.max(0, Math.floor(Number.isFinite(Number(maxChars)) ? Number(maxChars) : DEFAULT_PRESERVED_CONTEXT_MAX_CHARS));
    const blocks = [];
    let totalChars = 0;
    let keptChars = 0;
    for (const msg of Array.isArray(nativeMessages) ? nativeMessages : []) {
        if (!msg || msg.role !== 'system') continue;
        const text =
            typeof msg.content === 'string'
                ? msg.content.trim()
                : Array.isArray(msg.content)
                  ? msg.content.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('\n').trim()
                  : '';
        if (!text || text.startsWith('=== TIER 0:') || text.startsWith('=== TIER 1:') || text.startsWith('=== TIER 3:')) {
            continue;
        }
        totalChars += text.length;
        const room = budget - keptChars;
        if (room <= 0) continue;
        const kept = text.length > room ? text.slice(0, room) : text;
        blocks.push(kept);
        keptChars += kept.length;
    }
    return { blocks, truncated: keptChars < totalChars, totalChars, keptChars };
}

/**
 * Returns only the preserved blocks (see `collectPreservedSystemContext`).
 * @param {Array<Record<string, any>>} nativeMessages
 * @param {number} [maxChars]
 * @returns {string[]}
 */
export function extractPreservedSystemContext(nativeMessages, maxChars = DEFAULT_PRESERVED_CONTEXT_MAX_CHARS) {
    return collectPreservedSystemContext(nativeMessages, maxChars).blocks;
}
