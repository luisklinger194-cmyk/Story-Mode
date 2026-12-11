/**
 * @fileoverview Pure deterministic Inventory engine supporting slot/weight encumbrance,
 * equipment slots, stacking, sidecar ops, and active polity contraband evaluation (SPEC §3.7).
 */

import { validateInventoryItem } from '../state/validators.js';

const SEVERITY_RANK = Object.freeze({
    none: 0,
    fine: 1,
    confiscation: 2,
    imprisonment: 3,
    execution: 4,
});

const STACKABLE_CATEGORIES = new Set(['consumable', 'misc']);

/**
 * @typedef {Object} InventoryItem
 * @property {string} id
 * @property {string} name
 * @property {'weapon'|'armor'|'consumable'|'key'|'misc'} category
 * @property {string | null} equippedSlot
 * @property {number} quantity
 * @property {number} slots
 * @property {number} weight
 * @property {'common'|'uncommon'|'rare'|'epic'|'legendary'} rarity
 * @property {string} mechanics
 * @property {string[]} legalityTags
 * @property {string} notes
 */

/**
 * @typedef {Object} InventoryState
 * @property {'slots' | 'weight'} encumbranceMode
 * @property {number} maxSlots
 * @property {number} [maxWeight]
 * @property {InventoryItem[]} items
 */

/**
 * Computes current slot and weight encumbrance deterministically.
 * @param {InventoryState} inventory
 * @returns {{ mode: 'slots'|'weight', usedSlots: number, maxSlots: number, usedWeight: number, maxWeight: number, overencumbered: boolean, ratio: number }}
 */
export function getEncumbrance(inventory) {
    const mode = inventory?.encumbranceMode === 'weight' ? 'weight' : 'slots';
    const maxSlots = Math.max(1, Number(inventory?.maxSlots ?? 12));
    const maxWeight = Math.max(1, Number(inventory?.maxWeight ?? 50));
    const items = Array.isArray(inventory?.items) ? inventory.items : [];

    let usedSlots = 0;
    let usedWeight = 0;
    for (const item of items) {
        const qty = Math.max(1, Number(item.quantity ?? 1));
        const itemSlots = Math.max(0, Number(item.slots ?? 1));
        const itemWeight = Math.max(0, Number(item.weight ?? 0.5));
        usedSlots += STACKABLE_CATEGORIES.has(item.category) ? itemSlots : itemSlots * qty;
        usedWeight += itemWeight * qty;
    }

    usedSlots = Math.round(usedSlots * 100) / 100;
    usedWeight = Math.round(usedWeight * 100) / 100;
    const ratio = mode === 'weight' ? usedWeight / maxWeight : usedSlots / maxSlots;

    return {
        mode,
        usedSlots,
        maxSlots,
        usedWeight,
        maxWeight,
        overencumbered: ratio > 1,
        ratio: Math.round(ratio * 1000) / 1000,
    };
}

/**
 * Locates an item index by id or case-insensitive name.
 * @param {InventoryItem[]} items
 * @param {{ itemId?: string | null, name?: string | null } | string} selector
 * @returns {number}
 */
function findItemIndex(items, selector) {
    if (typeof selector === 'string') {
        const idxById = items.findIndex((i) => i.id === selector);
        if (idxById !== -1) return idxById;
        const lower = selector.trim().toLowerCase();
        return items.findIndex((i) => i.name.toLowerCase() === lower);
    }
    if (selector?.itemId) {
        const idx = items.findIndex((i) => i.id === selector.itemId);
        if (idx !== -1) return idx;
    }
    if (selector?.name) {
        const lower = selector.name.trim().toLowerCase();
        return items.findIndex((i) => i.name.toLowerCase() === lower);
    }
    return -1;
}

/**
 * Adds a validated item to inventory, stacking identical consumables/misc automatically.
 * @param {InventoryState} inventory
 * @param {Record<string, any>} rawItem
 * @returns {{ ok: true, updatedInventory: InventoryState, addedItem: InventoryItem, stacked: boolean } | { ok: false, errors: string[] }}
 */
export function addItem(inventory, rawItem) {
    const validated = validateInventoryItem(rawItem);
    if (!validated.ok) {
        return { ok: false, errors: validated.errors };
    }
    const next = structuredClone(inventory);
    if (!Array.isArray(next.items)) next.items = [];
    const incoming = /** @type {InventoryItem} */ (validated.value);

    if (STACKABLE_CATEGORIES.has(incoming.category)) {
        const existing = next.items.find(
            (i) =>
                i.name.toLowerCase() === incoming.name.toLowerCase() &&
                i.category === incoming.category &&
                i.rarity === incoming.rarity,
        );
        if (existing) {
            existing.quantity += incoming.quantity;
            return { ok: true, updatedInventory: next, addedItem: existing, stacked: true };
        }
    }

    if (next.items.some((i) => i.id === incoming.id)) {
        let suffix = 2;
        while (next.items.some((i) => i.id === `${incoming.id}_${suffix}`)) {
            suffix += 1;
        }
        incoming.id = `${incoming.id}_${suffix}`;
    }

    next.items.push(incoming);
    return { ok: true, updatedInventory: next, addedItem: incoming, stacked: false };
}

/**
 * Removes quantity of an item (deletes item entry if quantity reaches 0).
 * @param {InventoryState} inventory
 * @param {{ itemId?: string | null, name?: string | null } | string} selector
 * @param {number} [quantity]
 * @returns {{ ok: boolean, updatedInventory: InventoryState, removedItem: InventoryItem | null, removedQuantity: number }}
 */
export function removeItem(inventory, selector, quantity = 1) {
    const next = structuredClone(inventory);
    const idx = findItemIndex(next.items, selector);
    if (idx === -1) {
        return { ok: false, updatedInventory: next, removedItem: null, removedQuantity: 0 };
    }
    const target = next.items[idx];
    const removeQty = Math.max(1, Math.floor(quantity));
    const actualRemoved = Math.min(target.quantity, removeQty);
    const snapshot = structuredClone(target);

    target.quantity -= actualRemoved;
    if (target.quantity <= 0) {
        next.items.splice(idx, 1);
    }
    return {
        ok: true,
        updatedInventory: next,
        removedItem: snapshot,
        removedQuantity: actualRemoved,
    };
}

/**
 * Consumes `quantity` units (default 1) of an item from inventory.
 * @param {InventoryState} inventory
 * @param {{ itemId?: string | null, name?: string | null } | string} selector
 * @param {number} [quantity]
 * @returns {{ ok: boolean, updatedInventory: InventoryState, consumedItem: InventoryItem | null, consumedQuantity: number }}
 */
export function consumeItem(inventory, selector, quantity = 1) {
    const qty = Math.max(1, Math.floor(Number(quantity) || 1));
    const res = removeItem(inventory, selector, qty);
    return {
        ok: res.ok,
        updatedInventory: res.updatedInventory,
        consumedItem: res.removedItem,
        consumedQuantity: res.removedQuantity,
    };
}

/**
 * Equips an item into a slot (unequipping any prior item occupying the same slot).
 * @param {InventoryState} inventory
 * @param {{ itemId?: string | null, name?: string | null } | string} selector
 * @param {string} [slot]
 * @returns {{ ok: boolean, updatedInventory: InventoryState, equippedItem: InventoryItem | null, unequippedItem: InventoryItem | null }}
 */
export function equipItem(inventory, selector, slot) {
    const next = structuredClone(inventory);
    const idx = findItemIndex(next.items, selector);
    if (idx === -1) {
        return { ok: false, updatedInventory: next, equippedItem: null, unequippedItem: null };
    }
    const target = next.items[idx];
    const resolvedSlot =
        slot && slot.trim()
            ? slot.trim()
            : target.category === 'weapon'
              ? 'main_hand'
              : target.category === 'armor'
                ? 'body'
                : 'accessory';

    let unequippedItem = null;
    for (const item of next.items) {
        if (item.id !== target.id && item.equippedSlot === resolvedSlot) {
            item.equippedSlot = null;
            unequippedItem = structuredClone(item);
        }
    }
    target.equippedSlot = resolvedSlot;
    return {
        ok: true,
        updatedInventory: next,
        equippedItem: structuredClone(target),
        unequippedItem,
    };
}

/**
 * Unequips an item cleanly.
 * @param {InventoryState} inventory
 * @param {{ itemId?: string | null, name?: string | null } | string} selector
 * @returns {{ ok: boolean, updatedInventory: InventoryState, unequippedItem: InventoryItem | null }}
 */
export function unequipItem(inventory, selector) {
    const next = structuredClone(inventory);
    const idx = findItemIndex(next.items, selector);
    if (idx === -1) {
        return { ok: false, updatedInventory: next, unequippedItem: null };
    }
    const target = next.items[idx];
    target.equippedSlot = null;
    return { ok: true, updatedInventory: next, unequippedItem: structuredClone(target) };
}

/**
 * Cross-references item legalityTags against active jurisdiction laws (SPEC §3.7).
 * @param {InventoryState} inventory
 * @param {Array<{ id: string, tag: string, title?: string, severity?: string }>} [activeLaws]
 * @returns {{
 *   violations: Array<{ itemId: string, itemName: string, tag: string, lawId: string, lawTitle: string, severity: string }>,
 *   highestSeverity: 'none'|'fine'|'confiscation'|'imprisonment'|'execution',
 *   flaggedItemIds: Set<string>
 * }}
 */
export function evaluateContraband(inventory, activeLaws = []) {
    const items = Array.isArray(inventory?.items) ? inventory.items : [];
    const laws = Array.isArray(activeLaws) ? activeLaws : [];
    /** @type {Map<string, { id: string, tag: string, title: string, severity: string }>} */
    const lawByTag = new Map();
    for (const law of laws) {
        const tag = String(law?.tag ?? '').trim().toLowerCase();
        if (!tag) continue;
        lawByTag.set(tag, {
            id: law.id ?? tag,
            tag,
            title: law.title ?? tag,
            severity: SEVERITY_RANK[law.severity] ? law.severity : 'fine',
        });
    }

    /** @type {Array<{ itemId: string, itemName: string, tag: string, lawId: string, lawTitle: string, severity: string }>} */
    const violations = [];
    /** @type {Set<string>} */
    const flaggedItemIds = new Set();
    /** @type {'none'|'fine'|'confiscation'|'imprisonment'|'execution'} */
    let highestSeverity = 'none';

    for (const item of items) {
        const tags = Array.isArray(item.legalityTags) ? item.legalityTags : [];
        for (const rawTag of tags) {
            const normalized = String(rawTag).trim().toLowerCase();
            const matchedLaw = lawByTag.get(normalized);
            if (!matchedLaw) continue;
            flaggedItemIds.add(item.id);
            violations.push({
                itemId: item.id,
                itemName: item.name,
                tag: normalized,
                lawId: matchedLaw.id,
                lawTitle: matchedLaw.title,
                severity: matchedLaw.severity,
            });
            if (SEVERITY_RANK[matchedLaw.severity] > SEVERITY_RANK[highestSeverity]) {
                highestSeverity = /** @type {'fine'|'confiscation'|'imprisonment'|'execution'} */ (
                    matchedLaw.severity
                );
            }
        }
    }

    return { violations, highestSeverity, flaggedItemIds };
}

/**
 * Batch-applies validated Sidecar inventoryOps deterministically.
 * @param {InventoryState} inventory
 * @param {Array<Record<string, any>>} [ops]
 * @returns {{ updatedInventory: InventoryState, notifications: string[] }}
 */
export function applyInventoryOps(inventory, ops = []) {
    let current = structuredClone(inventory);
    /** @type {string[]} */
    const notifications = [];

    for (const op of ops) {
        if (op.op === 'add' && op.item) {
            const r = addItem(current, op.item);
            if (r.ok) { current = r.updatedInventory; notifications.push(`+${op.item.quantity ?? 1} ${r.addedItem.name}`); }
        } else if (op.op === 'remove') {
            const r = removeItem(current, op, op.quantity ?? 1);
            if (r.ok && r.removedItem) { current = r.updatedInventory; notifications.push(`-${r.removedQuantity} ${r.removedItem.name}`); }
        } else if (op.op === 'consume') {
            const r = consumeItem(current, op, op.quantity ?? 1);
            if (r.ok && r.consumedItem) {
                current = r.updatedInventory;
                notifications.push(
                    r.consumedQuantity > 1
                        ? `Used ${r.consumedQuantity}x ${r.consumedItem.name}`
                        : `Used ${r.consumedItem.name}`,
                );
            }
        } else if (op.op === 'equip') {
            const r = equipItem(current, op, op.slot);
            if (r.ok && r.equippedItem) { current = r.updatedInventory; notifications.push(`Equipped ${r.equippedItem.name}`); }
        } else if (op.op === 'unequip') {
            const r = unequipItem(current, op);
            if (r.ok && r.unequippedItem) { current = r.updatedInventory; notifications.push(`Unequipped ${r.unequippedItem.name}`); }
        }
    }
    return { updatedInventory: current, notifications };
}

/**
 * Formats an inventory item for one-tap "Reference in Chat".
 * @param {InventoryItem} item
 * @returns {string}
 */
export function formatInventoryReference(item) {
    const details = [item.rarity, item.category, item.mechanics].filter(Boolean).join(', ');
    return details ? `[Item: ${item.name} (${details})]` : `[Item: ${item.name}]`;
}
