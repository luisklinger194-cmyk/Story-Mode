/**
 * @fileoverview 5-Step Mobile World & Cast Builder Stepper Wizard (SPEC §5.3).
 * Runs inside the Expanded (95dvh) Bottom Sheet Drawer with sticky Back / AI Reroll / Next footer.
 * Supports Manual and independent AI-Generated Power Systems, Polities, Map, and Cast Memory Books.
 */

import {
    createPresetPowerSystem,
    generateCastAndHook,
    generatePolitiesAndConflicts,
    generatePowerSystem,
    generateWorldSeed,
} from '../../prompt/generators.js';

const STEP_TITLES = [
    '1. Genre & Seed',
    '2. Power System',
    '3. Polities & Laws',
    '4. Starting Map',
    '5. Cast & Hook',
];

/**
 * Renders the 5-card mobile World & Cast Builder inside the drawer content element.
 * @param {HTMLElement} container
 * @param {Object} deps
 * @param {ReturnType<import('../../state/store.js').createCampaignStore>} deps.store
 * @param {import('../../st-bridge.js').STBridge} deps.bridge
 * @param {(opts: Record<string, any>) => void} deps.onToast
 * @param {(campaign: Record<string, any>, openPersona: boolean) => void} deps.onComplete
 * @param {() => void} deps.onCancel
 */
export function mountWorldWizard(container, { store, bridge, onToast, onComplete, onCancel }) {
    let step = 0;
    let busy = false;

    const draft = {
        title: 'Shattered Spire',
        genre: 'Dark Fantasy',
        tone: 'Gritty Political',
        playMode: /** @type {'ttrpg' | 'cyoa'} */ ('ttrpg'),
        progressionMode: /** @type {'simple_level' | 'stat_skill' | 'power_scaling'} */ ('power_scaling'),
        summary: 'A border province divided by rival regencies and licensed Aether guilds.',
        promptHint: '',
        powerSystem: createPresetPowerSystem(),
        polities: [
            {
                id: 'pol_01',
                name: 'Iron Crown',
                type: 'empire',
                politicalSystem: 'Martial Regency',
                stability: 65,
                resources: 75,
                capitalNodeId: 'node_01',
                laws: [
                    {
                        id: 'law_01',
                        category: 'magic',
                        tag: 'unlicensed_aether',
                        title: 'Unlicensed Channeling Ban',
                        severity: 'imprisonment',
                        summary: 'Channeling Aether without a Crown seal results in arrest.',
                    },
                ],
            },
        ],
        conflicts: [],
        startNodeName: 'Oakhaven Market Gate',
        startRegion: 'Northmarch',
        neighborNodeName: 'Ashen Ridge Watch',
        npcs: {
            npc_krell: {
                npcId: 'npc_krell',
                name: 'Inquisitor Krell',
                role: 'Border Magistrate',
                factionId: 'pol_01',
                currentNodeId: 'node_01',
                status: 'alive',
                relationship: { trust: -10, fear: 5, affinity: -15, debts: [] },
                knownFacts: ['Believes newcomers from the south may carry unlicensed relics.'],
                secretsHeld: ['Quietly skimming gate tariffs to pay off smuggling debts.'],
                episodicHistory: [],
            },
        },
        startingHook: 'Lanterns sway above the rain-slicked gatehouse as wardens inspect each wagon.',
    };

    const generateRaw = (req) => bridge.generateRaw(req);

    async function runAiForCurrentStep() {
        if (busy) return;
        busy = true;
        render();
        const settings = store.getSettings();
        const opts = {
            generateRaw,
            timeoutMs: settings.sidecarTimeoutMs,
            connectionProfile: settings.generatorConnectionProfile || settings.sidecarConnectionProfile,
        };

        try {
            if (step === 0) {
                const res = await generateWorldSeed({
                    genre: draft.genre,
                    tone: draft.tone,
                    userPrompt: draft.promptHint,
                    ...opts,
                });
                if (!res.ok) {
                    onToast({ message: `World Seed AI failed: ${res.error}`, tone: 'error', actionLabel: 'Retry', onAction: runAiForCurrentStep });
                } else {
                    draft.title = res.data.title;
                    draft.genre = res.data.genre;
                    draft.tone = res.data.tone;
                    draft.summary = res.data.summary;
                    onToast({ message: `Generated "${draft.title}"`, tone: 'ok' });
                }
            } else if (step === 1) {
                const res = await generatePowerSystem({
                    worldSeed: { title: draft.title, genre: draft.genre, tone: draft.tone, summary: draft.summary },
                    userPrompt: draft.promptHint,
                    ...opts,
                });
                if (!res.ok) {
                    onToast({ message: `Power System AI failed: ${res.error}`, tone: 'error', actionLabel: 'Retry', onAction: runAiForCurrentStep });
                } else {
                    draft.powerSystem = res.data;
                    onToast({ message: `Generated Power System: ${res.data.name}`, tone: 'ok' });
                }
            } else if (step === 2) {
                const res = await generatePolitiesAndConflicts({
                    worldSeed: { title: draft.title, genre: draft.genre, summary: draft.summary },
                    powerSystem: draft.powerSystem,
                    userPrompt: draft.promptHint,
                    ...opts,
                });
                if (!res.ok) {
                    onToast({ message: `Polities AI failed: ${res.error}`, tone: 'error', actionLabel: 'Retry', onAction: runAiForCurrentStep });
                } else {
                    draft.polities = res.data.polities;
                    draft.conflicts = res.data.conflicts;
                    onToast({ message: `Generated ${res.data.polities.length} polities`, tone: 'ok' });
                }
            } else if (step === 4) {
                const res = await generateCastAndHook({
                    worldSeed: { title: draft.title, genre: draft.genre, summary: draft.summary },
                    polities: draft.polities,
                    startingNodeId: 'node_01',
                    userPrompt: draft.promptHint,
                    ...opts,
                });
                if (!res.ok) {
                    onToast({ message: `Cast AI failed: ${res.error}`, tone: 'error', actionLabel: 'Retry', onAction: runAiForCurrentStep });
                } else {
                    draft.npcs = res.data.npcs;
                    draft.startingHook = res.data.startingHook;
                    onToast({ message: `Generated ${Object.keys(res.data.npcs).length} NPCs`, tone: 'ok' });
                }
            }
        } finally {
            busy = false;
            render();
        }
    }

    async function finishWizard(openPersonaAfter) {
        const primaryPolId = draft.polities[0]?.id ?? null;
        const nodes = [
            {
                id: 'node_01',
                name: draft.startNodeName.trim() || 'Starting Town',
                region: draft.startRegion.trim() || 'Frontier',
                x: 40,
                y: 50,
                parentNodeId: null,
                ownerPolityId: primaryPolId,
                discovery: 'discovered',
                status: 'normal',
                localPoiIds: [],
                presentNpcIds: Object.keys(draft.npcs),
            },
        ];
        const edges = [];
        if (draft.neighborNodeName.trim()) {
            nodes.push({
                id: 'node_02',
                name: draft.neighborNodeName.trim(),
                region: draft.startRegion.trim() || 'Frontier',
                x: 72,
                y: 35,
                parentNodeId: null,
                ownerPolityId: draft.polities[1]?.id ?? primaryPolId,
                discovery: 'rumored',
                status: 'normal',
                localPoiIds: [],
                presentNpcIds: [],
            });
            edges.push({
                id: 'edge_01',
                from: 'node_01',
                to: 'node_02',
                travelHours: 6,
                terrain: 'road',
                danger: 2,
                closed: false,
                borderCrossing: draft.polities.length > 1,
            });
        }

        const created = await store.createCampaign(
            {
                title: draft.title.trim() || 'New World',
                playMode: draft.playMode,
                progressionMode: draft.progressionMode,
                world: {
                    seed: { genre: draft.genre, tone: draft.tone, summary: draft.summary },
                    powerSystem: draft.powerSystem,
                    polities: draft.polities,
                    diplomacy: {},
                    conflicts: draft.conflicts,
                    map: { nodes, edges, currentNodeId: 'node_01', backdropUrl: null },
                },
                npcs: draft.npcs,
            },
            { bindToCurrentChat: true },
        );
        if (draft.startingHook.trim()) {
            store.updateCampaign(
                created.campaignId,
                (d) => {
                    d.memory.globalChronicle.push({
                        epoch: 1,
                        day: 1,
                        reason: 'opening_hook',
                        summary: draft.startingHook.trim(),
                    });
                },
                { rebuildTier1: true },
            );
        }
        onToast({ message: `World "${created.title}" created!`, tone: 'ok' });
        onComplete(store.getCampaign(created.campaignId) ?? created, openPersonaAfter);
    }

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

    function render() {
        container.replaceChildren();

        // Step Progress Header
        const header = document.createElement('div');
        header.className = 'stam-card';
        const top = document.createElement('div');
        top.className = 'stam-card-header';
        const stepTitle = document.createElement('h3');
        stepTitle.className = 'stam-card-title';
        stepTitle.textContent = `World Builder · ${STEP_TITLES[step]}`;
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'stam-btn stam-btn-ghost';
        cancelBtn.textContent = 'Exit';
        cancelBtn.addEventListener('click', onCancel);
        top.append(stepTitle, cancelBtn);

        const bar = document.createElement('div');
        bar.className = 'stam-meter';
        const fill = document.createElement('div');
        fill.className = 'stam-meter-fill';
        fill.style.width = `${Math.round(((step + 1) / STEP_TITLES.length) * 100)}%`;
        bar.append(fill);
        header.append(top, bar);
        container.append(header);

        const body = document.createElement('section');
        body.className = 'stam-card';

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
                    draft.progressionMode = /** @type {any} */ (m.id);
                    render();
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
                    draft.playMode = /** @type {any} */ (pm.id);
                    render();
                });
                modeRow.append(b);
            }
            body.append(progLbl, progRow, modeRow);
        } else if (step === 1) {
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
        } else if (step === 2) {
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
                render();
            });
            body.append(addPolBtn);
        } else if (step === 3) {
            body.append(
                makeField('Starting Location', draft.startNodeName, (v) => { draft.startNodeName = v; }),
                makeField('Region', draft.startRegion, (v) => { draft.startRegion = v; }),
                makeField('Connected Neighbor Node (Optional)', draft.neighborNodeName, (v) => {
                    draft.neighborNodeName = v;
                }),
            );
        } else {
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
        container.append(body);

        // Sticky Back / AI Reroll / Next Footer
        const footer = document.createElement('div');
        footer.className = 'stam-stepper-footer';

        const backBtn = document.createElement('button');
        backBtn.type = 'button';
        backBtn.className = 'stam-btn';
        backBtn.textContent = 'Back';
        backBtn.disabled = step === 0 || busy;
        backBtn.addEventListener('click', () => {
            if (step > 0) {
                step -= 1;
                render();
            }
        });

        const rerollBtn = document.createElement('button');
        rerollBtn.type = 'button';
        rerollBtn.className = 'stam-btn';
        rerollBtn.textContent = busy ? 'Working…' : '✨ AI Reroll';
        rerollBtn.disabled = busy || step === 3;
        rerollBtn.addEventListener('click', () => void runAiForCurrentStep());

        const nextBtn = document.createElement('button');
        nextBtn.type = 'button';
        nextBtn.className = 'stam-btn stam-btn-primary';
        nextBtn.textContent = step < STEP_TITLES.length - 1 ? 'Next' : 'Create & Persona';
        nextBtn.disabled = busy;
        nextBtn.addEventListener('click', () => {
            if (step < STEP_TITLES.length - 1) {
                step += 1;
                render();
            } else {
                void finishWizard(true);
            }
        });

        footer.append(backBtn, rerollBtn, nextBtn);
        container.append(footer);
    }

    render();
}
