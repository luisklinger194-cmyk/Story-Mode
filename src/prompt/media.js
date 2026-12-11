/**
 * @fileoverview Optional Media Generation Hooks (NPC Portraits & Map Backdrops via ST `/sd`).
 * Hardened against STscript slash-command injection (S2) and external URL tracking (S4).
 */

import { sanitizeMediaUrl } from '../state/constants.js';

/**
 * Strips STscript syntax (`|`, `{{`, `}}`, `{:`, `:}`, `/`, quotes, newlines) from untrusted
 * narrative/LLM fragments before embedding them in an image prompt (S2).
 * @param {unknown} value
 * @param {number} [maxLen]
 * @returns {string}
 */
export function sanitizeMediaPromptFragment(value, maxLen = 90) {
    if (typeof value !== 'string') return '';
    return value
        .replace(/\{\{[\s\S]*?\}\}/g, ' ')
        .replace(/\{:[\s\S]*?:\}/g, ' ')
        .replace(/[^a-zA-Z0-9 ,.-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}

/**
 * Builds a clean, injection-safe prompt for an NPC portrait grounded in the world genre/tone.
 * @param {Record<string, any>} npcBook
 * @param {Record<string, any>} [worldSeed]
 * @returns {string}
 */
export function buildNpcPortraitPrompt(npcBook, worldSeed = {}) {
    const name = sanitizeMediaPromptFragment(npcBook?.name, 60) || 'traveler';
    const role = sanitizeMediaPromptFragment(npcBook?.role, 60);
    const genre = sanitizeMediaPromptFragment(worldSeed?.genre, 60);
    const tone = sanitizeMediaPromptFragment(worldSeed?.tone, 60);
    const parts = [
        `character portrait of ${name}`,
        role || '',
        genre ? `${genre} setting` : '',
        tone ? `${tone} atmosphere` : '',
        'detailed painterly RPG portrait, dramatic lighting, head and shoulders',
    ];
    return parts.filter(Boolean).join(', ');
}

/**
 * Builds a clean, injection-safe prompt for a regional RPG world map backdrop.
 * @param {Record<string, any>} [worldSeed]
 * @param {Record<string, any> | null} [activeNode]
 * @returns {string}
 */
export function buildMapBackdropPrompt(worldSeed = {}, activeNode = null) {
    const region = sanitizeMediaPromptFragment(activeNode?.region, 60);
    const genre = sanitizeMediaPromptFragment(worldSeed?.genre, 60);
    const parts = [
        'top-down illustrated cartography parchment map backdrop',
        region ? `${region} region` : '',
        genre ? `${genre} world` : '',
        'wide landscape framing, muted dark slate ink tones, subtle compass lines, no text labels',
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
        const safeUrl = sanitizeMediaUrl(url);
        if (safeUrl) {
            return { ok: true, imageUrl: safeUrl, prompt };
        }
        return { ok: false, error: 'SillyTavern Image Generation returned no safe image URL.' };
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
        const safeUrl = sanitizeMediaUrl(url);
        if (safeUrl) {
            return { ok: true, imageUrl: safeUrl, prompt };
        }
        return { ok: false, error: 'SillyTavern Image Generation returned no safe image URL.' };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}
