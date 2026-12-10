/**
 * @fileoverview Mobile-first Slim Top HUD, collapsible Event Chips beneath GM messages,
 * and non-blocking mobile Toast notifications with Retry actions (SPEC §5.1).
 */

import { evaluateContraband } from '../engine/inventory.js';
import { getActiveJurisdiction } from '../prompt/assembler.js';

/**
 * Computes the law/wanted status color class for HUD Pill 1.
 * @param {Record<string, any>} campaign
 * @returns {{ status: 'ok' | 'warn' | 'danger', label: string }}
 */
function computeLawStatus(campaign) {
    const { polity, activeLaws } = getActiveJurisdiction(campaign);
    const polityId = polity?.id;
    const bounties = campaign?.player?.bounties ?? {};
    const activeBounty = polityId ? Number(bounties[polityId] ?? 0) : 0;
    if (activeBounty > 0) {
        return { status: 'danger', label: `Bounty ${activeBounty}g` };
    }
    const contraband = evaluateContraband(campaign?.player?.inventory, activeLaws);
    if (contraband.violations.length > 0) {
        const severe =
            contraband.highestSeverity === 'imprisonment' ||
            contraband.highestSeverity === 'execution';
        return {
            status: severe ? 'danger' : 'warn',
            label: `${contraband.violations.length} Contraband`,
        };
    }
    return { status: 'ok', label: 'Clear' };
}

/**
 * Checks whether any active Conflict Clock is >= 75% full.
 * @param {Record<string, any>} campaign
 * @returns {boolean}
 */
function hasUrgentConflict(campaign) {
    const conflicts = Array.isArray(campaign?.world?.conflicts) ? campaign.world.conflicts : [];
    return conflicts.some((c) => c && c.segments > 0 && c.filled / c.segments >= 0.75);
}

/**
 * Creates the Slim Top HUD + Toast controller.
 * @param {Object} options
 * @param {HTMLElement} options.rootEl
 * @param {Element | null} [options.scrollContainer]
 * @param {(tab: 'character' | 'bag' | 'world' | 'codex') => void} options.onOpenTab
 */
export function createHudController({ rootEl, scrollContainer = null, onOpenTab }) {
    const hudEl = document.createElement('header');
    hudEl.className = 'stam-hud';
    hudEl.setAttribute('aria-label', 'Adventure Mode HUD');

    const rowEl = document.createElement('div');
    rowEl.className = 'stam-hud-row';

    // Pill 1: Location + Law Status
    const locBtn = document.createElement('button');
    locBtn.type = 'button';
    locBtn.className = 'stam-hud-pill stam-hud-pill-loc';
    locBtn.setAttribute('aria-label', 'Location and law status');
    const lawDot = document.createElement('span');
    lawDot.className = 'stam-dot stam-dot-ok';
    const locLabel = document.createElement('span');
    locLabel.className = 'stam-hud-truncate';
    locBtn.append(lawDot, locLabel);
    locBtn.addEventListener('click', () => onOpenTab('world'));

    // Pill 2: Primary Stat Bar (HP, Energy, Level)
    const statsBtn = document.createElement('button');
    statsBtn.type = 'button';
    statsBtn.className = 'stam-hud-pill stam-hud-pill-stats';
    statsBtn.setAttribute('aria-label', 'Character stats');
    const hpSpan = document.createElement('span');
    hpSpan.className = 'stam-hud-hp';
    const enSpan = document.createElement('span');
    enSpan.className = 'stam-hud-en';
    const lvSpan = document.createElement('span');
    lvSpan.className = 'stam-hud-lv';
    statsBtn.append(hpSpan, enSpan, lvSpan);
    statsBtn.addEventListener('click', () => onOpenTab('character'));

    // Pill 3: Calendar Day + Pulsing Conflict Alert Dot
    const calBtn = document.createElement('button');
    calBtn.type = 'button';
    calBtn.className = 'stam-hud-pill stam-hud-pill-cal';
    calBtn.setAttribute('aria-label', 'Calendar and conflicts');
    const calSpan = document.createElement('span');
    calSpan.className = 'stam-hud-truncate';
    const conflictDot = document.createElement('span');
    conflictDot.className = 'stam-dot stam-dot-danger stam-dot-pulse';
    conflictDot.style.display = 'none';
    calBtn.append(calSpan, conflictDot);
    calBtn.addEventListener('click', () => onOpenTab('world'));

    // Pill 4: Campaign Switcher / Settings / Cache Icon
    const menuBtn = document.createElement('button');
    menuBtn.type = 'button';
    menuBtn.className = 'stam-hud-pill stam-hud-pill-menu';
    menuBtn.setAttribute('aria-label', 'Campaign saves and settings');
    menuBtn.textContent = '☰';
    menuBtn.addEventListener('click', () => onOpenTab('codex'));

    rowEl.append(locBtn, statsBtn, calBtn, menuBtn);
    hudEl.append(rowEl);

    // Non-blocking toast container
    const toastStack = document.createElement('div');
    toastStack.className = 'stam-toast-stack';
    toastStack.setAttribute('aria-live', 'polite');

    rootEl.append(hudEl, toastStack);

    // Auto-hide HUD on scroll-up / reveal on scroll-down
    let lastScrollTop = 0;
    const scrollTarget = scrollContainer ?? window;
    const onScroll = () => {
        const current =
            scrollTarget === window
                ? window.scrollY
                : /** @type {Element} */ (scrollTarget).scrollTop;
        if (current > 48 && current < lastScrollTop - 8) {
            hudEl.classList.add('stam-hud-hidden');
        } else if (current <= 24 || current > lastScrollTop + 8) {
            hudEl.classList.remove('stam-hud-hidden');
        }
        lastScrollTop = current;
    };
    scrollTarget.addEventListener('scroll', onScroll, { passive: true });

    /**
     * Renders current campaign state into the 4 HUD pills.
     * @param {Record<string, any>} campaign
     */
    function render(campaign) {
        const { node } = getActiveJurisdiction(campaign);
        const law = computeLawStatus(campaign);
        lawDot.className = `stam-dot stam-dot-${law.status}`;
        locLabel.textContent = node?.name ?? 'Unknown';
        locBtn.title = `${node?.name ?? 'Unknown'} — ${law.label}`;

        const res = campaign?.player?.resources ?? { hp: 0, maxHp: 0, energy: 0, maxEnergy: 0 };
        const prog = campaign?.player?.progression ?? {};
        hpSpan.textContent = `♥${res.hp}/${res.maxHp}`;
        enSpan.textContent = `⚡${res.energy}`;
        if (campaign?.progressionMode === 'power_scaling') {
            const t = prog.trueTier ?? 1;
            const p = prog.perceivedTier ?? t;
            lvSpan.textContent = p !== t ? `T${t}(T${p})` : `T${t}`;
        } else {
            lvSpan.textContent = `Lv.${prog.mainLevel ?? prog.level ?? 1}`;
        }

        const day = campaign?.calendar?.day ?? 1;
        calSpan.textContent = `Day ${day}`;
        conflictDot.style.display = hasUrgentConflict(campaign) ? 'inline-block' : 'none';
    }

    /**
     * Shows a non-blocking mobile toast (supports Retry button for failed Sidecar calls).
     * @param {{ message: string, tone?: 'info'|'ok'|'warn'|'error', actionLabel?: string, onAction?: () => void, durationMs?: number }} opts
     */
    function showToast(opts) {
        const toast = document.createElement('div');
        toast.className = `stam-toast stam-toast-${opts.tone ?? 'info'}`;
        toast.setAttribute('role', 'status');

        const textSpan = document.createElement('span');
        textSpan.textContent = opts.message;
        toast.append(textSpan);

        const removeToast = () => {
            toast.remove();
        };

        if (opts.actionLabel && typeof opts.onAction === 'function') {
            const actionBtn = document.createElement('button');
            actionBtn.type = 'button';
            actionBtn.className = 'stam-toast-action stam-btn-primary';
            actionBtn.textContent = opts.actionLabel;
            actionBtn.addEventListener('click', () => {
                removeToast();
                opts.onAction?.();
            });
            toast.append(actionBtn);
        } else {
            const closeBtn = document.createElement('button');
            closeBtn.type = 'button';
            closeBtn.className = 'stam-toast-action stam-btn-ghost';
            closeBtn.setAttribute('aria-label', 'Dismiss notice');
            closeBtn.textContent = '✕';
            closeBtn.addEventListener('click', removeToast);
            toast.append(closeBtn);
        }

        toastStack.append(toast);
        const duration = opts.durationMs ?? (opts.actionLabel ? 12000 : 4500);
        if (duration > 0) {
            setTimeout(removeToast, duration);
        }
        return toast;
    }

    function destroy() {
        scrollTarget.removeEventListener('scroll', onScroll);
        hudEl.remove();
        toastStack.remove();
    }

    return { render, showToast, destroy, hudEl };
}

/**
 * Mounts or updates a collapsible Event Chip directly beneath a GM chat message.
 * @param {Element} messageEl
 * @param {{ messageIndex: number, parts: string[], details: string[], reverted: boolean }} chipSummary
 * @param {{ onUndo: (messageIndex: number) => void }} callbacks
 * @returns {HTMLElement}
 */
export function renderEventChip(messageEl, chipSummary, { onUndo }) {
    const existing = messageEl.querySelector('.stam-event-chip');
    if (existing) existing.remove();

    const wrapper = document.createElement('div');
    wrapper.className = `stam-event-chip${chipSummary.reverted ? ' stam-event-chip-reverted' : ''}`;
    wrapper.dataset.mesIndex = String(chipSummary.messageIndex);

    const bar = document.createElement('div');
    bar.className = 'stam-event-chip-bar';

    const summaryBtn = document.createElement('button');
    summaryBtn.type = 'button';
    summaryBtn.className = 'stam-event-chip-summary';
    summaryBtn.setAttribute('aria-expanded', 'false');

    const summaryText = document.createElement('span');
    summaryText.className = 'stam-event-chip-text';
    const joined = chipSummary.parts.join(' · ');
    summaryText.textContent = chipSummary.reverted ? `Reverted: ${joined}` : joined;
    summaryBtn.append(summaryText);

    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'stam-undo-btn';
    undoBtn.textContent = chipSummary.reverted ? 'Reverted' : 'Undo';
    undoBtn.disabled = Boolean(chipSummary.reverted);
    undoBtn.addEventListener('click', () => {
        onUndo(chipSummary.messageIndex);
    });

    const detailsEl = document.createElement('div');
    detailsEl.className = 'stam-event-chip-details';
    detailsEl.hidden = true;
    for (const line of chipSummary.details ?? chipSummary.parts) {
        const p = document.createElement('div');
        p.textContent = `• ${line}`;
        detailsEl.append(p);
    }

    summaryBtn.addEventListener('click', () => {
        const nextExpanded = detailsEl.hidden;
        detailsEl.hidden = !nextExpanded;
        summaryBtn.setAttribute('aria-expanded', String(nextExpanded));
    });

    bar.append(summaryBtn, undoBtn);
    wrapper.append(bar, detailsEl);
    messageEl.append(wrapper);
    return wrapper;
}
