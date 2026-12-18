/* Finding the ring without the printed mat.

   Without markers there is no true top-down view, so this assumes the camera looks roughly
   straight down. The ring is located as a ring-shaped blob (a loop with a hole) in a small copy
   of the frame; the blob's spread gives an affine "mat" view (which also undoes a mild tilt,
   because a tilted circle looks like an ellipse). Units are millimetres when the ring size is
   known (saved ring diameter), otherwise "ring-relative" millimetres that work the same way.
   The fine ring, fin, θ0 and direction are then found by the same findRing as with the mat.

   Limits (why the mat is still the better option): a strong tilt is only approximated, the
   ring must stand out from a plain surface, and a mirrored webcam would flip the direction. */
import { invertHomography } from './homography.js';
import { findRing } from './ringFinder.js';
import { findRingCv } from './cvRing.js';

const SHRINK = 4;                 // blob search at 1/4 size
const DEFAULT_RADIUS_MM = 30;     // used as the unit when the ring size is unknown

const lumOf = (d, i) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];

/** Pixel classifiers to try, in order: dark/coloured ring on a light surface, then "differs from the background". */
function makeClassifiers(image) {
    const { width, height, data } = image;
    const lums = [];
    const rs = [], gs = [], bs = [];
    const step = Math.max(1, Math.floor((width * height) / 40000));
    for (let p = 0; p < width * height; p += step) {
        const i = p * 4;
        lums.push(lumOf(data, i)); rs.push(data[i]); gs.push(data[i + 1]); bs.push(data[i + 2]);
    }
    const pct = (arr, q) => { const s = [...arr].sort((a, b) => a - b); return s[Math.floor(s.length * q)]; };
    const bright = pct(lums, 0.9);
    const bg = [pct(rs, 0.5), pct(gs, 0.5), pct(bs, 0.5)];
    const onLight = (i) => {
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        return lumOf(data, i) < 0.65 * bright || (max > 0 && (max - min) / max > 0.3);
    };
    const differs = (i) => Math.hypot(data[i] - bg[0], data[i + 1] - bg[1], data[i + 2] - bg[2]) > 70;
    return [{ name: 'light-surface', test: onLight }, { name: 'contrast', test: differs }];
}

/** Ring-shaped connected blobs in a boolean mask (w x h). Returns the best one or null. */
function findRingBlob(mask, w, h) {
    // close small gaps (shadows, highlights) with a 1-pixel dilation
    const grown = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (!mask[y * w + x]) continue;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx, yy = y + dy;
            if (xx >= 0 && yy >= 0 && xx < w && yy < h) grown[yy * w + xx] = 1;
        }
    }
    const label = new Int32Array(w * h);
    let best = null;
    let next = 0;
    const stack = [];
    for (let start = 0; start < w * h; start++) {
        if (!grown[start] || label[start]) continue;
        next++;
        const pts = [];
        let touchesEdge = false;
        stack.push(start);
        label[start] = next;
        while (stack.length) {
            const p = stack.pop();
            const x = p % w, y = (p - x) / w;
            pts.push(x, y);
            if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touchesEdge = true;
            for (const q of [p - 1, p + 1, p - w, p + w]) {
                if (q < 0 || q >= w * h || label[q] || !grown[q]) continue;
                if ((q === p - 1 && x === 0) || (q === p + 1 && x === w - 1)) continue;
                label[q] = next;
                stack.push(q);
            }
        }
        const n = pts.length / 2;
        if (touchesEdge || n < 40) continue;
        let sx = 0, sy = 0, minX = w, maxX = 0, minY = h, maxY = 0;
        for (let k = 0; k < pts.length; k += 2) {
            sx += pts[k]; sy += pts[k + 1];
            minX = Math.min(minX, pts[k]); maxX = Math.max(maxX, pts[k]);
            minY = Math.min(minY, pts[k + 1]); maxY = Math.max(maxY, pts[k + 1]);
        }
        const bw = maxX - minX + 1, bh = maxY - minY + 1;
        if (bw < 10 || bh < 10 || bw / bh > 2.5 || bh / bw > 2.5) continue;
        const cx = sx / n, cy = sy / n;
        let sd = 0, sdd = 0, inner = 0;
        for (let k = 0; k < pts.length; k += 2) {
            const d = Math.hypot(pts[k] - cx, pts[k + 1] - cy);
            sd += d; sdd += d * d;
        }
        const mean = sd / n;
        const cv = Math.sqrt(Math.max(0, sdd / n - mean * mean)) / mean;
        for (let k = 0; k < pts.length; k += 2) if (Math.hypot(pts[k] - cx, pts[k + 1] - cy) < 0.45 * mean) inner++;
        // A ring: points sit at a similar distance from the centre, and the middle is empty.
        if (cv > 0.3 || inner / n > 0.03) continue;
        if (!best || n > best.n) best = { n, pts, cx, cy };
    }
    return best;
}

/** Affine mat->camera view from the blob: unit circle -> the ring's ellipse, y up like the mat. */
function viewFromBlob(blob, radiusMm) {
    const { pts, n } = blob;
    // centroid and covariance in full-size pixel coordinates
    const toFull = (v) => (v + 0.5) * SHRINK - 0.5;
    let mx = 0, my = 0;
    for (let k = 0; k < pts.length; k += 2) { mx += toFull(pts[k]); my += toFull(pts[k + 1]); }
    mx /= n; my /= n;
    let sxx = 0, syy = 0, sxy = 0;
    for (let k = 0; k < pts.length; k += 2) {
        const dx = toFull(pts[k]) - mx, dy = toFull(pts[k + 1]) - my;
        sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
    }
    sxx /= n; syy /= n; sxy /= n;
    return viewFromSpread(mx, my, sqrt2C(sxx, syy, sxy), radiusMm);
}

// L = sqrt(2 C) for a 2x2 covariance C: maps the unit circle onto the ellipse that C describes (symmetric,
// so it adds no turn: angles in the view stay measured from the camera's own x axis).
function sqrt2C(sxx, syy, sxy) {
    // L = sqrt(2 C): for a thin circle of radius R, C = R²/2 I, so L maps the unit circle onto the ring
    const tr = sxx + syy, det = sxx * syy - sxy * sxy;
    const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
    const l1 = tr / 2 + disc, l2 = Math.max(1e-6, tr / 2 - disc);
    let vx = sxy, vy = l1 - sxx;
    if (Math.hypot(vx, vy) < 1e-9) { vx = 1; vy = 0; }
    const vl = Math.hypot(vx, vy); vx /= vl; vy /= vl;
    const a = Math.sqrt(2 * l1), b = Math.sqrt(2 * l2);
    // L = a v vᵀ + b u uᵀ, u ⟂ v
    const L00 = a * vx * vx + b * vy * vy;
    const L01 = (a - b) * vx * vy;
    const L11 = a * vy * vy + b * vx * vx;
    return { L00, L01, L11, a, b };
}

function viewFromSpread(mx, my, { L00, L01, L11, a, b }, radiusMm) {
    const k = 1 / radiusMm;
    // mat (x, y up) -> camera (x, y down): flip y
    const camFromMat = [L00 * k, -L01 * k, mx, L01 * k, -L11 * k, my, 0, 0, 1];
    return { camFromMat, matFromCam: invertHomography(camFromMat), pixelRadius: Math.sqrt(a * b) };
}

// Spread of points on a closed curve (spaced evenly along it): for a circle of radius r, C = r²/2 I.
function spreadOf(points, mx, my) {
    let sxx = 0, syy = 0, sxy = 0;
    for (const { x, y } of points) {
        const dx = x - mx, dy = y - my;
        sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
    }
    const n = points.length;
    return sqrt2C(sxx / n, syy / n, sxy / n);
}

/** View from OpenCV's ring: the tube's centre line lies halfway between the outer and inner edges. */
function viewFromRingEdges({ centre, outer, inner }, radiusMm) {
    const lo = spreadOf(outer, centre.x, centre.y);
    const li = spreadOf(inner, centre.x, centre.y);
    const L00 = (lo.L00 + li.L00) / 2, L01 = (lo.L01 + li.L01) / 2, L11 = (lo.L11 + li.L11) / 2;
    const det = L00 * L11 - L01 * L01;
    const a = Math.sqrt(Math.max(1e-9, det)), b = a;   // only sqrt(a*b) is used below
    return viewFromSpread(centre.x, centre.y, { L00, L01, L11, a, b }, radiusMm);
}

/** The OpenCV route: ring outline from contours, then findRing on OpenCV's light/dark mask. */
function calibrateWithCv(cv, image, radiusMm) {
    const ring = findRingCv(cv, image);
    if (!ring) return { ok: false, reason: 'ring-not-found', method: 'opencv' };
    const view = viewFromRingEdges(ring, radiusMm);
    if (!view.matFromCam) return { ok: false, reason: 'ring-not-found', method: 'opencv' };
    const { width, height } = image;
    const isObject = (x, y) => {
        const cx = view.camFromMat[0] * x + view.camFromMat[1] * y + view.camFromMat[2];
        const cy = view.camFromMat[3] * x + view.camFromMat[4] * y + view.camFromMat[5];
        const px = Math.round(cx), py = Math.round(cy);
        if (px < 0 || py < 0 || px >= width || py >= height) return null;
        return ring.mask[py * width + px] > 0;
    };
    const mmPerPixel = radiusMm / view.pixelRadius;
    const found = findRing(isObject, {
        expectedRadius: radiusMm,
        minRadius: 0.35 * radiusMm,
        maxRadius: 2.1 * radiusMm,
        radialStep: Math.max(0.25, Math.min(1, mmPerPixel)),
    });
    return { ...found, ...view, markerless: true, surface: `opencv-${ring.polarity}`, method: 'opencv' };
}

/**
 * Calibrate from one RGBA frame with no markers.
 * @param {object} [options] expectedRadius (mm), cv (a ready OpenCV.js module: used first when given)
 * @returns findRing's result plus {matFromCam, camFromMat, markerless: true}, or {ok:false, reason}
 */
export function calibrateWithoutMat(image, { expectedRadius, cv = null } = {}) {
    const radiusMm = Number.isFinite(expectedRadius) && expectedRadius > 0 ? expectedRadius : DEFAULT_RADIUS_MM;
    // OpenCV first when it is loaded; the plain-JS blob search below is the fallback.
    if (cv) {
        try {
            const result = calibrateWithCv(cv, image, radiusMm);
            if (result.ok || result.reason !== 'ring-not-found') return result;
        } catch (error) {
            console.warn('OpenCV ring search failed; using the plain search:', error);
        }
    }
    const w = Math.floor(image.width / SHRINK), h = Math.floor(image.height / SHRINK);
    let lastFailure = { ok: false, reason: 'ring-not-found' };
    for (const { name, test } of makeClassifiers(image)) {
        // small mask: a block counts if most of its pixels are "object"
        const mask = new Uint8Array(w * h);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            let hits = 0;
            for (let j = 0; j < SHRINK; j += 2) for (let i = 0; i < SHRINK; i += 2) {
                if (test(((y * SHRINK + j) * image.width + x * SHRINK + i) * 4)) hits++;
            }
            mask[y * w + x] = hits >= 2 ? 1 : 0;
        }
        const blob = findRingBlob(mask, w, h);
        if (!blob) continue;
        const view = viewFromBlob(blob, radiusMm);
        if (!view.matFromCam) continue;
        const isObject = (x, y) => {
            const cx = view.camFromMat[0] * x + view.camFromMat[1] * y + view.camFromMat[2];
            const cy = view.camFromMat[3] * x + view.camFromMat[4] * y + view.camFromMat[5];
            const px = Math.round(cx), py = Math.round(cy);
            if (px < 0 || py < 0 || px >= image.width || py >= image.height) return null;
            return test((py * image.width + px) * 4);
        };
        const mmPerPixel = radiusMm / view.pixelRadius;
        const ring = findRing(isObject, {
            expectedRadius: radiusMm,
            minRadius: 0.35 * radiusMm,
            maxRadius: 2.1 * radiusMm,
            radialStep: Math.max(0.25, Math.min(1, mmPerPixel)),
        });
        const result = { ...ring, ...view, markerless: true, surface: name, method: 'markerless' };
        if (ring.ok) return result;
        // fin problems mean the ring itself was found: report that rather than trying the next classifier
        if (ring.reason !== 'ring-not-found') return result;
        lastFailure = result;
    }
    return lastFailure;
}
