/**
 * @fileoverview Combat encounters: combatants with HP, initiative order, attacks and damage.
 * Every roll happens here; the narrator receives the resolved result as a pre-resolved check.
 * The player's own HP stays in `player.resources`, so the encounter never duplicates it.
 */

import { isSafeIdentifier, toSafeSlug } from '../state/constants.js';
import { clampNumber, cleanString, isPlainObject } from '../state/validators.js';
import { rollCheck } from './dice.js';
import { parseExtendedNotation, rollExtended } from './dice-notation.js';

const MAX_COMBATANTS = 12;
const SIDES = new Set(['player', 'ally', 'enemy']);
export const PLAYER_COMBATANT_ID = 'player';

/**
 * @typedef {Object} Combatant
 * @property {string} id
 * @property {string} name
 * @property {'player'|'ally'|'enemy'} side
 * @property {number} hp
 * @property {number} maxHp
 * @property {number} defense
 * @property {number} attackBonus
 * @property {string} damage
 * @property {number} initiative
 * @property {string | null} npcId
 */

/**
 * @typedef {Object} Encounter
 * @property {boolean} active
 * @property {number} round
 * @property {number} turnIndex
 * @property {Combatant[]} combatants
 */

function cleanDamage(raw, fallback = '1d6') {
    const text = cleanString(raw, '', 40);
    if (!text) return fallback;
    try {
        parseExtendedNotation(text);
        return text.replace(/\s+/g, '');
    } catch {
        return fallback;
    }
}

/**
 * @param {unknown} raw
 * @param {Array<{ id: string }>} [taken]
 * @returns {Combatant | null}
 */
export function normalizeCombatant(raw, taken = []) {
    if (!isPlainObject(raw)) return null;
    const name = cleanString(raw.name, '', 60);
    if (!name) return null;
    const side = SIDES.has(raw.side) ? raw.side : 'enemy';
    const maxHp = Math.floor(clampNumber(raw.maxHp ?? raw.hp, 8, 1, 9999));
    let id = side === 'player' ? PLAYER_COMBATANT_ID : isSafeIdentifier(raw.id) ? raw.id.trim() : toSafeSlug(name, 'c_') || 'c_foe';
    const ids = new Set(taken.map((t) => t.id));
    if (side !== 'player') {
        let n = 2;
        const base = id;
        while (ids.has(id)) id = `${base}_${n++}`.slice(0, 80);
    }
    return {
        id,
        name,
        side,
        hp: Math.floor(clampNumber(raw.hp, maxHp, 0, maxHp)),
        maxHp,
        defense: Math.floor(clampNumber(raw.defense, 12, 1, 40)),
        attackBonus: Math.trunc(clampNumber(raw.attackBonus, 2, -5, 20)),
        damage: cleanDamage(raw.damage),
        initiative: Math.trunc(clampNumber(raw.initiative, 0, -10, 60)),
        npcId: isSafeIdentifier(raw.npcId) ? raw.npcId.trim() : null,
    };
}

/**
 * @param {unknown} raw
 * @returns {Encounter | null}
 */
export function validateEncounter(raw) {
    if (!isPlainObject(raw) || !raw.active) return null;
    /** @type {Combatant[]} */
    const combatants = [];
    for (const c of Array.isArray(raw.combatants) ? raw.combatants : []) {
        if (combatants.length >= MAX_COMBATANTS) break;
        const cb = normalizeCombatant(c, combatants);
        if (!cb || (cb.side === 'player' && combatants.some((o) => o.side === 'player'))) continue;
        combatants.push(cb);
    }
    if (!combatants.some((c) => c.side === 'enemy')) return null;
    return {
        active: true,
        round: Math.floor(clampNumber(raw.round, 1, 1, 9999)),
        turnIndex: Math.floor(clampNumber(raw.turnIndex, 0, 0, combatants.length - 1)),
        combatants,
    };
}

/**
 * Starts an encounter: the player, any companions, and the given enemies, in initiative order.
 * @param {{ playerName: string, companions?: Array<{ npcId: string, name: string }>, enemies: Array<Record<string, any>> }} setup
 * @param {{ rng?: () => number, playerInitiativeBonus?: number }} [options]
 * @returns {Encounter | null}
 */
export function startEncounter(setup, options = {}) {
    const raw = [
        { side: 'player', name: setup.playerName || 'You', hp: 1, maxHp: 1 },
        ...(setup.companions ?? []).map((c) => ({ side: 'ally', name: c.name, npcId: c.npcId, hp: 20, defense: 12, damage: '1d6' })),
        ...(setup.enemies ?? []).map((e) => ({ ...e, side: 'enemy' })),
    ];
    const enc = validateEncounter({ active: true, combatants: raw });
    if (!enc) return null;
    for (const c of enc.combatants) {
        const bonus = c.side === 'player' ? Math.trunc(options.playerInitiativeBonus ?? 0) : Math.floor(c.attackBonus / 2);
        c.initiative = rollCheck({ label: 'Initiative', modifier: bonus, dc: null, narrativeMode: true, rng: options.rng }).total;
    }
    enc.combatants.sort((a, b) => b.initiative - a.initiative || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return enc;
}

/**
 * @param {Combatant} c
 * @param {Record<string, any>} [player]
 */
export function isDown(c, player) {
    if (c.side === 'player') return Number(player?.resources?.hp ?? 1) <= 0;
    return c.hp <= 0;
}

/**
 * @param {Encounter} enc
 * @param {Record<string, any>} [player]
 * @returns {'ongoing' | 'victory' | 'defeat'}
 */
export function getEncounterOutcome(enc, player) {
    if (!enc) return 'ongoing';
    if (enc.combatants.filter((c) => c.side === 'enemy').every((c) => c.hp <= 0)) return 'victory';
    if (Number(player?.resources?.hp ?? 1) <= 0) return 'defeat';
    return 'ongoing';
}

/**
 * @param {Encounter} enc
 */
export function getActiveCombatant(enc) {
    return enc?.combatants?.[enc.turnIndex] ?? null;
}

/**
 * Moves to the next combatant that is still standing; a full pass starts a new round.
 * @param {Encounter} enc
 * @param {Record<string, any>} [player]
 * @returns {Encounter}
 */
export function nextTurn(enc, player) {
    const next = structuredClone(enc);
    const count = next.combatants.length;
    for (let step = 0; step < count; step += 1) {
        next.turnIndex += 1;
        if (next.turnIndex >= count) {
            next.turnIndex = 0;
            next.round += 1;
        }
        if (!isDown(next.combatants[next.turnIndex], player)) break;
    }
    return next;
}

/**
 * Resolves one attack roll and its damage. A natural 20 doubles the damage roll.
 * @param {{ attackerName: string, targetName: string, attackBonus: number, defense: number, damage: string }} attack
 * @param {{ rng?: () => number }} [options]
 */
export function resolveAttack(attack, options = {}) {
    const check = rollCheck({
        label: `${attack.attackerName} attacks ${attack.targetName}`,
        modifier: attack.attackBonus,
        dc: attack.defense,
        rng: options.rng,
    });
    const hit = check.roll.isNat20 || (!check.roll.isNat1 && check.total >= attack.defense);
    let damage = 0;
    let damageText = '';
    if (hit) {
        const dmg = rollExtended(attack.damage, { rng: options.rng });
        damage = Math.max(1, dmg.total * (check.roll.isNat20 ? 2 : 1));
        damageText = ` -> ${damage} damage${check.roll.isNat20 ? ' (critical, doubled)' : ''} [${dmg.breakdown}]`;
    }
    const summary = `${check.label}: ${check.roll.breakdown} vs defense ${attack.defense} -> ${hit ? 'HIT' : 'MISS'}${damageText}`;
    return { hit, crit: hit && check.roll.isNat20, damage, summary, check };
}

/** Damage multiplier per success tier of the player's attack check. */
const ATTACK_TIER_DAMAGE = Object.freeze({ crit_pass: 2, pass: 1, full: 1, partial: 0.5, fail: 0, crit_fail: 0 });

/**
 * The player attacks with a check already resolved through their progression strategy (so level,
 * skills, tiers and conditions count) against the target's defense as DC. A crit doubles the
 * damage and a partial success grazes for half.
 * @param {Encounter} enc
 * @param {string} targetId
 * @param {{ successTier: string, mechanicalSummary: string }} check
 * @param {{ damage?: string, rng?: () => number }} [options]
 */
export function playerAttack(enc, targetId, check, options = {}) {
    const target = enc.combatants.find((c) => c.id === targetId && c.side === 'enemy' && c.hp > 0);
    if (!target) return { ok: false, error: 'Pick a standing enemy.' };
    const mult = ATTACK_TIER_DAMAGE[check?.successTier] ?? 0;
    let damage = 0;
    let damageText = ' -> no damage';
    if (mult > 0) {
        const dmg = rollExtended(cleanDamage(options.damage, '1d6'), { rng: options.rng });
        damage = Math.max(1, Math.floor(dmg.total * mult));
        damageText = ` -> ${damage} damage to ${target.name}${mult === 2 ? ' (critical, doubled)' : mult < 1 ? ' (graze, halved)' : ''} [${dmg.breakdown}]`;
    }
    const next = structuredClone(enc);
    const t = next.combatants.find((c) => c.id === targetId);
    if (t) t.hp = Math.max(0, t.hp - damage);
    const downed = t && t.hp === 0 ? ` ${t.name} is down.` : '';
    return { ok: true, encounter: next, damage, summary: `${check.mechanicalSummary}${damageText}.${downed}` };
}

/**
 * The combatant whose turn it is (enemy or ally) attacks. Enemies target the player,
 * allies target the first standing enemy.
 * @param {Encounter} enc
 * @param {Record<string, any>} player
 * @param {{ playerDefense?: number, rng?: () => number }} [options]
 */
export function npcAttack(enc, player, options = {}) {
    const actor = getActiveCombatant(enc);
    if (!actor || actor.side === 'player' || actor.hp <= 0) return { ok: false, error: 'It is not an NPC turn.' };
    const next = structuredClone(enc);
    let nextPlayer = player;
    let summary;
    let total = 0;
    if (actor.side === 'enemy') {
        const res = resolveAttack(
            {
                attackerName: actor.name,
                targetName: player?.name ?? 'you',
                attackBonus: actor.attackBonus,
                defense: Math.floor(clampNumber(options.playerDefense, 12, 1, 40)),
                damage: actor.damage,
            },
            options,
        );
        if (res.damage) {
            nextPlayer = structuredClone(player);
            nextPlayer.resources.hp = Math.max(0, nextPlayer.resources.hp - res.damage);
        }
        summary = res.summary;
        total = res.check.total;
    } else {
        const target = next.combatants.find((c) => c.side === 'enemy' && c.hp > 0);
        if (!target) return { ok: false, error: 'No enemy left to attack.' };
        const res = resolveAttack(
            { attackerName: actor.name, targetName: target.name, attackBonus: actor.attackBonus, defense: target.defense, damage: actor.damage },
            options,
        );
        target.hp = Math.max(0, target.hp - res.damage);
        summary = `${res.summary}${target.hp === 0 ? `. ${target.name} is down` : ''}`;
        total = res.check.total;
    }
    return { ok: true, encounter: nextTurn(next, nextPlayer), player: nextPlayer, summary: `${summary}.`, total };
}

/**
 * Defense the enemies roll against: 10, plus 2 for each equipped armor piece.
 * @param {Record<string, any>} player
 */
export function getPlayerDefense(player) {
    const armor = (player?.inventory?.items ?? []).filter((i) => i.equippedSlot && i.category === 'armor').length;
    return 10 + 2 * armor;
}

/**
 * Damage dice of the first equipped weapon, read from its mechanics text ("1d8+1 slashing").
 * A weapon without dice deals 1d6, bare hands 1d4.
 * @param {Record<string, any>} player
 */
export function getWeaponDamage(player) {
    const weapon = (player?.inventory?.items ?? []).find((i) => i.equippedSlot && i.category === 'weapon');
    if (!weapon) return { name: 'Unarmed', damage: '1d4' };
    const match = /\b\d*d\d+(?:\s*[+-]\s*\d+)?/i.exec(String(weapon.mechanics ?? ''));
    return { name: weapon.name, damage: cleanDamage(match?.[0], '1d6') };
}

/**
 * Validates untrusted encounter ops from the sidecar. The sidecar may open a fight, add or
 * remove combatants (fled, surrendered) and end it; HP changes come only from the dice here.
 * @param {unknown} raw
 */
export function validateEncounterOps(raw) {
    const ops = [];
    for (const op of Array.isArray(raw) ? raw.slice(0, 6) : []) {
        if (!isPlainObject(op)) continue;
        if (op.op === 'start' || op.op === 'add') {
            const enemies = (Array.isArray(op.enemies) ? op.enemies : [])
                .map((e) => normalizeCombatant({ ...(isPlainObject(e) ? e : {}), side: 'enemy' }))
                .filter(Boolean)
                .slice(0, 8);
            if (enemies.length) ops.push({ op: op.op, enemies });
        } else if (op.op === 'remove') {
            const name = cleanString(op.name, '', 60);
            if (name) ops.push({ op: 'remove', name });
        } else if (op.op === 'end') {
            ops.push({ op: 'end', reason: cleanString(op.reason, '', 120) });
        }
    }
    return ops;
}

/**
 * Applies validated encounter ops to the campaign's current encounter.
 * @param {Encounter | null} enc
 * @param {Array<Record<string, any>>} ops
 * @param {{ playerName: string, companions?: Array<{ npcId: string, name: string }>, rng?: () => number }} ctx
 * @returns {{ encounter: Encounter | null, notes: string[] }}
 */
export function applyEncounterOps(enc, ops, ctx) {
    let current = enc ? structuredClone(enc) : null;
    const notes = [];
    for (const op of ops ?? []) {
        if (op.op === 'start' && !current) {
            current = startEncounter({ playerName: ctx.playerName, companions: ctx.companions, enemies: op.enemies }, ctx);
            if (current) notes.push(`Combat: ${op.enemies.map((e) => e.name).join(', ')}`);
        } else if ((op.op === 'add' || op.op === 'start') && current) {
            for (const e of op.enemies) {
                if (current.combatants.length >= MAX_COMBATANTS) break;
                const cb = normalizeCombatant(e, current.combatants);
                if (cb) current.combatants.push(cb);
            }
            notes.push(`Joins the fight: ${op.enemies.map((e) => e.name).join(', ')}`);
        } else if (op.op === 'remove' && current) {
            const key = op.name.toLowerCase();
            const idx = current.combatants.findIndex((c) => c.side !== 'player' && (c.id === key || c.name.toLowerCase() === key));
            if (idx >= 0) {
                const [gone] = current.combatants.splice(idx, 1);
                if (current.turnIndex > idx || current.turnIndex >= current.combatants.length) current.turnIndex = Math.max(0, current.turnIndex - 1);
                notes.push(`${gone.name} leaves the fight`);
            }
            if (!current.combatants.some((c) => c.side === 'enemy')) current = null;
        } else if (op.op === 'end' && current) {
            current = null;
            notes.push(`Combat ended${op.reason ? `: ${op.reason}` : ''}`);
        }
    }
    return { encounter: current, notes };
}

/**
 * Tier 3 line for an active encounter.
 * @param {Encounter | null} enc
 * @param {Record<string, any>} [player]
 * @returns {string | null}
 */
export function formatEncounter(enc, player) {
    if (!enc) return null;
    const active = getActiveCombatant(enc);
    const parts = enc.combatants.map((c) => {
        if (c.side === 'player') return `${c.name} (player)`;
        return `${c.name}${c.side === 'ally' ? ' (ally)' : ''} ${c.hp}/${c.maxHp}${c.hp <= 0 ? ' DOWN' : ''}`;
    });
    return `round ${enc.round}, turn: ${active?.name ?? '?'} | ${parts.join(' | ')}${getEncounterOutcome(enc, player) === 'victory' ? ' | all enemies down' : ''}`;
}
