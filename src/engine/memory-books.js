/**
 * @fileoverview Per-Character Evolving Memory Books & Information Asymmetry Engine (SPEC §3.5, §4.3).
 * Strict rule: an NPC's knowledge scope contains ONLY public world knowledge plus that NPC's own
 * `knownFacts` and `episodicHistory`. Secrets (`secretsHeld`) and other NPCs' private facts NEVER leak.
 */

import {
    compareCodePoint,
    isSafeIdentifier,
    normalizeNpcStatus,
    sanitizeMediaUrl,
    toSafeSlug,
} from '../state/constants.js';

export const DEFAULT_MAX_EPISODIC_ENTRIES = 12;

/**
 * @typedef {Object} NpcMemoryBook
 * @property {string} npcId
 * @property {string} name
 * @property {string} role
 * @property {string | null} factionId
 * @property {string | null} currentNodeId
 * @property {'alive'|'injured'|'missing'|'imprisoned'|'dead'|'unknown'} status
 * @property {string | null} [portraitUrl]
 * @property {{ trust: number, fear: number, affinity: number, debts: string[] }} relationship
 * @property {string[]} knownFacts
 * @property {string[]} secretsHeld
 * @property {Array<{ day: number, summary: string }>} episodicHistory
 */

/**
 * Clamps a relationship score to [-100, 100].
 * @param {unknown} val
 * @param {number} [fallback]
 * @returns {number}
 */
export function clampRelationshipScore(val, fallback = 0) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
    return Math.max(-100, Math.min(100, Math.round(val)));
}

/**
 * Derives a coarse epoch-locked stance label from relationship numbers (R1).
 * @param {{ trust?: number, fear?: number, affinity?: number }} [rel]
 * @returns {'devoted'|'warm'|'neutral'|'wary'|'hostile'}
 */
export function computeRelationshipBand(rel = {}) {
    const trust = clampRelationshipScore(rel?.trust, 0);
    const affinity = clampRelationshipScore(rel?.affinity, 0);
    const fear = clampRelationshipScore(rel?.fear, 0);
    const composite = Math.round((trust + affinity) / 2 - Math.max(0, fear) * 0.25);
    if (composite >= 60) return 'devoted';
    if (composite >= 20) return 'warm';
    if (composite > -20) return 'neutral';
    if (composite > -60) return 'wary';
    return 'hostile';
}

/**
 * Normalizes a string array with deduplication.
 * @param {unknown} list
 * @param {number} [maxItems]
 * @returns {string[]}
 */
function uniqueStrings(list, maxItems = 40) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const entry of list) {
        if (typeof entry !== 'string') continue;
        const s = entry.trim().slice(0, 260);
        if (!s || seen.has(s.toLowerCase())) continue;
        seen.add(s.toLowerCase());
        out.push(s);
        if (out.length >= maxItems) break;
    }
    return out;
}

/**
 * Creates a strictly normalized NpcMemoryBook matching SPEC §3.5.
 * Preserves validated `portraitUrl` and maps NPC status synonyms safely (B9, B10, S1, S4).
 * @param {Record<string, any>} raw
 * @returns {NpcMemoryBook}
 */
export function createNpcMemoryBook(raw = {}) {
    const name = String(raw.name ?? raw.npcId ?? 'Unnamed NPC').trim().slice(0, 80) || 'Unnamed NPC';
    const rawId = typeof raw.npcId === 'string' ? raw.npcId.trim() : '';
    const npcId =
        (isSafeIdentifier(rawId) ? rawId : '') ||
        toSafeSlug(name, 'npc_') ||
        'npc_cast';
    const rel = raw.relationship && typeof raw.relationship === 'object' ? raw.relationship : {};
    const status = normalizeNpcStatus(raw.status) ?? 'alive';
    const portraitUrl = sanitizeMediaUrl(raw.portraitUrl);
    const history = Array.isArray(raw.episodicHistory)
        ? raw.episodicHistory
              .filter((e) => e && typeof e === 'object' && typeof e.summary === 'string' && e.summary.trim())
              .map((e) => ({
                  day: Math.max(1, Math.floor(Number(e.day ?? 1))),
                  summary: String(e.summary).trim().slice(0, 240),
              }))
        : [];

    const rawFaction = typeof raw.factionId === 'string' ? raw.factionId.trim() : '';
    const rawNode = typeof raw.currentNodeId === 'string' ? raw.currentNodeId.trim() : '';

    return {
        npcId,
        name,
        role: String(raw.role ?? '').trim().slice(0, 80),
        factionId: isSafeIdentifier(rawFaction) ? rawFaction : null,
        currentNodeId: isSafeIdentifier(rawNode) ? rawNode : null,
        status,
        portraitUrl,
        relationship: {
            trust: clampRelationshipScore(rel.trust, 0),
            fear: clampRelationshipScore(rel.fear, 0),
            affinity: clampRelationshipScore(rel.affinity, 0),
            debts: uniqueStrings(rel.debts, 12),
        },
        knownFacts: uniqueStrings(raw.knownFacts, 40),
        secretsHeld: uniqueStrings(raw.secretsHeld, 20),
        episodicHistory: history,
    };
}

/**
 * Adds a deduplicated fact strictly to a single NPC's `knownFacts`.
 * @param {NpcMemoryBook} book
 * @param {string} fact
 * @returns {NpcMemoryBook}
 */
export function addKnownFact(book, fact) {
    const next = structuredClone(book);
    const cleaned = String(fact ?? '').trim().slice(0, 260);
    if (!cleaned) return next;
    if (!next.knownFacts.some((f) => f.toLowerCase() === cleaned.toLowerCase())) {
        next.knownFacts.push(cleaned);
    }
    return next;
}

/**
 * Adds a private secret strictly to `secretsHeld` (never exposed to Tier 1 or other NPCs).
 * @param {NpcMemoryBook} book
 * @param {string} secret
 * @returns {NpcMemoryBook}
 */
export function addSecretHeld(book, secret) {
    const next = structuredClone(book);
    const cleaned = String(secret ?? '').trim().slice(0, 260);
    if (!cleaned) return next;
    if (!next.secretsHeld.some((s) => s.toLowerCase() === cleaned.toLowerCase())) {
        next.secretsHeld.push(cleaned);
    }
    return next;
}

/**
 * Compresses oldest episodic entries when `episodicHistory.length > maxEntries` (SPEC §4.3).
 * Preserves the newest `(maxEntries - 1)` entries verbatim and folds overflow into entry 0.
 * @param {NpcMemoryBook} book
 * @param {number} [maxEntries]
 * @returns {NpcMemoryBook}
 */
export function compressEpisodicHistory(book, maxEntries = DEFAULT_MAX_EPISODIC_ENTRIES) {
    const next = structuredClone(book);
    const limit = Math.max(3, Math.floor(maxEntries));
    if (!Array.isArray(next.episodicHistory) || next.episodicHistory.length <= limit) {
        return next;
    }
    const keepCount = limit - 1;
    const overflow = next.episodicHistory.slice(0, next.episodicHistory.length - keepCount);
    const recent = next.episodicHistory.slice(-keepCount);
    const firstDay = overflow[0]?.day ?? 1;
    const lastDay = overflow[overflow.length - 1]?.day ?? firstDay;
    const foldedText = overflow
        .map((e) => e.summary.replace(/\.+$/, ''))
        .join('; ')
        .slice(0, 230);

    next.episodicHistory = [
        {
            day: firstDay,
            summary: `[Earlier Days ${firstDay}-${lastDay}]: ${foldedText}.`,
        },
        ...recent,
    ];
    return next;
}

/**
 * Applies a validated NPC delta to a single NPC Memory Book immutably.
 * @param {NpcMemoryBook} book
 * @param {Record<string, any>} npcDelta
 * @param {number} [day]
 * @returns {NpcMemoryBook}
 */
export function applyNpcDeltaToBook(book, npcDelta, day = 1) {
    let next = createNpcMemoryBook(book);
    next.relationship.trust = clampRelationshipScore(next.relationship.trust + Number(npcDelta.trustDelta ?? 0));
    next.relationship.fear = clampRelationshipScore(next.relationship.fear + Number(npcDelta.fearDelta ?? 0));
    next.relationship.affinity = clampRelationshipScore(
        next.relationship.affinity + Number(npcDelta.affinityDelta ?? 0),
    );
    if (npcDelta.addedFact) {
        next = addKnownFact(next, npcDelta.addedFact);
    }
    const normalizedStatus = normalizeNpcStatus(npcDelta.newStatus);
    if (normalizedStatus) {
        next.status = normalizedStatus;
    }
    const summaryText = String(npcDelta.summary || npcDelta.addedFact || '').trim();
    if (summaryText) {
        next.episodicHistory.push({ day: Math.max(1, Math.floor(day)), summary: summaryText.slice(0, 240) });
    }
    return compressEpisodicHistory(next);
}

/**
 * Folds mid-epoch volatile NPC stubs and notes into persistent `campaign.npcs` Memory Books
 * during an Epoch Flush, preserving strict per-NPC information asymmetry and portraits.
 * @param {Record<string, NpcMemoryBook>} npcsMap
 * @param {Array<Record<string, any>>} volatileDeltas
 * @param {{ day?: number, currentNodeId?: string | null, maxEpisodic?: number }} [context]
 * @returns {{ updatedNpcs: Record<string, NpcMemoryBook>, promotedNpcIds: string[] }}
 */
export function foldVolatileDeltasIntoBooks(npcsMap, volatileDeltas = [], context = {}) {
    /** @type {Record<string, NpcMemoryBook>} */
    const updatedNpcs = {};
    for (const [id, rawBook] of Object.entries(npcsMap ?? {})) {
        if (!isSafeIdentifier(id) || !rawBook || typeof rawBook !== 'object') continue;
        const normalized = compressEpisodicHistory(createNpcMemoryBook({ npcId: id, ...rawBook }), context.maxEpisodic);
        updatedNpcs[normalized.npcId] = normalized;
    }

    /** @type {string[]} */
    const promotedNpcIds = [];
    const day = Math.max(1, Math.floor(context.day ?? 1));
    const currentNodeId = context.currentNodeId ?? null;

    for (const entry of volatileDeltas) {
        if (!entry || typeof entry !== 'object' || !isSafeIdentifier(entry.npcId)) continue;
        const npcId = entry.npcId.trim();
        if (entry.kind === 'npc_stub') {
            const existing = Object.hasOwn(updatedNpcs, npcId) ? updatedNpcs[npcId] : null;
            if (!existing) {
                const book = createNpcMemoryBook({
                    npcId,
                    name: entry.name || npcId,
                    role: entry.role || 'Encountered Contact',
                    currentNodeId,
                    knownFacts: entry.addedFact ? [entry.addedFact] : [],
                    episodicHistory: entry.summary ? [{ day, summary: entry.summary }] : [],
                });
                updatedNpcs[book.npcId] = book;
                promotedNpcIds.push(book.npcId);
            } else {
                updatedNpcs[npcId] = applyNpcDeltaToBook(existing, entry, day);
            }
        } else if (entry.kind === 'npc_delta' && Object.hasOwn(updatedNpcs, npcId)) {
            const book = updatedNpcs[npcId];
            const text = String(entry.summary ?? '').trim();
            if (text && !book.episodicHistory.some((h) => h.summary === text)) {
                book.episodicHistory.push({ day, summary: text.slice(0, 240) });
                updatedNpcs[npcId] = compressEpisodicHistory(book, context.maxEpisodic);
            }
        }
    }

    return { updatedNpcs, promotedNpcIds };
}

/**
 * Returns the strict information-asymmetry knowledge scope for a single NPC.
 * Contains ONLY public world facts + that NPC's own `knownFacts` & `episodicHistory`.
 * NEVER includes `secretsHeld` or facts belonging to any other NPC.
 * @param {Record<string, any>} campaign
 * @param {string} npcId
 */
export function getNpcKnowledgeScope(campaign, npcId) {
    if (!isSafeIdentifier(npcId) || !campaign?.npcs || !Object.hasOwn(campaign.npcs, npcId)) {
        return null;
    }
    const raw = campaign.npcs[npcId];
    if (!raw) return null;
    const book = createNpcMemoryBook(raw);
    const publicWorldFacts = Array.isArray(campaign?.memory?.globalChronicle)
        ? campaign.memory.globalChronicle.map((c) => (typeof c === 'string' ? c : c?.summary ?? '')).filter(Boolean)
        : [];
    return {
        npcId: book.npcId,
        name: book.name,
        role: book.role,
        status: book.status,
        relationship: structuredClone(book.relationship),
        publicWorldFacts,
        knownFacts: [...book.knownFacts],
        episodicHistory: structuredClone(book.episodicHistory),
    };
}

/**
 * Sorts NPC Memory Books with Present (current node) first, Nearby (same polity) second, then code-point order.
 * @param {Record<string, any>} campaign
 * @returns {Array<{ book: NpcMemoryBook, proximity: 'present' | 'nearby' | 'distant' }>}
 */
export function listNpcsSortedByProximity(campaign) {
    const currentNodeId = campaign?.world?.map?.currentNodeId ?? null;
    const currentNode = (campaign?.world?.map?.nodes ?? []).find((n) => n.id === currentNodeId);
    const currentPolityId = currentNode?.ownerPolityId ?? null;
    const rankOrder = { present: 0, nearby: 1, distant: 2 };

    return Object.values(campaign?.npcs ?? {})
        .filter((n) => n && typeof n === 'object')
        .map((n) => {
            const book = createNpcMemoryBook(n);
            /** @type {'present' | 'nearby' | 'distant'} */
            let proximity = 'distant';
            if (currentNodeId && book.currentNodeId === currentNodeId) {
                proximity = 'present';
            } else if (currentPolityId && book.factionId === currentPolityId) {
                proximity = 'nearby';
            }
            return { book, proximity };
        })
        .sort((a, b) => {
            const diff = rankOrder[a.proximity] - rankOrder[b.proximity];
            return diff !== 0 ? diff : compareCodePoint(a.book.name, b.book.name);
        });
}
