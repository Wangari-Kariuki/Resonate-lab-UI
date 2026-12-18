/* Calibration: where the mat, the ring, time zero and the playing direction are in the camera view.

   1. The 4 ArUco markers on the printed mat (js-aruco2) give a homography from camera pixels to
      mat millimetres, so the slanted camera view becomes a straight top-down view.
   2. The ring's centre and radius are fitted in that top-down view, and the fin made with
      --camera-tab gives θ0 (its straight edge) and the direction (which side its slope is on).
   3. The result is kept in localStorage, so a blind user can use a later session alone. The app
      checks the markers again whenever no hand is in view and updates itself if the camera moved.

   A sighted helper can click instead when automatic detection fails (see the *FromClicks functions).
   Only the top-level imports are needed in node --test; DOM use is inside functions. */
import { applyHomography, computeHomography, invertHomography, reprojectionError } from './homography.js';
import { MAT, markerCentreMm, markerCornersMm } from './mat.js';
import { findRing, makeFrameSampler, ringFromClicks } from './ringFinder.js';
import { calibrateWithoutMat } from './markerless.js';

export const STORAGE_KEY = 'resonate:fingerCalibration';
const VERSION = 1;

/* ---------- js-aruco2 ---------- */
// js-aruco2 is a classic script (it sets window.AR), so it is copied to /vendor by `npm run setup:vision`
// and loaded with <script> tags instead of an import. In a worker (no document) the two files are fetched
// and run in the worker's global scope; they only use `this.CV` / `this.AR`, so that is equivalent.
let arucoPromise = null;
export function loadAruco() {
    if (!arucoPromise && typeof document === 'undefined') {
        const run = async (src) => {
            const response = await fetch(src);
            if (!response.ok) throw new Error(`Could not load ${src}. Run npm run setup:vision.`);
            (0, eval)(await response.text());   // indirect eval: global scope, like a <script> tag
        };
        arucoPromise = run('/vendor/js-aruco2/cv.js')
            .then(() => run('/vendor/js-aruco2/aruco.js'))
            .then(() => {
                if (!globalThis.AR) throw new Error('js-aruco2 did not load');
                return globalThis.AR;
            });
        arucoPromise.catch(() => { arucoPromise = null; });
    }
    if (!arucoPromise) {
        const add = (src) => new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = src;
            script.onload = resolve;
            script.onerror = () => reject(new Error(`Could not load ${src}. Run npm run setup:vision.`));
            document.head.appendChild(script);
        });
        arucoPromise = add('/vendor/js-aruco2/cv.js')
            .then(() => add('/vendor/js-aruco2/aruco.js'))
            .then(() => {
                if (!window.AR) throw new Error('js-aruco2 did not load');
                return window.AR;
            });
        arucoPromise.catch(() => { arucoPromise = null; });
    }
    return arucoPromise;
}

/* ---------- Pure steps ---------- */

// Average f x f blocks of an RGBA image into a smaller one.
function shrinkImage(image, f) {
    const width = Math.floor(image.width / f), height = Math.floor(image.height / f);
    const src = image.data, data = new Uint8ClampedArray(width * height * 4);
    const area = f * f;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            let r = 0, g = 0, b = 0;
            for (let j = 0; j < f; j++) {
                let i = ((y * f + j) * image.width + x * f) * 4;
                for (let k = 0; k < f; k++, i += 4) { r += src[i]; g += src[i + 1]; b += src[i + 2]; }
            }
            const o = (y * width + x) * 4;
            data[o] = r / area; data[o + 1] = g / area; data[o + 2] = b / area; data[o + 3] = 255;
        }
    }
    return { width, height, data };
}

/**
 * Find the mat's markers. js-aruco2 thresholds in a 5-pixel window, which misses the soft edges of a
 * real 720p webcam picture, so the frame is also tried at 1/2 and 1/4 size, where the edges are sharp.
 * Markers are merged by id; the sharpest scale that found a marker wins.
 */
export function detectMarkers(image, detector, scales = detector?.scales ?? [1, 2, 4]) {
    if (!detector) return [];   // no reader for this mat's markers (see visionTools.js)
    const direct = detectAtScales(image, detector, scales, false);
    if (direct.length === MAT.markers.length) return direct;
    // Some webcam apps (and phone-as-webcam apps) mirror the picture; a mirrored marker cannot be read.
    // Corners are flipped back, so the homography simply includes the mirror.
    const mirrored = detectAtScales(mirrorImage(image), detector, scales, true);
    return mirrored.length > direct.length ? mirrored : direct;
}

function detectAtScales(image, detector, scales, mirrored) {
    const found = new Map();
    for (const f of scales) {
        const small = f === 1 ? image : shrinkImage(image, f);
        if (small.width < 80 || small.height < 80) break;
        for (const marker of detector.detect(small)) {
            if (!markerCentreMm(marker.id) || found.has(marker.id)) continue;
            found.set(marker.id, {
                id: marker.id,
                corners: marker.corners.map(({ x, y }) => {
                    const fx = (x + 0.5) * f - 0.5;
                    return { x: mirrored ? image.width - 1 - fx : fx, y: (y + 0.5) * f - 0.5 };
                }),
                scale: f,
                mirrored,
            });
        }
        if (found.size === MAT.markers.length) break;
    }
    return [...found.values()];
}

function mirrorImage(image) {
    const { width, height } = image;
    const src = image.data, data = new Uint8ClampedArray(src.length);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4, j = (y * width + (width - 1 - x)) * 4;
            data[j] = src[i]; data[j + 1] = src[i + 1]; data[j + 2] = src[i + 2]; data[j + 3] = 255;
        }
    }
    return { width, height, data };
}

/**
 * Homography from detected markers ([{id, corners: [{x, y} x4]}], camera pixels).
 * Needs at least 2 of the mat's markers (8 corners); all 4 are better.
 */
export function homographyFromMarkers(markers) {
    const known = new Map();
    for (const marker of markers ?? []) {
        if (markerCentreMm(marker.id) && !known.has(marker.id)) known.set(marker.id, marker);
    }
    if (known.size < 2) return { ok: false, reason: 'markers-not-found', markerIds: [...known.keys()] };
    const cam = [];
    const mat = [];
    for (const [id, marker] of known) {
        cam.push(...marker.corners.map(({ x, y }) => ({ x, y })));
        mat.push(...markerCornersMm(id));
    }
    const matFromCam = computeHomography(cam, mat);
    const camFromMat = matFromCam && invertHomography(matFromCam);
    if (!camFromMat) return { ok: false, reason: 'markers-not-found', markerIds: [...known.keys()] };
    const error = reprojectionError(matFromCam, cam, mat);   // mm
    if (error > 3) return { ok: false, reason: 'markers-inconsistent', markerIds: [...known.keys()], error };
    return { ok: true, matFromCam, camFromMat, error, markerIds: [...known.keys()].sort() };
}

/** Homography from 4 clicks (camera pixels) on the marker centres, in MAT.markers order (top left first). */
export function homographyFromClicks(clicks) {
    if (clicks?.length !== MAT.markers.length) return { ok: false, reason: 'need-4-clicks' };
    const mat = MAT.markers.map(({ id }) => markerCentreMm(id));
    const matFromCam = computeHomography(clicks, mat);
    const camFromMat = matFromCam && invertHomography(matFromCam);
    if (!camFromMat) return { ok: false, reason: 'clicks-not-a-square' };
    return { ok: true, matFromCam, camFromMat, error: 0, markerIds: [], method: 'clicks' };
}

/** Ring from 3 clicks in camera pixels (centre, start of the sound, a bit further along). */
export function ringFromCameraClicks(matFromCam, [centre, start, along]) {
    const toMat = (p) => applyHomography(matFromCam, p);
    const points = [centre, start, along].map(toMat);
    if (points.some((p) => !p)) return { ok: false, reason: 'clicks-off-mat' };
    return ringFromClicks(...points);
}

/** Largest distance in camera pixels between where two homographies put the mat's corners. */
export function viewShift(camFromMatA, camFromMatB) {
    let worst = 0;
    for (const { id } of MAT.markers) {
        const a = applyHomography(camFromMatA, markerCentreMm(id));
        const b = applyHomography(camFromMatB, markerCentreMm(id));
        if (!a || !b) return Infinity;
        worst = Math.max(worst, Math.hypot(a.x - b.x, a.y - b.y));
    }
    return worst;
}

/**
 * Full automatic calibration on one RGBA frame.
 * @param {object} image   {width, height, data} (ImageData)
 * @param {object} detector  js-aruco2 AR.Detector
 * @param {object} [options] expectedRadius (mm, from the saved ring diameter), view (reuse a homography),
 *   markerless (skip the mat search: for re-checking a calibration that was made without the mat; detector may be null),
 *   cv (a ready OpenCV.js module: finds the ring on its own more reliably than the plain-JS search)
 */
export function calibrateFrame(image, detector, { expectedRadius, view = null, markerless = false, cv = null } = {}) {
    if (markerless && !view) {
        const alone = calibrateWithoutMat(image, { expectedRadius, cv });
        return { ...alone, frameWidth: image.width, frameHeight: image.height };
    }
    let plane = view;
    if (!plane) {
        plane = homographyFromMarkers(detectMarkers(image, detector));
        if (!plane.ok) {
            // No mat in view (or the markers cannot be read): look for the ring on its own.
            const alone = calibrateWithoutMat(image, { expectedRadius, cv });
            if (alone.ok || alone.matFromCam) {
                return { ...alone, markerIds: plane.markerIds, markerReason: plane.reason, frameWidth: image.width, frameHeight: image.height };
            }
            return { ...plane, reason: plane.reason === 'markers-not-found' ? 'nothing-found' : plane.reason };
        }
    }
    const ring = findRing(makeFrameSampler(image, plane.camFromMat), { expectedRadius });
    return {
        ...ring,
        matFromCam: plane.matFromCam,
        camFromMat: plane.camFromMat,
        markerIds: plane.markerIds,
        markerError: plane.error,
        frameWidth: image.width,
        frameHeight: image.height,
    };
}

/**
 * A calibration found on a frame shrunk by f (full = f * small + (f - 1) / 2 per axis),
 * moved back to full-size camera pixels.
 */
export function toFullSize(result, f, frameWidth, frameHeight) {
    if (!result.camFromMat || f === 1) return { ...result, frameWidth, frameHeight };
    const H = result.camFromMat, o = (f - 1) / 2;
    const camFromMat = [
        f * H[0] + o * H[6], f * H[1] + o * H[7], f * H[2] + o * H[8],
        f * H[3] + o * H[6], f * H[4] + o * H[7], f * H[5] + o * H[8],
        H[6], H[7], H[8],
    ];
    return { ...result, camFromMat, matFromCam: invertHomography(camFromMat), frameWidth, frameHeight };
}

/** Does a calibration have everything the finger mapping needs? */
export function isComplete(c) {
    return Boolean(c?.matFromCam && c.centre && Number.isFinite(c.radius) && Number.isFinite(c.theta0) && (c.direction === 1 || c.direction === -1));
}

/* ---------- Saving ---------- */
// localStorage (not sessionStorage) so the helper's setup still works the next day for the user alone.

export function loadCalibration() {
    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
        return saved?.version === VERSION && isComplete(saved) ? saved : null;
    } catch {
        return null;
    }
}

export function saveCalibration(c) {
    const record = {
        version: VERSION,
        matFromCam: c.matFromCam,
        camFromMat: c.camFromMat,
        centre: c.centre,
        radius: c.radius,
        theta0: c.theta0,
        direction: c.direction,
        frameWidth: c.frameWidth,
        frameHeight: c.frameHeight,
        method: c.method ?? 'auto',
        markerless: Boolean(c.markerless),
        savedAt: new Date().toISOString(),
    };
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(record)); } catch { /* private mode: lasts for this page only */ }
    return record;
}

export function clearCalibration() {
    try { localStorage.removeItem(STORAGE_KEY); } catch { /* nothing saved */ }
}

/* ---------- Browser helpers ---------- */

let grabCanvas = null;
/** Current video frame as ImageData, at the video's own size or shrunk by `scale` (0.5 = half size). */
export function grabFrame(video, scale = 1) {
    const width = Math.round(video.videoWidth * scale), height = Math.round(video.videoHeight * scale);
    if (!width || !height) return null;
    grabCanvas ??= document.createElement('canvas');
    if (grabCanvas.width !== width || grabCanvas.height !== height) {
        grabCanvas.width = width;
        grabCanvas.height = height;
    }
    const ctx = grabCanvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(video, 0, 0, width, height);
    return ctx.getImageData(0, 0, width, height);
}

/** A sentence for the helper when calibration fails. */
export function calibrationMessage(result) {
    switch (result?.reason) {
        case 'markers-not-found':
            return `The camera can see ${result.markerIds?.length ?? 0} of the 4 corner squares on the mat. Make sure the whole mat is in view, well lit and not covered, then try again. Or click the 4 squares yourself.`;
        case 'nothing-found':
            return `The camera could not read the mat's corner squares (it sees ${result.markerIds?.length ?? 0} of 4), and could not pick out the ring on its own either. Without the mat: put the ring on a plain, evenly lit surface that contrasts with it (a dark surface for a white ring), point the camera straight down, keep hands out of view, and try again. With the mat: make sure all 4 corner squares are in view and sharp.`;
        case 'markers-inconsistent':
            return 'The corner squares do not line up. Check that the mat lies flat and was printed at 100% size, then try again.';
        case 'ring-not-found':
            return 'The ring was not found on the mat. Put it on the circles, keep hands out of view, and try again. A white ring is hard to see on the white mat: take the mat away and put the ring on a dark surface instead.';
        case 'fin-not-found':
            return 'The ring was found, but not the small fin that marks the start of the sound. Prints made before the fin was added need the start clicked by hand.';
        case 'fin-direction-unclear':
            return 'The fin was found, but not which way the sound runs. Try again with brighter, even light, or click the start by hand.';
        case 'clicks-too-close':
            return 'Those points are too close together. Click the centre, then the start on the ring, then a point a little further along the ring.';
        case 'clicks-off-mat':
            return 'Those clicks are outside the mat. Click on the ring itself.';
        case 'need-4-clicks':
        case 'clicks-not-a-square':
            return 'Click the centres of the 4 corner squares, starting top left and going clockwise.';
        default:
            return 'Calibration did not work. Try again.';
    }
}
