/**
 * @fileoverview Codex "Quests" sub-tab: the journal of active, completed and failed quests.
 * Players can tick objectives, change a quest's status or write their own quest.
 */

import { applyQuestOps, validateQuests } from '../../engine/quests.js';
import { button, card, h, input } from '../dom.js';

/**
 * @param {HTMLElement} container
 * @param {{ campaign: Record<string, any>, store: Record<string, any>, onToast: Function }} deps
 */
export function renderQuestsSubTab(container, { campaign, store, onToast }) {
    const quests = validateQuests(campaign.player.quests);
    const id = campaign.campaignId;
    const save = (fn) => store.updateCampaign(id, (d) => { d.player.quests = fn(validateQuests(d.player.quests)); });

    for (const status of ['active', 'completed', 'failed']) {
        const list = quests.filter((q) => q.status === status);
        if (status !== 'active' && list.length === 0) continue;
        const section = card(status === 'active' ? 'Active quests' : status === 'completed' ? 'Completed' : 'Failed', String(list.length));
        if (list.length === 0) section.append(h('p', { className: 'stam-muted', text: 'No open quests. The story adds them as you accept tasks.' }));
        for (const q of list) {
            const item = h('div', { className: 'stam-item-card' }, h('strong', { text: q.title }));
            if (q.reward) item.append(h('span', { className: 'stam-muted', text: `Reward: ${q.reward}` }));
            if (q.giverNpcId && campaign.npcs?.[q.giverNpcId]) item.append(h('span', { className: 'stam-muted', text: `From ${campaign.npcs[q.giverNpcId].name}` }));
            for (const o of q.objectives) {
                const box = /** @type {HTMLInputElement} */ (h('input', { attrs: { type: 'checkbox', 'aria-label': o.text } }));
                box.checked = o.done;
                box.disabled = status !== 'active';
                box.style.width = '24px';
                box.style.height = '24px';
                box.addEventListener('change', () =>
                    save((all) => all.map((x) => (x.id !== q.id ? x : { ...x, objectives: x.objectives.map((y) => (y.id === o.id ? { ...y, done: box.checked } : y)) }))),
                );
                item.append(h('label', { className: 'stam-row', style: { minHeight: '44px' } }, box, h('span', { text: o.text })));
            }
            if (status === 'active') {
                item.append(
                    h(
                        'div',
                        { className: 'stam-row' },
                        button('Complete', () => save((all) => applyQuestOps(all, [{ op: 'complete', questId: q.id, title: '' }]).quests)),
                        button('Fail', () => save((all) => applyQuestOps(all, [{ op: 'fail', questId: q.id, title: '' }]).quests)),
                    ),
                );
            } else {
                item.append(button('Delete', () => save((all) => all.filter((x) => x.id !== q.id)), { ariaLabel: `Delete ${q.title}` }));
            }
            section.append(item);
        }
        container.append(section);
    }

    const add = card('New quest');
    const title = input('Quest title');
    const objectives = input('Objectives, separated by ;');
    const form = h('form', { className: 'stam-row' }, title, objectives, h('button', { className: 'stam-btn', text: 'Add quest', attrs: { type: 'submit' } }));
    form.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!title.value.trim()) return;
        const res = applyQuestOps(quests, [{ op: 'start', title: title.value.trim(), giverNpcId: null, reward: '', objectives: objectives.value.split(';').map((s) => s.trim()).filter(Boolean) }]);
        if (res.notes.length === 0) {
            onToast({ message: 'A quest with that title already exists.', tone: 'warn' });
            return;
        }
        store.updateCampaign(id, (d) => { d.player.quests = res.quests; });
    });
    add.append(form);
    container.append(add);
}
