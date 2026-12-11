/**
 * @fileoverview Progression-mode-specific Character Tab sections for `power_scaling`
 * and `stat_skill` (keeps character-tab.js cleanly modular and under 350 lines).
 */

import { resolvePlayerCheck } from '../../engine/conditions.js';
import { getTierLabel, powerScalingStrategy } from '../../engine/progression/power-scaling.js';
import { computeAttributeModifier, statSkillStrategy } from '../../engine/progression/stat-skill.js';

/**
 * Renders the Mode 1 (`power_scaling`) tier, hidden-power, breakthrough, affinities,
 * and Power System framework viewer cards.
 * @param {HTMLElement} container
 * @param {{ campaign: Record<string, any>, store: any, onToast: Function, onStageRoll: Function }} deps
 */
export function renderPowerScalingSection(container, { campaign, store, onToast, onStageRoll }) {
    const player = campaign.player;
    const prog = player.progression ?? powerScalingStrategy.createInitialState();
    const ps = campaign.world?.powerSystem ?? {};

    // 1. Tier & Hidden Power Card
    const tierCard = document.createElement('section');
    tierCard.className = 'stam-card';
    const top = document.createElement('div');
    top.className = 'stam-card-header';
    const title = document.createElement('h3');
    title.className = 'stam-card-title';
    title.textContent = `True Tier ${prog.trueTier} · ${getTierLabel(prog.trueTier, ps)}`;
    const idxBadge = document.createElement('span');
    idxBadge.className = 'stam-badge';
    idxBadge.textContent =
        typeof prog.powerIndex === 'number' ? `Power ${prog.powerIndex}` : 'Unquantified';
    top.append(title, idxBadge);

    const hiddenRow = document.createElement('div');
    hiddenRow.className = 'stam-row';
    const pText = document.createElement('span');
    pText.className = 'stam-muted';
    const isHidden = prog.perceivedTier !== prog.trueTier;
    pText.textContent = `Perceived: T${prog.perceivedTier} (${getTierLabel(prog.perceivedTier, ps)})${isHidden ? ' · Hidden' : ''}`;

    const maskCtrls = document.createElement('div');
    maskCtrls.className = 'stam-row';
    const lowerBtn = document.createElement('button');
    lowerBtn.type = 'button';
    lowerBtn.className = 'stam-icon-btn';
    lowerBtn.textContent = 'Mask -';
    lowerBtn.addEventListener('click', () => {
        store.updateCampaign(campaign.campaignId, (d) => {
            const cur = d.player.progression.perceivedTier ?? 1;
            d.player.progression = powerScalingStrategy.applyDelta(d.player, {
                setPerceivedTier: Math.max(1, cur - 1),
            }).updatedState.progression;
        });
    });
    const raiseBtn = document.createElement('button');
    raiseBtn.type = 'button';
    raiseBtn.className = 'stam-icon-btn';
    raiseBtn.textContent = 'Mask +';
    raiseBtn.addEventListener('click', () => {
        store.updateCampaign(campaign.campaignId, (d) => {
            const cur = d.player.progression.perceivedTier ?? 1;
            d.player.progression = powerScalingStrategy.applyDelta(d.player, {
                setPerceivedTier: Math.min(d.player.progression.trueTier, cur + 1),
            }).updatedState.progression;
        });
    });
    maskCtrls.append(lowerBtn, raiseBtn);
    hiddenRow.append(pText, maskCtrls);

    // Breakthrough meter
    const btRow = document.createElement('div');
    btRow.className = 'stam-card-header';
    const btLbl = document.createElement('span');
    btLbl.textContent = `Breakthrough: ${prog.breakthroughProgress ?? 0}%`;
    const btBtn = document.createElement('button');
    btBtn.type = 'button';
    btBtn.className = 'stam-btn stam-btn-primary';
    btBtn.textContent = '+25% Breakthrough';
    btBtn.addEventListener('click', () => {
        /** @type {string[]} */
        let notes = [];
        store.updateCampaign(campaign.campaignId, (d) => {
            const r = powerScalingStrategy.applyDelta(
                d.player,
                { breakthroughDelta: 25 },
                { powerSystem: d.world?.powerSystem },
            );
            d.player = r.updatedState;
            notes = r.notifications;
        });
        if (notes.length) onToast({ message: notes.join(' · '), tone: 'ok' });
    });
    btRow.append(btLbl, btBtn);

    const btMeter = document.createElement('div');
    btMeter.className = 'stam-meter';
    const btFill = document.createElement('div');
    btFill.className = 'stam-meter-fill stam-meter-ok';
    btFill.style.width = `${Math.min(100, prog.breakthroughProgress ?? 0)}%`;
    btMeter.append(btFill);

    tierCard.append(top, hiddenRow, btRow, btMeter);
    container.append(tierCard);

    // 2. Affinities & Quick Contest Card
    const affCard = document.createElement('section');
    affCard.className = 'stam-card';
    const affTitle = document.createElement('h3');
    affTitle.className = 'stam-card-title';
    affTitle.textContent = `Affinities: ${(prog.affinities ?? []).join(', ') || 'None'}`;
    const quickBtn = document.createElement('button');
    quickBtn.type = 'button';
    quickBtn.className = 'stam-btn';
    quickBtn.textContent = `🎲 Roll Same-Tier Contest (T${prog.trueTier})`;
    quickBtn.addEventListener('click', () => {
        const res = resolvePlayerCheck(
            powerScalingStrategy,
            player,
            { label: 'Resonance Clash', targetTier: prog.trueTier, dc: 12 },
            { powerSystem: ps },
        );
        onStageRoll(res);
        onToast({ message: res.mechanicalSummary, tone: 'info' });
    });
    affCard.append(affTitle, quickBtn);
    container.append(affCard);

    // 3. World Power System Viewer
    if (ps.name) {
        const psCard = document.createElement('section');
        psCard.className = 'stam-card';
        const psHead = document.createElement('h3');
        psHead.className = 'stam-card-title';
        psHead.textContent = `Power System: ${ps.name}`;
        const psMeta = document.createElement('div');
        psMeta.className = 'stam-muted';
        psMeta.textContent = [ps.source, ps.drawbacks ? `Drawback: ${ps.drawbacks}` : '']
            .filter(Boolean)
            .join(' · ');
        psCard.append(psHead, psMeta);
        for (const t of ps.tiers ?? []) {
            const row = document.createElement('div');
            row.className = 'stam-muted';
            row.textContent = `T${t.rank} ${t.label} (${t.powerRange?.[0] ?? '?'}-${t.powerRange?.[1] ?? '?'}): ${t.description}`;
            psCard.append(row);
        }
        container.append(psCard);
    }
}

/**
 * Renders the Mode 2 (`stat_skill`) Main Level, Attribute grid, and Independent Skills list.
 * @param {HTMLElement} container
 * @param {{ campaign: Record<string, any>, store: any, onToast: Function, onStageRoll: Function }} deps
 */
export function renderStatSkillSection(container, { campaign, store, onToast, onStageRoll }) {
    const player = campaign.player;
    const prog = player.progression ?? statSkillStrategy.createInitialState();

    // 1. Main Level & XP Card
    const xpCard = document.createElement('section');
    xpCard.className = 'stam-card';
    const top = document.createElement('div');
    top.className = 'stam-card-header';
    const lbl = document.createElement('h3');
    lbl.className = 'stam-card-title';
    lbl.textContent = `Main Lv.${prog.mainLevel} (${prog.mainXp}/${prog.mainXpToNext} XP)`;
    const xpBtn = document.createElement('button');
    xpBtn.type = 'button';
    xpBtn.className = 'stam-btn stam-btn-primary';
    xpBtn.textContent = '+50 XP';
    xpBtn.addEventListener('click', () => {
        /** @type {string[]} */
        let notes = [];
        store.updateCampaign(campaign.campaignId, (d) => {
            const r = statSkillStrategy.applyDelta(d.player, { mainXpDelta: 50 });
            d.player = r.updatedState;
            notes = r.notifications;
        });
        if (notes.length) onToast({ message: notes.join(' · '), tone: 'ok' });
    });
    top.append(lbl, xpBtn);
    const meter = document.createElement('div');
    meter.className = 'stam-meter';
    const fill = document.createElement('div');
    fill.className = 'stam-meter-fill stam-meter-ok';
    fill.style.width = `${Math.min(100, Math.round((prog.mainXp / Math.max(1, prog.mainXpToNext)) * 100))}%`;
    meter.append(fill);
    xpCard.append(top, meter);
    container.append(xpCard);

    // 2. Attributes Grid
    const attrCard = document.createElement('section');
    attrCard.className = 'stam-card';
    const attrTop = document.createElement('div');
    attrTop.className = 'stam-card-header';
    const attrTitle = document.createElement('h3');
    attrTitle.className = 'stam-card-title';
    attrTitle.textContent = 'Attributes';
    attrTop.append(attrTitle);
    if ((prog.unspentAttributePoints ?? 0) > 0) {
        const pts = document.createElement('span');
        pts.className = 'stam-badge stam-badge-ok';
        pts.textContent = `${prog.unspentAttributePoints} pts unspent`;
        attrTop.append(pts);
    }
    attrCard.append(attrTop);

    const grid = document.createElement('div');
    grid.className = 'stam-attr-grid';
    for (const [key, score] of Object.entries(prog.attributes ?? {})) {
        const mod = computeAttributeModifier(Number(score));
        const cell = document.createElement('div');
        cell.className = 'stam-attr-cell';
        const info = document.createElement('span');
        info.textContent = `${key} ${score} (${mod >= 0 ? '+' : ''}${mod})`;
        cell.append(info);
        if ((prog.unspentAttributePoints ?? 0) > 0) {
            const plus = document.createElement('button');
            plus.type = 'button';
            plus.className = 'stam-icon-btn';
            plus.textContent = '+1';
            plus.setAttribute('aria-label', `Increase ${key}`);
            plus.addEventListener('click', () => {
                store.updateCampaign(campaign.campaignId, (d) => {
                    d.player = statSkillStrategy.applyDelta(d.player, {
                        allocateAttribute: { attr: key, delta: 1, spendPoint: true },
                    }).updatedState;
                });
            });
            cell.append(plus);
        }
        grid.append(cell);
    }
    attrCard.append(grid);
    container.append(attrCard);

    // 3. Independent Skills List
    const skCard = document.createElement('section');
    skCard.className = 'stam-card';
    const skTitle = document.createElement('h3');
    skTitle.className = 'stam-card-title';
    skTitle.textContent = 'Independent Skills';
    skCard.append(skTitle);

    for (const [skillId, sk] of Object.entries(prog.skills ?? {})) {
        const row = document.createElement('div');
        row.className = 'stam-item-card';
        const head = document.createElement('div');
        head.className = 'stam-card-header';
        const nameWrap = document.createElement('div');
        const nm = document.createElement('strong');
        nm.textContent = `${sk.name} · Lv.${sk.level}`;
        const sub = document.createElement('div');
        sub.className = 'stam-muted';
        sub.textContent = `${sk.attr} · ${sk.xp}/${sk.xpToNext} XP`;
        nameWrap.append(nm, sub);

        const acts = document.createElement('div');
        acts.className = 'stam-row';
        const rollBtn = document.createElement('button');
        rollBtn.type = 'button';
        rollBtn.className = 'stam-btn';
        rollBtn.textContent = '🎲 Roll';
        rollBtn.addEventListener('click', () => {
            const res = resolvePlayerCheck(statSkillStrategy, player, { skillId, dc: 13 });
            onStageRoll(res);
            onToast({ message: res.mechanicalSummary, tone: 'info' });
        });
        const tickBtn = document.createElement('button');
        tickBtn.type = 'button';
        tickBtn.className = 'stam-btn';
        tickBtn.textContent = '+Tick';
        tickBtn.addEventListener('click', () => {
            /** @type {string[]} */
            let notes = [];
            store.updateCampaign(campaign.campaignId, (d) => {
                const r = statSkillStrategy.applyDelta(d.player, { skillTicks: [{ skillId, ticks: 1 }] });
                d.player = r.updatedState;
                notes = r.notifications;
            });
            if (notes.length) onToast({ message: notes.join(' · '), tone: 'ok' });
        });
        acts.append(rollBtn, tickBtn);
        head.append(nameWrap, acts);
        row.append(head);
        skCard.append(row);
    }
    container.append(skCard);
}
