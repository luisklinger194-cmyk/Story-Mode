/**
 * @fileoverview Per-Character Evolving Memory Books & Information Asymmetry Engine (SPEC §3.5, §4.3).
 * Strict rule: an NPC's knowledge scope contains ONLY public world knowledge plus that NPC's own
 * `knownFacts` and `episodicHistory`. Secrets (`secretsHeld`) and other NPCs' private facts NEVER leak.
 */

const VALID_STATUSES = new Set(['alive', 'injured', 'missing', 'imprisoned', 'dead', 'unknown']);
export const DEFAULT_MAX_EPISODIC_ENTRIES = 12;

/**
 * @typedef {Object} NpcMemoryBook
 * @property {string} npcId
 * @property {string} name
 * @property {string} role
 * @property {string | null} factionId
 * @property {string | null} currentNodeId
 * @property {'alive'|'injured'|'missing'|'imprisoned'|'dead'|'unknown'} status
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
function clampRel(val, fallback = 0) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
    return Math.max(-100, Math.min(100, Math.round(val)));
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
 * @param {Record<string, any>} raw
 * @returns {NpcMemoryBook}
 */
export function createNpcMemoryBook(raw = {}) {
    const name = String(raw.name ?? raw.npcId ?? 'Unnamed NPC').trim().slice(0, 80) || 'Unnamed NPC';
    const npcId =
        String(raw.npcId ?? '').trim().slice(0, 80) ||
        `npc_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'cast'}`;
    const rel = raw.relationship && typeof raw.relationship === 'object' ? raw.relationship : {};
    const status = VALID_STATUSES.has(raw.status) ? raw.status : 'alive';
    const history = Array.isArray(raw.episodicHistory)
        ? raw.episodicHistory
              .filter((e) => e && typeof e === 'object' && typeof e.summary === 'string' && e.summary.trim())
              .map((e) => ({
                  day: Math.max(1, Math.floor(Number(e.day ?? 1))),
                  summary: String(e.summary).trim().slice(0, 240),
              }))
        : [];

    return {
        npcId,
        name,
        role: String(raw.role ?? '').trim().slice(0, 80),
        factionId: typeof raw.factionId === 'string' && raw.factionId.trim() ? raw.factionId.trim() : null,
        currentNodeId:
            typeof raw.currentNodeId === 'string' && raw.currentNodeId.trim()
                ? raw.currentNodeId.trim()
                : null,
        status: /** @type {NpcMemoryBook['status']} */ (status),
        relationship: {
            trust: clampRel(rel.trust, 0),
            fear: clampRel(rel.fear, 0),
            affinity: clampRel(rel.affinity, 0),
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
    next.relationship.trust = clampRel(next.relationship.trust + Number(npcDelta.trustDelta ?? 0));
    next.relationship.fear = clampRel(next.relationship.fear + Number(npcDelta.fearDelta ?? 0));
    next.relationship.affinity = clampRel(
        next.relationship.affinity + Number(npcDelta.affinityDelta ?? 0),
    );
    if (npcDelta.addedFact) {
        next = addKnownFact(next, npcDelta.addedFact);
    }
    if (npcDelta.newStatus && VALID_STATUSES.has(npcDelta.newStatus)) {
        next.status = /** @type {NpcMemoryBook['status']} */ (npcDelta.newStatus);
    }
    const summaryText = String(npcDelta.summary || npcDelta.addedFact || '').trim();
    if (summaryText) {
        next.episodicHistory.push({ day: Math.max(1, Math.floor(day)), summary: summaryText.slice(0, 240) });
    }
    return compressEpisodicHistory(next);
}

/**
 * Folds mid-epoch volatile NPC stubs and notes into persistent `campaign.npcs` Memory Books
 * during an Epoch Flush, preserving strict per-NPC information asymmetry.
 * @param {Record<string, NpcMemoryBook>} npcsMap
 * @param {Array<Record<string, any>>} volatileDeltas
 * @param {{ day?: number, currentNodeId?: string | null, maxEpisodic?: number }} [context]
 * @returns {{ updatedNpcs: Record<string, NpcMemoryBook>, promotedNpcIds: string[] }}
 */
export function foldVolatileDeltasIntoBooks(npcsMap, volatileDeltas = [], context = {}) {
    /** @type {Record<string, NpcMemoryBook>} */
    const updatedNpcs = {};
    for (const [id, rawBook] of Object.entries(npcsMap ?? {})) {
        if (!rawBook || typeof rawBook !== 'object') continue;
        updatedNpcs[id] = compressEpisodicHistory(createNpcMemoryBook(rawBook), context.maxEpisodic);
    }

    /** @type {string[]} */
    const promotedNpcIds = [];
    const day = Math.max(1, Math.floor(context.day ?? 1));
    const currentNodeId = context.currentNodeId ?? null;

    for (const entry of volatileDeltas) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.kind === 'npc_stub' && entry.npcId) {
            const existing = updatedNpcs[entry.npcId];
            if (!existing) {
                const book = createNpcMemoryBook({
                    npcId: entry.npcId,
                    name: entry.name || entry.npcId,
                    role: entry.role || 'Encountered Contact',
                    currentNodeId,
                    knownFacts: entry.addedFact ? [entry.addedFact] : [],
                    episodicHistory: entry.summary ? [{ day, summary: entry.summary }] : [],
                });
                updatedNpcs[book.npcId] = book;
                promotedNpcIds.push(book.npcId);
            } else {
                updatedNpcs[entry.npcId] = applyNpcDeltaToBook(existing, entry, day);
            }
        } else if (entry.kind === 'npc_delta' && entry.npcId && updatedNpcs[entry.npcId]) {
            const book = updatedNpcs[entry.npcId];
            const text = String(entry.summary ?? '').trim();
            if (text && !book.episodicHistory.some((h) => h.summary === text)) {
                book.episodicHistory.push({ day, summary: text.slice(0, 240) });
                updatedNpcs[entry.npcId] = compressEpisodicHistory(book, context.maxEpisodic);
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
    const raw = campaign?.npcs?.[npcId];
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
 * Sorts NPC Memory Books with Present (current node) first, Nearby (same polity) second, then alphabetically.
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
            return diff !== 0 ? diff : a.book.name.localeCompare(b.book.name);
        });
}
