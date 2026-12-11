/**
 * @fileoverview Dedicated Story / Adventure Mode tab injected into SillyTavern's
 * top navigation bar (#top-settings-holder). Clicking toggles the standalone
 * full-screen Story / Adventure Mode workspace cleanly without blocking ST's top bar.
 */

const TOP_NAV_ID = 'stam-top-nav-button';

/**
 * Mounts the Story / Adventure Mode icon button into SillyTavern's #top-settings-holder.
 * @param {Object} deps
 * @param {Element | null} deps.topSettingsHolder
 * @param {() => void} deps.onToggle
 */
export function createTopNavTabController({ topSettingsHolder, onToggle }) {
    /** @type {HTMLElement | null} */
    let holderBtn = null;
    /** @type {HTMLElement | null} */
    let iconEl = null;
    /** @type {HTMLElement | null} */
    let toggleEl = null;
    let active = false;

    function mount() {
        if (!topSettingsHolder || typeof document === 'undefined') return;
        topSettingsHolder.querySelector(`#${TOP_NAV_ID}`)?.remove();

        holderBtn = document.createElement('div');
        holderBtn.id = TOP_NAV_ID;
        holderBtn.className = 'drawer stam-top-nav';

        toggleEl = document.createElement('div');
        toggleEl.className = 'stam-top-nav-toggle';
        toggleEl.setAttribute('role', 'button');
        toggleEl.setAttribute('tabindex', '0');
        toggleEl.setAttribute('aria-label', 'Story / Adventure Mode');
        toggleEl.setAttribute('aria-pressed', 'false');
        toggleEl.title = 'Story / Adventure Mode';

        iconEl = document.createElement('div');
        iconEl.className = 'drawer-icon fa-solid fa-compass fa-fw closedIcon stam-top-nav-icon';
        iconEl.title = 'Story / Adventure Mode';

        toggleEl.append(iconEl);
        holderBtn.append(toggleEl);

        const handleTrigger = (e) => {
            e.preventDefault();
            e.stopPropagation();
            onToggle();
        };
        toggleEl.addEventListener('click', handleTrigger);
        toggleEl.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') handleTrigger(e);
        });

        // Insert right before Character Management (#rightNavHolder) if present, else append
        const rightNav = topSettingsHolder.querySelector('#rightNavHolder');
        if (rightNav) topSettingsHolder.insertBefore(holderBtn, rightNav);
        else topSettingsHolder.append(holderBtn);
        syncVisual();
    }

    function syncVisual() {
        if (iconEl) {
            iconEl.classList.toggle('openIcon', active);
            iconEl.classList.toggle('closedIcon', !active);
        }
        if (toggleEl) {
            toggleEl.setAttribute('aria-pressed', String(active));
            toggleEl.classList.toggle('stam-top-nav-active', active);
        }
        if (typeof document !== 'undefined') {
            document.body?.classList.toggle('stam-workspace-open', active);
        }
    }

    mount();

    return {
        setActive(nextActive) {
            active = Boolean(nextActive);
            syncVisual();
        },
        isActive: () => active,
        destroy() {
            active = false;
            syncVisual();
            holderBtn?.remove();
            holderBtn = null;
            iconEl = null;
            toggleEl = null;
        },
    };
}
