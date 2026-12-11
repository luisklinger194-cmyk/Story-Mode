/**
 * @fileoverview Character tab panels for combat encounters and the free dice roller with its log.
 * Each resolved attack is queued for the narrator the same way a check is.
 */

import {
    getActiveCombatant,
    getEncounterOutcome,
    getPlayerDefense,
    getWeaponDamage,
    nextTurn,
    npcAttack,
    playerAttack,
    startEncounter,
} from '../../engine/combat.js';
import { resolvePlayerCheck } from '../../engine/conditions.js';
import { appendRollLog, rollExtended } from '../../engine/dice-notation.js';
import { listCompanions } from '../../engine/party.js';
import { getProgressionStrategy } from '../../engine/progression/index.js';
import { button, card, h, input, select, stageSummary } from '../dom.js';

/**
 * @typedef {{ campaign: Record<string, any>, store: Record<string, any>, onToast: Function, onStageRoll: Function }} PanelDeps
 */

function logRoll(store, campaignId, entry) {
    store.updateCampaign(campaignId, (d) => {
        d.memory.rollLog = appendRollLog(d.memory.rollLog, entry, d.calendar);
    });
}

/**
 * @param {PanelDeps} deps
 * @returns {HTMLElement}
 */
export function combatCard(deps) {
    const { campaign, store, onToast, onStageRoll } = deps;
    const enc = campaign.world?.encounter ?? null;
    const id = campaign.campaignId;
    const section = card('Combat', enc ? `Round ${enc.round}` : undefined);
    const save = (patch) => store.updateCampaign(id, (d) => { Object.assign(d, patch(d)); });

    if (!enc) {
        section.append(h('p', { className: 'stam-muted', text: 'No fight. The story starts one, or set one up here.' }));
        const name = input('Enemy name');
        const hp = input('HP', { type: 'number', value: '8', min: '1' });
        const def = input('Defense', { type: 'number', value: '12', min: '1' });
        const dmg = input('Damage', { value: '1d6' });
        const form = h('form', { className: 'stam-row' }, name, hp, def, dmg, h('button', { className: 'stam-btn', text: 'Start fight', attrs: { type: 'submit' } }));
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            const fresh = store.getCampaign(id);
            const started = startEncounter({
                playerName: fresh.player.name,
                companions: listCompanions(fresh),
                enemies: [{ name: name.value || 'Foe', hp: Number(hp.value), defense: Number(def.value), damage: dmg.value }],
            });
            if (!started) {
                onToast({ message: 'Could not start the fight.', tone: 'warn' });
                return;
            }
            save((d) => ({ world: { ...d.world, encounter: started } }));
            stageSummary(store, onStageRoll, `Combat begins. Turn order: ${started.combatants.map((c) => c.name).join(', ')}`);
        });
        section.append(form);
        return section;
    }

    const player = campaign.player;
    const outcome = getEncounterOutcome(enc, player);
    const active = getActiveCombatant(enc);
    for (const c of enc.combatants) {
        const hpText = c.side === 'player' ? `${player.resources.hp}/${player.resources.maxHp}` : `${c.hp}/${c.maxHp}`;
        const marker = c === active ? '> ' : '';
        const down = (c.side === 'player' ? player.resources.hp : c.hp) <= 0 ? ' · down' : '';
        section.append(h('div', { className: 'stam-row', text: `${marker}${c.name} · ${c.side} · HP ${hpText} · DEF ${c.side === 'player' ? getPlayerDefense(player) : c.defense}${down}` }));
    }

    // The card shows the latest result itself; a toast per swing would bury the screen mid-fight.
    const last = (campaign.memory?.rollLog ?? []).at(-1);
    const isCombatRoll = last && (last.label.startsWith('Attack ') || last.label.endsWith(' attacks'));
    if (isCombatRoll) section.append(h('p', { className: 'stam-muted', text: `Last: ${last.breakdown}` }));

    if (outcome !== 'ongoing') {
        section.append(h('p', { className: 'stam-muted', text: outcome === 'victory' ? 'All enemies are down.' : 'You are down.' }));
    } else if (active?.side === 'player') {
        const weapon = getWeaponDamage(player);
        const targets = enc.combatants.filter((c) => c.side === 'enemy' && c.hp > 0).map((c) => ({ value: c.id, label: `${c.name} (${c.hp} HP)` }));
        const pick = select(targets, undefined, 'Target');
        const attack = button(`Attack with ${weapon.name} (${weapon.damage})`, () => {
            const fresh = store.getCampaign(id);
            const target = fresh.world.encounter.combatants.find((c) => c.id === pick.value);
            if (!target) return;
            const strategy = getProgressionStrategy(fresh.progressionMode);
            const check = resolvePlayerCheck(strategy, fresh.player, { label: `Attack ${target.name}`, dc: target.defense }, { powerSystem: fresh.world?.powerSystem });
            const res = playerAttack(fresh.world.encounter, target.id, check, { damage: weapon.damage });
            if (!res.ok) {
                onToast({ message: res.error, tone: 'warn' });
                return;
            }
            save((d) => ({ world: { ...d.world, encounter: nextTurn(res.encounter, d.player) } }));
            logRoll(store, id, { label: `Attack ${target.name}`, notation: '1d20', total: check.rollDetails?.total ?? 0, breakdown: res.summary });
            stageSummary(store, onStageRoll, res.summary);
        });
        section.append(h('div', { className: 'stam-row' }, pick, attack), button('Other action (end turn)', () => save((d) => ({ world: { ...d.world, encounter: nextTurn(d.world.encounter, d.player) } }))));
    } else if (active) {
        section.append(
            button(`Resolve ${active.name}'s turn`, () => {
                const fresh = store.getCampaign(id);
                const res = npcAttack(fresh.world.encounter, fresh.player, { playerDefense: getPlayerDefense(fresh.player) });
                if (!res.ok) {
                    onToast({ message: res.error, tone: 'warn' });
                    return;
                }
                save((d) => ({ player: res.player, world: { ...d.world, encounter: res.encounter } }));
                logRoll(store, id, { label: `${active.name} attacks`, notation: '1d20', total: res.total, breakdown: res.summary });
                stageSummary(store, onStageRoll, res.summary);
            }, { className: 'stam-btn stam-btn-primary' }),
        );
    }
    section.append(
        button('End fight', () => {
            save((d) => ({ world: { ...d.world, encounter: null } }));
            stageSummary(store, onStageRoll, outcome === 'victory' ? 'The fight is won.' : 'The fight ends.');
        }),
    );
    return section;
}

/**
 * @param {PanelDeps} deps
 * @returns {HTMLElement}
 */
export function diceCard(deps) {
    const { campaign, store, onToast, onStageRoll } = deps;
    const section = card('Dice');
    const notation = input('1d20+3, 4d6kh3, 3d6!, 4dF', { value: '1d20' });
    const label = input('What is it for? (optional)');
    const roll = (queue) => () => {
        try {
            const res = rollExtended(notation.value);
            const text = `${label.value.trim() ? `${label.value.trim()}: ` : ''}${res.breakdown}`;
            logRoll(store, campaign.campaignId, { label: label.value, notation: res.notation, total: res.total, breakdown: res.breakdown });
            if (queue) stageSummary(store, onStageRoll, text);
            onToast({ message: text, tone: 'info' });
        } catch (err) {
            onToast({ message: err instanceof Error ? err.message : String(err), tone: 'warn' });
        }
    };
    section.append(notation, label, h('div', { className: 'stam-row' }, button('Roll', roll(false)), button('Roll and tell the narrator', roll(true), { className: 'stam-btn stam-btn-primary' })));
    const log = (campaign.memory?.rollLog ?? []).slice(-8).reverse();
    if (log.length) {
        const list = h('div', { className: 'stam-roll-log' });
        for (const e of log) list.append(h('div', { className: 'stam-muted', text: `Day ${e.day} ${String(e.hour).padStart(2, '0')}:00 · ${e.label ? `${e.label} · ` : ''}${e.breakdown}` }));
        section.append(list);
    }
    return section;
}
