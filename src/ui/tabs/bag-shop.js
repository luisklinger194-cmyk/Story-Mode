/**
 * @fileoverview Bag tab shop section: buy from and sell to shops at the player's location.
 * Purchases and sales are queued for the narrator so the story mentions the trade.
 */

import { applyShopOps, buyItem, buyPrice, getShopsAt, sellItem, sellPrice } from '../../engine/shops.js';
import { button, card, h, input } from '../dom.js';

/**
 * @param {HTMLElement} container
 * @param {{ campaign: Record<string, any>, store: Record<string, any>, onToast: Function, onTrade?: (summary: string) => void }} deps
 */
export function renderShopSection(container, { campaign, store, onToast, onTrade }) {
    const nodeId = campaign.world?.map?.currentNodeId ?? '';
    const shops = getShopsAt(campaign.world?.shops, nodeId);
    const id = campaign.campaignId;
    const trade = (fn, shopId, name) => {
        const res = fn(store.getCampaign(id), shopId, name);
        if (!res.ok) {
            onToast({ message: res.error, tone: 'warn' });
            return;
        }
        store.updateCampaign(id, () => res.campaign);
        onTrade?.(res.summary);
        onToast({ message: res.summary, tone: 'ok' });
    };

    for (const shop of shops) {
        const section = card(shop.name, shop.priceMultiplier !== 1 ? `x${shop.priceMultiplier}` : undefined);
        for (const entry of shop.stock) {
            const price = buyPrice(shop, entry);
            section.append(
                h(
                    'div',
                    { className: 'stam-row' },
                    h('span', { text: `${entry.item.name} · ${price}g${entry.quantity >= 0 ? ` · ${entry.quantity} left` : ''}`, style: { flex: '1 1 auto' } }),
                    button('Buy', () => trade(buyItem, shop.id, entry.item.name), {
                        disabled: entry.quantity === 0 || campaign.player.resources.currency < price,
                        ariaLabel: `Buy ${entry.item.name} for ${price}`,
                    }),
                ),
            );
        }
        const sellable = (campaign.player.inventory.items ?? []).filter((i) => !i.equippedSlot && sellPrice(shop, i) > 0);
        if (sellable.length) {
            section.append(h('span', { className: 'stam-muted', text: 'Sell' }));
            for (const item of sellable) {
                const price = sellPrice(shop, item);
                section.append(
                    h(
                        'div',
                        { className: 'stam-row' },
                        h('span', { text: `${item.name}${item.quantity > 1 ? ` x${item.quantity}` : ''} · ${price}g each`, style: { flex: '1 1 auto' } }),
                        button('Sell 1', () => trade(sellItem, shop.id, item.name), { ariaLabel: `Sell ${item.name} for ${price}` }),
                    ),
                );
            }
        }
        container.append(section);
    }

    // A merchant the story mentions but the sidecar missed can be written in by hand.
    const add = card(shops.length ? 'Add stock' : 'Shops here', shops.length ? undefined : 'none');
    const shopName = input('Shop name', { value: shops[0]?.name ?? '' });
    const itemName = input('Item');
    const price = input('Price', { type: 'number', value: '5', min: '0' });
    const form = h('form', { className: 'stam-row' }, shopName, itemName, price, h('button', { className: 'stam-btn', text: 'Add', attrs: { type: 'submit' } }));
    form.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!shopName.value.trim() || !itemName.value.trim()) return;
        store.updateCampaign(id, (d) => {
            d.world.shops = applyShopOps(d.world.shops ?? [], [{ op: 'stock', name: shopName.value.trim(), priceMultiplier: 1, stock: [{ item: { name: itemName.value.trim() }, price: Number(price.value) || 0, quantity: -1 }] }], nodeId).shops;
        });
    });
    add.append(form);
    container.append(add);
}
