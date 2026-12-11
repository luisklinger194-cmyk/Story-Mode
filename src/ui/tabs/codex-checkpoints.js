/**
 * @fileoverview Visual Branching Checkpoints Tree & State-Diff Preview UI (SPEC §6 Phase 4).
 * Mounted inside Codex -> Saves & Setup for one-tap Save Checkpoint, State-Diff inspection,
 * Rewind Here, and Fork Branch into an isolated campaign.
 */

import { buildCheckpointTree, computeCheckpointDiff } from '../../state/checkpoints.js';

/**
 * Creates a stateful Checkpoints Tree UI renderer preserving selected diff preview.
 */
export function createCheckpointsUiRenderer() {
    let inspectedCheckpointId = /** @type {string | null} */ (null);

    /**
     * @param {HTMLElement} container
     * @param {Object} deps
     * @param {Record<string, any>} deps.campaign
     * @param {() => void} deps.onSaveCheckpoint
     * @param {(checkpointId: string) => void} deps.onRewind
     * @param {(checkpointId: string) => void} deps.onFork
     * @param {() => void} deps.onRerender
     */
    return function renderCheckpointsSection(
        container,
        { campaign, onSaveCheckpoint, onRewind, onFork, onRerender },
    ) {
        const card = document.createElement('section');
        card.className = 'stam-card';

        const header = document.createElement('div');
        header.className = 'stam-card-header';
        const title = document.createElement('h3');
        title.className = 'stam-card-title';
        title.textContent = `Branching Checkpoints (${(campaign.checkpoints ?? []).length})`;
        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'stam-btn stam-btn-primary';
        saveBtn.textContent = '+ Checkpoint';
        saveBtn.addEventListener('click', onSaveCheckpoint);
        header.append(title, saveBtn);
        card.append(header);

        const tree = buildCheckpointTree(campaign.checkpoints ?? []);
        if (tree.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'stam-muted';
            empty.textContent = 'No checkpoints saved yet. Save a checkpoint or run an Epoch Flush.';
            card.append(empty);
            container.append(card);
            return;
        }

        const activeId = campaign.memory?.activeCheckpointId ?? null;
        for (const { checkpoint, depth, isBranchPoint } of tree) {
            const isSelected = inspectedCheckpointId === checkpoint.checkpointId;
            const node = document.createElement('div');
            node.className = 'stam-item-card stam-chk-node';
            if (depth > 0) {
                node.style.marginLeft = `${Math.min(3, depth) * 12}px`;
            }

            const top = document.createElement('div');
            top.className = 'stam-card-header';
            const info = document.createElement('div');
            const lbl = document.createElement('div');
            lbl.style.fontWeight = '700';
            lbl.textContent = `${depth > 0 ? '↳ ' : ''}${checkpoint.label || checkpoint.checkpointId}`;
            const meta = document.createElement('div');
            meta.className = 'stam-muted';
            meta.textContent = [
                `Day ${checkpoint.day ?? 1}`,
                `Epoch ${checkpoint.epoch ?? 1}`,
                `Msg #${Math.max(0, (checkpoint.messageIndex ?? -1) + 1)}`,
                checkpoint.branchName ? `branch: ${checkpoint.branchName}` : '',
            ]
                .filter(Boolean)
                .join(' · ');
            info.append(lbl, meta);

            const right = document.createElement('div');
            right.className = 'stam-row stam-nowrap';
            if (checkpoint.checkpointId === activeId) {
                const badge = document.createElement('span');
                badge.className = 'stam-badge stam-badge-ok';
                badge.textContent = 'Head';
                right.append(badge);
            } else if (isBranchPoint) {
                const b = document.createElement('span');
                b.className = 'stam-badge';
                b.textContent = 'Branch';
                right.append(b);
            }

            const diffBtn = document.createElement('button');
            diffBtn.type = 'button';
            diffBtn.className = `stam-btn${isSelected ? ' stam-btn-active' : ''}`;
            diffBtn.textContent = isSelected ? 'Hide Diff' : 'Inspect';
            diffBtn.addEventListener('click', () => {
                inspectedCheckpointId = isSelected ? null : checkpoint.checkpointId;
                onRerender();
            });
            right.append(diffBtn);
            top.append(info, right);
            node.append(top);

            if (isSelected) {
                const diff = computeCheckpointDiff(campaign, checkpoint);
                const diffBox = document.createElement('div');
                diffBox.className = 'stam-diff-box';
                const diffHdr = document.createElement('strong');
                diffHdr.textContent = 'State-Diff Preview (Current → Checkpoint)';
                diffBox.append(diffHdr);

                for (const line of diff.summaryLines) {
                    const p = document.createElement('div');
                    p.className = 'stam-muted';
                    p.textContent = `• ${line}`;
                    diffBox.append(p);
                }

                const acts = document.createElement('div');
                acts.className = 'stam-item-actions';

                const rewindBtn = document.createElement('button');
                rewindBtn.type = 'button';
                rewindBtn.className = 'stam-btn stam-btn-danger';
                rewindBtn.textContent = '⏪ Rewind Here';
                rewindBtn.addEventListener('click', () => {
                    inspectedCheckpointId = null;
                    onRewind(checkpoint.checkpointId);
                });

                const forkBtn = document.createElement('button');
                forkBtn.type = 'button';
                forkBtn.className = 'stam-btn stam-btn-primary';
                forkBtn.textContent = '🌿 Fork Branch';
                forkBtn.addEventListener('click', () => {
                    inspectedCheckpointId = null;
                    onFork(checkpoint.checkpointId);
                });

                acts.append(rewindBtn, forkBtn);
                diffBox.append(acts);
                node.append(diffBox);
            }

            card.append(node);
        }

        container.append(card);
    };
}
