/**
 * @fileoverview Small DOM builders for the newer panels, so each one reads as layout instead of
 * a page of createElement calls. Text always goes through textContent, never innerHTML.
 */

/**
 * @param {string} tag
 * @param {{ className?: string, text?: string, attrs?: Record<string, string>, style?: Record<string, string> }} [props]
 * @param {...(Node | string | null | false | undefined)} children
 * @returns {HTMLElement}
 */
export function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    if (props.className) el.className = props.className;
    if (props.text !== undefined) el.textContent = props.text;
    for (const [k, v] of Object.entries(props.attrs ?? {})) el.setAttribute(k, v);
    Object.assign(el.style, props.style ?? {});
    for (const child of children) {
        if (child === null || child === undefined || child === false) continue;
        el.append(child);
    }
    return el;
}

/**
 * @param {string} label
 * @param {() => void} onClick
 * @param {{ className?: string, disabled?: boolean, ariaLabel?: string }} [opts]
 */
export function button(label, onClick, opts = {}) {
    const btn = /** @type {HTMLButtonElement} */ (h('button', { className: opts.className ?? 'stam-btn', text: label }));
    btn.type = 'button';
    if (opts.disabled) btn.disabled = true;
    if (opts.ariaLabel) btn.setAttribute('aria-label', opts.ariaLabel);
    btn.addEventListener('click', onClick);
    return btn;
}

/**
 * A titled card section.
 * @param {string} title
 * @param {string} [badge]
 */
export function card(title, badge) {
    const section = h('section', { className: 'stam-card' });
    const header = h('div', { className: 'stam-card-header' }, h('h3', { className: 'stam-card-title', text: title }));
    if (badge) header.append(h('span', { className: 'stam-badge', text: badge }));
    section.append(header);
    return section;
}

/**
 * @param {string} placeholder
 * @param {{ type?: string, value?: string, min?: string, max?: string, ariaLabel?: string }} [opts]
 * @returns {HTMLInputElement}
 */
export function input(placeholder, opts = {}) {
    const el = /** @type {HTMLInputElement} */ (h('input', { className: 'stam-input' }));
    el.type = opts.type ?? 'text';
    el.placeholder = placeholder;
    if (opts.value !== undefined) el.value = opts.value;
    if (opts.min !== undefined) el.min = opts.min;
    if (opts.max !== undefined) el.max = opts.max;
    el.setAttribute('aria-label', opts.ariaLabel ?? placeholder);
    return el;
}

/**
 * @param {Array<{ value: string, label: string }>} options
 * @param {string} [selected]
 * @param {string} [ariaLabel]
 * @returns {HTMLSelectElement}
 */
export function select(options, selected, ariaLabel) {
    const el = /** @type {HTMLSelectElement} */ (h('select', { className: 'stam-select' }));
    for (const o of options) {
        const opt = /** @type {HTMLOptionElement} */ (h('option', { text: o.label }));
        opt.value = o.value;
        el.append(opt);
    }
    if (selected !== undefined) el.value = selected;
    if (ariaLabel) el.setAttribute('aria-label', ariaLabel);
    return el;
}

/**
 * Queues a mechanical result for the next narrator turn, appending to one already queued.
 * @param {{ getPendingRoll: () => Record<string, any> | null }} store
 * @param {(roll: Record<string, any>) => void} onStageRoll
 * @param {string} summary
 */
export function stageSummary(store, onStageRoll, summary) {
    const prev = store.getPendingRoll?.();
    onStageRoll({ ...(prev ?? {}), mechanicalSummary: prev ? `${prev.mechanicalSummary}; ${summary}` : summary });
}
