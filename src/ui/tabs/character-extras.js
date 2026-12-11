/**
 * @fileoverview Character tab panels for status effects, abilities, resting and companions.
 */

import { learnAbility, useAbility, validateAbilities } from '../../engine/abilities.js';
import { addCondition, removeCondition, resolvePlayerCheck, validateConditions } from '../../engine/conditions.js';
import { addGroupCompanions, joinParty, leaveParty, listCompanions } from '../../engine/party.js';
import { getProgressionStrategy } from '../../engine/progression/index.js';
import { isFeatureEnabled } from '../../state/features.js';
import { button, card, h, input, select, stageSummary } from '../dom.js';
import { diceCard } from './character-combat.js';

/**
 * @param {HTMLElement} container
 * @param {Object} deps
 * @param {Record<string, any>} deps.campaign
 * @param {Record<string, any>} deps.store
 * @param {(opts: Record<string, any>) => void} deps.onToast
 * @param {(roll: Record<string, any>) => void} deps.onStageRoll
 * @param {(kind: 'short' | 'long') => Promise<string | null>} [deps.onRest]
 * @param {Array<{ name: string }>} [deps.groupMembers]
 */
export function renderCharacterExtras(container, deps) {
    const c = deps.campaign;
    if (isFeatureEnabled(c, 'conditions')) container.append(conditionsCard(deps));
    if (isFeatureEnabled(c, 'abilities')) container.append(abilitiesCard(deps));
    if (isFeatureEnabled(c, 'conditions')) container.append(restCard(deps));
    if (isFeatureEnabled(c, 'npcMemory')) container.append(partyCard(deps));
    if (isFeatureEnabled(c, 'diceRoller')) container.append(diceCard(deps));
}

function update(deps, fn) {
    deps.store.updateCampaign(deps.campaign.campaignId, (d) => {
        fn(d);
    });
}

function conditionsCard(deps) {
    const conds = validateConditions(deps.campaign.player.conditions);
    const section = card('Status effects', conds.length ? String(conds.length) : undefined);
    if (conds.length === 0) section.append(h('p', { className: 'stam-muted', text: 'No active effects.' }));
    for (const c of conds) {
        const bits = [];
        if (c.checkModifier) bits.push(`checks ${c.checkModifier > 0 ? '+' : ''}${c.checkModifier}`);
        if (c.hpPerHour) bits.push(`${c.hpPerHour > 0 ? '+' : ''}${c.hpPerHour} HP/h`);
        bits.push(c.hoursLeft === null ? 'until removed' : `${c.hoursLeft}h left`);
        section.append(
            h(
                'div',
                { className: 'stam-row' },
                h('span', { text: `${c.name} · ${bits.join(' · ')}`, style: { flex: '1 1 auto' } }),
                button('Remove', () => update(deps, (d) => { d.player.conditions = removeCondition(d.player.conditions, c.id); }), {
                    ariaLabel: `Remove ${c.name}`,
                }),
            ),
        );
    }
    const name = input('Effect (e.g. Poisoned)');
    const mod = input('Check +/-', { type: 'number', value: '0' });
    const hours = input('Hours (blank = until removed)', { type: 'number', min: '1' });
    const form = h('form', { className: 'stam-row' }, name, mod, hours, h('button', { className: 'stam-btn', text: 'Add', attrs: { type: 'submit' } }));
    form.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!name.value.trim()) return;
        update(deps, (d) => {
            d.player.conditions = addCondition(d.player.conditions ?? [], {
                name: name.value,
                checkModifier: Number(mod.value) || 0,
                hoursLeft: hours.value ? Number(hours.value) : null,
            });
        });
    });
    section.append(form);
    return section;
}

function abilitiesCard(deps) {
    const { campaign, store, onToast, onStageRoll } = deps;
    const abilities = validateAbilities(campaign.player.abilities);
    const section = card('Abilities', `${campaign.player.resources.energy} EN`);
    if (abilities.length === 0) section.append(h('p', { className: 'stam-muted', text: 'No abilities yet. The story can teach some, or add one here.' }));
    for (const a of abilities) {
        const useBtn = button(`Use (${a.energyCost} EN)`, () => {
            const used = useAbility(store.getCampaign(campaign.campaignId).player, a.id);
            if (!used.ok) {
                onToast({ message: used.error, tone: 'warn' });
                return;
            }
            update(deps, (d) => { d.player.resources.energy = used.player.resources.energy; });
            if (a.checkBonus) {
                const strategy = getProgressionStrategy(campaign.progressionMode);
                const check = resolvePlayerCheck(strategy, used.player, { label: a.name, dc: 12, abilityBonus: a.checkBonus }, { powerSystem: campaign.world?.powerSystem });
                stageSummary(store, onStageRoll, `Used ${used.summary}. ${check.mechanicalSummary}`);
                onToast({ message: check.mechanicalSummary, tone: 'info' });
            } else {
                stageSummary(store, onStageRoll, `Used ${used.summary}`);
                onToast({ message: `Used ${used.summary}`, tone: 'info' });
            }
        }, { disabled: campaign.player.resources.energy < a.energyCost });
        const forget = button('Forget', () => update(deps, (d) => { d.player.abilities = validateAbilities(d.player.abilities).filter((x) => x.id !== a.id); }), {
            ariaLabel: `Forget ${a.name}`,
        });
        section.append(
            h(
                'div',
                { className: 'stam-item-card' },
                h('strong', { text: `${a.name}${a.checkBonus ? ` (${a.checkBonus > 0 ? '+' : ''}${a.checkBonus} to its check)` : ''}` }),
                a.description ? h('span', { className: 'stam-muted', text: a.description }) : null,
                h('div', { className: 'stam-row' }, useBtn, forget),
            ),
        );
    }
    const name = input('Ability name');
    const cost = input('Energy cost', { type: 'number', value: '2', min: '0' });
    const bonus = input('Check bonus', { type: 'number', value: '2' });
    const form = h('form', { className: 'stam-row' }, name, cost, bonus, h('button', { className: 'stam-btn', text: 'Learn', attrs: { type: 'submit' } }));
    form.addEventListener('submit', (e) => {
        e.preventDefault();
        const res = learnAbility(campaign.player.abilities ?? [], { name: name.value, energyCost: Number(cost.value), checkBonus: Number(bonus.value) });
        if (!res.learned) {
            onToast({ message: 'Give it a new name.', tone: 'warn' });
            return;
        }
        update(deps, (d) => { d.player.abilities = res.abilities; });
    });
    section.append(form);
    return section;
}

function restCard(deps) {
    const section = card('Rest');
    section.append(h('p', { className: 'stam-muted', text: 'Short rest: 1 hour, a quarter of HP and half of energy. Long rest: 8 hours, everything.' }));
    const rest = (kind) => async () => {
        const summary = await deps.onRest?.(kind);
        if (summary) stageSummary(deps.store, deps.onStageRoll, summary);
    };
    const disabled = Boolean(deps.campaign.world?.encounter);
    section.append(h('div', { className: 'stam-row' }, button('Short rest', rest('short'), { disabled }), button('Long rest', rest('long'), { disabled })));
    return section;
}

function partyCard(deps) {
    const { campaign, store, onToast } = deps;
    const companions = listCompanions(campaign);
    const section = card('Party', companions.length ? String(companions.length) : undefined);
    for (const c of companions) {
        section.append(
            h(
                'div',
                { className: 'stam-row' },
                h('span', { text: c.name, style: { flex: '1 1 auto' } }),
                button('Part ways', () => {
                    const res = leaveParty(store.getCampaign(campaign.campaignId), c.npcId);
                    if (res.ok) store.updateCampaign(campaign.campaignId, () => res.campaign);
                }, { ariaLabel: `${c.name} leaves the party` }),
            ),
        );
    }
    const here = campaign.world?.map?.currentNodeId;
    const candidates = Object.values(campaign.npcs ?? {})
        .filter((n) => n.currentNodeId === here && n.status !== 'dead' && !companions.some((c) => c.npcId === n.npcId))
        .map((n) => ({ value: n.npcId, label: n.name ?? n.npcId }));
    const missing = (deps.groupMembers ?? []).filter((m) => !companions.some((c) => c.name.toLowerCase() === m.name.toLowerCase()));
    if (missing.length > 0) {
        section.append(
            button(`Add group members (${missing.map((m) => m.name).join(', ')})`, () => {
                const res = addGroupCompanions(store.getCampaign(campaign.campaignId), missing);
                store.updateCampaign(campaign.campaignId, () => res.campaign);
                onToast({ message: res.notes.join(' · ') || 'Nobody could join.', tone: res.notes.length ? 'ok' : 'warn' });
            }),
        );
    }
    if (companions.length === 0 && candidates.length === 0 && missing.length === 0) {
        section.append(h('p', { className: 'stam-muted', text: 'Nobody travels with you. Characters at your location can join.' }));
    }
    if (candidates.length > 0) {
        const pick = select(candidates, undefined, 'Character to invite');
        section.append(
            h(
                'div',
                { className: 'stam-row' },
                pick,
                button('Invite', () => {
                    const res = joinParty(store.getCampaign(campaign.campaignId), pick.value);
                    if (!res.ok) onToast({ message: res.error, tone: 'warn' });
                    else store.updateCampaign(campaign.campaignId, () => res.campaign);
                }),
            ),
        );
    }
    return section;
}
