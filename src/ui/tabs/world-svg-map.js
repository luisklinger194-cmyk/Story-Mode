/**
 * @fileoverview Touch pan/zoom SVG World Map + Tap-Node Travel Preview card (SPEC §5.2).
 * Renders Fog of War, political territory colors, closed/open edges, pulsing conflict nodes,
 * and pre-travel Hours / Danger / Law Changes / Contraband warnings.
 */

import { previewTravel } from '../../engine/map-graph.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const POLITY_COLORS = ['#e0a458', '#6ea8fe', '#4ec98b', '#c084fc', '#f472b6', '#38bdf8'];

/**
 * Helper to create an SVG element with attributes.
 * @param {string} tag
 * @param {Record<string, string | number>} attrs
 * @returns {SVGElement}
 */
function svgEl(tag, attrs = {}) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
        el.setAttribute(k, String(v));
    }
    return el;
}

/**
 * Creates a stateful Interactive SVG World Map renderer preserving pan/zoom & selected node.
 */
export function createWorldMapRenderer() {
    let selectedNodeId = /** @type {string | null} */ (null);
    let zoom = 1;
    let panX = 0;
    let panY = 0;

    /**
     * @param {HTMLElement} container
     * @param {{ campaign: Record<string, any>, onTravel: (nodeId: string) => void, onGenerateBackdrop?: () => void }} deps
     */
    return function renderWorldMap(container, { campaign, onTravel, onGenerateBackdrop }) {
        const map = campaign.world?.map ?? { nodes: [], edges: [], currentNodeId: '' };
        const polities = Array.isArray(campaign.world?.polities) ? campaign.world.polities : [];
        const conflicts = Array.isArray(campaign.world?.conflicts) ? campaign.world.conflicts : [];
        const nodes = Array.isArray(map.nodes) ? map.nodes : [];
        const edges = Array.isArray(map.edges) ? map.edges : [];

        if (!selectedNodeId || !nodes.some((n) => n.id === selectedNodeId)) {
            selectedNodeId = map.currentNodeId || nodes[0]?.id || null;
        }

        const polityColorMap = new Map();
        polities.forEach((p, idx) => {
            polityColorMap.set(p.id, POLITY_COLORS[idx % POLITY_COLORS.length]);
        });

        const urgentTargetNodes = new Set(
            conflicts
                .filter((c) => c && !c.completed && c.targetNodeId && c.filled / Math.max(1, c.segments) >= 0.75)
                .map((c) => c.targetNodeId),
        );

        // 1. SVG Map Viewport Card
        const mapCard = document.createElement('section');
        mapCard.className = 'stam-card';

        const toolbar = document.createElement('div');
        toolbar.className = 'stam-card-header';
        const heading = document.createElement('h3');
        heading.className = 'stam-card-title';
        heading.textContent = 'Regional Map';

        const zoomCtrls = document.createElement('div');
        zoomCtrls.className = 'stam-row stam-nowrap';
        const outBtn = document.createElement('button');
        outBtn.type = 'button';
        outBtn.className = 'stam-icon-btn';
        outBtn.setAttribute('aria-label', 'Zoom out map');
        outBtn.textContent = '−';
        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'stam-icon-btn';
        resetBtn.setAttribute('aria-label', 'Reset map view');
        resetBtn.textContent = '⟲';
        const inBtn = document.createElement('button');
        inBtn.type = 'button';
        inBtn.className = 'stam-icon-btn';
        inBtn.setAttribute('aria-label', 'Zoom in map');
        inBtn.textContent = '+';
        zoomCtrls.append(outBtn, resetBtn, inBtn);
        toolbar.append(heading, zoomCtrls);
        mapCard.append(toolbar);

        const viewport = document.createElement('div');
        viewport.className = 'stam-map-viewport';
        if (map.backdropUrl) {
            const bgImg = document.createElement('img');
            bgImg.className = 'stam-map-backdrop';
            bgImg.src = map.backdropUrl;
            bgImg.alt = 'Regional map backdrop';
            viewport.append(bgImg);
        }
        const svg = svgEl('svg', {
            viewBox: '0 0 340 210',
            class: 'stam-map-svg',
            role: 'img',
            'aria-label': 'Interactive World Map Graph',
        });

        const camera = svgEl('g', {});
        const updateTransform = () => {
            camera.setAttribute('transform', `translate(${panX.toFixed(1)}, ${panY.toFixed(1)}) scale(${zoom.toFixed(2)})`);
        };
        updateTransform();

        outBtn.addEventListener('click', () => {
            zoom = Math.max(0.7, Math.round((zoom - 0.25) * 100) / 100);
            updateTransform();
        });
        inBtn.addEventListener('click', () => {
            zoom = Math.min(2.2, Math.round((zoom + 0.25) * 100) / 100);
            updateTransform();
        });
        resetBtn.addEventListener('click', () => {
            zoom = 1;
            panX = 0;
            panY = 0;
            updateTransform();
        });

        // Pointer drag panning
        let dragStart = null;
        viewport.addEventListener('pointerdown', (e) => {
            if (/** @type {Element} */ (e.target).closest('[data-node-id]')) return;
            dragStart = { x: e.clientX - panX, y: e.clientY - panY };
            viewport.setPointerCapture?.(e.pointerId);
        });
        viewport.addEventListener('pointermove', (e) => {
            if (!dragStart) return;
            panX = Math.max(-160, Math.min(160, e.clientX - dragStart.x));
            panY = Math.max(-110, Math.min(110, e.clientY - dragStart.y));
            updateTransform();
        });
        const stopDrag = () => {
            dragStart = null;
        };
        viewport.addEventListener('pointerup', stopDrag);
        viewport.addEventListener('pointercancel', stopDrag);

        const nodePos = (n, idx) => ({
            cx: Math.round(35 + (Number(n.x ?? (idx * 25 + 20)) / 100) * 270),
            cy: Math.round(30 + (Number(n.y ?? 50) / 100) * 145),
        });
        const coords = new Map();
        nodes.forEach((n, idx) => coords.set(n.id, nodePos(n, idx)));

        // Draw Edges
        for (const edge of edges) {
            const p1 = coords.get(edge.from);
            const p2 = coords.get(edge.to);
            if (!p1 || !p2) continue;
            const line = svgEl('line', {
                x1: p1.cx,
                y1: p1.cy,
                x2: p2.cx,
                y2: p2.cy,
                stroke: edge.closed ? '#e86262' : edge.borderCrossing ? '#e0a458' : 'rgba(232,236,244,0.38)',
                'stroke-width': edge.closed ? 2.5 : 2,
                'stroke-dasharray': edge.closed ? '5 4' : edge.borderCrossing ? '6 3' : 'none',
            });
            camera.append(line);

            const midX = (p1.cx + p2.cx) / 2;
            const midY = (p1.cy + p2.cy) / 2 - 5;
            const lbl = svgEl('text', {
                x: midX,
                y: midY,
                fill: edge.closed ? '#ff9c9c' : '#9aa5bc',
                'font-size': '9',
                'text-anchor': 'middle',
            });
            lbl.textContent = edge.closed ? '✕ Closed' : `${edge.travelHours ?? 4}h`;
            camera.append(lbl);
        }

        // Draw Nodes
        for (const node of nodes) {
            const pos = coords.get(node.id);
            if (!pos) continue;
            const isCurrent = node.id === map.currentNodeId;
            const isSelected = node.id === selectedNodeId;
            const isConflictHot = urgentTargetNodes.has(node.id) || node.status === 'besieged';
            const discovery = node.discovery ?? 'discovered';
            const fill =
                discovery === 'unexplored'
                    ? '#3c4358'
                    : (polityColorMap.get(node.ownerPolityId) ?? '#9aa5bc');

            const g = svgEl('g', {
                'data-node-id': node.id,
                style: 'cursor:pointer',
            });

            if (isConflictHot) {
                g.append(
                    svgEl('circle', {
                        cx: pos.cx,
                        cy: pos.cy,
                        r: 17,
                        fill: 'none',
                        stroke: '#e86262',
                        'stroke-width': 2,
                        class: 'stam-svg-pulse',
                    }),
                );
            }
            if (isCurrent || isSelected) {
                g.append(
                    svgEl('circle', {
                        cx: pos.cx,
                        cy: pos.cy,
                        r: 14,
                        fill: 'none',
                        stroke: isCurrent ? '#ffffff' : '#e0a458',
                        'stroke-width': 2,
                        'stroke-dasharray': isSelected && !isCurrent ? '3 2' : 'none',
                    }),
                );
            }

            // Generous invisible hit circle for touch ergonomics
            g.append(svgEl('circle', { cx: pos.cx, cy: pos.cy, r: 22, fill: 'transparent' }));
            g.append(
                svgEl('circle', {
                    cx: pos.cx,
                    cy: pos.cy,
                    r: 10,
                    fill,
                    opacity: discovery === 'rumored' ? 0.65 : discovery === 'unexplored' ? 0.4 : 1,
                    stroke: '#10131c',
                    'stroke-width': 2,
                }),
            );

            const txt = svgEl('text', {
                x: pos.cx,
                y: pos.cy + 22,
                fill: discovery === 'unexplored' ? '#7b859d' : '#e8ecf4',
                'font-size': '10',
                'font-weight': isCurrent || isSelected ? '700' : '500',
                'text-anchor': 'middle',
            });
            txt.textContent = discovery === 'unexplored' ? '???' : node.name;
            g.append(txt);

            g.addEventListener('click', () => {
                selectedNodeId = node.id;
                container.replaceChildren();
                renderWorldMap(container, { campaign, onTravel, onGenerateBackdrop });
            });
            camera.append(g);
        }

        svg.append(camera);
        viewport.append(svg);
        mapCard.append(viewport);

        // Accessible 44px node selection chips beneath SVG
        const nodeStrip = document.createElement('div');
        nodeStrip.className = 'stam-filter-bar';
        for (const node of nodes) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `stam-filter-btn${node.id === selectedNodeId ? ' stam-btn-active' : ''}`;
            const prefix = node.id === map.currentNodeId ? '📍 ' : '';
            btn.textContent = `${prefix}${node.discovery === 'unexplored' ? 'Unexplored' : node.name}`;
            btn.addEventListener('click', () => {
                selectedNodeId = node.id;
                container.replaceChildren();
                renderWorldMap(container, { campaign, onTravel, onGenerateBackdrop });
            });
            nodeStrip.append(btn);
        }
        mapCard.append(nodeStrip);
        if (typeof onGenerateBackdrop === 'function') {
            const bgBtn = document.createElement('button');
            bgBtn.type = 'button';
            bgBtn.className = 'stam-btn stam-btn-ghost';
            bgBtn.textContent = map.backdropUrl ? '🎨 Regenerate Map Backdrop' : '🎨 Generate Map Backdrop';
            bgBtn.addEventListener('click', onGenerateBackdrop);
            mapCard.append(bgBtn);
        }
        container.append(mapCard);

        // 2. Tap-Node Travel Preview Card
        if (selectedNodeId) {
            renderTravelPreviewCard(container, campaign, selectedNodeId, onTravel);
        }
    };
}

function renderTravelPreviewCard(container, campaign, targetNodeId, onTravel) {
    const preview = previewTravel(campaign, targetNodeId);
    if (!preview.targetNode) return;
    const node = preview.targetNode;

    const card = document.createElement('section');
    card.className = 'stam-card';

    const head = document.createElement('div');
    head.className = 'stam-card-header';
    const titleWrap = document.createElement('div');
    const title = document.createElement('h3');
    title.className = 'stam-card-title';
    title.textContent = node.discovery === 'unexplored' ? 'Unexplored Territory' : node.name;
    const sub = document.createElement('div');
    sub.className = 'stam-muted';
    sub.textContent = [
        node.region || 'Frontier',
        preview.destPolity ? preview.destPolity.name : 'Unclaimed',
        node.status || 'normal',
    ].join(' · ');
    titleWrap.append(title, sub);

    const statusBadge = document.createElement('span');
    statusBadge.className = preview.isCurrent
        ? 'stam-badge stam-badge-ok'
        : node.status === 'besieged' || node.status === 'blockaded'
          ? 'stam-badge stam-badge-danger'
          : 'stam-badge';
    statusBadge.textContent = preview.isCurrent ? 'Current' : (node.discovery ?? 'discovered');
    head.append(titleWrap, statusBadge);
    card.append(head);

    if (!preview.isCurrent) {
        const metrics = document.createElement('div');
        metrics.className = 'stam-roller-row';
        if (preview.route.reachable) {
            for (const text of [
                `⏱ ${preview.route.totalHours}h Travel`,
                `⚠ Danger ${preview.route.maxDanger}/5`,
                preview.borderCrossed ? '🛂 Border Crossing' : 'Domestic Route',
            ]) {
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

        const travelBtn = document.createElement('button');
        travelBtn.type = 'button';
        travelBtn.className = 'stam-btn stam-btn-primary';
        travelBtn.disabled = !preview.route.reachable;
        travelBtn.textContent = preview.route.reachable
            ? `Travel Here (${preview.route.totalHours}h · Epoch Flush)`
            : 'Route Closed / Blocked';
        travelBtn.addEventListener('click', () => onTravel(targetNodeId));
        card.append(travelBtn);
    }

    container.append(card);
}
