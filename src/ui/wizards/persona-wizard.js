/**
 * @fileoverview 3-Way Mobile Player Persona Creator Wizard (SPEC §5.3).
 * Supports Manual | Auto-Generate | Prompt-Guided creation feeding into a compact preview/edit card
 * before binding to the active campaign (rebuilding frozen Tier 0 cleanly).
 */

import { getProgressionStrategy } from '../../engine/progression/index.js';
import { generatePersona } from '../../prompt/generators.js';

/**
 * Mounts the 3-Way Persona Creator inside the Expanded Bottom Sheet Drawer.
 * @param {HTMLElement} container
 * @param {Object} deps
 * @param {Record<string, any>} deps.campaign
 * @param {ReturnType<import('../../state/store.js').createCampaignStore>} deps.store
 * @param {import('../../st-bridge.js').STBridge} deps.bridge
 * @param {(opts: Record<string, any>) => void} deps.onToast
 * @param {() => void} deps.onDone
 */
export function mountPersonaWizard(container, { campaign, store, bridge, onToast, onDone }) {
    /** @type {'choose' | 'guided' | 'edit'} */
    let stage = 'choose';
    let busy = false;
    let guidedPrompt = '';

    const strategy = getProgressionStrategy(campaign.progressionMode);
    const draft = {
        name: campaign.player?.name || 'Kael',
        archetype: campaign.player?.progression?.archetype || 'Wanderer',
        originPolityId: campaign.player?.originPolityId || campaign.world?.polities?.[0]?.id || '',
        personaSummary: campaign.player?.personaSummary || '',
        progression: structuredClone(campaign.player?.progression ?? strategy.createInitialState()),
        startingItems: /** @type {Array<Record<string, any>>} */ ([]),
    };

    async function runAiPersona(mode) {
        if (busy) return;
        busy = true;
        render();
        const settings = store.getSettings();
        const res = await generatePersona({
            mode,
            worldSeed: campaign.world?.seed ?? {},
            powerSystem: campaign.world?.powerSystem ?? {},
            polities: campaign.world?.polities ?? [],
            progressionMode: campaign.progressionMode,
            userPrompt: guidedPrompt,
            generateRaw: (req) => bridge.generateRaw(req),
            timeoutMs: settings.generatorTimeoutMs ?? 45000,
            maxTokens: settings.generatorMaxTokens ?? 2560,
            connectionProfile: settings.generatorConnectionProfile || settings.sidecarConnectionProfile,
        });
        busy = false;
        if (!res.ok) {
            onToast({
                message: `Persona AI failed: ${res.error}`,
                tone: 'error',
                actionLabel: 'Retry',
                onAction: () => void runAiPersona(mode),
            });
            render();
            return;
        }
        draft.name = res.data.name;
        draft.archetype = res.data.archetype;
        draft.originPolityId = res.data.originPolityId ?? '';
        draft.personaSummary = res.data.personaSummary;
        draft.progression = res.data.progression;
        draft.startingItems = res.data.startingItems;
        stage = 'edit';
        onToast({ message: `Drafted persona "${draft.name}"`, tone: 'ok' });
        render();
    }

    function bindPersona() {
        store.updateCampaign(
            campaign.campaignId,
            (d) => {
                d.player.name = draft.name.trim() || 'Wanderer';
                d.player.originPolityId = draft.originPolityId || null;
                d.player.personaSummary = draft.personaSummary.trim();
                draft.progression.archetype = draft.archetype.trim() || 'Wanderer';
                d.player.progression = structuredClone(draft.progression);
                if (draft.startingItems.length > 0) {
                    d.player.inventory.items.push(...draft.startingItems);
                }
            },
            { rebuildTier0: true },
        );
        onToast({ message: `Bound persona "${draft.name}" to ${campaign.title}`, tone: 'ok' });
        onDone();
    }

    function render() {
        container.replaceChildren();

        const header = document.createElement('div');
        header.className = 'stam-card';
        const top = document.createElement('div');
        top.className = 'stam-card-header';
        const title = document.createElement('h3');
        title.className = 'stam-card-title';
        title.textContent = '3-Way Persona Creator';
        const exitBtn = document.createElement('button');
        exitBtn.type = 'button';
        exitBtn.className = 'stam-btn stam-btn-ghost';
        exitBtn.textContent = 'Back';
        exitBtn.addEventListener('click', () => {
            if (stage === 'choose') onDone();
            else {
                stage = 'choose';
                render();
            }
        });
        top.append(title, exitBtn);
        header.append(top);
        container.append(header);

        if (stage === 'choose') {
            const choices = [
                {
                    id: 'manual',
                    title: '✍ Manual Creator',
                    desc: 'Customize name, archetype, backstory, and starting build directly.',
                    onClick: () => {
                        stage = 'edit';
                        render();
                    },
                },
                {
                    id: 'auto',
                    title: '✨ Auto-Generate Persona',
                    desc: 'Let the AI craft a grounded protagonist tailored to this world & power system.',
                    onClick: () => void runAiPersona('auto'),
                },
                {
                    id: 'guided',
                    title: '🧭 Prompt-Guided Persona',
                    desc: 'Give a short concept (e.g., "disgraced academy mage hiding Tier 3 power") and refine.',
                    onClick: () => {
                        stage = 'guided';
                        render();
                    },
                },
            ];

            for (const c of choices) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'stam-wizard-choice';
                btn.disabled = busy;
                const t = document.createElement('strong');
                t.textContent = busy && c.id === 'auto' ? 'Generating Persona…' : c.title;
                const d = document.createElement('span');
                d.className = 'stam-muted';
                d.textContent = c.desc;
                btn.append(t, d);
                btn.addEventListener('click', c.onClick);
                container.append(btn);
            }
            return;
        }

        if (stage === 'guided') {
            const card = document.createElement('section');
            card.className = 'stam-card';
            const lbl = document.createElement('span');
            lbl.className = 'stam-muted';
            lbl.textContent = 'Describe your character concept, secret, or fighting style:';
            const ta = document.createElement('textarea');
            ta.className = 'stam-textarea';
            ta.placeholder = 'e.g., Exiled cartographer masking true Tier 3 resonance as a humble courier...';
            ta.value = guidedPrompt;
            ta.addEventListener('input', () => {
                guidedPrompt = ta.value;
            });
            const goBtn = document.createElement('button');
            goBtn.type = 'button';
            goBtn.className = 'stam-btn stam-btn-primary';
            goBtn.disabled = busy;
            goBtn.textContent = busy ? 'Generating…' : '✨ Generate From Prompt';
            goBtn.addEventListener('click', () => void runAiPersona('guided'));
            card.append(lbl, ta, goBtn);
            container.append(card);
            return;
        }

        // Compact Preview & Edit Card
        const form = document.createElement('section');
        form.className = 'stam-card';

        const nameIn = document.createElement('input');
        nameIn.className = 'stam-input';
        nameIn.placeholder = 'Character Name';
        nameIn.value = draft.name;
        nameIn.addEventListener('input', () => { draft.name = nameIn.value; });

        const archIn = document.createElement('input');
        archIn.className = 'stam-input';
        archIn.placeholder = 'Archetype / Role';
        archIn.value = draft.archetype;
        archIn.addEventListener('input', () => { draft.archetype = archIn.value; });

        const bioIn = document.createElement('textarea');
        bioIn.className = 'stam-textarea';
        bioIn.placeholder = 'Persona summary & core background...';
        bioIn.value = draft.personaSummary;
        bioIn.addEventListener('input', () => { draft.personaSummary = bioIn.value; });

        form.append(nameIn, archIn, bioIn);

        // Mode-specific quick config preview
        if (campaign.progressionMode === 'power_scaling') {
            const row = document.createElement('div');
            row.className = 'stam-row';
            const trueLbl = document.createElement('span');
            trueLbl.className = 'stam-muted';
            trueLbl.textContent = `True Tier ${draft.progression.trueTier} · Perceived Tier ${draft.progression.perceivedTier}`;
            const maskBtn = document.createElement('button');
            maskBtn.type = 'button';
            maskBtn.className = 'stam-btn';
            maskBtn.textContent =
                draft.progression.perceivedTier < draft.progression.trueTier
                    ? 'Reveal True Tier'
                    : 'Mask as Tier 1';
            maskBtn.addEventListener('click', () => {
                if (draft.progression.trueTier < 2) draft.progression.trueTier = 2;
                draft.progression.perceivedTier =
                    draft.progression.perceivedTier < draft.progression.trueTier
                        ? draft.progression.trueTier
                        : 1;
                render();
            });
            row.append(trueLbl, maskBtn);
            form.append(row);
        } else if (campaign.progressionMode === 'simple_level') {
            const trIn = document.createElement('input');
            trIn.className = 'stam-input';
            trIn.placeholder = 'Traits (comma-separated)';
            trIn.value = (draft.progression.traits ?? []).join(', ');
            trIn.addEventListener('input', () => {
                draft.progression.traits = trIn.value.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 5);
            });
            form.append(trIn);
        }

        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'stam-btn stam-btn-primary';
        saveBtn.textContent = 'Bind Persona to Campaign';
        saveBtn.addEventListener('click', bindPersona);
        form.append(saveBtn);
        container.append(form);
    }

    render();
}
