/* Finds the printed ring and its camera fin (audio_ring_to_stl.py --camera-tab) in the
   top-down mat plane. Pure functions, no DOM: the browser passes a sampler built from a video
   frame, and the tests pass a drawn shape.

   The ring's centre line is a true circle, but the tube thickness follows the sound, so the
   circle is fitted to the middle of the tube along each ray, not to its edges. The fin is the
   only thing that sticks out past the tube: its straight edge is time zero and its slope runs
   back to the ring in the direction the sound plays, so it gives both θ0 and the direction. */
import { applyHomography } from './homography.js';
import { MAT } from './mat.js';

export const RING_FINDER_DEFAULTS = Object.freeze({
    minRadius: 10,          // mm, rays start this far from the centre guess
    maxRadius: MAT.searchRadius,
    radialStep: 0.5,        // mm
    angleSteps: 720,        // 0.5° per ray
    iterations: 3,          // centre refinements
    minCoverage: 0.85,      // share of rays that must cross the tube
    finMinExcess: 2,        // mm the fin must stick out past the tube (at least)
    finMaxSpan: Math.PI / 3,
    finMinSpan: Math.PI / 90,
});

const TAU = 2 * Math.PI;
export const wrapAngle = (a) => ((a % TAU) + TAU) % TAU;

// Kåsa least-squares circle through points. Returns {x, y, r} or null.
export function fitCircle(points) {
    if (points.length < 3) return null;
    let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0, sz = 0;
    for (const { x, y } of points) {
        const z = x * x + y * y;
        sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; sxz += x * z; syz += y * z; sz += z;
    }
    const n = points.length;
    // Solve [sxx sxy sx; sxy syy sy; sx sy n] [a b c]ᵀ = [sxz syz sz]ᵀ, circle: x²+y² = a x + b y + c
    const M = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]];
    const v = [sxz, syz, sz];
    const det3 = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
        - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
        + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    const D = det3(M);
    if (Math.abs(D) < 1e-9) return null;
    const col = (k) => M.map((row, r) => row.map((val, c) => (c === k ? v[r] : val)));
    const a = det3(col(0)) / D, b = det3(col(1)) / D, c = det3(col(2)) / D;
    const x = a / 2, y = b / 2;
    const r2 = c + x * x + y * y;
    return r2 > 0 ? { x, y, r: Math.sqrt(r2) } : null;
}

const median = (values) => {
    const s = [...values].sort((a, b) => a - b);
    return s.length ? s[Math.floor(s.length / 2)] : NaN;
};

// Along one ray, the object run that best matches the tube: closest to `expected` radius, else the longest.
function tubeRun(isObject, cx, cy, angle, o, expected) {
    const dx = Math.cos(angle), dy = Math.sin(angle);
    const runs = [];
    let start = null;
    for (let r = o.minRadius; r <= o.maxRadius + 1e-9; r += o.radialStep) {
        const hit = isObject(cx + dx * r, cy + dy * r) === true;
        if (hit && start === null) start = r;
        if (!hit && start !== null) { runs.push([start, r - o.radialStep]); start = null; }
    }
    if (start !== null) runs.push([start, o.maxRadius]);
    const real = runs.filter(([a, b]) => b - a >= 0.9);      // ignore specks and thin printed lines
    if (!real.length) return null;
    if (Number.isFinite(expected)) {
        return real.reduce((best, run) => (Math.abs((run[0] + run[1]) / 2 - expected) < Math.abs((best[0] + best[1]) / 2 - expected) ? run : best));
    }
    return real.reduce((best, run) => (run[1] - run[0] > best[1] - best[0] ? run : best));
}

/**
 * @param {(x: number, y: number) => boolean|null} isObject  true where the ring is (mat mm)
 * @param {object} [options]  RING_FINDER_DEFAULTS overrides, plus centre {x,y} and expectedRadius (mm)
 * @returns {{ok: true, centre, radius, theta0, direction, finSpan, finExcess, fitError, coverage}
 *          | {ok: false, reason: string, centre?, radius?}}
 */
export function findRing(isObject, options = {}) {
    const o = { ...RING_FINDER_DEFAULTS, ...options };
    let centre = { ...(o.centre ?? { x: 0, y: 0 }) };
    let radius = o.expectedRadius;
    const angles = Array.from({ length: o.angleSteps }, (_, k) => (k / o.angleSteps) * TAU);
    let runs = [];

    for (let it = 0; it < o.iterations; it++) {
        runs = angles.map((a) => tubeRun(isObject, centre.x, centre.y, a, o, radius));
        const found = runs.filter(Boolean);
        if (found.length < o.minCoverage * o.angleSteps) {
            return { ok: false, reason: 'ring-not-found', coverage: found.length / o.angleSteps };
        }
        const mids = runs.map((run) => (run ? (run[0] + run[1]) / 2 : NaN));
        const m = median(mids.filter(Number.isFinite));
        const points = [];
        runs.forEach((run, k) => {
            if (run && Math.abs(mids[k] - m) < 3) points.push({ x: centre.x + Math.cos(angles[k]) * mids[k], y: centre.y + Math.sin(angles[k]) * mids[k] });
        });
        const circle = fitCircle(points);
        if (!circle) return { ok: false, reason: 'ring-not-found' };
        centre = { x: circle.x, y: circle.y };
        radius = circle.r;
    }

    // Final pass around the fitted centre: how far each ray's outer edge sticks out past the tube
    runs = angles.map((a) => tubeRun(isObject, centre.x, centre.y, a, o, radius));
    const coverage = runs.filter(Boolean).length / o.angleSteps;
    const residuals = [];
    const excess = runs.map((run) => {
        if (!run) return 0;
        const mid = (run[0] + run[1]) / 2;
        if (Math.abs(mid - radius) < 3) residuals.push(mid - radius);
        // symmetric tube: outer = R + (R - inner). Anything beyond that is the fin.
        return Math.max(0, run[1] + run[0] - 2 * radius);
    });
    const fitError = Math.sqrt(residuals.reduce((s, v) => s + v * v, 0) / Math.max(1, residuals.length));

    const threshold = Math.max(o.finMinExcess, 0.06 * radius);
    const isFin = excess.map((e) => e > threshold);
    const n = o.angleSteps;
    if (isFin.every(Boolean)) return { ok: false, reason: 'fin-not-found', centre, radius, fitError, coverage };

    // Contiguous fin runs on the circle; keep the biggest one (by area)
    const startK = isFin.findIndex((v) => !v);
    const finRuns = [];
    let current = null;
    for (let step = 1; step <= n; step++) {
        const k = (startK + step) % n;
        if (isFin[k]) {
            if (!current) current = { from: k, len: 0, area: 0 };
            current.len++;
            current.area += excess[k];
        } else if (current) { finRuns.push(current); current = null; }
    }
    if (current) finRuns.push(current);
    const fin = finRuns.sort((a, b) => b.area - a.area)[0];
    const step = TAU / n;
    if (!fin || fin.len * step < o.finMinSpan || fin.len * step > o.finMaxSpan) {
        return { ok: false, reason: 'fin-not-found', centre, radius, fitError, coverage };
    }

    // Steep end = θ0. Compare the excess near each end of the run.
    const at = (i) => excess[(fin.from + i) % n];
    const edge = Math.max(1, Math.round(fin.len * 0.2));
    let first = 0, last = 0;
    for (let i = 0; i < edge; i++) { first += at(i); last += at(fin.len - 1 - i); }
    if (Math.abs(first - last) < 0.15 * Math.max(first, last)) {
        return { ok: false, reason: 'fin-direction-unclear', centre, radius, fitError, coverage };
    }
    const steepAtStart = first > last;
    // The edge lies between the last fin ray and the first ray without fin, so half a step outside the run.
    const theta0 = wrapAngle(steepAtStart
        ? angles[fin.from] - step / 2
        : angles[(fin.from + fin.len - 1) % n] + step / 2);
    // Run goes counter-clockwise (increasing angle). Slope after the steep start => time runs counter-clockwise.
    const direction = steepAtStart ? 1 : -1;

    let finExcess = 0;
    for (let i = 0; i < fin.len; i++) finExcess = Math.max(finExcess, at(i));
    return { ok: true, centre, radius, theta0, direction, finSpan: fin.len * step, finExcess, fitError, coverage };
}

/* ---------- Reading a camera frame ---------- */

/**
 * Builds isObject(x, y) for findRing from RGBA pixels (ImageData-like {width, height, data}) and the
 * homography from mat mm to camera pixels.
 * - Paper mat: paper is bright and grey; the ring is darker or coloured. Printed guide lines are light grey
 *   and thin, so they do not count.
 * - Printed mat (MAT.ringLooks 'light-on-guide'): the ring is the light thing on the black guide ring, and
 *   only the guide counts, so the white plate inside and outside it is never taken for the ring.
 */
export function makeFrameSampler(image, camFromMat, { darkness = 0.65, saturation = 0.3 } = {}) {
    if (MAT.ringLooks === 'light-on-guide' && MAT.guide) return makeGuideSampler(image, camFromMat, MAT.guide);
    const { width, height, data } = image;
    const lumAt = (i) => 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    const pixel = (x, y) => {
        const p = applyHomography(camFromMat, { x, y });
        if (!p) return -1;
        const px = Math.round(p.x), py = Math.round(p.y);
        if (px < 0 || py < 0 || px >= width || py >= height) return -1;
        return (py * width + px) * 4;
    };

    // Paper brightness: a bright percentile of the area the ring can be in
    const lums = [];
    for (let r = 4; r <= MAT.searchRadius; r += 4) {
        for (let a = 0; a < TAU; a += 0.1) {
            const i = pixel(r * Math.cos(a), r * Math.sin(a));
            if (i >= 0) lums.push(lumAt(i));
        }
    }
    lums.sort((a, b) => a - b);
    const paper = lums.length ? lums[Math.floor(lums.length * 0.9)] : 255;

    return (x, y) => {
        const i = pixel(x, y);
        if (i < 0) return null;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        if (lumAt(i) < darkness * paper) return true;
        return max > 0 && (max - min) / max > saturation;
    };
}

function makeGuideSampler(image, camFromMat, { inner, outer }) {
    const { width, height, data } = image;
    const lumAt = (i) => 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    const pixel = (x, y) => {
        const p = applyHomography(camFromMat, { x, y });
        if (!p) return -1;
        const px = Math.round(p.x), py = Math.round(p.y);
        if (px < 0 || py < 0 || px >= width || py >= height) return -1;
        return (py * width + px) * 4;
    };
    // Guide level: a dark percentile on the guide (the ring covers part of it). Light level: a bright
    // percentile of the whole area (plate and ring). Light means nearer the light level than the guide's.
    const onGuide = [], all = [];
    for (let r = 4; r <= MAT.searchRadius; r += 2) {
        for (let a = 0; a < TAU; a += 0.05) {
            const i = pixel(r * Math.cos(a), r * Math.sin(a));
            if (i < 0) continue;
            const l = lumAt(i);
            all.push(l);
            if (r > inner && r < outer) onGuide.push(l);
        }
    }
    const pct = (arr, q) => { const s = [...arr].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length * q)] : NaN; };
    const threshold = (pct(onGuide, 0.25) + pct(all, 0.9)) / 2;
    return (x, y) => {
        const r = Math.hypot(x, y);
        if (r <= inner || r >= outer) return false;   // off the guide: the plate, never the ring
        const i = pixel(x, y);
        if (i < 0) return null;
        return lumAt(i) > threshold;
    };
}

/* ---------- Click-to-calibrate fallback (sighted helper) ---------- */

/**
 * Ring from three clicks already converted to mat mm: the ring centre, the start of the sound
 * (on the ring at the fin's straight edge) and a point a little further along in the direction
 * the sound plays.
 */
export function ringFromClicks(centre, start, along) {
    const radius = Math.hypot(start.x - centre.x, start.y - centre.y);
    if (!(radius > 5)) return { ok: false, reason: 'clicks-too-close' };
    const theta0 = wrapAngle(Math.atan2(start.y - centre.y, start.x - centre.x));
    const thetaAlong = Math.atan2(along.y - centre.y, along.x - centre.x);
    let delta = wrapAngle(thetaAlong - theta0);
    if (delta > Math.PI) delta -= TAU;
    if (Math.abs(delta) < 0.02) return { ok: false, reason: 'clicks-too-close' };
    return { ok: true, centre: { ...centre }, radius, theta0, direction: delta > 0 ? 1 : -1, method: 'clicks' };
}
