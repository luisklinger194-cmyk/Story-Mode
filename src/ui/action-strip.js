/**
 * @fileoverview Contextual Action Strip floating above SillyTavern's chat input (SPEC §5.1).
 * Switches dynamically between CYOA scrollable Choice Chips and TTRPG Quick Actions
 * with an inline deterministic Check Roller.
 */

import { resolvePlayerCheck } from '../engine/conditions.js';
import { getProgressionStrategy } from '../engine/progression/index.js';
import { isFeatureEnabled } from '../state/features.js';

/**
 * Creates the Contextual Action Strip controller.
 * @param {Object} options
 * @param {HTMLElement} options.rootEl
 * @param {(text: string, autoSend: boolean) => void} options.onSelectChoice
 * @param {(rollResult: Record<string, any>) => void} options.onStageRoll
 * @param {() => void} options.onClearRoll
 * @param {() => void} options.onTogglePlayMode
 * @param {(tab: 'character' | 'bag' | 'world' | 'codex') => void} options.onOpenTab
 */
export function createActionStripController({
    rootEl,
    onSelectChoice,
    onStageRoll,
    onClearRoll,
    onTogglePlayMode,
    onOpenTab,
}) {
    const stripEl = document.createElement('section');
    stripEl.className = 'stam-action-strip';
    stripEl.setAttribute('aria-label', 'Contextual Adventure Actions');

    let collapsed = false;
    let rollerOpen = false;
    let selectedDc = /** @type {number | null} */ (13);
    let selectedRollMode = /** @type {'normal' | 'advantage' | 'disadvantage'} */ ('normal');
    let useTraitBonus = false;
    let rollerLabel = 'Action Check';
    let selectedSkillId = /** @type {string} */ ('');
    let selectedTargetTier = /** @type {number | null} */ (null);
    let useMaskedPower = false;
    let useCounter = false;
    let currentCampaign = /** @type {Record<string, any> | null} */ (null);
    let currentChoices = /** @type {string[]} */ ([]);
    let currentPendingRoll = /** @type {Record<string, any> | null} */ (null);
    let autoSendChoices = false;

    function render() {
        // P2: Preserve focused text input inside roller if a background store update arrives
        const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
        if (
            rollerOpen &&
            activeEl instanceof HTMLInputElement &&
            activeEl.classList.contains('stam-roller-label-input') &&
            stripEl.contains(activeEl)
        ) {
            rollerLabel = activeEl.value;
            return;
        }

        stripEl.replaceChildren();
        stripEl.classList.toggle('stam-strip-collapsed', collapsed);
        if (!currentCampaign) return;

        const playMode = currentCampaign.playMode === 'cyoa' ? 'cyoa' : 'ttrpg';

        const header = document.createElement('div');
        header.className = 'stam-strip-header';

        const scrollRow = document.createElement('div');
        scrollRow.className = 'stam-strip-scroll stam-strip-body';

        if (playMode === 'cyoa') {
            const choices =
                currentChoices.length > 0
                    ? currentChoices
                    : ['Survey the area closely', 'Speak to someone nearby', 'Move cautiously forward'];
            for (const choice of choices) {
                const chip = document.createElement('button');
                chip.type = 'button';
                chip.className = 'stam-chip-btn';
                chip.textContent = choice;
                chip.title = choice;
                chip.addEventListener('click', () => onSelectChoice(choice, autoSendChoices));
                scrollRow.append(chip);
            }
        } else {
            if (isFeatureEnabled(currentCampaign, 'diceRoller')) {
                const checkBtn = document.createElement('button');
                checkBtn.type = 'button';
                checkBtn.className = `stam-chip-btn${rollerOpen ? ' stam-btn-active' : ''}`;
                checkBtn.textContent = '🎲 Check';
                checkBtn.addEventListener('click', () => {
                    rollerOpen = !rollerOpen;
                    render();
                });
                scrollRow.append(checkBtn);
            }

            if (isFeatureEnabled(currentCampaign, 'inventory')) {
                const bagBtn = document.createElement('button');
                bagBtn.type = 'button';
                bagBtn.className = 'stam-chip-btn';
                bagBtn.textContent = '🎒 Bag';
                bagBtn.addEventListener('click', () => onOpenTab('bag'));
                scrollRow.append(bagBtn);
            }

            const sheetBtn = document.createElement('button');
            sheetBtn.type = 'button';
            sheetBtn.className = 'stam-chip-btn';
            sheetBtn.textContent = '📜 Sheet';
            sheetBtn.addEventListener('click', () => onOpenTab('character'));
            scrollRow.append(sheetBtn);
        }

        const modeBtn = document.createElement('button');
        modeBtn.type = 'button';
        modeBtn.className = 'stam-chip-btn stam-btn-ghost';
        modeBtn.textContent = playMode === 'cyoa' ? 'CYOA ⇄' : 'TTRPG ⇄';
        modeBtn.setAttribute('aria-label', 'Toggle CYOA or TTRPG play mode');
        modeBtn.addEventListener('click', () => {
            rollerOpen = false;
            onTogglePlayMode();
        });
        scrollRow.append(modeBtn);

        const collapseBtn = document.createElement('button');
        collapseBtn.type = 'button';
        collapseBtn.className = 'stam-icon-btn stam-btn-ghost';
        collapseBtn.setAttribute('aria-label', collapsed ? 'Expand action strip' : 'Collapse action strip');
        collapseBtn.textContent = collapsed ? '▴' : '▾';
        collapseBtn.addEventListener('click', () => {
            collapsed = !collapsed;
            render();
        });

        if (collapsed) {
            const label = document.createElement('span');
            label.className = 'stam-muted';
            label.textContent =
                playMode === 'cyoa' ? 'CYOA Actions (Collapsed)' : 'TTRPG Actions (Collapsed)';
            header.append(label, collapseBtn);
        } else {
            header.append(scrollRow, collapseBtn);
        }

        stripEl.append(header);

        // Staged pre-rolled check banner
        if (!collapsed && currentPendingRoll) {
            const banner = document.createElement('div');
            banner.className = 'stam-pending-roll';
            const text = document.createElement('span');
            text.textContent = `Queued: ${currentPendingRoll.mechanicalSummary}`;
            const clearBtn = document.createElement('button');
            clearBtn.type = 'button';
            clearBtn.className = 'stam-icon-btn stam-btn-ghost';
            clearBtn.setAttribute('aria-label', 'Clear queued roll');
            clearBtn.textContent = '✕';
            clearBtn.addEventListener('click', onClearRoll);
            banner.append(text, clearBtn);
            stripEl.append(banner);
        }

        // Inline TTRPG Deterministic Check Roller
        if (!collapsed && playMode === 'ttrpg' && rollerOpen) {
            const panel = document.createElement('div');
            panel.className = 'stam-roller-panel';
            const progMode = currentCampaign.progressionMode ?? 'simple_level';

            const labelInput = document.createElement('input');
            labelInput.type = 'text';
            labelInput.className = 'stam-input stam-roller-label-input';
            labelInput.placeholder = 'Check action (e.g., Stealth past guards)';
            labelInput.value = rollerLabel;
            labelInput.addEventListener('input', () => {
                rollerLabel = labelInput.value;
            });
            panel.append(labelInput);

            /** @type {HTMLSelectElement | null} */
            let skillSelect = null;
            /** @type {HTMLSelectElement | null} */
            let targetTierSelect = null;

            if (progMode === 'stat_skill') {
                skillSelect = document.createElement('select');
                skillSelect.className = 'stam-select';
                const entries = Object.entries(currentCampaign.player?.progression?.skills ?? {});
                if (!selectedSkillId && entries.length > 0) selectedSkillId = entries[0][0];
                for (const [id, sk] of entries) {
                    const opt = document.createElement('option');
                    opt.value = id;
                    opt.textContent = `${sk.name} (${sk.attr} · Lv.${sk.level})`;
                    opt.selected = id === selectedSkillId;
                    skillSelect.append(opt);
                }
                skillSelect.addEventListener('change', () => {
                    selectedSkillId = skillSelect?.value ?? '';
                });
                panel.append(skillSelect);
            } else if (progMode === 'power_scaling') {
                targetTierSelect = document.createElement('select');
                targetTierSelect.className = 'stam-select';
                const trueT = currentCampaign.player?.progression?.trueTier ?? 1;
                const activeTier = selectedTargetTier ?? trueT;
                for (let t = 1; t <= Math.max(6, trueT + 2); t += 1) {
                    const opt = document.createElement('option');
                    opt.value = String(t);
                    opt.textContent = `Target Opposition: Tier ${t}`;
                    opt.selected = t === activeTier;
                    targetTierSelect.append(opt);
                }
                targetTierSelect.addEventListener('change', () => {
                    selectedTargetTier = Number(targetTierSelect?.value ?? trueT);
                });
                panel.append(targetTierSelect);
            }

            const dcRow = document.createElement('div');
            dcRow.className = 'stam-roller-row';
            /** @type {Array<{ label: string, dc: number | null }>} */
            const presets = [
                { label: 'Easy 10', dc: 10 },
                { label: 'Mod 13', dc: 13 },
                { label: 'Hard 16', dc: 16 },
                ...(progMode === 'simple_level' ? [{ label: 'Narrative', dc: null }] : []),
            ];
            for (const preset of presets) {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = `stam-btn${selectedDc === preset.dc ? ' stam-btn-active' : ''}`;
                b.textContent = preset.label;
                b.addEventListener('click', () => {
                    selectedDc = preset.dc;
                    render();
                });
                dcRow.append(b);
            }

            const modRow = document.createElement('div');
            modRow.className = 'stam-roller-row';

            if (progMode === 'simple_level') {
                const traitToggle = document.createElement('button');
                traitToggle.type = 'button';
                traitToggle.className = `stam-btn${useTraitBonus ? ' stam-btn-active' : ''}`;
                traitToggle.textContent = useTraitBonus ? 'Trait +2 ✓' : 'Trait +2';
                traitToggle.addEventListener('click', () => {
                    useTraitBonus = !useTraitBonus;
                    render();
                });
                modRow.append(traitToggle);
            } else if (progMode === 'power_scaling') {
                const maskBtn = document.createElement('button');
                maskBtn.type = 'button';
                maskBtn.className = `stam-btn${useMaskedPower ? ' stam-btn-active' : ''}`;
                maskBtn.textContent = 'Mask Power';
                maskBtn.addEventListener('click', () => {
                    useMaskedPower = !useMaskedPower;
                    render();
                });
                const counterBtn = document.createElement('button');
                counterBtn.type = 'button';
                counterBtn.className = `stam-btn${useCounter ? ' stam-btn-active' : ''}`;
                counterBtn.textContent = 'Counter ✓';
                counterBtn.addEventListener('click', () => {
                    useCounter = !useCounter;
                    render();
                });
                modRow.append(maskBtn, counterBtn);
            }

            const advBtn = document.createElement('button');
            advBtn.type = 'button';
            advBtn.className = `stam-btn${selectedRollMode === 'advantage' ? ' stam-btn-active' : ''}`;
            advBtn.textContent = 'Adv';
            advBtn.addEventListener('click', () => {
                selectedRollMode = selectedRollMode === 'advantage' ? 'normal' : 'advantage';
                render();
            });

            const disBtn = document.createElement('button');
            disBtn.type = 'button';
            disBtn.className = `stam-btn${selectedRollMode === 'disadvantage' ? ' stam-btn-active' : ''}`;
            disBtn.textContent = 'Dis';
            disBtn.addEventListener('click', () => {
                selectedRollMode = selectedRollMode === 'disadvantage' ? 'normal' : 'disadvantage';
                render();
            });

            const rollBtn = document.createElement('button');
            rollBtn.type = 'button';
            rollBtn.className = 'stam-btn stam-btn-primary';
            rollBtn.textContent = 'Roll d20';
            rollBtn.addEventListener('click', () => {
                if (!currentCampaign) return;
                const strategy = getProgressionStrategy(currentCampaign.progressionMode);
                const resolved = resolvePlayerCheck(
                    strategy,
                    currentCampaign.player,
                    {
                        label: rollerLabel.trim() || 'Action Check',
                        dc: selectedDc ?? 12,
                        narrativeMode: progMode === 'simple_level' && selectedDc === null,
                        traitApplied: useTraitBonus,
                        skillId: skillSelect?.value || selectedSkillId || undefined,
                        targetTier: targetTierSelect ? Number(targetTierSelect.value) : undefined,
                        usePerceivedTier: useMaskedPower,
                        counterApplied: useCounter,
                        advantage: selectedRollMode === 'advantage',
                        disadvantage: selectedRollMode === 'disadvantage',
                    },
                    { powerSystem: currentCampaign.world?.powerSystem },
                );
                rollerOpen = false;
                onStageRoll(resolved);
            });

            modRow.append(advBtn, disBtn, rollBtn);
            panel.append(dcRow, modRow);
            stripEl.append(panel);
        }
    }

    rootEl.append(stripEl);

    return {
        stripEl,
        update({ campaign, choices = [], pendingRoll = null, autoSend = false }) {
            currentCampaign = campaign;
            currentChoices = choices;
            currentPendingRoll = pendingRoll;
            autoSendChoices = autoSend;
            render();
        },
        openRoller() {
            collapsed = false;
            rollerOpen = true;
            render();
        },
        destroy() {
            stripEl.remove();
        },
    };
}
