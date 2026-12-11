/**
 * @fileoverview Full Phase 3 World Tab inside the Bottom Sheet Drawer (SPEC §5.2).
 * 4 mobile sub-tabs: Map (SVG pan/zoom + travel preview) | Factions (Polities & Diplomacy Matrix)
 * | Laws (Active Jurisdiction, Heat & Contraband) | Conflicts (Circular Segmented Progress Clocks).
 */

import { describeConflictEffect } from '../../engine/conflicts.js';
import {
    buildDiplomacyMatrixRows,
    evaluateJurisdictionStatus,
} from '../../engine/geopolitics.js';
import { isFeatureEnabled } from '../../state/features.js';
import { createMapEditorRenderer } from './world-map-editor.js';
import { createWorldMapRenderer } from './world-svg-map.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Renders a circular segmented SVG Progress Clock (SPEC §5.2).
 * @param {number} filled
 * @param {number} segments
 * @param {boolean} completed
 * @returns {SVGElement}
 */
function buildProgressClockSvg(filled, segments, completed) {
    const total = Math.max(2, Math.min(12, Math.floor(segments || 6)));
    const count = Math.max(0, Math.min(total, Math.floor(filled || 0)));
    const size = 56;
    const cx = 28;
    const cy = 28;
    const r = 24;

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('aria-label', `Progress clock ${count} of ${total}`);

    for (let i = 0; i < total; i += 1) {
        const startAngle = (i * 2 * Math.PI) / total - Math.PI / 2;
        const endAngle = ((i + 1) * 2 * Math.PI) / total - Math.PI / 2;
        const x1 = cx + r * Math.cos(startAngle);
        const y1 = cy + r * Math.sin(startAngle);
        const x2 = cx + r * Math.cos(endAngle);
        const y2 = cy + r * Math.sin(endAngle);
        const largeArc = endAngle - startAngle > Math.PI ? 1 : 0;

        const path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute(
            'd',
            `M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`,
        );
        const isFilled = i < count;
        const fill = !isFilled
            ? 'rgba(255,255,255,0.08)'
            : completed || count / total >= 0.75
              ? '#e86262'
              : '#e0a458';
        path.setAttribute('fill', fill);
        path.setAttribute('stroke', '#1a1e2a');
        path.setAttribute('stroke-width', '2');
        svg.append(path);
    }

    const ring = document.createElementNS(SVG_NS, 'circle');
    ring.setAttribute('cx', String(cx));
    ring.setAttribute('cy', String(cy));
    ring.setAttribute('r', String(r));
    ring.setAttribute('fill', 'none');
    ring.setAttribute('stroke', 'rgba(255,255,255,0.22)');
    ring.setAttribute('stroke-width', '1.5');
    svg.append(ring);
    return svg;
}

/**
 * Creates a stateful World Tab renderer across Map, Factions, Laws, and Conflicts sub-tabs.
 */
export function createWorldTabRenderer() {
    let subTab = /** @type {'map' | 'factions' | 'laws' | 'conflicts' | 'edit'} */ ('map');
    const renderMap = createWorldMapRenderer();
    const renderEditor = createMapEditorRenderer();

    /**
     * @param {HTMLElement} container
     * @param {Object} deps
     * @param {Record<string, any>} deps.campaign
     * @param {(nodeId: string) => void} deps.onTravel
     * @param {(conflictId: string) => void} deps.onTickConflict
     * @param {(days: number) => void} deps.onAdvanceDays
     * @param {() => void} [deps.onGenerateBackdrop]
     * @param {Record<string, any>} [deps.store] Enables the Edit map sub-tab.
     * @param {(opts: Record<string, any>) => void} [deps.onToast]
     */
    return function renderWorldTab(container, deps) {
        const { campaign, onTravel, onTickConflict, onAdvanceDays, onGenerateBackdrop } = deps;
        container.replaceChildren();

        const available = [
            ...(isFeatureEnabled(campaign, 'worldMap') ? [{ id: 'map', label: 'Map' }] : []),
            ...(isFeatureEnabled(campaign, 'geopolitics')
                ? [
                      { id: 'factions', label: 'Factions' },
                      { id: 'laws', label: 'Laws' },
                  ]
                : []),
            ...(isFeatureEnabled(campaign, 'conflicts') ? [{ id: 'conflicts', label: 'Conflicts' }] : []),
            ...(deps.store && isFeatureEnabled(campaign, 'worldMap') ? [{ id: 'edit', label: 'Edit map' }] : []),
        ];
        if (available.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'stam-card stam-muted';
            empty.textContent = 'World Map, Factions, and Conflicts are disabled for this adventure. Enable them in Adventure Studio.';
            container.append(empty);
            return;
        }
        if (!available.some((e) => e.id === subTab)) {
            subTab = /** @type {any} */ (available[0].id);
        }

        const switcher = document.createElement('div');
        switcher.className = 'stam-filter-bar';
        for (const entry of available) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `stam-filter-btn${subTab === entry.id ? ' stam-btn-active' : ''}`;
            btn.textContent = entry.label;
            btn.addEventListener('click', () => {
                subTab = /** @type {'map' | 'factions' | 'laws' | 'conflicts' | 'edit'} */ (entry.id);
                renderWorldTab(container, deps);
            });
            switcher.append(btn);
        }
        container.append(switcher);

        const body = document.createElement('div');
        body.style.display = 'flex';
        body.style.flexDirection = 'column';
        body.style.gap = '12px';
        container.append(body);

        if (subTab === 'map') {
            renderMap(body, {
                campaign,
                onTravel,
                onGenerateBackdrop: isFeatureEnabled(campaign, 'mediaGeneration') ? onGenerateBackdrop : undefined,
            });
        } else if (subTab === 'factions') {
            renderFactionsSubTab(body, campaign);
        } else if (subTab === 'laws') {
            renderLawsSubTab(body, campaign);
        } else if (subTab === 'edit' && deps.store) {
            renderEditor(body, {
                campaign,
                store: deps.store,
                onToast: deps.onToast,
                rerender: () =>
                    renderWorldTab(container, { ...deps, campaign: deps.store.getActiveCampaign() ?? campaign }),
            });
        } else {
            renderConflictsSubTab(body, { campaign, onTickConflict, onAdvanceDays });
        }
    };
}

function renderFactionsSubTab(container, campaign) {
    const polities = Array.isArray(campaign.world?.polities) ? campaign.world.polities : [];
    const nodes = Array.isArray(campaign.world?.map?.nodes) ? campaign.world.map.nodes : [];

    for (const pol of polities) {
        const card = document.createElement('section');
        card.className = 'stam-card';
        const heldCount = nodes.filter((n) => n.ownerPolityId === pol.id).length;

        const head = document.createElement('div');
        head.className = 'stam-card-header';
        const titleWrap = document.createElement('div');
        const t = document.createElement('h3');
        t.className = 'stam-card-title';
        t.textContent = pol.name;
        const sub = document.createElement('div');
        sub.className = 'stam-muted';
        sub.textContent = `${pol.type} · ${pol.politicalSystem || 'Council'} · ${heldCount} territory node(s)`;
        titleWrap.append(t, sub);
        head.append(titleWrap);
        card.append(head);

        for (const [label, val, cls] of [
            ['Stability', pol.stability ?? 50, 'stam-meter-ok'],
            ['Resources', pol.resources ?? 50, 'stam-meter-en'],
        ]) {
            const row = document.createElement('div');
            const lbl = document.createElement('div');
            lbl.className = 'stam-muted';
            lbl.textContent = `${label}: ${val}/100`;
            const meter = document.createElement('div');
            meter.className = 'stam-meter';
            const fill = document.createElement('div');
            fill.className = `stam-meter-fill ${cls}`;
            fill.style.width = `${Math.max(0, Math.min(100, val))}%`;
            meter.append(fill);
            row.append(lbl, meter);
            card.append(row);
        }
        container.append(card);
    }

    const matrixRows = buildDiplomacyMatrixRows(campaign.world);
    const dipCard = document.createElement('section');
    dipCard.className = 'stam-card';
    const dipTitle = document.createElement('h3');
    dipTitle.className = 'stam-card-title';
    dipTitle.textContent = 'Diplomatic Matrix';
    dipCard.append(dipTitle);

    if (matrixRows.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'stam-muted';
        empty.textContent = 'Add 2+ polities to track inter-faction diplomacy.';
        dipCard.append(empty);
    } else {
        for (const row of matrixRows) {
            const line = document.createElement('div');
            line.className = 'stam-row';
            const names = document.createElement('span');
            names.textContent = `${row.polA.name} ↔ ${row.polB.name}`;
            const badge = document.createElement('span');
            badge.className =
                row.relation === 'open_war' || row.relation === 'cold_war'
                    ? 'stam-badge stam-badge-danger'
                    : row.relation === 'allied' || row.relation === 'trade'
                      ? 'stam-badge stam-badge-ok'
                      : 'stam-badge';
            badge.textContent = `${row.relation.replace('_', ' ')} (${row.score >= 0 ? '+' : ''}${row.score})`;
            line.append(names, badge);
            dipCard.append(line);
        }
    }
    container.append(dipCard);
}

function renderLawsSubTab(container, campaign) {
    const status = evaluateJurisdictionStatus(campaign);

    const heatCard = document.createElement('section');
    heatCard.className = 'stam-card';
    const top = document.createElement('div');
    top.className = 'stam-card-header';
    const title = document.createElement('h3');
    title.className = 'stam-card-title';
    title.textContent = status.polity ? `Jurisdiction: ${status.polity.name}` : 'Unclaimed Frontier';
    const heatBadge = document.createElement('span');
    heatBadge.className =
        status.hudTone === 'danger'
            ? 'stam-badge stam-badge-danger'
            : status.hudTone === 'warn'
              ? 'stam-badge stam-badge-warn'
              : 'stam-badge stam-badge-ok';
    heatBadge.textContent = `Heat: ${status.heatLevel.toUpperCase()}`;
    top.append(title, heatBadge);

    const meta = document.createElement('div');
    meta.className = 'stam-muted';
    meta.textContent = `Location: ${status.node?.name ?? 'Unknown'} · Active Bounty: ${status.activeBounty}g`;
    heatCard.append(top, meta);

    if (status.contraband.violations.length > 0) {
        for (const v of status.contraband.violations) {
            const flag = document.createElement('div');
            flag.className = 'stam-badge stam-badge-warn';
            flag.textContent = `⚠ ${v.itemName} violates "${v.lawTitle}" (${v.severity})`;
            heatCard.append(flag);
        }
    }
    container.append(heatCard);

    const lawCard = document.createElement('section');
    lawCard.className = 'stam-card';
    const lTitle = document.createElement('h3');
    lTitle.className = 'stam-card-title';
    lTitle.textContent = 'Enforced Statutes';
    lawCard.append(lTitle);

    if (status.activeLaws.length === 0) {
        const none = document.createElement('div');
        none.className = 'stam-muted';
        none.textContent = 'No enforced statutes in this jurisdiction.';
        lawCard.append(none);
    } else {
        for (const law of status.activeLaws) {
            const row = document.createElement('div');
            row.className = 'stam-item-card';
            const rTop = document.createElement('div');
            rTop.className = 'stam-card-header';
            const nm = document.createElement('strong');
            nm.textContent = law.title || law.tag;
            const sev = document.createElement('span');
            sev.className =
                law.severity === 'imprisonment' || law.severity === 'execution'
                    ? 'stam-badge stam-badge-danger'
                    : 'stam-badge stam-badge-warn';
            sev.textContent = law.severity;
            rTop.append(nm, sev);
            const desc = document.createElement('div');
            desc.className = 'stam-muted';
            desc.textContent = `${law.summary || 'Restricted statute.'} [tag: ${law.tag}]`;
            row.append(rTop, desc);
            lawCard.append(row);
        }
    }
    container.append(lawCard);
}

function renderConflictsSubTab(container, { campaign, onTickConflict, onAdvanceDays }) {
    const conflicts = Array.isArray(campaign.world?.conflicts) ? campaign.world.conflicts : [];

    const calCard = document.createElement('section');
    calCard.className = 'stam-card';
    const calRow = document.createElement('div');
    calRow.className = 'stam-card-header';
    const calLbl = document.createElement('div');
    calLbl.innerHTML = '';
    const t = document.createElement('strong');
    t.textContent = `Day ${campaign.calendar.day} · ${campaign.calendar.season}`;
    const sub = document.createElement('div');
    sub.className = 'stam-muted';
    sub.textContent = 'Off-screen faction turns tick due clocks automatically.';
    calLbl.append(t, sub);

    const advBtn = document.createElement('button');
    advBtn.type = 'button';
    advBtn.className = 'stam-btn stam-btn-primary';
    advBtn.textContent = '+7 Days';
    advBtn.addEventListener('click', () => onAdvanceDays(7));
    calRow.append(calLbl, advBtn);
    calCard.append(calRow);
    container.append(calCard);

    if (conflicts.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'stam-card stam-muted';
        empty.textContent = 'No active regional conflicts.';
        container.append(empty);
        return;
    }

    for (const clock of conflicts) {
        const card = document.createElement('article');
        card.className = 'stam-card';

        const top = document.createElement('div');
        top.className = 'stam-conflict-head';
        const svg = buildProgressClockSvg(clock.filled, clock.segments, Boolean(clock.completed));

        const meta = document.createElement('div');
        meta.style.flex = '1 1 auto';
        const name = document.createElement('h3');
        name.className = 'stam-card-title';
        name.textContent = clock.title;
        const status = document.createElement('div');
        status.className = 'stam-muted';
        status.textContent = `${clock.filled}/${clock.segments} segments · Ticks every ${clock.tickIntervalDays ?? 7}d${clock.completed ? ' · COMPLETED' : ''}`;
        meta.append(name, status);

        top.append(svg, meta);
        card.append(top);

        const effects = Array.isArray(clock.onCompleteEffects) ? clock.onCompleteEffects : [];
        if (effects.length > 0) {
            const effBox = document.createElement('div');
            effBox.className = 'stam-muted';
            effBox.textContent = `On Complete: ${effects.map(describeConflictEffect).join(' · ')}`;
            card.append(effBox);
        }

        if (!clock.completed) {
            const tickBtn = document.createElement('button');
            tickBtn.type = 'button';
            tickBtn.className = 'stam-btn';
            tickBtn.textContent = '+1 Clock Segment';
            tickBtn.addEventListener('click', () => onTickConflict(clock.id));
            card.append(tickBtn);
        }

        container.append(card);
    }
}
