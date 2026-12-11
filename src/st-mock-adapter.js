/**
 * @fileoverview In-memory mock SillyTavern adapter for Vitest and standalone mobile-harness.html.
 * Implements the STBridge contract with multi-chat metadata isolation and simulated events.
 */

const CHAT_CHANGED_EVENT = 'CHAT_CHANGED';

/**
 * Creates an isolated in-memory SillyTavern mock adapter.
 * @param {Object} [options]
 * @param {string | null} [options.initialChatId]
 * @param {Record<string, { metadata?: Record<string, any>, messages?: Array<Record<string, any>> }>} [options.chats]
 * @param {Record<string, any>} [options.extensionSettings]
 * @param {'anthropic' | 'none'} [options.cacheControlMode]
 * @param {(req: Record<string, any>) => Promise<string>} [options.generateRaw]
 * @param {(text: string, autoSend?: boolean) => boolean} [options.onSetChatInput]
 */
export function createMockSTAdapter(options = {}) {
    /** @type {Map<string, Set<Function>>} */
    const listeners = new Map();
    /** @type {Map<string, { metadata: Record<string, any>, messages: Array<Record<string, any>> }>} */
    const chats = new Map();
    const initialChats = options.chats ?? { chat_default: { metadata: {}, messages: [] } };
    for (const [id, data] of Object.entries(initialChats)) {
        chats.set(id, {
            metadata: data?.metadata ? { ...data.metadata } : {},
            messages: Array.isArray(data?.messages) ? [...data.messages] : [],
        });
    }

    let currentChatId =
        options.initialChatId !== undefined
            ? options.initialChatId
            : (chats.keys().next().value ?? null);

    let generateRawImpl =
        options.generateRaw ??
        (async () => JSON.stringify({ resourceDeltas: {}, summary: 'No changes.' }));

    const connectionProfiles = Array.isArray(options.connectionProfiles)
        ? [...options.connectionProfiles]
        : [
              { id: 'prof_fast_sidecar', name: 'Fast Sidecar (Flash / Haiku)', api: 'openrouter', model: 'haiku' },
              { id: 'prof_local_8b', name: 'Local Compactor (Llama 8B)', api: 'koboldcpp', model: 'llama-8b' },
          ];
    let mainApi = typeof options.mainApi === 'string' ? options.mainApi : 'openai';
    let generateImageImpl = options.generateImage ?? null;

    const state = {
        extensionSettings: options.extensionSettings ? { ...options.extensionSettings } : {},
        chats,
        extensionPrompts: new Map(),
        chatInputLog: /** @type {Array<{ text: string, autoSend: boolean }>} */ ([]),
        generateRawLog: /** @type {Array<Record<string, any>>} */ ([]),
        saveSettingsCount: 0,
        saveMetadataCount: 0,
    };

    function ensureChat(chatId) {
        if (!chats.has(chatId)) {
            chats.set(chatId, { metadata: {}, messages: [] });
        }
        return /** @type {{ metadata: Record<string, any>, messages: Array<Record<string, any>> }} */ (
            chats.get(chatId)
        );
    }

    const adapter = {
        state,
        ensureChat,
        setGenerateRawImpl(fn) {
            generateRawImpl = fn;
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
        async switchChat(chatId) {
            if (chatId !== null) ensureChat(chatId);
            currentChatId = chatId;
            await adapter.emit(CHAT_CHANGED_EVENT, chatId);
        },
        getExtensionSettings() {
            return state.extensionSettings;
        },
        saveSettingsDebounced() {
            state.saveSettingsCount += 1;
        },
        getChatMetadata() {
            return currentChatId ? ensureChat(currentChatId).metadata : {};
        },
        async saveMetadata() {
            state.saveMetadataCount += 1;
        },
        saveMetadataDebounced() {
            state.saveMetadataCount += 1;
        },
        getCurrentChatId() {
            return currentChatId;
        },
        /** Tests set `adapter.groupMembers` to simulate a group chat. */
        groupMembers: [],
        getGroupMembers() {
            return this.groupMembers;
        },
        getChatMessages() {
            return currentChatId ? ensureChat(currentChatId).messages : [];
        },
        async generateRaw(req) {
            state.generateRawLog.push({
                connectionProfile: req.connectionProfile ?? '',
                systemPrompt: req.systemPrompt ?? '',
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
        setExtensionPrompt(key, value, position, depth, scan, role) {
            state.extensionPrompts.set(key, { value, position, depth, scan, role });
        },
        detectCacheControlMode() {
            return options.cacheControlMode ?? 'none';
        },
        setChatInput(text, autoSend = false) {
            state.chatInputLog.push({ text, autoSend });
            if (typeof options.onSetChatInput === 'function') {
                return options.onSetChatInput(text, autoSend);
            }
            if (typeof document !== 'undefined') {
                const textarea = /** @type {HTMLTextAreaElement | null} */ (
                    document.getElementById('send_textarea')
                );
                if (textarea) {
                    textarea.value = text;
                    textarea.dispatchEvent(new Event('input', { bubbles: true }));
                    if (autoSend) {
                        const btn = document.getElementById('send_but');
                        if (btn instanceof HTMLElement) btn.click();
                    }
                    return true;
                }
            }
            return true;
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

    return adapter;
}
