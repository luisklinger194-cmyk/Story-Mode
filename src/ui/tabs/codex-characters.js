/**
 * @fileoverview Codex Characters sub-tab rendering per-NPC Evolving Memory Books (SPEC §5.2).
 * Sorts NPCs by Present/Nearby first, displays Relationships, What They Know (knownFacts),
 * Episodic History, optional GM-spoiler Secrets Held, and manual Add Fact / Add NPC controls.
 */

import {
    addKnownFact,
    createNpcMemoryBook,
    listNpcsSortedByProximity,
} from '../../engine/memory-books.js';

/**
 * Creates a stateful Characters sub-tab renderer.
 */
export function createCharactersSubTabRenderer() {
    let selectedNpcId = /** @type {string | null} */ (null);
    let revealSecretsForId = /** @type {string | null} */ (null);
    let addNpcOpen = false;

    /**
     * @param {HTMLElement} container
     * @param {{ campaign: Record<string, any>, store: any, onToast: Function, onGeneratePortrait?: (npcId: string) => void, onRerender: () => void }} deps
     */
    return function renderCharactersSubTab(
        container,
        { campaign, store, onToast, onGeneratePortrait, onRerender },
    ) {
        const sorted = listNpcsSortedByProximity(campaign);

        const topRow = document.createElement('div');
        topRow.className = 'stam-row';
        const countLbl = document.createElement('span');
        countLbl.className = 'stam-muted';
        countLbl.textContent = `${sorted.length} NPC Memory Book${sorted.length === 1 ? '' : 's'}`;
        const addToggle = document.createElement('button');
        addToggle.type = 'button';
        addToggle.className = `stam-btn${addNpcOpen ? ' stam-btn-active' : ''}`;
        addToggle.textContent = addNpcOpen ? 'Close +NPC' : '+ Add NPC';
        addToggle.addEventListener('click', () => {
            addNpcOpen = !addNpcOpen;
            onRerender();
        });
        topRow.append(countLbl, addToggle);
        container.append(topRow);

        if (addNpcOpen) {
            const form = document.createElement('form');
            form.className = 'stam-card';
            const nameIn = document.createElement('input');
            nameIn.className = 'stam-input';
            nameIn.placeholder = 'NPC Name (e.g., Captain Vane)';
            nameIn.required = true;
            const roleIn = document.createElement('input');
            roleIn.className = 'stam-input';
            roleIn.placeholder = 'Role (e.g., Dockmaster)';
            const factIn = document.createElement('input');
            factIn.className = 'stam-input';
            factIn.placeholder = 'Initial known fact about player (optional)';
            const saveBtn = document.createElement('button');
            saveBtn.type = 'submit';
            saveBtn.className = 'stam-btn stam-btn-primary';
            saveBtn.textContent = 'Create Memory Book';
            form.append(nameIn, roleIn, factIn, saveBtn);
            form.addEventListener('submit', (e) => {
                e.preventDefault();
                const draftBook = createNpcMemoryBook({
                    name: nameIn.value.trim(),
                    role: roleIn.value.trim(),
                    currentNodeId: campaign.world?.map?.currentNodeId ?? null,
                    knownFacts: factIn.value.trim() ? [factIn.value.trim()] : [],
                });
                let uniqueId = draftBook.npcId;
                const existingNpcs = campaign.npcs ?? {};
                let suffix = 2;
                while (Object.hasOwn(existingNpcs, uniqueId)) {
                    uniqueId = `${draftBook.npcId}_${suffix}`;
                    suffix += 1;
                }
                draftBook.npcId = uniqueId;
                store.updateCampaign(campaign.campaignId, (d) => {
                    d.npcs[draftBook.npcId] = draftBook;
                });
                addNpcOpen = false;
                selectedNpcId = draftBook.npcId;
                onToast({ message: `Added NPC Memory Book: ${draftBook.name}`, tone: 'ok' });
            });
            container.append(form);
        }

        if (sorted.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'stam-card stam-muted';
            empty.textContent = 'No NPC Memory Books yet. Meet characters in play or add one above.';
            container.append(empty);
            return;
        }

        for (const { book, proximity } of sorted) {
            const isOpen = selectedNpcId === book.npcId;
            const card = document.createElement('article');
            card.className = 'stam-card';

            const head = document.createElement('div');
            head.className = 'stam-card-header';
            const info = document.createElement('div');
            const nameEl = document.createElement('h3');
            nameEl.className = 'stam-card-title';
            nameEl.textContent = book.name;
            const roleEl = document.createElement('div');
            roleEl.className = 'stam-muted';
            roleEl.textContent = [book.role || 'NPC', book.status].join(' · ');
            info.append(nameEl, roleEl);

            const right = document.createElement('div');
            right.className = 'stam-row';
            const proxBadge = document.createElement('span');
            proxBadge.className =
                proximity === 'present'
                    ? 'stam-badge stam-badge-ok'
                    : proximity === 'nearby'
                      ? 'stam-badge stam-badge-warn'
                      : 'stam-badge';
            proxBadge.textContent = proximity;
            const openBtn = document.createElement('button');
            openBtn.type = 'button';
            openBtn.className = 'stam-icon-btn stam-btn-ghost';
            openBtn.setAttribute('aria-label', `Toggle memory book for ${book.name}`);
            openBtn.textContent = isOpen ? '▴' : '▾';
            openBtn.addEventListener('click', () => {
                selectedNpcId = isOpen ? null : book.npcId;
                onRerender();
            });
            right.append(proxBadge, openBtn);
            head.append(info, right);
            card.append(head);

            // Compact Relationship Chips
            const relRow = document.createElement('div');
            relRow.className = 'stam-roller-row';
            const r = book.relationship;
            for (const [k, v] of [
                ['Trust', r.trust],
                ['Fear', r.fear],
                ['Affinity', r.affinity],
            ]) {
                const b = document.createElement('span');
                b.className = 'stam-badge';
                b.textContent = `${k} ${v >= 0 ? '+' : ''}${v}`;
                relRow.append(b);
            }
            card.append(relRow);

            if (isOpen) {
                const rawNpc = campaign.npcs?.[book.npcId];
                if (rawNpc?.portraitUrl) {
                    const img = document.createElement('img');
                    img.className = 'stam-npc-portrait';
                    img.src = rawNpc.portraitUrl;
                    img.alt = `${book.name} portrait`;
                    card.append(img);
                }
                if (typeof onGeneratePortrait === 'function') {
                    const pBtn = document.createElement('button');
                    pBtn.type = 'button';
                    pBtn.className = 'stam-btn stam-btn-ghost';
                    pBtn.textContent = rawNpc?.portraitUrl ? '🎨 Regenerate Portrait' : '🎨 Generate Portrait';
                    pBtn.addEventListener('click', () => onGeneratePortrait(book.npcId));
                    card.append(pBtn);
                }

                // What They Know (knownFacts)
                const knowTitle = document.createElement('strong');
                knowTitle.textContent = 'What They Know (Asymmetric Scope)';
                card.append(knowTitle);
                if (book.knownFacts.length === 0) {
                    const none = document.createElement('div');
                    none.className = 'stam-muted';
                    none.textContent = 'Only knows public world events.';
                    card.append(none);
                } else {
                    for (const fact of book.knownFacts) {
                        const f = document.createElement('div');
                        f.className = 'stam-muted';
                        f.textContent = `• ${fact}`;
                        card.append(f);
                    }
                }

                // Add Known Fact form
                const addFactForm = document.createElement('form');
                addFactForm.className = 'stam-row';
                const fIn = document.createElement('input');
                fIn.className = 'stam-input';
                fIn.style.flex = '1 1 160px';
                fIn.placeholder = `Add fact known by ${book.name}`;
                const fBtn = document.createElement('button');
                fBtn.type = 'submit';
                fBtn.className = 'stam-btn';
                fBtn.textContent = '+ Fact';
                addFactForm.append(fIn, fBtn);
                addFactForm.addEventListener('submit', (e) => {
                    e.preventDefault();
                    const text = fIn.value.trim();
                    if (!text) return;
                    store.updateCampaign(campaign.campaignId, (d) => {
                        d.npcs[book.npcId] = addKnownFact(d.npcs[book.npcId], text);
                    });
                });
                card.append(addFactForm);

                // Episodic History
                const histTitle = document.createElement('strong');
                histTitle.textContent = `Episodic History (${book.episodicHistory.length})`;
                card.append(histTitle);
                if (book.episodicHistory.length === 0) {
                    const none = document.createElement('div');
                    none.className = 'stam-muted';
                    none.textContent = 'No shared encounters recorded yet.';
                    card.append(none);
                } else {
                    for (const h of book.episodicHistory.slice(-6)) {
                        const line = document.createElement('div');
                        line.className = 'stam-muted';
                        line.textContent = `Day ${h.day}: ${h.summary}`;
                        card.append(line);
                    }
                }

                // GM-only spoiler toggle for Secrets Held (never sent in Tier 1)
                if (book.secretsHeld.length > 0) {
                    const showSecrets = revealSecretsForId === book.npcId;
                    const secBtn = document.createElement('button');
                    secBtn.type = 'button';
                    secBtn.className = 'stam-btn stam-btn-ghost';
                    secBtn.textContent = showSecrets
                        ? 'Hide GM Secrets'
                        : `Reveal GM Secrets (${book.secretsHeld.length})`;
                    secBtn.addEventListener('click', () => {
                        revealSecretsForId = showSecrets ? null : book.npcId;
                        onRerender();
                    });
                    card.append(secBtn);
                    if (showSecrets) {
                        for (const s of book.secretsHeld) {
                            const sec = document.createElement('div');
                            sec.className = 'stam-badge stam-badge-warn';
                            sec.textContent = `🔒 ${s}`;
                            card.append(sec);
                        }
                    }
                }
            }
            container.append(card);
        }
    };
}
