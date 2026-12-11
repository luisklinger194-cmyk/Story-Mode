/**
 * @fileoverview Sole SillyTavern integration boundary for st-adventure-mode.
 * All access to SillyTavern globals, events, persistence, streaming/raw generation APIs,
 * and host DOM anchors MUST live exclusively in this module.
 */

import { EXTENSION_KEY, sanitizeMediaUrl } from './state/constants.js';

export { EXTENSION_KEY };

/**
 * Canonical SillyTavern lifecycle events consumed by st-adventure-mode.
 * @readonly
 * @enum {string}
 */
export const ST_EVENTS = Object.freeze({
    APP_READY: 'APP_READY',
    APP_INITIALIZED: 'APP_INITIALIZED',
});

/**
 * Sanitizes untrusted prompt text before embedding it inside an STscript `/sd` command (S2).
 * Neutralizes pipes (`|`), macros (`{{...}}`), closures (`{:...:}`), slash commands, quotes, and newlines.
 * @param {unknown} prompt
 * @returns {string}
 */
export function sanitizeSlashCommandPrompt(prompt) {
    return String(prompt ?? '')
        .replace(/\{\{[\s\S]*?\}\}/g, ' ')
        .replace(/\{:[\s\S]*?:\}/g, ' ')
        .replace(/[|{}[\]\\/`"';\r\n\t]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 480);
}

/**
 * Builds a safe `/sd quiet=true` slash command string without invalid `mode=` named args (S2).
 * @param {string} prompt
 * @param {'portrait' | 'background'} [mode]
 * @returns {string}
 */
export function buildSafeSdCommand(prompt, mode = 'background') {
    const clean = sanitizeSlashCommandPrompt(prompt);
    const framing = mode === 'portrait' ? 'vertical portrait framing' : 'wide landscape framing';
    const finalPrompt = clean ? `${clean}, ${framing}` : framing;
    return `/sd quiet=true ${finalPrompt}`;
}

/**
 * Escapes HTML special characters and applies minimal safe prose formatting (paragraphs, bold, italic).
 * @param {string} text
 * @returns {string}
 */
export function formatSafeFallbackHtml(text) {
    const escaped = String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    const blocks = escaped.split(/\n{2,}/).filter((b) => b.trim().length > 0);
    if (blocks.length === 0) return '';
    return blocks
        .map((block) => {
            const styled = block
                .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
                .replace(/\*([^*]+)\*/g, '<em>$1</em>')
                .replace(/\n/g, '<br>');
            return `<p>${styled}</p>`;
        })
        .join('');
}

/** Resolves SillyTavern's context object safely without crashing outside ST. */
function resolveLiveSTContext() {
    const st = globalThis?.SillyTavern;
    return st && typeof st.getContext === 'function' ? (st.getContext() ?? null) : null;
}

/**
 * Resolves an event name against ST's eventTypes / deprecated event_types map.
 * @param {Record<string, any> | null} ctx
 * @param {string} eventKey
 * @returns {string}
 */
function resolveEventName(ctx, eventKey) {
    const map = ctx?.eventTypes ?? ctx?.event_types ?? null;
    if (map && typeof map[eventKey] === 'string') return map[eventKey];
    return eventKey.toLowerCase();
}

/**
 * Consumes a SillyTavern service response (either extracted data object or async stream factory).
 * @param {any} result
 * @param {(partialText: string) => void} [onToken]
 * @returns {Promise<string>}
 */
async function consumeServiceResult(result, onToken) {
    if (typeof result === 'function') {
        let finalText = '';
        for await (const chunk of result()) {
            const text = typeof chunk?.text === 'string' ? chunk.text : String(chunk ?? '');
            finalText = text;
            onToken?.(finalText);
        }
        return finalText;
    }
    if (typeof result === 'string') {
        onToken?.(result);
        return result;
    }
    const content = typeof result?.content === 'string' ? result.content : String(result?.text ?? '');
    onToken?.(content);
    return content;
}

/**
 * Flattens ChatCompletion messages (including Anthropic structured content arrays) into plain text.
 * @param {Array<Record<string, any>>} messages
 */
function flattenMessagesToPlain(messages) {
    const textOf = (content) => {
        if (typeof content === 'string') return content;
        if (Array.isArray(content)) return content.map((p) => String(p?.text ?? '')).join('\n');
        return String(content ?? '');
    };
    const systemParts = [];
    const dialogueParts = [];
    for (const m of messages) {
        const txt = textOf(m.content);
        if (m.role === 'system') systemParts.push(txt);
        else dialogueParts.push(`${m.role === 'user' ? 'Player' : 'Game Master'}: ${txt}`);
    }
    return {
        systemPrompt: systemParts.join('\n\n'),
        prompt: dialogueParts.join('\n\n') || 'Begin the adventure.',
    };
}

/**
 * Creates a SillyTavern bridge wrapping either a live ST runtime or an injected mock adapter.
 * @param {Record<string, any> | null} [adapterOverride]
 */
export function createSTBridge(adapterOverride = null) {
    if (adapterOverride) return adapterOverride;

    /** @type {Record<string, any>} */
    const fallbackSettings = {};

    return {
        isConnected() {
            return resolveLiveSTContext() !== null;
        },

        on(eventKey, handler) {
            const ctx = resolveLiveSTContext();
            const bus = ctx?.eventSource;
            if (!bus || typeof bus.on !== 'function') return () => {};
            const resolved = resolveEventName(ctx, eventKey);
            bus.on(resolved, handler);
            return () => {
                if (typeof bus.removeListener === 'function') bus.removeListener(resolved, handler);
                else if (typeof bus.off === 'function') bus.off(resolved, handler);
            };
        },

        off(eventKey, handler) {
            const ctx = resolveLiveSTContext();
            const bus = ctx?.eventSource;
            if (!bus) return;
            const resolved = resolveEventName(ctx, eventKey);
            if (typeof bus.removeListener === 'function') bus.removeListener(resolved, handler);
            else if (typeof bus.off === 'function') bus.off(resolved, handler);
        },

        getExtensionSettings() {
            const ctx = resolveLiveSTContext();
            return ctx?.extensionSettings ?? ctx?.extension_settings ?? fallbackSettings;
        },

        saveSettingsDebounced() {
            const ctx = resolveLiveSTContext();
            if (typeof ctx?.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
        },

        getMainApi() {
            const ctx = resolveLiveSTContext();
            return typeof ctx?.mainApi === 'string' ? ctx.mainApi : 'openai';
        },

        /**
         * Enabled members of an active ST group chat if available, or an empty list.
         * @returns {Array<{ name: string, avatar: string }>}
         */
        getGroupMembers() {
            const ctx = resolveLiveSTContext();
            if (!ctx?.groupId || !Array.isArray(ctx.groups) || !Array.isArray(ctx.characters)) return [];
            const group = ctx.groups.find((g) => String(g?.id) === String(ctx.groupId));
            if (!group || !Array.isArray(group.members)) return [];
            const disabled = new Set(Array.isArray(group.disabled_members) ? group.disabled_members : []);
            return group.members
                .filter((avatar) => !disabled.has(avatar))
                .map((avatar) => ctx.characters.find((c) => c?.avatar === avatar))
                .filter((c) => c && typeof c.name === 'string' && c.name.trim())
                .map((c) => ({ name: c.name.trim(), avatar: String(c.avatar) }));
        },

        /**
         * Streams or fetches a multi-turn narrator completion directly through SillyTavern's
         * active API connection or an optional Connection Manager profile — completely independent
         * of SillyTavern's character chat UI.
         * @param {Object} req
         * @param {Array<Record<string, any>>} req.messages
         * @param {number} [req.maxTokens]
         * @param {boolean} [req.stream]
         * @param {string} [req.connectionProfile]
         * @param {AbortSignal} [req.signal]
         * @param {(partialText: string) => void} [req.onToken]
         * @returns {Promise<string>}
         */
        async streamChatCompletion(req) {
            const ctx = resolveLiveSTContext();
            if (!ctx) throw new Error('SillyTavern context unavailable for narration.');
            const messages = Array.isArray(req.messages) ? req.messages : [];
            const maxTokens =
                typeof req.maxTokens === 'number' && Number.isFinite(req.maxTokens)
                    ? Math.max(128, Math.min(8192, Math.floor(req.maxTokens)))
                    : 1024;
            const stream = req.stream !== false;

            // 1. Explicit Connection Manager profile override
            if (
                req.connectionProfile &&
                ctx.ConnectionManagerRequestService &&
                typeof ctx.ConnectionManagerRequestService.sendRequest === 'function'
            ) {
                const res = await ctx.ConnectionManagerRequestService.sendRequest(
                    req.connectionProfile,
                    messages,
                    maxTokens,
                    { stream, signal: req.signal ?? null, includePreset: true, includeInstruct: true },
                );
                return consumeServiceResult(res, req.onToken);
            }

            const mainApi = typeof ctx.mainApi === 'string' ? ctx.mainApi : 'openai';

            // 2. Active SillyTavern Chat Completion API
            if (mainApi === 'openai' && ctx.ChatCompletionService && typeof ctx.ChatCompletionService.processRequest === 'function') {
                const oai = ctx.chatCompletionSettings ?? {};
                const model =
                    typeof ctx.getChatCompletionModel === 'function'
                        ? ctx.getChatCompletionModel()
                        : (oai.openai_model || oai.claude_model || oai.openrouter_model || undefined);
                const presetName = ctx.getPresetManager?.('openai')?.getSelectedPresetName?.() ?? null;
                const payload = {
                    stream,
                    messages,
                    model,
                    chat_completion_source: oai.chat_completion_source,
                    max_tokens: maxTokens,
                    temperature: typeof oai.temp_openai === 'number' ? oai.temp_openai : undefined,
                };
                const res = await ctx.ChatCompletionService.processRequest(
                    payload,
                    { presetName },
                    true,
                    req.signal ?? null,
                );
                return consumeServiceResult(res, req.onToken);
            }

            // 3. Active SillyTavern Text Completion API
            if (
                mainApi === 'textgenerationwebui' &&
                ctx.TextCompletionService &&
                typeof ctx.TextCompletionService.processRequest === 'function'
            ) {
                const tg = ctx.textCompletionSettings ?? {};
                const flat = flattenMessagesToPlain(messages);
                const prompt = flat.systemPrompt ? `${flat.systemPrompt}\n\n${flat.prompt}\n\nGame Master:` : `${flat.prompt}\n\nGame Master:`;
                const presetName = ctx.getPresetManager?.('textgenerationwebui')?.getSelectedPresetName?.() ?? null;
                const res = await ctx.TextCompletionService.processRequest(
                    {
                        stream,
                        prompt,
                        max_tokens: maxTokens,
                        api_type: tg.type,
                    },
                    { presetName },
                    true,
                    req.signal ?? null,
                );
                return consumeServiceResult(res, req.onToken);
            }

            // 4. Universal fallback via generateRaw
            if (typeof ctx.generateRaw === 'function') {
                const flat = flattenMessagesToPlain(messages);
                const output = await ctx.generateRaw({
                    prompt: flat.prompt,
                    systemPrompt: flat.systemPrompt,
                    responseLength: maxTokens,
                });
                const text = typeof output === 'string' ? output : String(output ?? '');
                req.onToken?.(text);
                return text;
            }

            throw new Error('No SillyTavern generation service is available. Check your API Connections.');
        },

        async generateRaw(req) {
            const ctx = resolveLiveSTContext();
            if (!ctx) throw new Error('SillyTavern context unavailable for generateRaw.');
            const maxTokens =
                typeof req.maxTokens === 'number' && Number.isFinite(req.maxTokens)
                    ? Math.max(128, Math.min(8192, Math.floor(req.maxTokens)))
                    : 1024;
            if (
                req.connectionProfile &&
                ctx.ConnectionManagerRequestService &&
                typeof ctx.ConnectionManagerRequestService.sendRequest === 'function'
            ) {
                const messages = [];
                if (req.systemPrompt) messages.push({ role: 'system', content: req.systemPrompt });
                messages.push({ role: 'user', content: req.prompt });
                const result = await ctx.ConnectionManagerRequestService.sendRequest(
                    req.connectionProfile,
                    messages,
                    maxTokens,
                    { stream: false, signal: req.signal },
                );
                return typeof result === 'string' ? result : (result?.content ?? '');
            }
            if (typeof ctx.generateRaw !== 'function') {
                throw new Error('SillyTavern generateRaw API unavailable.');
            }
            const mainApi = typeof ctx.mainApi === 'string' ? ctx.mainApi : 'openai';
            const payload = {
                prompt: req.prompt,
                systemPrompt: req.systemPrompt ?? '',
                responseLength: maxTokens,
                ...(req.jsonSchema && mainApi === 'openai'
                    ? { jsonSchema: { ...req.jsonSchema, returnInvalid: true } }
                    : {}),
            };
            const output = await ctx.generateRaw(payload);
            return typeof output === 'string' ? output : String(output ?? '');
        },

        detectCacheControlMode() {
            const ctx = resolveLiveSTContext();
            const oai = ctx?.chatCompletionSettings;
            const source = String(oai?.chat_completion_source ?? '').toLowerCase();
            if (source === 'claude' || source === 'anthropic') return 'anthropic';
            const model = String(oai?.openrouter_model ?? oai?.claude_model ?? '').toLowerCase();
            if (source === 'openrouter' && model.includes('claude')) return 'anthropic';
            return 'none';
        },

        listConnectionProfiles() {
            const ctx = resolveLiveSTContext();
            const settings = ctx?.extensionSettings ?? ctx?.extension_settings;
            const profiles = settings?.connectionManager?.profiles;
            if (!Array.isArray(profiles)) return [];
            return profiles
                .filter((p) => p && typeof p === 'object' && p.id)
                .map((p) => ({
                    id: String(p.id),
                    name: String(p.name || p.id),
                    api: String(p.api || ''),
                    model: String(p.model || ''),
                }));
        },

        async generateImage({ prompt, mode = 'background' }) {
            const ctx = resolveLiveSTContext();
            if (!ctx || typeof ctx.executeSlashCommandsWithOptions !== 'function') return null;
            const cmd = buildSafeSdCommand(prompt, mode);
            const result = await ctx.executeSlashCommandsWithOptions(cmd);
            const pipe = typeof result === 'string' ? result : result?.pipe;
            return sanitizeMediaUrl(pipe);
        },

        formatMessageHtml(text) {
            const libs = globalThis?.SillyTavern?.libs;
            if (libs?.showdown?.Converter && libs?.DOMPurify?.sanitize) {
                try {
                    const conv = new libs.showdown.Converter({ simpleLineBreaks: true, strikethrough: true });
                    return libs.DOMPurify.sanitize(conv.makeHtml(String(text ?? '')));
                } catch {
                    // Fall through to safe HTML formatter
                }
            }
            return formatSafeFallbackHtml(text);
        },

        /** Closes any unpinned open SillyTavern top-bar drawers when entering Story Mode. */
        closeOpenSTDrawers() {
            if (typeof document === 'undefined') return;
            const openDrawers = document.querySelectorAll('#top-settings-holder .openDrawer:not(.pinnedOpen)');
            for (const drawer of openDrawers) {
                const toggle = drawer.parentElement?.querySelector('.drawer-toggle');
                if (toggle instanceof HTMLElement) toggle.click();
            }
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
}

export { createMockSTAdapter } from './st-mock-adapter.js';
