/**
 * @fileoverview Codex Tab (Characters Memory Books | Chronicle, Live Cache Telemetry & Multi-Profile Routing |
 * Saves, Branching Checkpoints & Wizards) (SPEC §5.2, §6 Phase 4).
 */

import { computeCacheTelemetry } from '../../prompt/telemetry.js';
import { isFeatureEnabled } from '../../state/features.js';
import { createCharactersSubTabRenderer } from './codex-characters.js';
import { createCheckpointsUiRenderer } from './codex-checkpoints.js';
import { renderQuestsSubTab } from './codex-quests.js';
import { renderSavesSubTab } from './codex-saves.js';
import { renderSettingsCard } from './codex-settings.js';

/**
 * Creates a stateful Codex Tab renderer with Characters, Quests, Chronicle, and Saves sub-tabs.
 */
export function createCodexTabRenderer() {
    let subTab = /** @type {'characters' | 'quests' | 'chronicle' | 'saves'} */ ('characters');
    /** @type {string | null} */
    let confirmDeleteId = null;
    const renderCharacters = createCharactersSubTabRenderer();
    const renderCheckpoints = createCheckpointsUiRenderer();

    return function renderCodexTab(container, deps) {
        const { campaign, store, onToast } = deps;
        container.replaceChildren();
        const rerender = () =>
            renderCodexTab(container, { ...deps, campaign: store.getActiveCampaign() ?? campaign });

        const tabs = [
            ...(isFeatureEnabled(campaign, 'npcMemory') ? [{ id: 'characters', label: 'Characters' }] : []),
            ...(isFeatureEnabled(campaign, 'quests') ? [{ id: 'quests', label: 'Quests' }] : []),
            { id: 'chronicle', label: 'Chronicle & Settings' },
            { id: 'saves', label: 'Saves & Setup' },
        ];
        if (!tabs.some((t) => t.id === subTab)) subTab = /** @type {any} */ (tabs[0].id);

        const switcher = document.createElement('div');
        switcher.className = 'stam-filter-bar';
        for (const entry of tabs) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `stam-filter-btn${subTab === entry.id ? ' stam-btn-active' : ''}`;
            btn.textContent = entry.label;
            btn.addEventListener('click', () => {
                subTab = /** @type {'characters' | 'quests' | 'chronicle' | 'saves'} */ (entry.id);
                confirmDeleteId = null;
                rerender();
            });
            switcher.append(btn);
        }
        container.append(switcher);

        if (subTab === 'characters') {
            renderCharacters(container, {
                campaign,
                store,
                onToast,
                onGeneratePortrait: isFeatureEnabled(campaign, 'mediaGeneration')
                    ? deps.onGeneratePortrait
                    : undefined,
                onRerender: rerender,
            });
            return;
        }
        if (subTab === 'quests') {
            renderQuestsSubTab(container, { campaign, store, onToast });
            return;
        }
        if (subTab === 'chronicle') {
            renderChronicleSubTab(container, deps);
            return;
        }
        renderSavesSubTab(
            container,
            {
                ...deps,
                getConfirmDeleteId: () => confirmDeleteId,
                setConfirmDeleteId: (id) => { confirmDeleteId = id; },
            },
            renderCheckpoints,
            rerender,
        );
    };
}

function renderChronicleSubTab(container, deps) {
    const {
        campaign,
        store,
        onToast,
        onManualEpochFlush,
        connectionProfiles = [],
        isFlushBusy = false,
    } = deps;
    const settings = store.getSettings();
    const telemetry =
        deps.telemetry ?? computeCacheTelemetry({ campaign, chatMessages: [], settings });

    // 1. Live Cache Telemetry & Prefix Integrity Card
    const cacheCard = document.createElement('section');
    cacheCard.className = 'stam-card';
    const cHead = document.createElement('div');
    cHead.className = 'stam-card-header';
    const cTitle = document.createElement('h3');
    cTitle.className = 'stam-card-title';
    cTitle.textContent = `Epoch ${telemetry.epochCounter} · Cache Telemetry`;
    const hitBadge = document.createElement('span');
    hitBadge.className = telemetry.driftDetected
        ? 'stam-badge stam-badge-danger'
        : telemetry.estimatedCacheHitPercent >= 70
          ? 'stam-badge stam-badge-ok'
          : 'stam-badge stam-badge-warn';
    hitBadge.textContent = telemetry.driftDetected
        ? '⚠ Prefix Drift'
        : `${telemetry.estimatedCacheHitPercent}% Cached`;
    cHead.append(cTitle, hitBadge);
    cacheCard.append(cHead);

    const total = Math.max(1, telemetry.tokens.total);
    const bar = document.createElement('div');
    bar.className = 'stam-tier-bar';
    for (const [cls, tok] of [
        ['stam-t0', telemetry.tokens.tier0],
        ['stam-t1', telemetry.tokens.tier1],
        ['stam-t2', telemetry.tokens.tier2],
        ['stam-t3', telemetry.tokens.tier3 + telemetry.tokens.latestTurn],
    ]) {
        const seg = document.createElement('div');
        seg.className = `stam-tier-seg ${cls}`;
        seg.style.width = `${Math.max(tok > 0 ? 4 : 0, Math.round((tok / total) * 100))}%`;
        bar.append(seg);
    }
    cacheCard.append(bar);

    const tokenBreakdown = document.createElement('div');
    tokenBreakdown.className = 'stam-muted';
    tokenBreakdown.textContent = `T0: ~${telemetry.tokens.tier0}t · T1: ~${telemetry.tokens.tier1}t · T2: ~${telemetry.tokens.tier2}t · T3: ~${telemetry.tokens.tier3}t (Total ~${telemetry.tokens.total}t)`;
    const hashMeta = document.createElement('div');
    hashMeta.className = 'stam-muted';
    hashMeta.textContent = `Next Flush in ${telemetry.turnsUntilFlush} turn(s) (${telemetry.turnsSinceFlush}/${telemetry.epochTurnLimit}) · T0 #${telemetry.tier0Hash} · T1 #${telemetry.tier1Hash}`;
    cacheCard.append(tokenBreakdown, hashMeta);

    if (telemetry.driftDetected) {
        for (const alert of telemetry.mutationAlerts) {
            const warn = document.createElement('div');
            warn.className = 'stam-badge stam-badge-danger';
            warn.textContent = `⚠ ${alert.message}`;
            cacheCard.append(warn);
        }
    }

    // U1: Busy state prevents overlapping manual flushes
    const flushBtn = document.createElement('button');
    flushBtn.type = 'button';
    flushBtn.className = 'stam-btn stam-btn-primary';
    flushBtn.disabled = Boolean(isFlushBusy);
    flushBtn.textContent = isFlushBusy ? 'Compacting...' : 'Compact & Checkpoint';
    flushBtn.addEventListener('click', () => {
        if (flushBtn.disabled) return;
        flushBtn.disabled = true;
        flushBtn.textContent = 'Compacting...';
        onManualEpochFlush?.();
    });
    cacheCard.append(flushBtn);
    container.append(cacheCard);

    // 2. Global Plot Chronicle Timeline
    const timeline = document.createElement('section');
    timeline.className = 'stam-card';
    const tlTitle = document.createElement('h3');
    tlTitle.className = 'stam-card-title';
    tlTitle.textContent = 'Global Plot Chronicle';
    timeline.append(tlTitle);

    const entries = Array.isArray(campaign.memory.globalChronicle) ? campaign.memory.globalChronicle : [];
    if (entries.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'stam-muted';
        empty.textContent = 'No compacted chronicle entries yet. Tap "Compact & Checkpoint" above.';
        timeline.append(empty);
    } else {
        for (const entry of [...entries].reverse()) {
            const item = document.createElement('div');
            item.className = 'stam-item-card';
            if (typeof entry === 'string') {
                item.textContent = entry;
            } else {
                const meta = document.createElement('div');
                meta.className = 'stam-muted';
                meta.textContent = `Epoch ${entry.epoch ?? 1} · Day ${entry.day ?? 1}`;
                const txt = document.createElement('div');
                txt.textContent = entry.summary ?? '';
                item.append(meta, txt);
            }
            timeline.append(item);
        }
    }
    container.append(timeline);

    renderSettingsCard(container, { store, connectionProfiles, onToast });
}
