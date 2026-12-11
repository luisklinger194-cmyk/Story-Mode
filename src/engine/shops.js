/**
 * @fileoverview Shops with stock and prices tied to map nodes. Buying and selling change
 * currency and inventory here, so the narrator never has to do the arithmetic.
 */

import { isSafeIdentifier, toSafeSlug } from '../state/constants.js';
import { clampNumber, cleanString, isPlainObject, validateInventoryItem } from '../state/validators.js';
import { addItem, removeItem } from './inventory.js';

const MAX_SHOPS = 40;
const MAX_STOCK = 30;
export const SELL_RATE = 0.5;

/**
 * @typedef {Object} StockEntry
 * @property {Record<string, any>} item  A validated inventory item (quantity 1 template).
 * @property {number} price
 * @property {number} quantity  -1 means unlimited.
 */

/**
 * @typedef {Object} Shop
 * @property {string} id
 * @property {string} name
 * @property {string} nodeId
 * @property {number} priceMultiplier
 * @property {StockEntry[]} stock
 */

/**
 * @param {unknown} raw
 * @returns {StockEntry | null}
 */
function normalizeStock(raw) {
    if (!isPlainObject(raw)) return null;
    const itemRaw = isPlainObject(raw.item) ? raw.item : { name: raw.name, category: raw.category, weight: raw.weight };
    const res = validateInventoryItem({ ...itemRaw, quantity: 1, equippedSlot: null });
    if (!res.ok) return null;
    const qty = Number(raw.quantity);
    return {
        item: res.value,
        price: Math.floor(clampNumber(raw.price, 1, 0, 9999999)),
        quantity: Number.isFinite(qty) && qty >= 0 ? Math.floor(Math.min(qty, 999)) : -1,
    };
}

/**
 * @param {unknown} raw
 * @returns {Shop | null}
 */
export function normalizeShop(raw) {
    if (!isPlainObject(raw) || !isSafeIdentifier(raw.nodeId)) return null;
    const name = cleanString(raw.name, '', 80);
    if (!name) return null;
    const stock = [];
    for (const s of Array.isArray(raw.stock) ? raw.stock : []) {
        const entry = normalizeStock(s);
        if (entry && !stock.some((o) => o.item.name.toLowerCase() === entry.item.name.toLowerCase())) stock.push(entry);
        if (stock.length >= MAX_STOCK) break;
    }
    return {
        id: isSafeIdentifier(raw.id) ? raw.id.trim() : toSafeSlug(`${raw.nodeId}_${name}`, 'shop_') || 'shop_store',
        name,
        nodeId: raw.nodeId.trim(),
        priceMultiplier: Math.round(clampNumber(raw.priceMultiplier, 1, 0.1, 10) * 100) / 100,
        stock,
    };
}

/**
 * @param {unknown} raw
 * @returns {Shop[]}
 */
export function validateShops(raw) {
    const out = [];
    for (const s of Array.isArray(raw) ? raw : []) {
        const shop = normalizeShop(s);
        if (shop && !out.some((o) => o.id === shop.id)) out.push(shop);
        if (out.length >= MAX_SHOPS) break;
    }
    return out;
}

/**
 * @param {Shop[]} shops
 * @param {string} nodeId
 */
export function getShopsAt(shops, nodeId) {
    return validateShops(shops).filter((s) => s.nodeId === nodeId);
}

/**
 * @param {Shop} shop
 * @param {StockEntry} entry
 */
export function buyPrice(shop, entry) {
    return Math.max(0, Math.ceil(entry.price * shop.priceMultiplier));
}

/** Fallback list prices by rarity for items the shop does not stock itself. */
export const RARITY_BASE_PRICE = Object.freeze({ common: 4, uncommon: 20, rare: 80, epic: 300, legendary: 1000 });

/**
 * What a shop pays for one unit of an item: half its own price for stocked goods, otherwise
 * half of the rarity list price.
 * @param {Shop} shop
 * @param {Record<string, any>} item
 */
export function sellPrice(shop, item) {
    const stocked = shop.stock.find((s) => s.item.name.toLowerCase() === String(item?.name ?? '').toLowerCase());
    const base = stocked ? stocked.price : (RARITY_BASE_PRICE[item?.rarity] ?? 0);
    return Math.floor(base * shop.priceMultiplier * SELL_RATE);
}

/**
 * Buys one unit. Fails without changes if money or stock is short. Like loot, a purchase may
 * leave the player overencumbered; the bag shows that state.
 * @param {Record<string, any>} campaign
 * @param {string} shopId
 * @param {string} itemName
 */
export function buyItem(campaign, shopId, itemName) {
    const shops = validateShops(campaign.world?.shops);
    const shop = shops.find((s) => s.id === shopId);
    if (!shop) return { ok: false, error: 'Shop not found.' };
    const entry = shop.stock.find((s) => s.item.name === itemName);
    if (!entry || entry.quantity === 0) return { ok: false, error: 'Out of stock.' };
    const price = buyPrice(shop, entry);
    const currency = Number(campaign.player?.resources?.currency ?? 0);
    if (currency < price) return { ok: false, error: `Costs ${price}, you have ${currency}.` };
    const added = addItem(campaign.player.inventory, { ...entry.item, quantity: 1 });
    if (!added.ok) return { ok: false, error: added.errors.join(' ') };
    const next = structuredClone(campaign);
    next.player.inventory = added.updatedInventory;
    next.player.resources.currency = currency - price;
    if (entry.quantity > 0) {
        next.world.shops = shops.map((s) =>
            s.id !== shop.id ? s : { ...s, stock: s.stock.map((e) => (e.item.name === itemName ? { ...e, quantity: e.quantity - 1 } : e)) },
        );
    }
    return { ok: true, campaign: next, summary: `Bought ${itemName} for ${price} at ${shop.name}` };
}

/**
 * Sells one unit of an inventory item to a shop.
 * @param {Record<string, any>} campaign
 * @param {string} shopId
 * @param {string} itemName
 */
export function sellItem(campaign, shopId, itemName) {
    const shop = validateShops(campaign.world?.shops).find((s) => s.id === shopId);
    if (!shop) return { ok: false, error: 'Shop not found.' };
    const item = (campaign.player?.inventory?.items ?? []).find((i) => i.name === itemName);
    if (!item) return { ok: false, error: 'You do not carry that.' };
    if (item.equippedSlot) return { ok: false, error: 'Unequip it first.' };
    const price = sellPrice(shop, item);
    if (price <= 0) return { ok: false, error: `${shop.name} will not buy ${itemName}.` };
    const removed = removeItem(campaign.player.inventory, { name: itemName }, 1);
    if (!removed.ok) return { ok: false, error: 'Could not remove the item.' };
    const next = structuredClone(campaign);
    next.player.inventory = removed.updatedInventory;
    next.player.resources.currency = Math.min(9999999, Number(next.player.resources.currency ?? 0) + price);
    return { ok: true, campaign: next, summary: `Sold ${itemName} for ${price} at ${shop.name}` };
}

/**
 * Validates untrusted shop ops from the sidecar: open a shop at the current location or add stock.
 * @param {unknown} raw
 */
export function validateShopOps(raw) {
    const ops = [];
    for (const op of Array.isArray(raw) ? raw.slice(0, 3) : []) {
        if (!isPlainObject(op) || (op.op !== 'open' && op.op !== 'stock')) continue;
        const name = cleanString(op.name, '', 80);
        if (!name) continue;
        const stock = (Array.isArray(op.stock) ? op.stock : []).map(normalizeStock).filter(Boolean).slice(0, MAX_STOCK);
        ops.push({ op: op.op, name, priceMultiplier: clampNumber(op.priceMultiplier, 1, 0.1, 10), stock });
    }
    return ops;
}

/**
 * Applies shop ops at the player's current node.
 * @param {Shop[]} shops
 * @param {Array<Record<string, any>>} ops
 * @param {string} nodeId
 */
export function applyShopOps(shops, ops, nodeId) {
    let next = validateShops(shops);
    const notes = [];
    for (const op of ops ?? []) {
        const existing = next.find((s) => s.nodeId === nodeId && s.name.toLowerCase() === op.name.toLowerCase());
        if (!existing) {
            if (next.length >= MAX_SHOPS) continue;
            const shop = normalizeShop({ name: op.name, nodeId, priceMultiplier: op.priceMultiplier, stock: op.stock });
            if (shop && !next.some((s) => s.id === shop.id)) {
                next = [...next, shop];
                notes.push(`Shop: ${shop.name}`);
            }
            continue;
        }
        const merged = normalizeShop({ ...existing, stock: [...existing.stock, ...op.stock] });
        if (merged) next = next.map((s) => (s.id === existing.id ? merged : s));
    }
    return { shops: next, notes };
}

/**
 * Tier 3 line: shops here and their prices, so the narrator quotes the same numbers the UI charges.
 * @param {Shop[]} shops
 * @param {string} nodeId
 * @returns {string | null}
 */
export function formatShopsHere(shops, nodeId) {
    const here = getShopsAt(shops, nodeId).slice(0, 3);
    if (here.length === 0) return null;
    return here
        .map((s) => `${s.name}: ${s.stock.filter((e) => e.quantity !== 0).slice(0, 8).map((e) => `${e.item.name} ${buyPrice(s, e)}`).join(', ') || 'sold out'}`)
        .join(' | ');
}
