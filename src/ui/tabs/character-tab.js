/**
 * @fileoverview Character Tab inside the 2-Stage Bottom Sheet Drawer (SPEC §5.2).
 * Adapts to the active progressionMode (power_scaling, stat_skill, or simple_level),
 * exposes resource adjusters, Play Mode toggle, and launches the 3-Way Persona Wizard.
 */

import { resolvePlayerCheck } from '../../engine/conditions.js';
import { getProgressionStrategy } from '../../engine/progression/index.js';
import { computeLevelBonus, simpleLevelStrategy } from '../../engine/progression/simple-level.js';
import { isFeatureEnabled } from '../../state/features.js';
import { combatCard } from './character-combat.js';
import { renderCharacterExtras } from './character-extras.js';
import { renderPowerScalingSection, renderStatSkillSection } from './character-modes.js';

/**
 * Renders the Character Tab into the active drawer content element.
 * @param {HTMLElement} container
 * @param {Object} deps
 * @param {Record<string, any>} deps.campaign
 * @param {ReturnType<import('../../state/store.js').createCampaignStore>} deps.store
 * @param {(opts: Record<string, any>) => void} deps.onToast
 * @param {(roll: Record<string, any>) => void} deps.onStageRoll
 * @param {() => void} [deps.onOpenPersonaWizard]
 * @param {(kind: 'short' | 'long') => Promise<string | null>} [deps.onRest]
 * @param {Array<{ name: string }>} [deps.groupMembers]
 */
export function renderCharacterTab(
    container,
    { campaign, store, onToast, onStageRoll, onOpenPersonaWizard, onRest, groupMembers },
) {
    container.replaceChildren();
    const player = campaign.player;
    const strategy = getProgressionStrategy(campaign.progressionMode);
    const prog = player.progression ?? strategy.createInitialState();
    const res = player.resources;

    // 1. Identity, Mode & Persona Wizard Card
    const idCard = document.createElement('section');
    idCard.className = 'stam-card';

    const idHeader = document.createElement('div');
    idHeader.className = 'stam-card-header';
    const titleWrap = document.createElement('div');
    const nameEl = document.createElement('h3');
    nameEl.className = 'stam-card-title';
    nameEl.textContent = `${player.name} — ${prog.archetype || 'Wanderer'}`;
    const subEl = document.createElement('div');
    subEl.className = 'stam-muted';
    subEl.textContent =
        campaign.progressionMode === 'simple_level'
            ? `Simple Level · Base Bonus +${computeLevelBonus(prog.level)}`
            : strategy.label;
    titleWrap.append(nameEl, subEl);

    const lvBadge = document.createElement('span');
    lvBadge.className = 'stam-badge stam-badge-ok';
    lvBadge.textContent =
        campaign.progressionMode === 'power_scaling'
            ? `Tier ${prog.trueTier ?? 1}`
            : `Level ${prog.mainLevel ?? prog.level ?? 1}`;
    idHeader.append(titleWrap, lvBadge);
    idCard.append(idHeader);

    if (player.personaSummary) {
        const bio = document.createElement('p');
        bio.className = 'stam-muted';
        bio.style.margin = '0';
        bio.textContent = player.personaSummary;
        idCard.append(bio);
    }

    const modeRow = document.createElement('div');
    modeRow.className = 'stam-row';
    const modeBtns = document.createElement('div');
    modeBtns.className = 'stam-row';
    for (const mode of /** @type {const} */ (['ttrpg', 'cyoa'])) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `stam-btn${campaign.playMode === mode ? ' stam-btn-active' : ''}`;
        btn.textContent = mode === 'ttrpg' ? 'TTRPG' : 'CYOA';
        btn.addEventListener('click', () => {
            store.updateCampaign(campaign.campaignId, (d) => {
                d.playMode = mode;
            });
        });
        modeBtns.append(btn);
    }
    modeRow.append(modeBtns);

    if (typeof onOpenPersonaWizard === 'function') {
        const personaBtn = document.createElement('button');
        personaBtn.type = 'button';
        personaBtn.className = 'stam-btn';
        personaBtn.textContent = '✨ Persona';
        personaBtn.addEventListener('click', onOpenPersonaWizard);
        modeRow.append(personaBtn);
    }
    idCard.append(modeRow);
    container.append(idCard);

    // 2. Resources Card (HP, Energy, Currency)
    const resCard = document.createElement('section');
    resCard.className = 'stam-card';
    const resTitle = document.createElement('h3');
    resTitle.className = 'stam-card-title';
    resTitle.textContent = 'Resources';
    resCard.append(resTitle);

    function addResourceRow(label, val, max, step, fillClass, onAdjust) {
        const wrap = document.createElement('div');
        const top = document.createElement('div');
        top.className = 'stam-row';
        const lbl = document.createElement('span');
        lbl.textContent = max !== null ? `${label}: ${val} / ${max}` : `${label}: ${val}g`;
        const ctrls = document.createElement('div');
        ctrls.className = 'stam-row';
        const minusBtn = document.createElement('button');
        minusBtn.type = 'button';
        minusBtn.className = 'stam-icon-btn';
        minusBtn.textContent = `-${step}`;
        minusBtn.setAttribute('aria-label', `Decrease ${label} by ${step}`);
        minusBtn.addEventListener('click', () => onAdjust(-step));
        const plusBtn = document.createElement('button');
        plusBtn.type = 'button';
        plusBtn.className = 'stam-icon-btn';
        plusBtn.textContent = `+${step}`;
        plusBtn.setAttribute('aria-label', `Increase ${label} by ${step}`);
        plusBtn.addEventListener('click', () => onAdjust(step));
        ctrls.append(minusBtn, plusBtn);
        top.append(lbl, ctrls);
        wrap.append(top);
        if (max !== null && max > 0) {
            const meter = document.createElement('div');
            meter.className = 'stam-meter';
            const fill = document.createElement('div');
            fill.className = `stam-meter-fill ${fillClass}`;
            fill.style.width = `${Math.max(0, Math.min(100, Math.round((val / max) * 100)))}%`;
            meter.append(fill);
            wrap.append(meter);
        }
        resCard.append(wrap);
    }

    addResourceRow('HP', res.hp, res.maxHp, 2, 'stam-meter-hp', (delta) => {
        store.updateCampaign(campaign.campaignId, (d) => {
            d.player.resources.hp = Math.max(0, Math.min(d.player.resources.maxHp, d.player.resources.hp + delta));
        });
    });
    addResourceRow('Energy', res.energy, res.maxEnergy, 1, 'stam-meter-en', (delta) => {
        store.updateCampaign(campaign.campaignId, (d) => {
            d.player.resources.energy = Math.max(
                0,
                Math.min(d.player.resources.maxEnergy, d.player.resources.energy + delta),
            );
        });
    });
    addResourceRow('Currency', res.currency, null, 5, '', (delta) => {
        store.updateCampaign(campaign.campaignId, (d) => {
            d.player.resources.currency = Math.max(0, d.player.resources.currency + delta);
        });
    });
    container.append(resCard);
    if (isFeatureEnabled(campaign, 'combat')) {
        container.append(combatCard({ campaign, store, onToast, onStageRoll }));
    }
    const renderTail = () => renderCharacterExtras(container, { campaign, store, onToast, onStageRoll, onRest, groupMembers });

    // 3. Mode-Specific Progression Sheet
    if (campaign.progressionMode === 'power_scaling') {
        renderPowerScalingSection(container, { campaign, store, onToast, onStageRoll });
        renderTail();
        return;
    }
    if (campaign.progressionMode === 'stat_skill') {
        renderStatSkillSection(container, { campaign, store, onToast, onStageRoll });
        renderTail();
        return;
    }

    // Simple Level: Milestones + Narrative Traits
    const msCard = document.createElement('section');
    msCard.className = 'stam-card';
    const msCur = prog.milestones?.current ?? 0;
    const msReq = prog.milestones?.required ?? 3;
    const msHeader = document.createElement('div');
    msHeader.className = 'stam-card-header';
    const msTitle = document.createElement('h3');
    msTitle.className = 'stam-card-title';
    msTitle.textContent = `Milestones (${msCur}/${msReq})`;
    const msBtn = document.createElement('button');
    msBtn.type = 'button';
    msBtn.className = 'stam-btn stam-btn-primary';
    msBtn.textContent = '+ Milestone';
    msBtn.addEventListener('click', () => {
        /** @type {string[]} */
        let notes = [];
        store.updateCampaign(campaign.campaignId, (d) => {
            const resDelta = simpleLevelStrategy.applyDelta(
                d.player,
                { milestone: true, reason: 'Manual milestone' },
                { day: d.calendar.day },
            );
            d.player = resDelta.updatedState;
            notes = resDelta.notifications;
        });
        if (notes.length) onToast({ message: notes.join(' · '), tone: 'ok' });
    });
    msHeader.append(msTitle, msBtn);
    const msMeter = document.createElement('div');
    msMeter.className = 'stam-meter';
    const msFill = document.createElement('div');
    msFill.className = 'stam-meter-fill stam-meter-ok';
    msFill.style.width = `${Math.min(100, Math.round((msCur / Math.max(1, msReq)) * 100))}%`;
    msMeter.append(msFill);
    msCard.append(msHeader, msMeter);
    container.append(msCard);

    const traitsCard = document.createElement('section');
    traitsCard.className = 'stam-card';
    const traitsTitle = document.createElement('h3');
    traitsTitle.className = 'stam-card-title';
    traitsTitle.textContent = 'Narrative Traits (+2 Check Bonus)';
    traitsCard.append(traitsTitle);
    const traitList = document.createElement('div');
    traitList.className = 'stam-roller-row';
    for (const trait of prog.traits ?? []) {
        const traitBtn = document.createElement('button');
        traitBtn.type = 'button';
        traitBtn.className = 'stam-btn';
        traitBtn.textContent = `🎲 ${trait}`;
        traitBtn.addEventListener('click', () => {
            const check = resolvePlayerCheck(simpleLevelStrategy, player, {
                label: `${trait} Check`,
                traitName: trait,
                dc: 13,
            });
            onStageRoll(check);
            onToast({ message: check.mechanicalSummary, tone: 'info' });
        });
        traitList.append(traitBtn);
    }
    traitsCard.append(traitList);

    const addRow = document.createElement('form');
    addRow.className = 'stam-row';
    const traitInput = document.createElement('input');
    traitInput.type = 'text';
    traitInput.className = 'stam-input';
    traitInput.style.flex = '1 1 160px';
    traitInput.placeholder = 'Add trait (e.g., Silver-Tongued)';
    const addBtn = document.createElement('button');
    addBtn.type = 'submit';
    addBtn.className = 'stam-btn';
    addBtn.textContent = 'Add';
    addRow.append(traitInput, addBtn);
    addRow.addEventListener('submit', (e) => {
        e.preventDefault();
        const val = traitInput.value.trim();
        if (!val) return;
        store.updateCampaign(campaign.campaignId, (d) => {
            d.player = simpleLevelStrategy.applyDelta(d.player, { addTrait: val }).updatedState;
        });
    });
    traitsCard.append(addRow);
    container.append(traitsCard);
    renderTail();
}
