import { describe, expect, it } from 'vitest';
import { createSeededRng, parseDiceNotation, rollDice } from '../src/engine/dice.js';
import {
    addItem,
    consumeItem,
    equipItem,
    evaluateContraband,
    getEncumbrance,
} from '../src/engine/inventory.js';
import {
    getProgressionStrategy,
    listProgressionStrategies,
} from '../src/engine/progression/index.js';
import { powerScalingStrategy } from '../src/engine/progression/power-scaling.js';
import { computeLevelBonus, simpleLevelStrategy } from '../src/engine/progression/simple-level.js';
import {
    computeAttributeModifier,
    statSkillStrategy,
} from '../src/engine/progression/stat-skill.js';

describe('Dice, All 3 Progression Strategies & Inventory Engine', () => {
    it('registers all 3 modular progression strategies', () => {
        const ids = listProgressionStrategies().map((s) => s.id);
        expect(ids).toEqual(expect.arrayContaining(['power_scaling', 'stat_skill', 'simple_level']));
    });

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
        expect(r1.keptRolls[0]).toBe(Math.max(r1.rolls[0], r1.rolls[1]));
    });

    it('Mode 1 (power_scaling): enforces tier-gap dominance, counter bypass, hidden power, and breakthrough tier-ups', () => {
        const strategy = getProgressionStrategy('power_scaling');
        const powerSystem = {
            name: 'Aether Resonance',
            tiers: [
                { rank: 1, label: 'Spark', powerRange: [10, 50] },
                { rank: 2, label: 'Conduit', powerRange: [51, 200] },
                { rank: 3, label: 'Adept', powerRange: [201, 600] },
                { rank: 4, label: 'Ascendant', powerRange: [601, 2000] },
            ],
        };
        const player = {
            name: 'Vael',
            progression: powerScalingStrategy.createInitialState({
                trueTier: 3,
                perceivedTier: 1,
                powerIndex: 320,
                breakthroughProgress: 80,
                affinities: ['Void', 'Aether'],
            }),
            resources: { hp: 30, maxHp: 30, energy: 10, maxEnergy: 10, currency: 50 },
        };

        // Tier 3 summary exposes both True Tier and masked Perceived Tier (HIDDEN)
        const t3 = strategy.formatTier3Summary(player, powerSystem);
        expect(t3).toContain('True Tier 3 Adept');
        expect(t3).toContain('Perceived: T1 Spark — HIDDEN');
        expect(strategy.formatTier0Rules()).not.toContain('320');

        // Overwhelming enemy gap (+2 tiers: T3 vs T5) without counter -> forced failure
        const overwhelmed = strategy.resolveCheck(
            player,
            { label: 'Clash vs Archon', targetTier: 5 },
            { rng: createSeededRng(1), powerSystem },
        );
        expect(overwhelmed.successTier).toBe('crit_fail');
        expect(overwhelmed.rollDetails.dominanceForced).toBe(true);

        // Same T3 vs T5 WITH tagged counter/artifact -> bypasses forced fail and rolls deterministically
        const countered = strategy.resolveCheck(
            player,
            { label: 'Clash vs Archon', targetTier: 5, counterTag: 'Null-Shard', dc: 12 },
            { rng: createSeededRng(99), powerSystem },
        );
        expect(countered.rollDetails.dominanceForced).toBe(false);
        expect(countered.mechanicalSummary).toContain('Counter: Null-Shard');

        // Acting while masking power (Perceived Tier 1 vs Tier 3 enemy) -> forced fail due to held-back gap!
        const maskedHoldback = strategy.resolveCheck(
            player,
            { label: 'Spar while concealed', targetTier: 3, usePerceivedTier: true },
            { rng: createSeededRng(1), powerSystem },
        );
        expect(maskedHoldback.rollDetails.actingTier).toBe(1);
        expect(maskedHoldback.rollDetails.concealed).toBe(true);
        expect(maskedHoldback.successTier).toBe('crit_fail');

        // Dominant advantage (True Tier 3 vs Tier 1) -> automatic dominant victory
        const dominate = strategy.resolveCheck(
            player,
            { label: 'Suppress novice', targetTier: 1 },
            { rng: createSeededRng(1), powerSystem },
        );
        expect(dominate.successTier).toBe('crit_pass');
        expect(dominate.rollDetails.dominanceForced).toBe(true);

        // Breakthrough >= 100% triggers tier ascension + resource & powerIndex scaling
        const ascended = strategy.applyDelta(
            player,
            { breakthroughDelta: 30 },
            { powerSystem },
        );
        expect(ascended.updatedState.progression.trueTier).toBe(4);
        expect(ascended.updatedState.progression.breakthroughProgress).toBe(10);
        expect(ascended.updatedState.resources.maxHp).toBe(40);
        expect(ascended.updatedState.resources.maxEnergy).toBe(15);
        expect(ascended.notifications.some((n) => n.includes('Ascendant'))).toBe(true);
    });

    it('Mode 2 (stat_skill): resolves d20 + attrMod + skillLevel + gearMod and levels skills independently of main level', () => {
        const strategy = getProgressionStrategy('stat_skill');
        expect(computeAttributeModifier(16)).toBe(3);
        expect(computeAttributeModifier(8)).toBe(-1);

        const player = {
            name: 'Sera',
            progression: statSkillStrategy.createInitialState({
                mainLevel: 1,
                mainXp: 0,
                attributes: { STR: 10, DEX: 16, CON: 12, INT: 14, WIS: 10, CHA: 12 },
                skills: {
                    stealth: { name: 'Stealth', level: 2, xp: 100, xpToNext: 180, attr: 'DEX' },
                    arcana: { name: 'Arcana', level: 1, xp: 0, xpToNext: 120, attr: 'INT' },
                },
            }),
            resources: { hp: 30, maxHp: 30, energy: 10, maxEnergy: 10, currency: 20 },
        };

        // d20 + DEX(+3) + Stealth(2) + Gear(1) = +6 modifier
        const check = strategy.resolveCheck(
            player,
            { skillId: 'stealth', dc: 14, gearBonus: 1 },
            { rng: createSeededRng(17) },
        );
        expect(check.rollDetails.roll.modifier).toBe(6);
        expect(check.rollDetails.components.attrMod).toBe(3);
        expect(check.rollDetails.components.skillLevel).toBe(2);

        // Usage ticks advance Stealth from Lv.2 -> Lv.3 WITHOUT changing mainLevel (stays Lv.1!)
        const skillUp = strategy.applyDelta(player, {
            skillTicks: [{ skillId: 'stealth', xp: 100 }],
        });
        expect(skillUp.updatedState.progression.skills.stealth.level).toBe(3);
        expect(skillUp.updatedState.progression.skills.stealth.xp).toBe(20);
        expect(skillUp.updatedState.progression.mainLevel).toBe(1);
        expect(skillUp.updatedState.progression.skills.arcana.level).toBe(1);

        // Main XP levels up mainLevel 1 -> 2 (+6 Max HP, +2 Max Energy, +1 Attribute Point) WITHOUT changing skill levels!
        const mainUp = strategy.applyDelta(skillUp.updatedState, { mainXpDelta: 160 });
        expect(mainUp.updatedState.progression.mainLevel).toBe(2);
        expect(mainUp.updatedState.progression.unspentAttributePoints).toBe(1);
        expect(mainUp.updatedState.resources.maxHp).toBe(36);
        expect(mainUp.updatedState.progression.skills.stealth.level).toBe(3);

        // Allocate the earned attribute point to DEX (16 -> 17)
        const allocated = strategy.applyDelta(mainUp.updatedState, {
            allocateAttribute: { attr: 'DEX', delta: 1, spendPoint: true },
        });
        expect(allocated.updatedState.progression.attributes.DEX).toBe(17);
        expect(allocated.updatedState.progression.unspentAttributePoints).toBe(0);
    });

    it('Mode 3 (simple_level): resolves checks and milestone level-ups deterministically', () => {
        expect(computeLevelBonus(4)).toBe(2);
        const strategy = getProgressionStrategy('simple_level');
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

        const check = strategy.resolveCheck(
            player,
            { label: 'Sneak', dc: 14, traitName: 'Shadow-Footed', gearBonus: 1 },
            { rng: createSeededRng(7) },
        );
        expect(check.rollDetails.roll.modifier).toBe(5);

        const step1 = strategy.applyDelta(player, { milestone: true, reason: 'Found outpost' });
        const step2 = strategy.applyDelta(step1.updatedState, { milestone: true, reason: 'Defeated captain' });
        expect(step2.updatedState.progression.level).toBe(5);
        expect(step2.updatedState.resources.maxHp).toBe(35);
    });

    it('manages inventory stacking, equip slots, encumbrance, and contraband law violations', () => {
        let inv = { encumbranceMode: 'slots', maxSlots: 4, maxWeight: 10, items: [] };
        const t1 = addItem(inv, { name: 'Healing Tonic', category: 'consumable', quantity: 2, slots: 1, weight: 0.5 });
        if (t1.ok) inv = t1.updatedInventory;
        const t2 = addItem(inv, { name: 'Healing Tonic', category: 'consumable', quantity: 1, slots: 1, weight: 0.5 });
        expect(t2.ok && t2.stacked).toBe(true);
        if (t2.ok) inv = t2.updatedInventory;
        inv = consumeItem(inv, 'Healing Tonic').updatedInventory;
        expect(inv.items[0].quantity).toBe(2);

        const w1 = addItem(inv, { id: 'w1', name: 'Iron Sword', category: 'weapon', slots: 2, weight: 3 });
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
        expect(getEncumbrance(inv).overencumbered).toBe(true);

        const laws = [
            { id: 'l1', tag: 'concealed_weapon', title: 'No Hidden Blades', severity: 'confiscation' },
            { id: 'l2', tag: 'blood_channeling', title: 'Blood Magic Ban', severity: 'imprisonment' },
        ];
        const check = evaluateContraband(inv, laws);
        expect(check.violations).toHaveLength(2);
        expect(check.highestSeverity).toBe('imprisonment');
    });
});
