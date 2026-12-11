/**
 * @fileoverview World & Power System sections for the Pre-Game Adventure Studio.
 * Allows direct manual AND AI-assisted configuration of Power Systems (including tiers),
 * Polities & Laws, Map & Shops, Conflict Clocks, Cast NPCs, Quests, and Opening Hook
 * before the adventure starts.
 */

import { createNpcMemoryBook } from '../engine/memory-books.js';
import {
    createPresetPowerSystem,
    generateCastAndHook,
    generatePolitiesAndConflicts,
    generatePowerSystem,
} from '../prompt/generators.js';
import { toSafeSlug } from '../state/constants.js';
import { renderShopSection } from './tabs/bag-shop.js';
import { renderQuestsSubTab } from './tabs/codex-quests.js';
import { createMapEditorRenderer } from './tabs/world-map-editor.js';

const LAW_CATEGORIES = ['magic', 'weapons', 'contraband', 'speech', 'caste', 'taxation'];
const LAW_SEVERITIES = ['fine', 'confiscation', 'imprisonment', 'execution'];
const POLITY_TYPES = ['kingdom', 'empire', 'republic', 'city_state', 'guild', 'cult', 'rebel'];

function makeField(labelText, value, onChange, multiline = false, placeholder = '') {
    const wrap = document.createElement('label');
    wrap.className = 'stam-field';
    const lbl = document.createElement('span');
    lbl.className = 'stam-muted';
    lbl.textContent = labelText;
    const input = multiline ? document.createElement('textarea') : document.createElement('input');
    input.className = multiline ? 'stam-textarea' : 'stam-input';
    input.value = String(value ?? '');
    if (placeholder) input.placeholder = placeholder;
    input.addEventListener('change', () => onChange(input.value));
    wrap.append(lbl, input);
    return wrap;
}

/**
 * Renders the editable Power System Studio section (manual + preset + AI generate + tier editor).
 */
export function renderPowerSystemSection(container, { campaign, store, bridge, onToast, onRerender, setBusy, isBusy }) {
    const ps = campaign.world?.powerSystem ?? {};
    const updatePs = (mutator) => {
        store.updateCampaign(
            campaign.campaignId,
            (d) => {
                if (!d.world.powerSystem || typeof d.world.powerSystem !== 'object') {
                    d.world.powerSystem = createPresetPowerSystem();
                }
                mutator(d.world.powerSystem);
            },
            { rebuildTier0: true },
        );
    };

    const card = document.createElement('section');
    card.className = 'stam-card';
    const head = document.createElement('div');
    head.className = 'stam-card-header';
    const title = document.createElement('h3');
    title.className = 'stam-card-title';
    title.textContent = 'Power System Framework';

    const actionRow = document.createElement('div');
    actionRow.className = 'stam-row';

    const presetBtn = document.createElement('button');
    presetBtn.type = 'button';
    presetBtn.className = 'stam-btn';
    presetBtn.textContent = 'Load Preset';
    presetBtn.addEventListener('click', () => {
        store.updateCampaign(
            campaign.campaignId,
            (d) => {
                d.world.powerSystem = createPresetPowerSystem();
            },
            { rebuildTier0: true },
        );
        onToast({ message: 'Loaded Aether Resonance preset', tone: 'ok' });
        onRerender();
    });

    const aiBtn = document.createElement('button');
    aiBtn.type = 'button';
    aiBtn.className = 'stam-btn stam-btn-primary';
    aiBtn.disabled = isBusy();
    aiBtn.textContent = isBusy() ? 'Working…' : '✨ AI Generate';
    aiBtn.addEventListener('click', async () => {
        if (isBusy()) return;
        setBusy(true);
        onRerender();
        try {
            const settings = store.getSettings();
            const res = await generatePowerSystem({
                worldSeed: campaign.world?.seed ?? {},
                userPrompt: ps.name ? `Expand or refine "${ps.name}"` : '',
                generateRaw: (req) => bridge.generateRaw(req),
                timeoutMs: settings.generatorTimeoutMs,
                maxTokens: settings.generatorMaxTokens,
                connectionProfile: settings.generatorConnectionProfile || settings.sidecarConnectionProfile,
            });
            if (!res.ok) {
                onToast({ message: `Power System AI failed: ${res.error}`, tone: 'error' });
            } else {
                store.updateCampaign(
                    campaign.campaignId,
                    (d) => { d.world.powerSystem = res.data; },
                    { rebuildTier0: true },
                );
                onToast({ message: `Generated "${res.data.name}"`, tone: 'ok' });
            }
        } finally {
            setBusy(false);
            onRerender();
        }
    });

    actionRow.append(presetBtn, aiBtn);
    head.append(title, actionRow);
    card.append(head);

    card.append(
        makeField('Power System Name', ps.name ?? '', (v) => updatePs((p) => { p.name = v.trim(); }), false, 'e.g. Aether Resonance, Qi Cultivation, Cyberware'),
        makeField('Power Source', ps.source ?? '', (v) => updatePs((p) => { p.source = v.trim(); }), false, 'Where does the power come from?'),
        makeField('Acquisition', ps.acquisition ?? '', (v) => updatePs((p) => { p.acquisition = v.trim(); }), false, 'How do people awaken or learn it?'),
        makeField('Drawbacks / Costs', ps.drawbacks ?? '', (v) => updatePs((p) => { p.drawbacks = v.trim(); }), true, 'Overchanneling risks, corruption, heat, etc.'),
        makeField(
            'Legality Tags (comma-separated)',
            Array.isArray(ps.legalityTags) ? ps.legalityTags.join(', ') : '',
            (v) => updatePs((p) => { p.legalityTags = v.split(',').map((s) => s.trim()).filter(Boolean); }),
            false,
            'e.g. unlicensed_aether, forbidden_necromancy',
        ),
    );
    container.append(card);

    // Editable Tiers Card
    const tierCard = document.createElement('section');
    tierCard.className = 'stam-card';
    const tHead = document.createElement('div');
    tHead.className = 'stam-card-header';
    const tTitle = document.createElement('h3');
    tTitle.className = 'stam-card-title';
    const tiers = Array.isArray(ps.tiers) ? ps.tiers : [];
    tTitle.textContent = `Power Tiers (${tiers.length})`;
    const addTierBtn = document.createElement('button');
    addTierBtn.type = 'button';
    addTierBtn.className = 'stam-btn';
    addTierBtn.textContent = '+ Add Tier';
    addTierBtn.addEventListener('click', () => {
        updatePs((p) => {
            if (!Array.isArray(p.tiers)) p.tiers = [];
            const nextRank = p.tiers.length + 1;
            const prevMax = p.tiers[p.tiers.length - 1]?.powerRange?.[1] ?? 0;
            p.tiers.push({
                rank: nextRank,
                label: `Tier ${nextRank}`,
                powerRange: [prevMax + 1, (prevMax + 1) * 3 + 40],
                description: 'Describe capabilities at this tier.',
            });
        });
        onRerender();
    });
    tHead.append(tTitle, addTierBtn);
    tierCard.append(tHead);

    if (tiers.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'stam-muted';
        empty.textContent = 'No tiers configured yet. Tap "Load Preset", "✨ AI Generate", or "+ Add Tier".';
        tierCard.append(empty);
    }

    tiers.forEach((tier, idx) => {
        const item = document.createElement('div');
        item.className = 'stam-item-card';
        const rowTop = document.createElement('div');
        rowTop.className = 'stam-card-header';
        const lbl = document.createElement('strong');
        lbl.textContent = `Rank ${tier.rank}: ${tier.label} (${tier.powerRange?.[0] ?? 0}–${tier.powerRange?.[1] ?? 100})`;
        const rmBtn = document.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = 'stam-btn stam-btn-danger';
        rmBtn.textContent = 'Remove';
        rmBtn.addEventListener('click', () => {
            updatePs((p) => {
                p.tiers.splice(idx, 1);
                p.tiers.forEach((t, i) => { t.rank = i + 1; });
            });
            onRerender();
        });
        rowTop.append(lbl, rmBtn);

        item.append(
            rowTop,
            makeField('Tier Name', tier.label ?? '', (v) => updatePs((p) => { p.tiers[idx].label = v.trim() || `Tier ${idx + 1}`; })),
            makeField('Description', tier.description ?? '', (v) => updatePs((p) => { p.tiers[idx].description = v.trim(); })),
        );
        tierCard.append(item);
    });
    container.append(tierCard);
}

/**
 * Creates a stateful World Contents Studio renderer (Factions & Laws | Map & Shops | Conflicts | Cast & Hook).
 */
export function createWorldContentsStudioRenderer() {
    let subTab = /** @type {'factions' | 'map' | 'conflicts' | 'cast'} */ ('factions');
    const renderMapEditor = createMapEditorRenderer();

    return function renderWorldContents(container, deps) {
        const { campaign, store, bridge, onToast, onRerender, setBusy, isBusy } = deps;

        const switcher = document.createElement('div');
        switcher.className = 'stam-filter-bar';
        for (const tab of [
            { id: 'factions', label: 'Factions & Laws' },
            { id: 'map', label: 'Map & Shops' },
            { id: 'conflicts', label: 'Conflicts' },
            { id: 'cast', label: 'Cast, Quests & Hook' },
        ]) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `stam-filter-btn${subTab === tab.id ? ' stam-btn-active' : ''}`;
            btn.textContent = tab.label;
            btn.addEventListener('click', () => {
                subTab = /** @type {any} */ (tab.id);
                onRerender();
            });
            switcher.append(btn);
        }
        container.append(switcher);

        if (subTab === 'map') {
            renderMapEditor(container, { campaign, store, onToast, rerender: onRerender });
            renderShopSection(container, { campaign, store, onToast });
            return;
        }

        if (subTab === 'factions') {
            renderFactionsAndLawsEditor(container, { campaign, store, bridge, onToast, onRerender, setBusy, isBusy });
            return;
        }

        if (subTab === 'conflicts') {
            renderConflictsEditor(container, { campaign, store, onToast, onRerender });
            return;
        }

        renderCastAndHookEditor(container, { campaign, store, bridge, onToast, onRerender, setBusy, isBusy });
    };
}

function renderFactionsAndLawsEditor(container, { campaign, store, bridge, onToast, onRerender, setBusy, isBusy }) {
    const polities = campaign.world?.polities ?? [];

    const headCard = document.createElement('section');
    headCard.className = 'stam-card';
    const headRow = document.createElement('div');
    headRow.className = 'stam-card-header';
    const title = document.createElement('h3');
    title.className = 'stam-card-title';
    title.textContent = `Factions & Polities (${polities.length})`;

    const btns = document.createElement('div');
    btns.className = 'stam-row';
    const aiBtn = document.createElement('button');
    aiBtn.type = 'button';
    aiBtn.className = 'stam-btn stam-btn-primary';
    aiBtn.disabled = isBusy();
    aiBtn.textContent = isBusy() ? 'Working…' : '✨ AI Generate';
    aiBtn.addEventListener('click', async () => {
        if (isBusy()) return;
        setBusy(true);
        onRerender();
        try {
            const settings = store.getSettings();
            const res = await generatePolitiesAndConflicts({
                worldSeed: campaign.world?.seed ?? {},
                powerSystem: campaign.world?.powerSystem ?? {},
                generateRaw: (req) => bridge.generateRaw(req),
                timeoutMs: settings.generatorTimeoutMs,
                maxTokens: settings.generatorMaxTokens,
                connectionProfile: settings.generatorConnectionProfile || settings.sidecarConnectionProfile,
            });
            if (!res.ok) {
                onToast({ message: `Factions AI failed: ${res.error}`, tone: 'error' });
            } else {
                store.updateCampaign(
                    campaign.campaignId,
                    (d) => {
                        d.world.polities = res.data.polities;
                        d.world.conflicts = res.data.conflicts;
                        if (d.world.map.nodes[0] && res.data.polities[0]) {
                            d.world.map.nodes[0].ownerPolityId = res.data.polities[0].id;
                        }
                    },
                    { rebuildTier0: true, rebuildTier1: true },
                );
                onToast({ message: `Generated ${res.data.polities.length} polities`, tone: 'ok' });
            }
        } finally {
            setBusy(false);
            onRerender();
        }
    });

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'stam-btn';
    addBtn.textContent = '+ Add Faction';
    addBtn.addEventListener('click', () => {
        store.updateCampaign(
            campaign.campaignId,
            (d) => {
                const idx = d.world.polities.length + 1;
                d.world.polities.push({
                    id: `pol_${String(idx).padStart(2, '0')}`,
                    name: `Faction ${idx}`,
                    type: 'guild',
                    politicalSystem: 'Council',
                    stability: 60,
                    resources: 60,
                    capitalNodeId: null,
                    laws: [],
                });
            },
            { rebuildTier0: true, rebuildTier1: true },
        );
        onRerender();
    });

    btns.append(addBtn, aiBtn);
    headRow.append(title, btns);
    headCard.append(headRow);
    container.append(headCard);

    polities.forEach((pol, pIdx) => {
        const card = document.createElement('section');
        card.className = 'stam-card';
        const top = document.createElement('div');
        top.className = 'stam-card-header';
        const nm = document.createElement('strong');
        nm.textContent = `${pol.name} (${pol.type})`;
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'stam-btn stam-btn-danger';
        rm.textContent = 'Delete';
        rm.addEventListener('click', () => {
            store.updateCampaign(
                campaign.campaignId,
                (d) => { d.world.polities.splice(pIdx, 1); },
                { rebuildTier0: true, rebuildTier1: true },
            );
            onRerender();
        });
        top.append(nm, rm);
        card.append(top);

        const typeSel = document.createElement('select');
        typeSel.className = 'stam-select';
        for (const t of POLITY_TYPES) {
            const o = document.createElement('option');
            o.value = t;
            o.textContent = t;
            o.selected = pol.type === t;
            typeSel.append(o);
        }
        typeSel.addEventListener('change', () => {
            store.updateCampaign(campaign.campaignId, (d) => { d.world.polities[pIdx].type = typeSel.value; }, { rebuildTier0: true });
        });

        card.append(
            makeField('Faction Name', pol.name, (v) => store.updateCampaign(campaign.campaignId, (d) => { d.world.polities[pIdx].name = v.trim() || pol.name; }, { rebuildTier0: true, rebuildTier1: true })),
            makeField('Government / Structure', pol.politicalSystem, (v) => store.updateCampaign(campaign.campaignId, (d) => { d.world.polities[pIdx].politicalSystem = v.trim(); }, { rebuildTier0: true })),
            typeSel,
        );

        // Laws for this polity
        const lawsTitle = document.createElement('div');
        lawsTitle.className = 'stam-muted';
        lawsTitle.textContent = `Laws (${(pol.laws ?? []).length}):`;
        card.append(lawsTitle);

        (pol.laws ?? []).forEach((law, lIdx) => {
            const row = document.createElement('div');
            row.className = 'stam-row';
            const txt = document.createElement('span');
            txt.style.flex = '1 1 auto';
            txt.textContent = `${law.title} [${law.category}/${law.tag} · ${law.severity}]`;
            const delLaw = document.createElement('button');
            delLaw.type = 'button';
            delLaw.className = 'stam-btn stam-btn-ghost';
            delLaw.textContent = '✕';
            delLaw.addEventListener('click', () => {
                store.updateCampaign(campaign.campaignId, (d) => { d.world.polities[pIdx].laws.splice(lIdx, 1); }, { rebuildTier1: true });
                onRerender();
            });
            row.append(txt, delLaw);
            card.append(row);
        });

        const addLawForm = document.createElement('form');
        addLawForm.className = 'stam-row';
        const lTitleIn = document.createElement('input');
        lTitleIn.className = 'stam-input';
        lTitleIn.placeholder = 'New law title';
        const lTagIn = document.createElement('input');
        lTagIn.className = 'stam-input';
        lTagIn.placeholder = 'Tag (e.g. unlicensed_magic)';
        const lCat = document.createElement('select');
        lCat.className = 'stam-select';
        for (const c of LAW_CATEGORIES) { const o = document.createElement('option'); o.value = c; o.textContent = c; lCat.append(o); }
        const lSev = document.createElement('select');
        lSev.className = 'stam-select';
        for (const s of LAW_SEVERITIES) { const o = document.createElement('option'); o.value = s; o.textContent = s; lSev.append(o); }
        const lSubmit = document.createElement('button');
        lSubmit.type = 'submit';
        lSubmit.className = 'stam-btn';
        lSubmit.textContent = '+ Law';
        addLawForm.append(lTitleIn, lTagIn, lCat, lSev, lSubmit);
        addLawForm.addEventListener('submit', (e) => {
            e.preventDefault();
            if (!lTitleIn.value.trim()) return;
            const tag = toSafeSlug(lTagIn.value.trim() || lTitleIn.value.trim(), '') || 'contraband';
            store.updateCampaign(
                campaign.campaignId,
                (d) => {
                    d.world.polities[pIdx].laws.push({
                        id: `law_${Date.now().toString(36)}`,
                        category: lCat.value,
                        tag,
                        title: lTitleIn.value.trim(),
                        severity: lSev.value,
                        summary: `${lTitleIn.value.trim()} (${lSev.value}).`,
                    });
                },
                { rebuildTier1: true },
            );
            onRerender();
        });
        card.append(addLawForm);
        container.append(card);
    });
}

function renderConflictsEditor(container, { campaign, store, onToast, onRerender }) {
    const conflicts = campaign.world?.conflicts ?? [];
    const card = document.createElement('section');
    card.className = 'stam-card';
    const title = document.createElement('h3');
    title.className = 'stam-card-title';
    title.textContent = `Conflict Clocks (${conflicts.length})`;
    card.append(title);

    conflicts.forEach((c, idx) => {
        const row = document.createElement('div');
        row.className = 'stam-item-card';
        const top = document.createElement('div');
        top.className = 'stam-card-header';
        const info = document.createElement('div');
        const nm = document.createElement('strong');
        nm.textContent = `${c.title} (${c.filled}/${c.segments})`;
        const meta = document.createElement('div');
        meta.className = 'stam-muted';
        meta.textContent = `${c.type} · Ticks every ${c.autoTickIntervalDays ?? 7} days`;
        info.append(nm, meta);
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'stam-btn stam-btn-danger';
        del.textContent = 'Delete';
        del.addEventListener('click', () => {
            store.updateCampaign(campaign.campaignId, (d) => { d.world.conflicts.splice(idx, 1); }, { rebuildTier1: true });
            onRerender();
        });
        top.append(info, del);
        row.append(top);
        card.append(row);
    });

    const form = document.createElement('form');
    form.className = 'stam-row';
    const titleIn = document.createElement('input');
    titleIn.className = 'stam-input';
    titleIn.placeholder = 'Conflict title (e.g., Siege of Oakhaven)';
    const segIn = document.createElement('input');
    segIn.className = 'stam-input';
    segIn.type = 'number';
    segIn.min = '4';
    segIn.max = '12';
    segIn.value = '6';
    const addBtn = document.createElement('button');
    addBtn.type = 'submit';
    addBtn.className = 'stam-btn stam-btn-primary';
    addBtn.textContent = '+ Add Conflict';
    form.append(titleIn, segIn, addBtn);
    form.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!titleIn.value.trim()) return;
        store.updateCampaign(
            campaign.campaignId,
            (d) => {
                d.world.conflicts.push({
                    id: `conf_${Date.now().toString(36)}`,
                    title: titleIn.value.trim(),
                    type: 'border_war',
                    aggressorPolityId: d.world.polities[0]?.id ?? null,
                    defenderPolityId: d.world.polities[1]?.id ?? d.world.polities[0]?.id ?? null,
                    targetNodeId: d.world.map.currentNodeId ?? null,
                    segments: Math.max(4, Math.min(12, Number(segIn.value) || 6)),
                    filled: 0,
                    autoTickIntervalDays: 7,
                    completed: false,
                    summary: '',
                    onCompleteEffects: [],
                });
            },
            { rebuildTier1: true },
        );
        onToast({ message: `Added conflict "${titleIn.value.trim()}"`, tone: 'ok' });
        onRerender();
    });
    card.append(form);
    container.append(card);
}

function renderCastAndHookEditor(container, { campaign, store, bridge, onToast, onRerender, setBusy, isBusy }) {
    const hookCard = document.createElement('section');
    hookCard.className = 'stam-card';
    const hHead = document.createElement('div');
    hHead.className = 'stam-card-header';
    const hTitle = document.createElement('h3');
    hTitle.className = 'stam-card-title';
    hTitle.textContent = 'Opening Hook & Starting Cast';
    const aiBtn = document.createElement('button');
    aiBtn.type = 'button';
    aiBtn.className = 'stam-btn stam-btn-primary';
    aiBtn.disabled = isBusy();
    aiBtn.textContent = isBusy() ? 'Working…' : '✨ AI Generate Cast & Hook';
    aiBtn.addEventListener('click', async () => {
        if (isBusy()) return;
        setBusy(true);
        onRerender();
        try {
            const settings = store.getSettings();
            const res = await generateCastAndHook({
                worldSeed: campaign.world?.seed ?? {},
                polities: campaign.world?.polities ?? [],
                startingNodeId: campaign.world?.map?.currentNodeId ?? 'node_01',
                generateRaw: (req) => bridge.generateRaw(req),
                timeoutMs: settings.generatorTimeoutMs,
                maxTokens: settings.generatorMaxTokens,
                connectionProfile: settings.generatorConnectionProfile || settings.sidecarConnectionProfile,
            });
            if (!res.ok) {
                onToast({ message: `Cast AI failed: ${res.error}`, tone: 'error' });
            } else {
                store.updateCampaign(
                    campaign.campaignId,
                    (d) => {
                        d.npcs = res.data.npcs;
                        d.openingHook = res.data.startingHook;
                        const cur = d.world.map.nodes.find((n) => n.id === d.world.map.currentNodeId);
                        if (cur) cur.presentNpcIds = Object.keys(res.data.npcs);
                    },
                    { rebuildTier1: true },
                );
                onToast({ message: `Generated ${Object.keys(res.data.npcs).length} starting NPCs`, tone: 'ok' });
            }
        } finally {
            setBusy(false);
            onRerender();
        }
    });
    hHead.append(hTitle, aiBtn);
    hookCard.append(
        hHead,
        makeField(
            'Opening Scene Hook',
            campaign.openingHook ?? '',
            (v) => store.updateCampaign(campaign.campaignId, (d) => { d.openingHook = v; }),
            true,
            'Set the opening atmosphere and immediate inciting situation...',
        ),
    );
    container.append(hookCard);

    // Starting NPCs List + Add Form
    const npcCard = document.createElement('section');
    npcCard.className = 'stam-card';
    const npcs = Object.values(campaign.npcs ?? {});
    const npcTitle = document.createElement('h3');
    npcTitle.className = 'stam-card-title';
    npcTitle.textContent = `Starting NPCs (${npcs.length})`;
    npcCard.append(npcTitle);

    for (const npc of npcs) {
        const row = document.createElement('div');
        row.className = 'stam-item-card';
        const top = document.createElement('div');
        top.className = 'stam-card-header';
        const info = document.createElement('div');
        const nm = document.createElement('strong');
        nm.textContent = `${npc.name} — ${npc.role || 'Character'}`;
        const facts = document.createElement('div');
        facts.className = 'stam-muted';
        facts.textContent = `Knows: ${(npc.knownFacts ?? []).join('; ') || 'No facts yet'}`;
        info.append(nm, facts);
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'stam-btn stam-btn-danger';
        rm.textContent = 'Remove';
        rm.addEventListener('click', () => {
            store.updateCampaign(campaign.campaignId, (d) => { delete d.npcs[npc.npcId]; }, { rebuildTier1: true });
            onRerender();
        });
        top.append(info, rm);
        row.append(top);
        npcCard.append(row);
    }

    const addNpcForm = document.createElement('form');
    addNpcForm.className = 'stam-row';
    const nName = document.createElement('input');
    nName.className = 'stam-input';
    nName.placeholder = 'NPC Name';
    const nRole = document.createElement('input');
    nRole.className = 'stam-input';
    nRole.placeholder = 'Role (e.g., Guild Broker)';
    const nFact = document.createElement('input');
    nFact.className = 'stam-input';
    nFact.placeholder = 'Initial known fact';
    const nSubmit = document.createElement('button');
    nSubmit.type = 'submit';
    nSubmit.className = 'stam-btn';
    nSubmit.textContent = '+ Add NPC';
    addNpcForm.append(nName, nRole, nFact, nSubmit);
    addNpcForm.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!nName.value.trim()) return;
        const baseId = toSafeSlug(nName.value.trim(), 'npc_') || `npc_${Date.now().toString(36)}`;
        store.updateCampaign(
            campaign.campaignId,
            (d) => {
                let id = baseId;
                let n = 2;
                while (Object.hasOwn(d.npcs, id)) { id = `${baseId}_${n}`; n += 1; }
                d.npcs[id] = createNpcMemoryBook({
                    npcId: id,
                    name: nName.value.trim(),
                    role: nRole.value.trim() || 'Acquaintance',
                    factionId: d.world.polities[0]?.id ?? null,
                    currentNodeId: d.world.map.currentNodeId ?? 'node_01',
                    knownFacts: nFact.value.trim() ? [nFact.value.trim()] : [],
                });
            },
            { rebuildTier1: true },
        );
        onRerender();
    });
    npcCard.append(addNpcForm);
    container.append(npcCard);

    // Starting Quests directly configurable before game starts
    renderQuestsSubTab(container, { campaign, store, onToast });
}
