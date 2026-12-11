/**
 * @fileoverview Optional Media Generation Hooks (NPC Portraits & Map Backdrops via ST `/sd`).
 * Fails gracefully when SillyTavern's Image Generation extension is not configured (SPEC §6 Phase 4).
 */

/**
 * Builds a clean prompt for an NPC portrait grounded in the campaign's world genre/tone.
 * @param {Record<string, any>} npcBook
 * @param {Record<string, any>} [worldSeed]
 * @returns {string}
 */
export function buildNpcPortraitPrompt(npcBook, worldSeed = {}) {
    const parts = [
        `character portrait of ${npcBook?.name || 'traveler'}`,
        npcBook?.role ? `${npcBook.role}` : '',
        worldSeed?.genre ? `${worldSeed.genre} setting` : '',
        worldSeed?.tone ? `${worldSeed.tone} atmosphere` : '',
        'detailed painterly RPG portrait, dramatic lighting, head and shoulders',
    ];
    return parts.filter(Boolean).join(', ');
}

/**
 * Builds a clean prompt for a regional RPG world map backdrop.
 * @param {Record<string, any>} [worldSeed]
 * @param {Record<string, any> | null} [activeNode]
 * @returns {string}
 */
export function buildMapBackdropPrompt(worldSeed = {}, activeNode = null) {
    const parts = [
        'top-down illustrated cartography parchment map backdrop',
        activeNode?.region ? `${activeNode.region} region` : '',
        worldSeed?.genre ? `${worldSeed.genre} world` : '',
        'muted dark slate ink tones, subtle compass lines, no text labels',
    ];
    return parts.filter(Boolean).join(', ');
}

/**
 * Requests an optional NPC portrait via the st-bridge `generateImage` adapter. Never throws.
 * @param {Object} params
 * @param {Record<string, any>} params.npcBook
 * @param {Record<string, any>} [params.worldSeed]
 * @param {(req: { prompt: string, mode: 'portrait' | 'background' }) => Promise<string | null>} params.generateImage
 * @returns {Promise<{ ok: true, imageUrl: string, prompt: string } | { ok: false, error: string }>}
 */
export async function requestNpcPortrait({ npcBook, worldSeed = {}, generateImage }) {
    if (typeof generateImage !== 'function') {
        return { ok: false, error: 'Image generation bridge is unavailable.' };
    }
    const prompt = buildNpcPortraitPrompt(npcBook, worldSeed);
    try {
        const url = await generateImage({ prompt, mode: 'portrait' });
        if (typeof url === 'string' && url.trim()) {
            return { ok: true, imageUrl: url.trim(), prompt };
        }
        return { ok: false, error: 'SillyTavern Image Generation returned no image URL.' };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

/**
 * Requests an optional World Map backdrop via the st-bridge `generateImage` adapter. Never throws.
 * @param {Object} params
 * @param {Record<string, any>} [params.worldSeed]
 * @param {Record<string, any> | null} [params.activeNode]
 * @param {(req: { prompt: string, mode: 'portrait' | 'background' }) => Promise<string | null>} params.generateImage
 * @returns {Promise<{ ok: true, imageUrl: string, prompt: string } | { ok: false, error: string }>}
 */
export async function requestMapBackdrop({ worldSeed = {}, activeNode = null, generateImage }) {
    if (typeof generateImage !== 'function') {
        return { ok: false, error: 'Image generation bridge is unavailable.' };
    }
    const prompt = buildMapBackdropPrompt(worldSeed, activeNode);
    try {
        const url = await generateImage({ prompt, mode: 'background' });
        if (typeof url === 'string' && url.trim()) {
            return { ok: true, imageUrl: url.trim(), prompt };
        }
        return { ok: false, error: 'SillyTavern Image Generation returned no image URL.' };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}
