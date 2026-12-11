/**
 * @fileoverview In-memory mock SillyTavern adapter for Vitest and standalone mobile-harness.html.
 * Implements the standalone STBridge contract including streaming chat completions,
 * connection profiles, and simulated SillyTavern top-bar / extension settings DOM anchors.
 */

import { formatSafeFallbackHtml } from './st-bridge.js';

/**
 * Creates an isolated in-memory SillyTavern mock adapter.
 * @param {Object} [options]
 * @param {Record<string, any>} [options.extensionSettings]
 * @param {'anthropic' | 'none'} [options.cacheControlMode]
 * @param {(req: Record<string, any>) => Promise<string>} [options.generateRaw]
 * @param {(req: Record<string, any>) => Promise<string>} [options.streamChatCompletion]
 * @param {Array<{ id: string, name: string, api?: string, model?: string }>} [options.connectionProfiles]
 * @param {string} [options.mainApi]
 * @param {(req: Record<string, any>) => Promise<string | null>} [options.generateImage]
 */
export function createMockSTAdapter(options = {}) {
    /** @type {Map<string, Set<Function>>} */
    const listeners = new Map();

    let generateRawImpl =
        options.generateRaw ??
        (async () => JSON.stringify({ resourceDeltas: {}, summary: 'No changes.' }));

    let streamChatImpl =
        options.streamChatCompletion ??
        (async (req) => {
            const reply = 'Lantern light shimmers across the wet cobblestones as the story unfolds.';
            if (typeof req.onToken === 'function') req.onToken(reply);
            return reply;
        });

    const connectionProfiles = Array.isArray(options.connectionProfiles)
        ? [...options.connectionProfiles]
        : [
              { id: 'prof_narrator_claude', name: 'Narrator (Claude Sonnet)', api: 'openrouter', model: 'claude-sonnet' },
              { id: 'prof_fast_sidecar', name: 'Fast Sidecar (Flash / Haiku)', api: 'openrouter', model: 'haiku' },
              { id: 'prof_local_8b', name: 'Local Compactor (Llama 8B)', api: 'koboldcpp', model: 'llama-8b' },
          ];
    let mainApi = typeof options.mainApi === 'string' ? options.mainApi : 'openai';
    let generateImageImpl = options.generateImage ?? null;

    const state = {
        extensionSettings: options.extensionSettings ? { ...options.extensionSettings } : {},
        generateRawLog: /** @type {Array<Record<string, any>>} */ ([]),
        streamCompletionLog: /** @type {Array<Record<string, any>>} */ ([]),
        saveSettingsCount: 0,
        closedDrawersCount: 0,
    };

    const adapter = {
        state,
        setGenerateRawImpl(fn) {
            generateRawImpl = fn;
        },
        setStreamChatImpl(fn) {
            streamChatImpl = fn;
        },
        setGenerateImageImpl(fn) {
            generateImageImpl = fn;
        },
        setMainApi(api) {
            mainApi = String(api || 'openai');
        },
        getMainApi() {
            return mainApi;
        },
        isConnected() {
            return true;
        },
        on(eventKey, handler) {
            if (!listeners.has(eventKey)) listeners.set(eventKey, new Set());
            listeners.get(eventKey)?.add(handler);
            return () => adapter.off(eventKey, handler);
        },
        off(eventKey, handler) {
            listeners.get(eventKey)?.delete(handler);
        },
        async emit(eventKey, ...args) {
            const set = listeners.get(eventKey);
            if (!set) return;
            for (const fn of [...set]) await fn(...args);
        },
        getExtensionSettings() {
            return state.extensionSettings;
        },
        saveSettingsDebounced() {
            state.saveSettingsCount += 1;
        },
        async streamChatCompletion(req) {
            state.streamCompletionLog.push({
                messages: structuredClone(req.messages ?? []),
                connectionProfile: req.connectionProfile ?? '',
                maxTokens: req.maxTokens ?? 1024,
                stream: req.stream !== false,
                hasSignal: Boolean(req.signal),
            });
            return streamChatImpl(req);
        },
        async generateRaw(req) {
            state.generateRawLog.push({
                connectionProfile: req.connectionProfile ?? '',
                systemPrompt: req.systemPrompt ?? '',
                prompt: req.prompt ?? '',
                maxTokens: req.maxTokens ?? 1024,
                hasSignal: Boolean(req.signal),
            });
            return generateRawImpl(req);
        },
        listConnectionProfiles() {
            return [...connectionProfiles];
        },
        async generateImage(req) {
            if (typeof generateImageImpl === 'function') {
                return generateImageImpl(req);
            }
            return null;
        },
        detectCacheControlMode() {
            return options.cacheControlMode ?? 'none';
        },
        formatMessageHtml(text) {
            return formatSafeFallbackHtml(text);
        },
        closeOpenSTDrawers() {
            state.closedDrawersCount += 1;
        },
        getDomAnchors() {
            if (typeof document === 'undefined') {
                return {
                    topSettingsHolder: null,
                    sheld: null,
                    settingsContainer: null,
                };
            }
            return {
                topSettingsHolder: document.getElementById('top-settings-holder'),
                sheld: document.getElementById('sheld'),
                settingsContainer:
                    document.getElementById('extensions_settings2') ?? document.getElementById('extensions_settings'),
            };
        },
    };

    return adapter;
}
