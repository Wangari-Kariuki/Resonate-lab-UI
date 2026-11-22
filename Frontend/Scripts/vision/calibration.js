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

export const STORAGE_KEY = 'resonate:fingerCalibration';
const VERSION = 1;

/* ---------- js-aruco2 ---------- */
// js-aruco2 is a classic script (it sets window.AR), so it is copied to /vendor by `npm run setup:vision`
// and loaded with <script> tags instead of an import.
let arucoPromise = null;
export function loadAruco() {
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
 * @param {object} [options] expectedRadius (mm, from the saved ring diameter), view (reuse a homography)
 */
export function calibrateFrame(image, detector, { expectedRadius, view = null } = {}) {
    let plane = view;
    if (!plane) {
        plane = homographyFromMarkers(detector.detect(image));
        if (!plane.ok) return plane;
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
/** Current video frame as ImageData at the video's own size. */
export function grabFrame(video) {
    const width = video.videoWidth, height = video.videoHeight;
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
        case 'markers-inconsistent':
            return 'The corner squares do not line up. Check that the mat lies flat and was printed at 100% size, then try again.';
        case 'ring-not-found':
            return 'The ring was not found on the mat. Put it on the circles, keep hands out of view, and try again. A dark or coloured ring is easier to see than a white one.';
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
