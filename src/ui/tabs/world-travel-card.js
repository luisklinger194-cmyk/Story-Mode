/**
 * @fileoverview Tap-Node Travel Preview Card for the World Map sub-tab (B16, U1, R2).
 * Hides destination polity owner and local statutes until the node is at least rumored (B16).
 */

import { previewTravel } from '../../engine/map-graph.js';

/**
 * Renders the Tap-Node Travel Preview Card below the interactive SVG map.
 * @param {HTMLElement} container
 * @param {Record<string, any>} campaign
 * @param {string} targetNodeId
 * @param {(nodeId: string) => Promise<void> | void} onTravel
 */
export function renderTravelPreviewCard(container, campaign, targetNodeId, onTravel) {
    const preview = previewTravel(campaign, targetNodeId);
    if (!preview.targetNode) return;
    const node = preview.targetNode;
    const isUnexplored = node.discovery === 'unexplored' || node.discovery === 'undiscovered';

    const card = document.createElement('section');
    card.className = 'stam-card';

    const head = document.createElement('div');
    head.className = 'stam-card-header';
    const titleWrap = document.createElement('div');
    const title = document.createElement('h3');
    title.className = 'stam-card-title';
    title.textContent = isUnexplored ? 'Unexplored Territory' : node.name;

    const sub = document.createElement('div');
    sub.className = 'stam-muted';
    // B16: Never leak owning polity or operational status of unexplored nodes
    sub.textContent = isUnexplored
        ? `${node.region || 'Frontier'} · Unknown Jurisdiction`
        : [
              node.region || 'Frontier',
              preview.destPolity ? preview.destPolity.name : 'Unclaimed',
              node.status || 'normal',
          ].join(' · ');
    titleWrap.append(title, sub);

    const statusBadge = document.createElement('span');
    statusBadge.className = preview.isCurrent
        ? 'stam-badge stam-badge-ok'
        : !isUnexplored && (node.status === 'besieged' || node.status === 'blockaded')
          ? 'stam-badge stam-badge-danger'
          : 'stam-badge';
    statusBadge.textContent = preview.isCurrent ? 'Current' : (node.discovery ?? 'discovered');
    head.append(titleWrap, statusBadge);
    card.append(head);

    if (!preview.isCurrent) {
        const metrics = document.createElement('div');
        metrics.className = 'stam-roller-row';
        if (preview.route.reachable) {
            const labels = [
                `⏱ ${preview.route.totalHours}h Travel`,
                `⚠ Danger ${preview.route.maxDanger}/5`,
                isUnexplored
                    ? '🧭 Uncharted Route'
                    : preview.borderCrossed
                      ? '🛂 Border Crossing'
                      : 'Domestic Route',
            ];
            for (const text of labels) {
                const b = document.createElement('span');
                b.className = 'stam-badge';
                b.textContent = text;
                metrics.append(b);
            }
        } else {
            const blocked = document.createElement('span');
            blocked.className = 'stam-badge stam-badge-danger';
            blocked.textContent = `✕ ${preview.route.blockedReason}`;
            metrics.append(blocked);
        }
        card.append(metrics);

        if (isUnexplored) {
            const hint = document.createElement('div');
            hint.className = 'stam-muted';
            hint.textContent = 'Scout or travel here to uncover local rulers, laws, and hazards.';
            card.append(hint);
        } else {
            if (preview.newlyEnforcedLaws.length > 0) {
                const lawsLine = document.createElement('div');
                lawsLine.className = 'stam-muted';
                lawsLine.textContent = `New laws on arrival: ${preview.newlyEnforcedLaws.map((l) => `${l.title} (${l.severity})`).join(', ')}`;
                card.append(lawsLine);
            }
            if (preview.projectedContraband.violations.length > 0) {
                const warn = document.createElement('div');
                warn.className = 'stam-badge stam-badge-warn';
                warn.textContent = `⚠ Contraband risk: ${preview.projectedContraband.violations.map((v) => v.itemName).join(', ')}`;
                card.append(warn);
            }
        }

        const travelBtn = document.createElement('button');
        travelBtn.type = 'button';
        travelBtn.className = 'stam-btn stam-btn-primary';
        travelBtn.disabled = !preview.route.reachable;
        travelBtn.textContent = preview.route.reachable
            ? `Travel Here (${preview.route.totalHours}h · Epoch Flush)`
            : 'Route Closed / Blocked';
        travelBtn.addEventListener('click', async () => {
            if (travelBtn.disabled) return;
            travelBtn.disabled = true;
            travelBtn.textContent = 'Traveling...';
            try {
                await onTravel(targetNodeId);
            } finally {
                travelBtn.disabled = !preview.route.reachable;
            }
        });
        card.append(travelBtn);
    }

    container.append(card);
}
