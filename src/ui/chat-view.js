/**
 * @fileoverview Standalone Adventure Chat Stream & Composer rendered inside #stam-workspace.
 * Displays narrative turns, live streaming text, inline swipe/edit/regenerate/continue/delete
 * controls, collapsible Event Chips with Undo, and the dedicated adventure composer.
 */

import { parseCyoaChoices } from '../prompt/assembler.js';
import { getActiveMessageText } from '../state/chat-schema.js';
import { renderEventChip } from './hud.js';

/**
 * Creates the Standalone Chat View controller inside a host container.
 * @param {Object} deps
 * @param {HTMLElement} deps.hostEl
 * @param {Record<string, any>} deps.bridge
 * @param {(text: string) => void} deps.onSend
 * @param {() => void} deps.onStop
 * @param {() => void} deps.onGenerateOpening
 * @param {(text: string) => void} deps.onPostOpeningHook
 * @param {(idx: number) => void} deps.onRegenerate
 * @param {(idx: number, nextSwipe: number) => void} deps.onSwipe
 * @param {(idx: number) => void} deps.onContinue
 * @param {(idx: number, nextText: string) => void} deps.onEdit
 * @param {(idx: number) => void} deps.onDelete
 * @param {(idx: number) => void} deps.onUndoChip
 * @param {() => void} deps.onOpenStudio
 */
export function createChatViewController({
    hostEl,
    bridge,
    onSend,
    onStop,
    onGenerateOpening,
    onPostOpeningHook,
    onRegenerate,
    onSwipe,
    onContinue,
    onEdit,
    onDelete,
    onUndoChip,
    onOpenStudio,
}) {
    const logEl = document.createElement('section');
    logEl.className = 'stam-chat-log';
    logEl.setAttribute('aria-label', 'Adventure Story Transcript');

    const composerForm = document.createElement('form');
    composerForm.className = 'stam-composer';

    const textarea = document.createElement('textarea');
    textarea.className = 'stam-composer-input';
    textarea.rows = 1;
    textarea.placeholder = 'Describe your action, speak to a character, or tap a choice chip...';
    textarea.setAttribute('aria-label', 'Adventure action input');

    const sendBtn = document.createElement('button');
    sendBtn.type = 'submit';
    sendBtn.className = 'stam-btn stam-btn-primary stam-composer-send';
    sendBtn.textContent = 'Send';

    composerForm.append(textarea, sendBtn);
    hostEl.append(logEl, composerForm);

    let editingIndex = /** @type {number | null} */ (null);
    let currentBusy = false;

    const submitComposer = () => {
        if (currentBusy) {
            onStop();
            return;
        }
        const val = textarea.value.trim();
        if (!val) return;
        textarea.value = '';
        onSend(val);
    };

    composerForm.addEventListener('submit', (e) => {
        e.preventDefault();
        submitComposer();
    });
    textarea.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            submitComposer();
        }
    });

    /**
     * Renders the full message list and composer state.
     * @param {Object} params
     * @param {Record<string, any>} params.campaign
     * @param {Array<Record<string, any>>} params.chips
     * @param {boolean} params.stripChoices
     * @param {boolean} params.busy
     * @param {{ messageIndex: number, text: string } | null} [params.streamState]
     */
    function render({ campaign, chips = [], stripChoices = false, busy = false, streamState = null }) {
        currentBusy = Boolean(busy);
        sendBtn.textContent = currentBusy ? 'Stop' : 'Send';
        sendBtn.classList.toggle('stam-btn-danger', currentBusy);
        sendBtn.classList.toggle('stam-btn-primary', !currentBusy);
        sendBtn.type = currentBusy ? 'button' : 'submit';
        sendBtn.onclick = currentBusy ? () => onStop() : null;

        const wasNearBottom = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 96;
        logEl.replaceChildren();

        const messages = Array.isArray(campaign?.chat?.messages) ? campaign.chat.messages : [];
        const chipByIndex = new Map(chips.map((c) => [c.messageIndex, c]));

        if (messages.length === 0) {
            const empty = document.createElement('article');
            empty.className = 'stam-card stam-empty-story';
            const h = document.createElement('h3');
            h.className = 'stam-card-title';
            h.textContent = campaign.title;
            const meta = document.createElement('div');
            meta.className = 'stam-muted';
            meta.textContent = `${campaign.world?.seed?.genre || 'Adventure'} · ${campaign.world?.seed?.tone || ''} · ${campaign.playMode.toUpperCase()}`;
            empty.append(h, meta);

            if (campaign.openingHook?.trim()) {
                const hookBox = document.createElement('blockquote');
                hookBox.className = 'stam-opening-hook';
                hookBox.textContent = campaign.openingHook.trim();
                empty.append(hookBox);
            }

            const btnRow = document.createElement('div');
            btnRow.className = 'stam-roller-row';

            const genBtn = document.createElement('button');
            genBtn.type = 'button';
            genBtn.className = 'stam-btn stam-btn-primary';
            genBtn.disabled = currentBusy;
            genBtn.textContent = currentBusy ? 'Narrating…' : '✨ Generate Opening Scene';
            genBtn.addEventListener('click', onGenerateOpening);
            btnRow.append(genBtn);

            if (campaign.openingHook?.trim()) {
                const hookBtn = document.createElement('button');
                hookBtn.type = 'button';
                hookBtn.className = 'stam-btn';
                hookBtn.disabled = currentBusy;
                hookBtn.textContent = 'Post Hook as GM';
                hookBtn.addEventListener('click', () => onPostOpeningHook(campaign.openingHook.trim()));
                btnRow.append(hookBtn);
            }

            const editWorldBtn = document.createElement('button');
            editWorldBtn.type = 'button';
            editWorldBtn.className = 'stam-btn';
            editWorldBtn.textContent = '⚙ Configure World';
            editWorldBtn.addEventListener('click', onOpenStudio);
            btnRow.append(editWorldBtn);

            empty.append(btnRow);
            logEl.append(empty);
            return;
        }

        messages.forEach((msg, idx) => {
            const isStreamingHere = Boolean(streamState && streamState.messageIndex === idx);
            const rawText = isStreamingHere ? streamState.text : getActiveMessageText(msg);
            const displayText =
                msg.role === 'assistant' && stripChoices ? parseCyoaChoices(rawText).cleanedText : rawText;

            const article = document.createElement('article');
            article.className = `stam-msg stam-msg-${msg.role}`;
            article.dataset.msgIndex = String(idx);

            const head = document.createElement('div');
            head.className = 'stam-msg-head';
            const author = document.createElement('strong');
            author.className = 'stam-msg-author';
            author.textContent = msg.name || (msg.role === 'user' ? (campaign.player?.name || 'Player') : 'Game Master');

            const toolbar = document.createElement('div');
            toolbar.className = 'stam-msg-actions';

            if (msg.role === 'assistant' && Array.isArray(msg.swipes) && msg.swipes.length > 1 && !currentBusy) {
                const prevSw = document.createElement('button');
                prevSw.type = 'button';
                prevSw.className = 'stam-icon-btn stam-btn-ghost';
                prevSw.setAttribute('aria-label', 'Previous swipe');
                prevSw.textContent = '◀';
                prevSw.addEventListener('click', () => onSwipe(idx, (msg.activeSwipeId ?? 0) - 1));

                const swLbl = document.createElement('span');
                swLbl.className = 'stam-muted';
                swLbl.textContent = `${(msg.activeSwipeId ?? 0) + 1}/${msg.swipes.length}`;

                const nextSw = document.createElement('button');
                nextSw.type = 'button';
                nextSw.className = 'stam-icon-btn stam-btn-ghost';
                nextSw.setAttribute('aria-label', 'Next swipe');
                nextSw.textContent = '▶';
                nextSw.addEventListener('click', () => onSwipe(idx, (msg.activeSwipeId ?? 0) + 1));
                toolbar.append(prevSw, swLbl, nextSw);
            }

            if (!currentBusy) {
                if (msg.role === 'assistant') {
                    const regenBtn = document.createElement('button');
                    regenBtn.type = 'button';
                    regenBtn.className = 'stam-icon-btn stam-btn-ghost';
                    regenBtn.title = 'Regenerate (new swipe)';
                    regenBtn.setAttribute('aria-label', 'Regenerate message');
                    regenBtn.textContent = '↻';
                    regenBtn.addEventListener('click', () => onRegenerate(idx));

                    const contBtn = document.createElement('button');
                    contBtn.type = 'button';
                    contBtn.className = 'stam-icon-btn stam-btn-ghost';
                    contBtn.title = 'Continue narration';
                    contBtn.setAttribute('aria-label', 'Continue message');
                    contBtn.textContent = '▸';
                    contBtn.addEventListener('click', () => onContinue(idx));
                    toolbar.append(regenBtn, contBtn);
                }

                const editBtn = document.createElement('button');
                editBtn.type = 'button';
                editBtn.className = 'stam-icon-btn stam-btn-ghost';
                editBtn.title = 'Edit message';
                editBtn.setAttribute('aria-label', 'Edit message');
                editBtn.textContent = '✎';
                editBtn.addEventListener('click', () => {
                    editingIndex = editingIndex === idx ? null : idx;
                    render({ campaign, chips, stripChoices, busy, streamState });
                });

                const delBtn = document.createElement('button');
                delBtn.type = 'button';
                delBtn.className = 'stam-icon-btn stam-btn-ghost';
                delBtn.title = 'Delete message';
                delBtn.setAttribute('aria-label', 'Delete message');
                delBtn.textContent = '🗑';
                delBtn.addEventListener('click', () => onDelete(idx));

                toolbar.append(editBtn, delBtn);
            }

            head.append(author, toolbar);
            article.append(head);

            if (editingIndex === idx) {
                const editArea = document.createElement('textarea');
                editArea.className = 'stam-textarea';
                editArea.value = rawText;
                const editRow = document.createElement('div');
                editRow.className = 'stam-row';
                const saveEdit = document.createElement('button');
                saveEdit.type = 'button';
                saveEdit.className = 'stam-btn stam-btn-primary';
                saveEdit.textContent = 'Save Edit';
                saveEdit.addEventListener('click', () => {
                    editingIndex = null;
                    onEdit(idx, editArea.value);
                });
                const cancelEdit = document.createElement('button');
                cancelEdit.type = 'button';
                cancelEdit.className = 'stam-btn stam-btn-ghost';
                cancelEdit.textContent = 'Cancel';
                cancelEdit.addEventListener('click', () => {
                    editingIndex = null;
                    render({ campaign, chips, stripChoices, busy, streamState });
                });
                editRow.append(saveEdit, cancelEdit);
                article.append(editArea, editRow);
            } else {
                const body = document.createElement('div');
                body.className = 'stam-msg-body';
                if (isStreamingHere && !displayText) {
                    body.innerHTML = '<p class="stam-muted">Writing…</p>';
                } else {
                    body.innerHTML = bridge.formatMessageHtml(displayText);
                }
                article.append(body);
            }

            const chip = chipByIndex.get(idx);
            if (chip && msg.role === 'assistant') {
                renderEventChip(article, chip, { onUndo: onUndoChip });
            }

            logEl.append(article);
        });

        if (wasNearBottom || busy) {
            logEl.scrollTop = logEl.scrollHeight;
        }
    }

    /** Fast streaming patch updating only the active streaming message body. */
    function updateStreamingText(messageIndex, text, stripChoices = false) {
        const el = logEl.querySelector(`.stam-msg[data-msg-index="${messageIndex}"] .stam-msg-body`);
        if (!el) return false;
        const displayText = stripChoices ? parseCyoaChoices(text).cleanedText : text;
        el.innerHTML = displayText ? bridge.formatMessageHtml(displayText) : '<p class="stam-muted">Writing…</p>';
        logEl.scrollTop = logEl.scrollHeight;
        return true;
    }

    function setInput(text, autoSend = false) {
        textarea.value = String(text ?? '');
        textarea.focus();
        if (autoSend && !currentBusy) {
            submitComposer();
        }
    }

    return {
        render,
        updateStreamingText,
        setInput,
        logEl,
        composerForm,
        destroy() {
            logEl.remove();
            composerForm.remove();
        },
    };
}
