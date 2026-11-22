import { MODELS, createRingScene } from './ringScene.js';

const column = document.getElementById('adjust-column');
const panel = document.getElementById('adjust-panel');
const emptyMsg = document.getElementById('adjust-empty');
const canvas = document.getElementById('adjust-canvas');
const summary = document.getElementById('adjust-summary');
const modelName = document.getElementById('adjust-model-name');
const resetBtn = document.getElementById('adjust-reset');



const ctl = {
    diameter: document.getElementById('ctl-diameter'),
    height: document.getElementById('ctl-height'),
    count: document.getElementById('ctl-count'),
};
const out = {
    diameter: document.getElementById('out-diameter'),
    height: document.getElementById('out-height'),
    count: document.getElementById('out-count'),
};

const announcer = document.getElementById('adjust-announcer');

/* How each slider is spoken, and its keyboard step sizes (small = arrow, big = Shift+arrow / Page keys). */
const CONTROLS = {
    diameter: { label: 'Ring width',       small: 1,   big: 5,   decimals: 0, say: (v) => `${v} millimetres` },
    height:   { label: 'Ridge height',     small: 0.1, big: 0.5, decimals: 1, say: (v) => `${v.toFixed(1)} millimetres` },
    count:    { label: 'Number of ridges', small: 1,   big: 10,  decimals: 0, say: (v) => `${v} ridges`, unitNamesIt: true },
};
// "Ring width 62 millimetres", but "74 ridges" (not "Number of ridges 74 ridges")
function phrase(key, v) {
    const c = CONTROLS[key];
    return c.unitNamesIt ? c.say(v) : `${c.label} ${c.say(v)}`;
}
const ANNOUNCE_DELAY = 500;   // ms after the last change, so holding a key or dragging is read once

let current = null;
let announceTimer = 0;

/* ---------- Three.js scene (shared, see ringScene.js) ---------- */
const { buildRing, render, resize } = createRingScene(canvas);

/* ---------- Panel behavior ---------- */
function values() {
    return { diameter: +ctl.diameter.value, height: +ctl.height.value, count: +ctl.count.value };
}

function update() {
    if (!current) return;
    const v = values();
    out.diameter.textContent = `${v.diameter} mm`;
    out.height.textContent = `${v.height.toFixed(1)} mm`;
    out.count.textContent = v.count;
    // Screen readers read aria-valuetext (with units) instead of the bare number
    Object.entries(CONTROLS).forEach(([key, c]) => ctl[key].setAttribute('aria-valuetext', c.say(v[key])));
    buildRing(v, current);
    render();
    summary.textContent = `${current.name}: ${v.diameter} mm wide, ${v.count} ridges up to ${v.height.toFixed(1)} mm tall.`;
}

/* ---------- Announcements ---------- */
function announce(message) {
    clearTimeout(announceTimer);
    announceTimer = 0;
    // clear first so the same message twice in a row is still read
    announcer.textContent = '';
    setTimeout(() => { announcer.textContent = message; }, 50);
}

function limitWord(key) {
    const el = ctl[key];
    const v = +el.value;
    if (v <= +el.min) return ', the smallest';
    if (v >= +el.max) return ', the largest';
    return '';
}

// Read the new value once the user pauses, e.g. "Ring width 62 millimetres."
function announceChangeSoon(key) {
    clearTimeout(announceTimer);
    announceTimer = setTimeout(() => {
        announce(`${phrase(key, values()[key])}${limitWord(key)}.`);
    }, ANNOUNCE_DELAY);
}

/* ---------- Keyboard ---------- */
// Arrow keys: small step. Shift + arrow or Page Up/Down: big step. Home/End: smallest/largest.
function stepFor(event, c) {
    const big = event.shiftKey ? c.big : c.small;
    switch (event.key) {
        case 'ArrowUp': case 'ArrowRight': return big;
        case 'ArrowDown': case 'ArrowLeft': return -big;
        case 'PageUp': return c.big;
        case 'PageDown': return -c.big;
        default: return 0;
    }
}

function onSliderKey(key, event) {
    const el = ctl[key];
    const c = CONTROLS[key];
    const min = +el.min;
    const max = +el.max;
    const before = +el.value;
    let next;
    if (event.key === 'Home') next = min;
    else if (event.key === 'End') next = max;
    else {
        const step = stepFor(event, c);
        if (!step) return;                                  // Tab and other keys work as usual
        next = before + step;
    }
    event.preventDefault();                                 // we set the value ourselves, with consistent steps
    next = Math.min(max, Math.max(min, +next.toFixed(c.decimals)));
    if (next === before) {
        const end = before <= min ? 'smallest' : 'largest';
        announce(`${c.label} is already at the ${end} value, ${c.say(before)}.`);
        return;
    }
    el.value = next;
    // same events as a mouse drag, so the preview and printing_options.js update too
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
}

function setDefaults(model) {
    ctl.diameter.value = model.defaults.diameter;
    ctl.height.value = model.defaults.height;
    ctl.count.value = model.defaults.count;
}

function selectModel(id) {
    const wasHidden = panel.hidden;
    current = MODELS[id];
    modelName.textContent = current.name;
    setDefaults(current);
    emptyMsg.hidden = true;
    panel.hidden = false;
    resize();
    update();
    // Move focus to the panel on first reveal so keyboard and screen reader users land on it
    if (wasHidden) panel.focus();
}

Object.keys(MODELS).forEach(id => {
    document.getElementById(id)?.addEventListener('click', () => selectModel(id));
});
Object.entries(ctl).forEach(([key, el]) => {
    el.addEventListener('input', () => { update(); announceChangeSoon(key); });
    el.addEventListener('keydown', (event) => onSliderKey(key, event));
});
resetBtn.addEventListener('click', () => {
    if (!current) return;
    setDefaults(current);
    update();
    // let printing_options.js know the values changed (marks a built STL as out of date)
    ctl.diameter.dispatchEvent(new Event('input', { bubbles: true }));
    const v = values();
    announce(`Reset to defaults. ${phrase('diameter', v.diameter)}, `
        + `${phrase('height', v.height).toLowerCase()}, ${phrase('count', v.count)}.`);
});