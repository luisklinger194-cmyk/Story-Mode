/**
 * @fileoverview Sole SillyTavern integration boundary for st-adventure-mode.
 * All access to SillyTavern globals, events, persistence, generation APIs,
 * and chat DOM anchors MUST live exclusively in this module.
 */

export const EXTENSION_KEY = 'st_adventure_mode';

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
    CHAT_COMPLETION_PROMPT_READY: 'CHAT_COMPLETION_PROMPT_READY',
    MESSAGE_RECEIVED: 'MESSAGE_RECEIVED',
    CHAT_CHANGED: 'CHAT_CHANGED',
    MESSAGE_DELETED: 'MESSAGE_DELETED',
    MESSAGE_SWIPED: 'MESSAGE_SWIPED',
});

/**
 * @typedef {Object} GenerateRawRequest
 * @property {string} prompt
 * @property {string} [systemPrompt]
 * @property {Object} [jsonSchema]
 * @property {string} [connectionProfile]
 * @property {AbortSignal} [signal]
 */

/**
 * @typedef {Object} STBridge
 * @property {() => boolean} isConnected
 * @property {(eventKey: string, handler: Function) => () => void} on
 * @property {(eventKey: string, handler: Function) => void} off
 * @property {() => Record<string, any>} getExtensionSettings
 * @property {() => void} saveSettingsDebounced
 * @property {() => Record<string, any>} getChatMetadata
 * @property {() => Promise<void>} saveMetadata
 * @property {() => string | null} getCurrentChatId
 * @property {() => Array<Record<string, any>>} getChatMessages
 * @property {(req: GenerateRawRequest) => Promise<string>} generateRaw
 * @property {(key: string, value: string, position?: number, depth?: number, scan?: boolean, role?: number) => void} setExtensionPrompt
 * @property {() => 'anthropic' | 'none'} detectCacheControlMode
 * @property {(text: string, autoSend?: boolean) => boolean} setChatInput
 * @property {() => { chatContainer: Element|null, sendForm: Element|null, sendTextarea: HTMLTextAreaElement|null, settingsContainer: Element|null, getMessageElement: (mesId: number) => Element|null }} getDomAnchors
 */

/**
 * Resolves SillyTavern's context object safely without crashing outside ST.
 * @returns {Record<string, any> | null}
 */
function resolveLiveSTContext() {
    const st = globalThis?.SillyTavern;
    if (st && typeof st.getContext === 'function') {
        return st.getContext() ?? null;
    }
    return null;
}

/**
 * Resolves an event name against ST's eventTypes / deprecated event_types map.
 * @param {Record<string, any> | null} ctx
 * @param {string} eventKey
 * @returns {string}
 */
function resolveEventName(ctx, eventKey) {
    const map = ctx?.eventTypes ?? ctx?.event_types ?? null;
    if (map && typeof map[eventKey] === 'string') {
        return map[eventKey];
    }
    return eventKey.toLowerCase();
}

/**
 * Creates a SillyTavern bridge wrapping either a live ST runtime or an injected mock adapter.
 * @param {Partial<STBridge> | null} [adapterOverride]
 * @returns {STBridge}
 */
export function createSTBridge(adapterOverride = null) {
    if (adapterOverride) {
        return /** @type {STBridge} */ (adapterOverride);
    }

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
            if (!bus || typeof bus.on !== 'function') {
                return () => {};
            }
            const resolved = resolveEventName(ctx, eventKey);
            bus.on(resolved, handler);
            return () => {
                if (typeof bus.removeListener === 'function') {
                    bus.removeListener(resolved, handler);
                } else if (typeof bus.off === 'function') {
                    bus.off(resolved, handler);
                }
            };
        },

        off(eventKey, handler) {
            const ctx = resolveLiveSTContext();
            const bus = ctx?.eventSource;
            if (!bus) return;
            const resolved = resolveEventName(ctx, eventKey);
            if (typeof bus.removeListener === 'function') {
                bus.removeListener(resolved, handler);
            } else if (typeof bus.off === 'function') {
                bus.off(resolved, handler);
            }
        },

        getExtensionSettings() {
            const ctx = resolveLiveSTContext();
            const root = ctx?.extensionSettings ?? ctx?.extension_settings;
            return root ?? fallbackSettings;
        },

        saveSettingsDebounced() {
            const ctx = resolveLiveSTContext();
            if (typeof ctx?.saveSettingsDebounced === 'function') {
                ctx.saveSettingsDebounced();
            }
        },

        getChatMetadata() {
            const ctx = resolveLiveSTContext();
            const meta = ctx?.chatMetadata ?? ctx?.chat_metadata;
            return meta ?? fallbackMetadata;
        },

        async saveMetadata() {
            const ctx = resolveLiveSTContext();
            if (typeof ctx?.saveMetadata === 'function') {
                await ctx.saveMetadata();
            } else if (typeof ctx?.saveMetadataDebounced === 'function') {
                ctx.saveMetadataDebounced();
            }
        },

        getCurrentChatId() {
            const ctx = resolveLiveSTContext();
            if (typeof ctx?.getCurrentChatId === 'function') {
                return ctx.getCurrentChatId() ?? null;
            }
            if (typeof ctx?.chatId === 'string') {
                return ctx.chatId;
            }
            return null;
        },

        getChatMessages() {
            const ctx = resolveLiveSTContext();
            return Array.isArray(ctx?.chat) ? ctx.chat : [];
        },

        async generateRaw(req) {
            const ctx = resolveLiveSTContext();
            if (!ctx) {
                throw new Error('SillyTavern context unavailable for generateRaw.');
            }
            if (
                req.connectionProfile &&
                ctx.ConnectionManagerRequestService &&
                typeof ctx.ConnectionManagerRequestService.sendRequest === 'function'
            ) {
                const messages = [];
                if (req.systemPrompt) {
                    messages.push({ role: 'system', content: req.systemPrompt });
                }
                messages.push({ role: 'user', content: req.prompt });
                const result = await ctx.ConnectionManagerRequestService.sendRequest(
                    req.connectionProfile,
                    messages,
                    1024,
                    { stream: false, signal: req.signal },
                );
                return typeof result === 'string' ? result : (result?.content ?? '');
            }
            if (typeof ctx.generateRaw !== 'function') {
                throw new Error('SillyTavern generateRaw API unavailable.');
            }
            const output = await ctx.generateRaw({
                prompt: req.prompt,
                systemPrompt: req.systemPrompt ?? '',
                jsonSchema: req.jsonSchema,
            });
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
            if (source === 'claude' || source === 'anthropic') {
                return 'anthropic';
            }
            const model = String(
                oai?.openrouter_model ?? oai?.claude_model ?? '',
            ).toLowerCase();
            if (source === 'openrouter' && model.includes('claude')) {
                return 'anthropic';
            }
            return 'none';
        },

        setChatInput(text, autoSend = false) {
            if (typeof document === 'undefined') return false;
            const textarea = /** @type {HTMLTextAreaElement | null} */ (
                document.getElementById('send_textarea')
            );
            if (!textarea) return false;
            textarea.value = text;
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
            textarea.dispatchEvent(new Event('change', { bubbles: true }));
            textarea.focus();
            if (autoSend) {
                const sendBtn = document.getElementById('send_but');
                if (sendBtn instanceof HTMLElement) {
                    sendBtn.click();
                }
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
            if (!ctx || typeof ctx.executeSlashCommandsWithOptions !== 'function') {
                return null;
            }
            const sdMode = mode === 'portrait' ? 'face' : 'background';
            const safePrompt = String(prompt ?? '').replace(/"/g, "'").slice(0, 500);
            const result = await ctx.executeSlashCommandsWithOptions(
                `/sd quiet=true mode=${sdMode} ${safePrompt}`,
            );
            const pipe = typeof result === 'string' ? result : result?.pipe;
            return typeof pipe === 'string' && pipe.trim() ? pipe.trim() : null;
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
                sendTextarea: /** @type {HTMLTextAreaElement | null} */ (
                    document.getElementById('send_textarea')
                ),
                settingsContainer: document.getElementById('extensions_settings2'),
                getMessageElement(mesId) {
                    return document.querySelector(`#chat .mes[mesid="${mesId}"]`);
                },
            };
        },
    };
}

export { createMockSTAdapter } from './st-mock-adapter.js';

