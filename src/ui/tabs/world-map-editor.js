/**
 * @fileoverview World "Edit" sub-tab: add, change and remove locations and routes after the
 * World Builder has run. The narrator sees the changes from the next Epoch Flush on.
 */

import { addMapEdge, addMapNode, removeMapEdge, removeMapNode, updateMapEdge, updateMapNode } from '../../engine/map-editor.js';
import { button, card, h, input, select } from '../dom.js';

const DISCOVERY = ['unexplored', 'rumored', 'discovered', 'visited', 'cleared'];
const STATUS = ['normal', 'besieged', 'occupied', 'ruined', 'blockaded', 'quarantined', 'prosperous'];

const field = (label, control) => h('label', { className: 'stam-field' }, h('span', { className: 'stam-muted', text: label }), control);

/**
 * Creates a renderer that remembers which location is open between redraws.
 */
export function createMapEditorRenderer() {
    /** @type {string | null} */
    let selectedId = null;

    /**
     * @param {HTMLElement} container
     * @param {{ campaign: Record<string, any>, store: Record<string, any>, onToast: Function, rerender: () => void }} deps
     */
    return function renderMapEditor(container, { campaign, store, onToast, rerender }) {
        const map = campaign.world.map;
        const id = campaign.campaignId;
        if (!selectedId || !map.nodes.some((n) => n.id === selectedId)) selectedId = map.currentNodeId;
        const node = map.nodes.find((n) => n.id === selectedId);
        const nameOf = (nid) => map.nodes.find((n) => n.id === nid)?.name ?? nid;
        const saveMap = (res) => {
            if (!res.ok) {
                onToast({ message: res.error, tone: 'warn' });
                return false;
            }
            store.updateCampaign(id, (d) => { d.world.map = res.map; });
            return true;
        };

        container.append(h('p', { className: 'stam-muted', text: 'Map edits reach the narrator at the next Epoch Flush.' }));

        const pickCard = card('Location', `${map.nodes.length}`);
        const pick = select(map.nodes.map((n) => ({ value: n.id, label: `${n.name}${n.id === map.currentNodeId ? ' (here)' : ''}` })), selectedId ?? undefined, 'Location to edit');
        pick.addEventListener('change', () => {
            selectedId = pick.value;
            rerender();
        });
        pickCard.append(pick);
        container.append(pickCard);

        if (node) {
            const edit = card(`Edit ${node.name}`);
            const name = input('Name', { value: node.name });
            const region = input('Region', { value: node.region });
            const summary = input('Short description', { value: node.summary ?? '' });
            const x = input('X (0-100)', { type: 'number', value: String(node.x), min: '0', max: '100' });
            const y = input('Y (0-100)', { type: 'number', value: String(node.y), min: '0', max: '100' });
            const discovery = select(DISCOVERY.map((v) => ({ value: v, label: v })), node.discovery, 'Discovery');
            const status = select(STATUS.map((v) => ({ value: v, label: v })), node.status, 'Status');
            const owner = select([{ value: '', label: 'No owner' }, ...(campaign.world.polities ?? []).map((p) => ({ value: p.id, label: p.name }))], node.ownerPolityId ?? '', 'Owner');
            edit.append(
                field('Name', name),
                field('Region', region),
                field('Description', summary),
                h('div', { className: 'stam-row' }, field('X', x), field('Y', y)),
                field('Discovery', discovery),
                field('Status', status),
                field('Owner', owner),
                h(
                    'div',
                    { className: 'stam-row' },
                    button('Save', () => {
                        if (saveMap(updateMapNode(map, node.id, {
                            name: name.value, region: region.value, summary: summary.value, x: Number(x.value), y: Number(y.value),
                            discovery: discovery.value, status: status.value, ownerPolityId: owner.value || null,
                        }))) onToast({ message: `Saved ${name.value}.`, tone: 'ok' });
                    }, { className: 'stam-btn stam-btn-primary' }),
                    button('Delete', () => {
                        const res = removeMapNode(store.getCampaign(id), node.id);
                        if (!res.ok) {
                            onToast({ message: res.error, tone: 'warn' });
                            return;
                        }
                        selectedId = null;
                        store.updateCampaign(id, () => res.campaign);
                    }),
                ),
            );
            container.append(edit);

            const routes = card('Routes', String(map.edges.filter((e) => e.from === node.id || e.to === node.id).length));
            for (const e of map.edges.filter((ed) => ed.from === node.id || ed.to === node.id)) {
                const other = nameOf(e.from === node.id ? e.to : e.from);
                const hours = input('Hours', { type: 'number', value: String(e.travelHours), min: '0.5' });
                hours.addEventListener('change', () => saveMap(updateMapEdge(map, e.id, { travelHours: Number(hours.value) })));
                routes.append(
                    h(
                        'div',
                        { className: 'stam-item-card' },
                        h('strong', { text: `To ${other} · ${e.terrain} · danger ${e.danger}${e.closed ? ' · closed' : ''}` }),
                        h(
                            'div',
                            { className: 'stam-row' },
                            field('Hours', hours),
                            button(e.closed ? 'Open' : 'Close', () => saveMap(updateMapEdge(map, e.id, { closed: !e.closed }))),
                            button('Remove', () => saveMap(removeMapEdge(map, e.id)), { ariaLabel: `Remove route to ${other}` }),
                        ),
                    ),
                );
            }
            const targets = map.nodes.filter((n) => n.id !== node.id).map((n) => ({ value: n.id, label: n.name }));
            if (targets.length) {
                const to = select(targets, undefined, 'Connect to');
                const hrs = input('Hours', { type: 'number', value: '4', min: '0.5' });
                const terrain = input('Terrain', { value: 'road' });
                routes.append(
                    field('Connect to', to),
                    h('div', { className: 'stam-row' }, field('Hours', hrs), field('Terrain', terrain)),
                    button('Add route', () => saveMap(addMapEdge(map, { from: node.id, to: to.value, travelHours: Number(hrs.value), terrain: terrain.value }))),
                );
            }
            container.append(routes);
        }

        const add = card('New location');
        const newName = input('Name');
        const newRegion = input('Region', { value: node?.region ?? '' });
        const form = h('form', { className: 'stam-row' }, newName, newRegion, h('button', { className: 'stam-btn', text: 'Add', attrs: { type: 'submit' } }));
        form.addEventListener('submit', (ev) => {
            ev.preventDefault();
            const res = addMapNode(map, { name: newName.value, region: newRegion.value, x: node ? Math.min(100, node.x + 8) : 50, y: node?.y ?? 50 });
            if (res.ok) selectedId = res.nodeId;
            saveMap(res);
        });
        add.append(form);
        container.append(add);
    };
}
