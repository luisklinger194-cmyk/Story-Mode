/**
 * @fileoverview Bag Tab inside the 2-Stage Bottom Sheet Drawer (SPEC §5.2).
 * Supports category/contraband filter pills, slot/weight encumbrance meter,
 * amber law-violation badges, item actions (Use/Equip/Reference/Drop), and Add Item.
 */

import {
    addItem,
    consumeItem,
    equipItem,
    evaluateContraband,
    formatInventoryReference,
    getEncumbrance,
    removeItem,
    unequipItem,
} from '../../engine/inventory.js';
import { getActiveJurisdiction } from '../../prompt/assembler.js';
import { isFeatureEnabled } from '../../state/features.js';
import { renderShopSection } from './bag-shop.js';

const FILTERS = [
    { id: 'all', label: 'All' },
    { id: 'equipped', label: 'Equipped' },
    { id: 'consumable', label: 'Consumables' },
    { id: 'key', label: 'Key' },
    { id: 'contraband', label: 'Contraband' },
];

/**
 * Creates a stateful Bag Tab renderer preserving active filter & form toggle across updates.
 */
export function createBagTabRenderer() {
    let activeFilter = 'all';
    let addFormOpen = false;
    let expandedItemId = /** @type {string | null} */ (null);

    /**
     * @param {HTMLElement} container
     * @param {Object} deps
     * @param {Record<string, any>} deps.campaign
     * @param {ReturnType<import('../../state/store.js').createCampaignStore>} deps.store
     * @param {(text: string) => void} deps.onReferenceInChat
     * @param {(opts: Record<string, any>) => void} deps.onToast
     * @param {(summary: string) => void} [deps.onTrade]
     */
    return function renderBagTab(container, { campaign, store, onReferenceInChat, onToast, onTrade }) {
        container.replaceChildren();
        const inv = campaign.player.inventory;
        const enc = getEncumbrance(inv);
        const { polity, activeLaws } = getActiveJurisdiction(campaign);
        const contraband = evaluateContraband(inv, activeLaws);

        // 1. Encumbrance Meter Card
        const encCard = document.createElement('section');
        encCard.className = 'stam-card';
        const encTop = document.createElement('div');
        encTop.className = 'stam-card-header';
        const encLabel = document.createElement('span');
        encLabel.className = 'stam-card-title';
        encLabel.textContent =
            enc.mode === 'weight'
                ? `Load: ${enc.usedWeight} / ${enc.maxWeight} wt`
                : `Slots: ${enc.usedSlots} / ${enc.maxSlots}`;

        const modeToggle = document.createElement('button');
        modeToggle.type = 'button';
        modeToggle.className = 'stam-btn stam-btn-ghost';
        modeToggle.textContent = enc.mode === 'weight' ? 'Mode: Weight' : 'Mode: Slots';
        modeToggle.addEventListener('click', () => {
            store.updateCampaign(campaign.campaignId, (d) => {
                d.player.inventory.encumbranceMode =
                    d.player.inventory.encumbranceMode === 'weight' ? 'slots' : 'weight';
            });
        });
        encTop.append(encLabel, modeToggle);

        const meter = document.createElement('div');
        meter.className = 'stam-meter';
        const fill = document.createElement('div');
        fill.className = `stam-meter-fill ${enc.overencumbered ? 'stam-meter-hp' : 'stam-meter-ok'}`;
        fill.style.width = `${Math.min(100, Math.round(enc.ratio * 100))}%`;
        meter.append(fill);
        encCard.append(encTop, meter);

        if (contraband.violations.length > 0) {
            const alert = document.createElement('div');
            alert.className = 'stam-badge stam-badge-warn';
            alert.textContent = `⚠ ${contraband.violations.length} item(s) flagged under ${polity?.name ?? 'local'} law (${contraband.highestSeverity})`;
            encCard.append(alert);
        }
        container.append(encCard);

        // 2. Filter Pills + Add Button
        const filterRow = document.createElement('div');
        filterRow.className = 'stam-filter-bar';
        for (const f of FILTERS) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `stam-filter-btn${activeFilter === f.id ? ' stam-btn-active' : ''}`;
            const suffix =
                f.id === 'contraband' && contraband.flaggedItemIds.size > 0
                    ? ` (${contraband.flaggedItemIds.size})`
                    : '';
            btn.textContent = `${f.label}${suffix}`;
            btn.addEventListener('click', () => {
                activeFilter = f.id;
                renderBagTab(container, { campaign, store, onReferenceInChat, onToast });
            });
            filterRow.append(btn);
        }

        const addToggle = document.createElement('button');
        addToggle.type = 'button';
        addToggle.className = `stam-filter-btn${addFormOpen ? ' stam-btn-active' : ''}`;
        addToggle.textContent = addFormOpen ? 'Close +Item' : '+ Add Item';
        addToggle.addEventListener('click', () => {
            addFormOpen = !addFormOpen;
            renderBagTab(container, { campaign, store, onReferenceInChat, onToast });
        });
        filterRow.append(addToggle);
        container.append(filterRow);

        // 3. Optional Quick Add Item Form
        if (addFormOpen) {
            const form = document.createElement('form');
            form.className = 'stam-card';
            const nameIn = document.createElement('input');
            nameIn.type = 'text';
            nameIn.className = 'stam-input';
            nameIn.placeholder = 'Item name (e.g., Healing Tonic)';
            nameIn.required = true;

            const catSel = document.createElement('select');
            catSel.className = 'stam-select';
            for (const c of ['misc', 'weapon', 'armor', 'consumable', 'key']) {
                const opt = document.createElement('option');
                opt.value = c;
                opt.textContent = c.charAt(0).toUpperCase() + c.slice(1);
                catSel.append(opt);
            }

            const tagIn = document.createElement('input');
            tagIn.type = 'text';
            tagIn.className = 'stam-input';
            tagIn.placeholder = 'Legality tags (comma-separated, optional)';

            const saveBtn = document.createElement('button');
            saveBtn.type = 'submit';
            saveBtn.className = 'stam-btn stam-btn-primary';
            saveBtn.textContent = 'Add to Bag';

            form.append(nameIn, catSel, tagIn, saveBtn);
            form.addEventListener('submit', (e) => {
                e.preventDefault();
                const tags = tagIn.value
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean);
                store.updateCampaign(campaign.campaignId, (d) => {
                    const res = addItem(d.player.inventory, {
                        name: nameIn.value.trim(),
                        category: catSel.value,
                        legalityTags: tags,
                    });
                    if (res.ok) d.player.inventory = res.updatedInventory;
                });
                addFormOpen = false;
                onToast({ message: `Added ${nameIn.value.trim()}`, tone: 'ok' });
            });
            container.append(form);
        }

        // 4. Filtered Item List
        const filtered = (inv.items ?? []).filter((item) => {
            if (activeFilter === 'equipped') return Boolean(item.equippedSlot);
            if (activeFilter === 'consumable') return item.category === 'consumable';
            if (activeFilter === 'key') return item.category === 'key';
            if (activeFilter === 'contraband') return contraband.flaggedItemIds.has(item.id);
            return true;
        });

        if (filtered.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'stam-card stam-muted';
            empty.textContent = 'No items match this filter.';
            container.append(empty);
            return;
        }

        for (const item of filtered) {
            const violations = contraband.violations.filter((v) => v.itemId === item.id);
            const isContraband = violations.length > 0;

            const card = document.createElement('article');
            card.className = `stam-item-card${isContraband ? ' stam-item-contraband' : ''}`;

            const top = document.createElement('div');
            top.className = 'stam-card-header';
            const left = document.createElement('div');
            const nameEl = document.createElement('div');
            nameEl.style.fontWeight = '700';
            nameEl.textContent = item.quantity > 1 ? `${item.name} ×${item.quantity}` : item.name;
            const metaEl = document.createElement('div');
            metaEl.className = 'stam-muted';
            metaEl.textContent = [item.rarity, item.category, `${item.slots} slot`, `${item.weight} wt`]
                .filter(Boolean)
                .join(' · ');
            left.append(nameEl, metaEl);

            const expandBtn = document.createElement('button');
            expandBtn.type = 'button';
            expandBtn.className = 'stam-icon-btn stam-btn-ghost';
            expandBtn.setAttribute('aria-label', `Toggle actions for ${item.name}`);
            expandBtn.textContent = expandedItemId === item.id ? '▴' : '▾';
            expandBtn.addEventListener('click', () => {
                expandedItemId = expandedItemId === item.id ? null : item.id;
                renderBagTab(container, { campaign, store, onReferenceInChat, onToast });
            });
            top.append(left, expandBtn);
            card.append(top);

            const badgeRow = document.createElement('div');
            badgeRow.className = 'stam-roller-row';
            if (item.equippedSlot) {
                const eq = document.createElement('span');
                eq.className = 'stam-badge stam-badge-ok';
                eq.textContent = `Equipped: ${item.equippedSlot}`;
                badgeRow.append(eq);
            }
            if (item.mechanics) {
                const mech = document.createElement('span');
                mech.className = 'stam-badge';
                mech.textContent = item.mechanics;
                badgeRow.append(mech);
            }
            for (const v of violations) {
                const warn = document.createElement('span');
                warn.className = 'stam-badge stam-badge-warn';
                warn.textContent = `⚠ Contraband: ${v.lawTitle} (${v.severity})`;
                badgeRow.append(warn);
            }
            if (badgeRow.childElementCount > 0) {
                card.append(badgeRow);
            }

            if (expandedItemId === item.id) {
                const actions = document.createElement('div');
                actions.className = 'stam-item-actions';

                if (item.category === 'consumable') {
                    const useBtn = document.createElement('button');
                    useBtn.type = 'button';
                    useBtn.className = 'stam-btn stam-btn-primary';
                    useBtn.textContent = 'Use';
                    useBtn.addEventListener('click', () => {
                        store.updateCampaign(campaign.campaignId, (d) => {
                            d.player.inventory = consumeItem(d.player.inventory, item.id).updatedInventory;
                        });
                        onToast({ message: `Used ${item.name}`, tone: 'ok' });
                    });
                    actions.append(useBtn);
                }

                const eqBtn = document.createElement('button');
                eqBtn.type = 'button';
                eqBtn.className = 'stam-btn';
                eqBtn.textContent = item.equippedSlot ? 'Unequip' : 'Equip';
                eqBtn.addEventListener('click', () => {
                    store.updateCampaign(campaign.campaignId, (d) => {
                        const res = item.equippedSlot
                            ? unequipItem(d.player.inventory, item.id)
                            : equipItem(d.player.inventory, item.id);
                        d.player.inventory = res.updatedInventory;
                    });
                });

                const refBtn = document.createElement('button');
                refBtn.type = 'button';
                refBtn.className = 'stam-btn';
                refBtn.textContent = 'Reference';
                refBtn.addEventListener('click', () => {
                    onReferenceInChat(formatInventoryReference(item));
                    onToast({ message: `Inserted ${item.name} into chat input`, tone: 'info' });
                });

                const dropBtn = document.createElement('button');
                dropBtn.type = 'button';
                dropBtn.className = 'stam-btn stam-btn-danger';
                dropBtn.textContent = 'Drop';
                dropBtn.addEventListener('click', () => {
                    store.updateCampaign(campaign.campaignId, (d) => {
                        d.player.inventory = removeItem(d.player.inventory, item.id, 1).updatedInventory;
                    });
                    onToast({ message: `Dropped ${item.name}`, tone: 'warn' });
                });

                actions.append(eqBtn, refBtn, dropBtn);
                card.append(actions);
            }
            container.append(card);
        }

        if (isFeatureEnabled(campaign, 'shops')) {
            renderShopSection(container, { campaign, store, onToast, onTrade });
        }
    };
}
