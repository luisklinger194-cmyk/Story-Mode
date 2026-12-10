/**
 * @fileoverview Strategy registry for modular progression systems (SPEC §3.6).
 * Registers all 3 progression strategies: power_scaling, stat_skill, and simple_level.
 */

import { powerScalingStrategy } from './power-scaling.js';
import { simpleLevelStrategy } from './simple-level.js';
import { statSkillStrategy } from './stat-skill.js';

/**
 * @typedef {Object} ProgressionStrategy
 * @property {string} id
 * @property {string} label
 * @property {(config?: Record<string, any>) => Record<string, any>} createInitialState
 * @property {(playerState: Record<string, any>, checkRequest?: Record<string, any>, options?: Record<string, any>) => { successTier: string, rollDetails: Record<string, any>, mechanicalSummary: string }} resolveCheck
 * @property {(playerState: Record<string, any>, delta?: Record<string, any>, context?: Record<string, any>) => { updatedState: Record<string, any>, notifications: string[] }} applyDelta
 * @property {() => string} formatTier0Rules
 * @property {(playerState: Record<string, any>, powerSystem?: Record<string, any>) => string} formatTier3Summary
 */

/** @type {Map<string, ProgressionStrategy>} */
const registry = new Map([
    [powerScalingStrategy.id, powerScalingStrategy],
    [statSkillStrategy.id, statSkillStrategy],
    [simpleLevelStrategy.id, simpleLevelStrategy],
]);

/**
 * Registers a progression strategy module.
 * @param {string} mode
 * @param {ProgressionStrategy} strategy
 */
export function registerProgressionStrategy(mode, strategy) {
    if (!mode || !strategy || typeof strategy.resolveCheck !== 'function') {
        throw new Error(`Invalid progression strategy registration for "${mode}".`);
    }
    registry.set(mode, strategy);
}

/**
 * Checks whether a progression mode is registered.
 * @param {string} mode
 * @returns {boolean}
 */
export function hasProgressionStrategy(mode) {
    return registry.has(mode);
}

/**
 * Retrieves the strategy for a campaign's progressionMode, falling back safely to simple_level.
 * @param {string} [mode]
 * @returns {ProgressionStrategy}
 */
export function getProgressionStrategy(mode = 'simple_level') {
    return registry.get(mode) ?? simpleLevelStrategy;
}

/**
 * Lists all registered progression strategies.
 * @returns {Array<{ id: string, label: string }>}
 */
export function listProgressionStrategies() {
    return [...registry.values()].map((s) => ({ id: s.id, label: s.label }));
}
