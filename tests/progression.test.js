import { describe, expect, it } from 'vitest';
import { createSeededRng, parseDiceNotation, rollDice } from '../src/engine/dice.js';
import {
    addItem,
    consumeItem,
    equipItem,
    evaluateContraband,
    getEncumbrance,
} from '../src/engine/inventory.js';
import { getProgressionStrategy } from '../src/engine/progression/index.js';
import { computeLevelBonus, simpleLevelStrategy } from '../src/engine/progression/simple-level.js';

describe('Dice, Simple Level Progression & Inventory Engine', () => {
    it('executes deterministic seeded dice rolls with advantage and disadvantage', () => {
        expect(parseDiceNotation('2d6+3')).toEqual({
            count: 2,
            sides: 6,
            modifier: 3,
            normalized: '2d6+3',
        });

        const r1 = rollDice('1d20+2', { rng: createSeededRng(101), advantage: true });
        const r2 = rollDice('1d20+2', { rng: createSeededRng(101), advantage: true });
        expect(r1).toEqual(r2);
        expect(r1.rolls).toHaveLength(2);
        expect(r1.keptRolls[0]).toBe(Math.max(r1.rolls[0], r1.rolls[1]));
        expect(r1.total).toBe(r1.keptRolls[0] + 2);

        const dis = rollDice('1d20', { rng: createSeededRng(101), disadvantage: true });
        expect(dis.keptRolls[0]).toBe(Math.min(dis.rolls[0], dis.rolls[1]));
    });

    it('resolves Simple Level checks and milestone level-ups deterministically', () => {
        expect(computeLevelBonus(1)).toBe(0);
        expect(computeLevelBonus(4)).toBe(2);

        const strategy = getProgressionStrategy('simple_level');
        expect(strategy.id).toBe('simple_level');

        const player = {
            name: 'Kael',
            progression: simpleLevelStrategy.createInitialState({
                level: 4,
                archetype: 'Ranger',
                traits: ['Shadow-Footed'],
                milestonesRequired: 2,
            }),
            resources: { hp: 30, maxHp: 30, energy: 10, maxEnergy: 10, currency: 10 },
        };

        // d20 + floor(4/2)=2 + trait(2) + gear(1) = +5 modifier
        const check = strategy.resolveCheck(
            player,
            { label: 'Sneak', dc: 14, traitName: 'Shadow-Footed', gearBonus: 1 },
            { rng: createSeededRng(7) },
        );
        expect(check.rollDetails.roll.modifier).toBe(5);
        expect(check.rollDetails.components.levelBonus).toBe(2);
        expect(check.rollDetails.components.traitBonus).toBe(2);

        // Narrative 3-tier resolution (Fail / Partial / Full)
        const narrativeCheck = strategy.resolveCheck(
            player,
            { label: 'Negotiate', narrativeMode: true },
            { rng: createSeededRng(7) },
        );
        expect(['fail', 'partial', 'full']).toContain(narrativeCheck.successTier);

        // Two milestones trigger level-up + HP/Energy scaling
        const step1 = strategy.applyDelta(player, { milestone: true, reason: 'Found outpost' });
        expect(step1.updatedState.progression.level).toBe(4);
        expect(step1.updatedState.progression.milestones.current).toBe(1);

        const step2 = strategy.applyDelta(step1.updatedState, {
            milestone: true,
            reason: 'Defeated bandit captain',
        });
        expect(step2.updatedState.progression.level).toBe(5);
        expect(step2.updatedState.progression.milestones.current).toBe(0);
        expect(step2.updatedState.resources.maxHp).toBe(35);
        expect(step2.updatedState.resources.maxEnergy).toBe(12);
        expect(step2.notifications.some((n) => n.includes('Level Up!'))).toBe(true);
    });

    it('manages inventory stacking, equip slots, encumbrance, and contraband law violations', () => {
        let inv = { encumbranceMode: 'slots', maxSlots: 4, maxWeight: 10, items: [] };

        const t1 = addItem(inv, {
            name: 'Healing Tonic',
            category: 'consumable',
            quantity: 2,
            slots: 1,
            weight: 0.5,
        });
        expect(t1.ok).toBe(true);
        if (t1.ok) inv = t1.updatedInventory;

        // Adding identical consumable stacks cleanly
        const t2 = addItem(inv, {
            name: 'Healing Tonic',
            category: 'consumable',
            quantity: 1,
            slots: 1,
            weight: 0.5,
        });
        expect(t2.ok && t2.stacked).toBe(true);
        if (t2.ok) inv = t2.updatedInventory;
        expect(inv.items).toHaveLength(1);
        expect(inv.items[0].quantity).toBe(3);

        // Consume decrements quantity
        const consumed = consumeItem(inv, 'Healing Tonic');
        expect(consumed.ok).toBe(true);
        inv = consumed.updatedInventory;
        expect(inv.items[0].quantity).toBe(2);

        // Add two weapons and verify equip slot exclusivity
        const w1 = addItem(inv, {
            id: 'w1',
            name: 'Iron Sword',
            category: 'weapon',
            slots: 2,
            weight: 3,
        });
        if (w1.ok) inv = w1.updatedInventory;
        const w2 = addItem(inv, {
            id: 'w2',
            name: 'Blood Dagger',
            category: 'weapon',
            slots: 2,
            weight: 1,
            legalityTags: ['concealed_weapon', 'blood_channeling'],
        });
        if (w2.ok) inv = w2.updatedInventory;

        inv = equipItem(inv, 'w1', 'main_hand').updatedInventory;
        inv = equipItem(inv, 'w2', 'main_hand').updatedInventory;
        expect(inv.items.find((i) => i.id === 'w1')?.equippedSlot).toBeNull();
        expect(inv.items.find((i) => i.id === 'w2')?.equippedSlot).toBe('main_hand');

        // Encumbrance: 1 (stackable tonic) + 2 + 2 = 5 / 4 slots -> overencumbered
        const enc = getEncumbrance(inv);
        expect(enc.usedSlots).toBe(5);
        expect(enc.overencumbered).toBe(true);

        // Contraband check against polity laws
        const laws = [
            { id: 'l1', tag: 'concealed_weapon', title: 'No Hidden Blades', severity: 'confiscation' },
            { id: 'l2', tag: 'blood_channeling', title: 'Blood Magic Ban', severity: 'imprisonment' },
        ];
        const check = evaluateContraband(inv, laws);
        expect(check.violations).toHaveLength(2);
        expect(check.highestSeverity).toBe('imprisonment');
        expect(check.flaggedItemIds.has('w2')).toBe(true);
    });
});
