/**
 * @fileoverview Step body renderers for the Mobile World Builder Wizard (R2).
 */

/**
 * Helper to create a labeled input or textarea bound to a draft setter.
 * @param {string} labelText
 * @param {string} value
 * @param {(val: string) => void} onInput
 * @param {boolean} [multiline]
 */
function makeField(labelText, value, onInput, multiline = false) {
    const wrap = document.createElement('label');
    wrap.className = 'stam-field';
    const lbl = document.createElement('span');
    lbl.className = 'stam-muted';
    lbl.textContent = labelText;
    const input = multiline ? document.createElement('textarea') : document.createElement('input');
    input.className = multiline ? 'stam-textarea' : 'stam-input';
    input.value = value;
    input.addEventListener('input', () => onInput(input.value));
    wrap.append(lbl, input);
    return wrap;
}

/**
 * Populates the step card body for the current World Builder step (0..4).
 * @param {HTMLElement} body
 * @param {number} step
 * @param {Record<string, any>} draft
 * @param {() => void} onRerender
 */
export function renderWorldWizardStepBody(body, step, draft, onRerender) {
    if (step === 0) {
        body.append(
            makeField('Campaign Title', draft.title, (v) => { draft.title = v; }),
            makeField('Genre', draft.genre, (v) => { draft.genre = v; }),
            makeField('Tone', draft.tone, (v) => { draft.tone = v; }),
            makeField('World Premise', draft.summary, (v) => { draft.summary = v; }, true),
        );
        const progLbl = document.createElement('span');
        progLbl.className = 'stam-muted';
        progLbl.textContent = 'Progression System';
        const progRow = document.createElement('div');
        progRow.className = 'stam-roller-row';
        for (const m of [
            { id: 'power_scaling', label: 'Power Scaling' },
            { id: 'stat_skill', label: 'Stat & Skill' },
            { id: 'simple_level', label: 'Simple Level' },
        ]) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = `stam-btn${draft.progressionMode === m.id ? ' stam-btn-active' : ''}`;
            b.textContent = m.label;
            b.addEventListener('click', () => {
                draft.progressionMode = m.id;
                onRerender();
            });
            progRow.append(b);
        }
        const modeRow = document.createElement('div');
        modeRow.className = 'stam-roller-row';
        for (const pm of [
            { id: 'ttrpg', label: 'TTRPG Mode' },
            { id: 'cyoa', label: 'CYOA Mode' },
        ]) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = `stam-btn${draft.playMode === pm.id ? ' stam-btn-active' : ''}`;
            b.textContent = pm.label;
            b.addEventListener('click', () => {
                draft.playMode = pm.id;
                onRerender();
            });
            modeRow.append(b);
        }
        body.append(progLbl, progRow, modeRow);
        return;
    }

    if (step === 1) {
        const ps = draft.powerSystem;
        body.append(
            makeField('Power System Name', ps.name || '', (v) => { ps.name = v; }),
            makeField('Power Source', ps.source || '', (v) => { ps.source = v; }),
            makeField('Acquisition', ps.acquisition || '', (v) => { ps.acquisition = v; }),
            makeField('Drawbacks', ps.drawbacks || '', (v) => { ps.drawbacks = v; }),
            makeField('Legality Tags (comma-separated)', (ps.legalityTags || []).join(', '), (v) => {
                ps.legalityTags = v.split(',').map((s) => s.trim()).filter(Boolean);
            }),
        );
        const tierHdr = document.createElement('div');
        tierHdr.className = 'stam-muted';
        tierHdr.textContent = `Configured Tiers (${(ps.tiers || []).length}): ${(ps.tiers || []).map((t) => `T${t.rank} ${t.label}`).join(' → ')}`;
        body.append(tierHdr);
        return;
    }

    if (step === 2) {
        for (const pol of draft.polities) {
            const pCard = document.createElement('div');
            pCard.className = 'stam-item-card';
            const pTitle = document.createElement('strong');
            pTitle.textContent = `${pol.name} (${pol.type} · ${pol.politicalSystem})`;
            const laws = document.createElement('div');
            laws.className = 'stam-muted';
            laws.textContent =
                pol.laws.length > 0
                    ? `Laws: ${pol.laws.map((l) => `${l.title} [${l.tag}/${l.severity}]`).join(', ')}`
                    : 'No active statutes.';
            pCard.append(pTitle, laws);
            body.append(pCard);
        }
        const addPolBtn = document.createElement('button');
        addPolBtn.type = 'button';
        addPolBtn.className = 'stam-btn';
        addPolBtn.textContent = '+ Add Rival Polity';
        addPolBtn.addEventListener('click', () => {
            const idx = draft.polities.length + 1;
            draft.polities.push({
                id: `pol_0${idx}`,
                name: `Free Guild ${idx}`,
                type: 'guild',
                politicalSystem: 'Trade Syndicate',
                stability: 58,
                resources: 70,
                capitalNodeId: 'node_02',
                laws: [],
            });
            onRerender();
        });
        body.append(addPolBtn);
        return;
    }

    if (step === 3) {
        body.append(
            makeField('Starting Location', draft.startNodeName, (v) => { draft.startNodeName = v; }),
            makeField('Region', draft.startRegion, (v) => { draft.startRegion = v; }),
            makeField('Connected Neighbor Node (Optional)', draft.neighborNodeName, (v) => {
                draft.neighborNodeName = v;
            }),
        );
        return;
    }

    body.append(
        makeField('Opening Adventure Hook', draft.startingHook, (v) => { draft.startingHook = v; }, true),
    );
    for (const npc of Object.values(draft.npcs)) {
        const nCard = document.createElement('div');
        nCard.className = 'stam-item-card';
        const nHead = document.createElement('strong');
        nHead.textContent = `${npc.name} — ${npc.role}`;
        const nFacts = document.createElement('div');
        nFacts.className = 'stam-muted';
        nFacts.textContent = `Knows: ${(npc.knownFacts || []).join('; ') || 'None'}`;
        nCard.append(nHead, nFacts);
        body.append(nCard);
    }
}
