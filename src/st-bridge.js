/**
 * @fileoverview Sole SillyTavern integration boundary for st-adventure-mode.
 * All access to SillyTavern globals, events, persistence, generation APIs,
 * and chat DOM anchors MUST live exclusively in this module.
 */

import { EXTENSION_KEY, sanitizeMediaUrl } from './state/constants.js';

export { EXTENSION_KEY };

/**
 * Mirrors SillyTavern's extension_prompt_types enum (omitted from getContext()).
 * @readonly
 * @enum {number}
 */
export const PROMPT_TYPES = Object.freeze({
    NONE: -1,
    IN_PROMPT: 0,
    IN_CHAT: 1,
    BEFORE_PROMPT: 2,
});

/**
 * Mirrors SillyTavern's extension_prompt_roles enum (omitted from getContext()).
 * @readonly
 * @enum {number}
 */
export const PROMPT_ROLES = Object.freeze({
    SYSTEM: 0,
    USER: 1,
    ASSISTANT: 2,
});

/**
 * Canonical SillyTavern event names consumed by st-adventure-mode.
 * @readonly
 * @enum {string}
 */
export const ST_EVENTS = Object.freeze({
    APP_READY: 'APP_READY',
    GENERATION_STARTED: 'GENERATION_STARTED',
    CHAT_COMPLETION_PROMPT_READY: 'CHAT_COMPLETION_PROMPT_READY',
    MESSAGE_RECEIVED: 'MESSAGE_RECEIVED',
    CHARACTER_MESSAGE_RENDERED: 'CHARACTER_MESSAGE_RENDERED',
    CHAT_CHANGED: 'CHAT_CHANGED',
    MESSAGE_DELETED: 'MESSAGE_DELETED',
    MESSAGE_SWIPED: 'MESSAGE_SWIPED',
    MESSAGE_EDITED: 'MESSAGE_EDITED',
    MESSAGE_UPDATED: 'MESSAGE_UPDATED',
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
 * @typedef {Object} GenerateRawRequest
 * @property {string} prompt
 * @property {string} [systemPrompt]
 * @property {Object} [jsonSchema]
 * @property {string} [connectionProfile]
 * @property {number} [maxTokens]
 * @property {AbortSignal} [signal]
 */

/** Resolves SillyTavern's context object safely without crashing outside ST. */
function resolveLiveSTContext() {
    const st = globalThis?.SillyTavern;
    return st && typeof st.getContext === 'function' ? (st.getContext() ?? null) : null;
}

const FALLBACK_EVENT_NAMES = Object.freeze({ CHAT_CHANGED: 'chat_id_changed' });

/**
 * Resolves an event name against ST's eventTypes / deprecated event_types map.
 * @param {Record<string, any> | null} ctx
 * @param {string} eventKey
 * @returns {string}
 */
function resolveEventName(ctx, eventKey) {
    const map = ctx?.eventTypes ?? ctx?.event_types ?? null;
    if (map && typeof map[eventKey] === 'string') return map[eventKey];
    return FALLBACK_EVENT_NAMES[eventKey] ?? eventKey.toLowerCase();
}

/**
 * Creates a SillyTavern bridge wrapping either a live ST runtime or an injected mock adapter.
 * @param {Record<string, any> | null} [adapterOverride]
 */
export function createSTBridge(adapterOverride = null) {
    if (adapterOverride) return adapterOverride;

    /** @type {Record<string, any>} */
    const fallbackSettings = {};
    /** @type {Record<string, any>} */
    const fallbackMetadata = {};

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

        getChatMetadata() {
            const ctx = resolveLiveSTContext();
            return ctx?.chatMetadata ?? ctx?.chat_metadata ?? fallbackMetadata;
        },

        async saveMetadata() {
            const ctx = resolveLiveSTContext();
            if (typeof ctx?.saveMetadata === 'function') await ctx.saveMetadata();
            else if (typeof ctx?.saveMetadataDebounced === 'function') ctx.saveMetadataDebounced();
        },

        saveMetadataDebounced() {
            const ctx = resolveLiveSTContext();
            if (typeof ctx?.saveMetadataDebounced === 'function') ctx.saveMetadataDebounced();
            else if (typeof ctx?.saveMetadata === 'function') void ctx.saveMetadata();
        },

        getCurrentChatId() {
            const ctx = resolveLiveSTContext();
            if (typeof ctx?.getCurrentChatId === 'function') return ctx.getCurrentChatId() ?? null;
            return typeof ctx?.chatId === 'string' ? ctx.chatId : null;
        },

        /**
         * Enabled members of the active group chat, or an empty list outside group chats.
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

        getMainApi() {
            const ctx = resolveLiveSTContext();
            return typeof ctx?.mainApi === 'string' ? ctx.mainApi : 'openai';
        },

        getChatMessages() {
            const ctx = resolveLiveSTContext();
            return Array.isArray(ctx?.chat) ? ctx.chat : [];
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
            // Structured output only exists on Chat Completion. `returnInvalid` makes SillyTavern hand back
            // unparseable text instead of '{}', so our own extractor still gets a chance at it.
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

        setExtensionPrompt(
            key,
            value,
            position = PROMPT_TYPES.IN_CHAT,
            depth = 0,
            scan = false,
            role = PROMPT_ROLES.SYSTEM,
        ) {
            const ctx = resolveLiveSTContext();
            if (typeof ctx?.setExtensionPrompt === 'function') {
                ctx.setExtensionPrompt(key, value, position, depth, scan, role);
            }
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

        setChatInput(text, autoSend = false) {
            if (typeof document === 'undefined') return false;
            const textarea = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('send_textarea'));
            if (!textarea) return false;
            textarea.value = text;
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
            textarea.dispatchEvent(new Event('change', { bubbles: true }));
            textarea.focus();
            if (autoSend) {
                const sendBtn = document.getElementById('send_but');
                if (sendBtn instanceof HTMLElement) sendBtn.click();
            }
            return true;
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

        getDomAnchors() {
            if (typeof document === 'undefined') {
                return {
                    chatContainer: null,
                    sendForm: null,
                    sendTextarea: null,
                    settingsContainer: null,
                    getMessageElement: () => null,
                };
            }
            return {
                chatContainer: document.getElementById('chat'),
                sendForm: document.getElementById('send_form'),
                sendTextarea: /** @type {HTMLTextAreaElement | null} */ (document.getElementById('send_textarea')),
                settingsContainer:
                    document.getElementById('extensions_settings2') ?? document.getElementById('extensions_settings'),
                getMessageElement(mesId) {
                    return document.querySelector(`#chat .mes[mesid="${mesId}"]`);
                },
            };
        },
    };
}

export { createMockSTAdapter } from './st-mock-adapter.js';
