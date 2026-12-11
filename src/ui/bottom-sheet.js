/**
 * @fileoverview Shared Bottom Navigation Bar (52px, 4 tabs) and Two-Stage Bottom Sheet Drawer
 * supporting Closed, Peek (55dvh), and Expanded (95dvh) states with swipe & tap transitions (SPEC §5.2).
 */

/**
 * @typedef {'character' | 'bag' | 'world' | 'codex'} TabId
 * @typedef {'closed' | 'peek' | 'expanded'} SheetStage
 */

const TABS = /** @type {Array<{ id: TabId, icon: string, label: string }>} */ ([
    { id: 'character', icon: '⚔', label: 'Character' },
    { id: 'bag', icon: '🎒', label: 'Bag' },
    { id: 'world', icon: '🗺', label: 'World' },
    { id: 'codex', icon: '📖', label: 'Codex' },
]);

/**
 * Creates the Bottom Nav + Two-Stage Bottom Sheet Drawer controller.
 * @param {Object} options
 * @param {HTMLElement} options.rootEl
 * @param {(tabId: TabId, contentEl: HTMLElement) => void} options.onRenderTab
 * @param {(tabId: TabId) => void} [options.onBeforeTabSelect]
 */
export function createBottomSheetController({ rootEl, onRenderTab, onBeforeTabSelect }) {
    /** @type {SheetStage} */
    let stage = 'closed';
    /** @type {TabId} */
    let activeTab = 'character';

    // Bottom Navigation Bar
    const navEl = document.createElement('nav');
    navEl.className = 'stam-bottom-nav';
    navEl.setAttribute('aria-label', 'Adventure Mode Navigation');

    /** @type {Map<TabId, HTMLButtonElement>} */
    const tabButtons = new Map();
    for (const tab of TABS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'stam-nav-btn';
        btn.dataset.tab = tab.id;
        btn.setAttribute('aria-label', tab.label);
        const iconSpan = document.createElement('span');
        iconSpan.className = 'stam-nav-icon';
        iconSpan.textContent = tab.icon;
        const labelSpan = document.createElement('span');
        labelSpan.textContent = tab.label;
        btn.append(iconSpan, labelSpan);
        btn.addEventListener('click', () => {
            onBeforeTabSelect?.(tab.id);
            if (stage !== 'closed' && activeTab === tab.id) {
                setStage('closed');
            } else {
                openTab(tab.id, stage === 'expanded' ? 'expanded' : 'peek');
            }
        });
        tabButtons.set(tab.id, btn);
        navEl.append(btn);
    }

    // Backdrop
    const backdropEl = document.createElement('div');
    backdropEl.className = 'stam-sheet-backdrop';
    backdropEl.addEventListener('click', () => setStage('closed'));

    // Drawer Container
    const sheetEl = document.createElement('aside');
    sheetEl.className = 'stam-sheet';
    sheetEl.setAttribute('role', 'dialog');
    sheetEl.setAttribute('aria-modal', 'false');
    sheetEl.setAttribute('aria-hidden', 'true');
    sheetEl.inert = true;

    const topBar = document.createElement('div');
    topBar.className = 'stam-sheet-top';

    const handleBtn = document.createElement('button');
    handleBtn.type = 'button';
    handleBtn.className = 'stam-sheet-handle';
    handleBtn.setAttribute('aria-label', 'Toggle drawer height between Peek and Expanded');
    const pillBar = document.createElement('span');
    pillBar.className = 'stam-sheet-pill-bar';
    const titleEl = document.createElement('span');
    titleEl.className = 'stam-sheet-title';
    titleEl.textContent = 'Character';
    handleBtn.append(pillBar, titleEl);

    const expandBtn = document.createElement('button');
    expandBtn.type = 'button';
    expandBtn.className = 'stam-icon-btn stam-btn-ghost';
    expandBtn.setAttribute('aria-label', 'Expand or shrink sheet');
    expandBtn.textContent = '⤢';
    expandBtn.addEventListener('click', () => {
        setStage(stage === 'expanded' ? 'peek' : 'expanded');
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'stam-icon-btn stam-btn-ghost';
    closeBtn.setAttribute('aria-label', 'Close drawer');
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', () => setStage('closed'));

    topBar.append(handleBtn, expandBtn, closeBtn);

    const contentEl = document.createElement('div');
    contentEl.className = 'stam-sheet-content';

    sheetEl.append(topBar, contentEl);
    rootEl.append(navEl, backdropEl, sheetEl);

    // Drag gesture + tap-to-cycle support on sheet handle
    let pointerStartY = null;
    let moved = false;
    handleBtn.addEventListener('pointerdown', (e) => {
        pointerStartY = e.clientY;
        moved = false;
    });
    handleBtn.addEventListener('pointermove', (e) => {
        if (pointerStartY === null) return;
        const deltaY = e.clientY - pointerStartY;
        if (Math.abs(deltaY) > 12) moved = true;
    });
    handleBtn.addEventListener('pointerup', (e) => {
        if (pointerStartY === null) return;
        const deltaY = e.clientY - pointerStartY;
        pointerStartY = null;
        if (deltaY < -35) {
            setStage('expanded');
        } else if (deltaY > 45) {
            setStage(stage === 'expanded' ? 'peek' : 'closed');
        } else if (!moved) {
            setStage(stage === 'expanded' ? 'peek' : 'expanded');
        }
    });

    // Virtual keyboard viewport safety (100dvh / visualViewport)
    const onViewportResize = () => {
        if (!window.visualViewport || stage === 'closed') return;
        const vh = window.visualViewport.height;
        if (vh > 0) {
            sheetEl.style.maxHeight = `${Math.floor(vh * 0.95)}px`;
        }
    };
    window.visualViewport?.addEventListener('resize', onViewportResize);

    function syncVisualState() {
        const isClosed = stage === 'closed';
        sheetEl.classList.remove('stam-sheet-peek', 'stam-sheet-expanded');
        backdropEl.classList.toggle('stam-open', !isClosed);
        sheetEl.setAttribute('aria-hidden', String(isClosed));
        sheetEl.inert = isClosed;
        if (stage === 'peek') {
            sheetEl.classList.add('stam-sheet-peek');
            expandBtn.textContent = '⤢';
        } else if (stage === 'expanded') {
            sheetEl.classList.add('stam-sheet-expanded');
            expandBtn.textContent = '⤡';
        }
        const meta = TABS.find((t) => t.id === activeTab);
        titleEl.textContent = meta ? meta.label : 'Adventure Mode';
        for (const [id, btn] of tabButtons.entries()) {
            btn.classList.toggle('stam-nav-active', !isClosed && id === activeTab);
        }
        onViewportResize();
    }

    /** @param {SheetStage} nextStage */
    function setStage(nextStage) {
        stage = nextStage;
        syncVisualState();
        if (stage !== 'closed') {
            onRenderTab(activeTab, contentEl);
        }
    }

    /**
     * Opens a specific tab at Peek (55dvh) or Expanded (95dvh).
     * @param {TabId} tabId
     * @param {'peek' | 'expanded'} [targetStage]
     */
    function openTab(tabId, targetStage = 'peek') {
        activeTab = tabId;
        stage = targetStage;
        syncVisualState();
        onRenderTab(activeTab, contentEl);
    }

    function refreshActiveTab() {
        if (stage !== 'closed') {
            onRenderTab(activeTab, contentEl);
        }
    }

    function destroy() {
        window.visualViewport?.removeEventListener('resize', onViewportResize);
        navEl.remove();
        backdropEl.remove();
        sheetEl.remove();
    }

    return {
        openTab,
        setStage,
        refreshActiveTab,
        getState: () => ({ stage, activeTab }),
        destroy,
    };
}
