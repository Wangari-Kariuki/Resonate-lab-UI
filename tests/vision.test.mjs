// node --test: calibration and fingertip-to-time maths (computervision.md Steps 4 and 5).
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyHomography, computeHomography, invertHomography } from '../Frontend/Scripts/vision/homography.js';
import { findRing, ringFromClicks, fitCircle } from '../Frontend/Scripts/vision/ringFinder.js';
import { calibrateFrame, detectMarkers, homographyFromClicks, homographyFromMarkers, toFullSize, viewShift } from '../Frontend/Scripts/vision/calibration.js';
import { fingerToProgress, RingBand, crossedSeam } from '../Frontend/Scripts/vision/fingerMapping.js';
import { MAT, markerCentreMm } from '../Frontend/Scripts/vision/mat.js';
import { AR, makeRing, renderFrame } from './syntheticMat.mjs';

const TAU = 2 * Math.PI;
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} expected ${b}, got ${a}`);
const angleDiff = (a, b) => Math.abs(((a - b + Math.PI) % TAU + TAU) % TAU - Math.PI);

// A camera slightly to one side and tilted: mat corners (±100 mm) land on a trapezoid.
const matCorners = [{ x: -100, y: 100 }, { x: 100, y: 100 }, { x: 100, y: -100 }, { x: -100, y: -100 }];
const slanted = computeHomography(matCorners, [{ x: 250, y: 90 }, { x: 720, y: 120 }, { x: 760, y: 650 }, { x: 200, y: 610 }]);

test('homography: exact on 4 points and inverts', () => {
    for (const p of [{ x: 0, y: 0 }, { x: 33, y: -71 }, { x: -100, y: 100 }]) {
        const back = applyHomography(invertHomography(slanted), applyHomography(slanted, p));
        near(back.x, p.x, 1e-6); near(back.y, p.y, 1e-6);
    }
    near(applyHomography(slanted, { x: -100, y: 100 }).x, 250, 1e-6);
    assert.equal(computeHomography(matCorners.slice(0, 3), matCorners.slice(0, 3)), null);
});

test('circle fit', () => {
    const pts = Array.from({ length: 50 }, (_, k) => ({ x: 4 + 25 * Math.cos(k), y: -3 + 25 * Math.sin(k) }));
    const c = fitCircle(pts);
    near(c.x, 4, 1e-6); near(c.y, -3, 1e-6); near(c.r, 25, 1e-6);
});

for (const [name, opts] of [
    ['right way up, start at +x', { theta0: 0, direction: 1 }],
    ['right way up, turned 2 rad, off centre', { theta0: 2, direction: 1, centre: { x: 3, y: -2 } }],
    ['upside down (time runs clockwise)', { theta0: 4, direction: -1 }],
    ['small 40 mm ring', { theta0: 1, direction: 1, radius: 20 }],
    ['large 80 mm ring, upside down', { theta0: 5.5, direction: -1, radius: 40 }],
]) {
    test(`ring finder on a drawn ring: ${name}`, () => {
        const ring = makeRing(opts);
        const r = findRing((x, y) => ring(x, y));
        assert.ok(r.ok, `not found: ${r.reason}`);
        near(r.radius, opts.radius ?? 30, 0.5, 'radius');
        near(r.centre.x, opts.centre?.x ?? 0, 0.5, 'centre x');
        near(r.centre.y, opts.centre?.y ?? 0, 0.5, 'centre y');
        assert.ok(angleDiff(r.theta0, opts.theta0) < 0.02, `theta0 ${r.theta0} vs ${opts.theta0}`);
        assert.equal(r.direction, opts.direction);
    });
}

test('ring finder reports a ring with no fin (old prints)', () => {
    const plain = (x, y) => Math.abs(Math.hypot(x, y) - 30) < 2;
    const r = findRing(plain);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'fin-not-found');
    near(r.radius, 30, 0.3);
});

test('ring finder: empty mat', () => {
    assert.equal(findRing(() => false).reason, 'ring-not-found');
});

test('js-aruco2 finds all 4 mat markers with corners in the expected order', () => {
    const frame = renderFrame({ camFromMat: slanted });
    const markers = new AR.Detector({ dictionaryName: MAT.dictionary }).detect(frame);
    assert.deepEqual(markers.map((m) => m.id).filter((id) => id < 4).sort(), [0, 1, 2, 3]);   // other ids (false hits inside a marker) are ignored
    const plane = homographyFromMarkers(markers);
    assert.ok(plane.ok, plane.reason);
    assert.ok(plane.error < 1, `reprojection ${plane.error} mm`);
    // the recovered mapping matches the camera that drew the frame
    assert.ok(viewShift(plane.camFromMat, slanted) < 2, 'view shift');
});

test('full calibration on a drawn camera frame (marker + ring + fin)', () => {
    for (const opts of [{ theta0: 0.7, direction: 1 }, { theta0: 3.9, direction: -1, centre: { x: -4, y: 2 } }]) {
        const frame = renderFrame({ camFromMat: slanted, ring: makeRing(opts) });
        const detector = new AR.Detector({ dictionaryName: MAT.dictionary });
        const c = calibrateFrame(frame, detector, { expectedRadius: 30 });
        assert.ok(c.ok, c.reason);
        assert.ok(angleDiff(c.theta0, opts.theta0) < 0.04, `theta0 ${c.theta0} vs ${opts.theta0}`);
        assert.equal(c.direction, opts.direction);
        near(c.radius, 30, 1, 'radius');
        near(c.centre.x, opts.centre?.x ?? 0, 1, 'centre x');
    }
});

test('a yellow ring (bright but coloured) is still found', () => {
    const frame = renderFrame({ camFromMat: slanted, ring: makeRing({ theta0: 1, direction: 1 }), ringColour: [235, 210, 40] });
    const c = calibrateFrame(frame, new AR.Detector({ dictionaryName: MAT.dictionary }));
    assert.ok(c.ok, c.reason);
    assert.equal(c.direction, 1);
});

test('mat with one marker covered still calibrates; with three covered it does not', () => {
    const frame = renderFrame({ camFromMat: slanted });
    const markers = new AR.Detector({ dictionaryName: MAT.dictionary }).detect(frame);
    assert.ok(homographyFromMarkers(markers.filter((m) => m.id !== 2)).ok);
    assert.equal(homographyFromMarkers(markers.filter((m) => m.id === 2)).reason, 'markers-not-found');
});

test('click fallback: 4 marker clicks + 3 ring clicks', () => {
    const clicks = MAT.markers.map(({ id }) => applyHomography(slanted, markerCentreMm(id)));
    const plane = homographyFromClicks(clicks);
    assert.ok(plane.ok);
    assert.ok(viewShift(plane.camFromMat, slanted) < 1e-6);
    const r = ringFromClicks({ x: 0, y: 0 }, { x: 0, y: 30 }, { x: -5, y: 29 });
    assert.ok(r.ok);
    near(r.theta0, Math.PI / 2, 1e-9); assert.equal(r.direction, 1); near(r.radius, 30, 1e-9);
    assert.equal(ringFromClicks({ x: 0, y: 0 }, { x: 0, y: 30 }, { x: 5, y: 29 }).direction, -1);
    assert.equal(ringFromClicks({ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 5, y: 29 }).ok, false);
});

/* ---------- Step 5: fingertip to time ---------- */
const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const centre = { x: 0, y: 0 };
const at = (deg, r = 30) => ({ x: r * Math.cos((deg * Math.PI) / 180), y: r * Math.sin((deg * Math.PI) / 180) });

test('fingerToProgress: known angles, counter-clockwise ring', () => {
    for (const [deg, p] of [[0, 0], [90, 0.25], [180, 0.5], [270, 0.75], [359, 359 / 360]]) {
        near(fingerToProgress(at(deg), identity, centre, 0, 1, 30).progress, p, 1e-9, `${deg}°`);
    }
});

test('fingerToProgress: flipped ring runs clockwise', () => {
    near(fingerToProgress(at(-90), identity, centre, 0, -1, 30).progress, 0.25, 1e-9);
    near(fingerToProgress(at(90), identity, centre, 0, -1, 30).progress, 0.75, 1e-9);
});

test('fingerToProgress: θ0 offset and seam', () => {
    const theta0 = (100 * Math.PI) / 180;
    near(fingerToProgress(at(100), identity, centre, theta0, 1, 30).progress, 0, 1e-9);
    near(fingerToProgress(at(99), identity, centre, theta0, 1, 30).progress, 359 / 360, 1e-9);
    near(fingerToProgress(at(101), identity, centre, theta0, 1, 30).progress, 1 / 360, 1e-9);
    assert.ok(crossedSeam(359 / 360, 1 / 360));
    assert.ok(!crossedSeam(0.4, 0.45));
});

test('fingerToProgress: through a camera homography', () => {
    const matFromCam = invertHomography(slanted);
    const camPoint = applyHomography(slanted, at(45, 31));
    const r = fingerToProgress(camPoint, matFromCam, centre, 0, 1, 30);
    near(r.progress, 0.125, 1e-6);
    near(r.offset, 1, 1e-6);
});

test('RingBand: on within tolerance, hysteresis on the way out', () => {
    const band = new RingBand({ tolerance: 10, hysteresis: 3 });
    assert.equal(band.update(11), false);
    assert.equal(band.update(9), true);
    assert.equal(band.update(12), true);     // still on: inside tolerance + hysteresis
    assert.equal(band.update(14), false);
    assert.equal(band.update(12), false);    // must come back inside 10 to turn on again
    assert.equal(band.update(NaN), false);
});

test('calibration survives camera noise and uneven light', () => {
    const frame = renderFrame({ camFromMat: slanted, ring: makeRing({ theta0: 2.5, direction: -1 }) });
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < frame.data.length; i += 4) {
        const x = (i / 4) % frame.width;
        const light = 0.75 + 0.25 * (x / frame.width);         // darker on the left
        for (let c = 0; c < 3; c++) frame.data[i + c] = frame.data[i + c] * light + (rand() - 0.5) * 40;
    }
    const c = calibrateFrame(frame, new AR.Detector({ dictionaryName: MAT.dictionary }), { expectedRadius: 30 });
    assert.ok(c.ok, c.reason);
    assert.ok(angleDiff(c.theta0, 2.5) < 0.05, `theta0 ${c.theta0}`);
    assert.equal(c.direction, -1);
});

// Real webcams give soft edges; js-aruco2 alone misses every marker then (seen with a 720p webcam).
function boxBlur(image, r, passes = 2) {
    const { width: w, height: h } = image;
    let d = image.data;
    for (let p = 0; p < passes; p++) {
        for (const horizontal of [true, false]) {
            const out = new Uint8ClampedArray(d.length);
            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    for (let c = 0; c < 3; c++) {
                        let s = 0, n = 0;
                        for (let k = -r; k <= r; k++) {
                            const xx = horizontal ? x + k : x, yy = horizontal ? y : y + k;
                            if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
                            s += d[(yy * w + xx) * 4 + c]; n++;
                        }
                        out[(y * w + x) * 4 + c] = s / n;
                    }
                    out[(y * w + x) * 4 + 3] = 255;
                }
            }
            d = out;
        }
    }
    return { width: w, height: h, data: d };
}

test('blurry webcam frame: markers found at a smaller scale, calibration still works', () => {
    const opts = { theta0: 0.8, direction: 1 };
    const frame = boxBlur(renderFrame({ camFromMat: slanted, ring: makeRing(opts) }), 3);
    const detector = new AR.Detector({ dictionaryName: MAT.dictionary });
    assert.equal(detector.detect(frame).filter((m) => m.id < 4).length < 2, true, 'plain js-aruco2 should struggle here');
    const markers = detectMarkers(frame, detector);
    assert.deepEqual(markers.map((m) => m.id).sort(), [0, 1, 2, 3]);
    const result = calibrateFrame(frame, detector, { expectedRadius: 30 });
    assert.equal(result.ok, true, result.reason);
    assert.ok(result.markerError < 1.5, `marker error ${result.markerError} mm`);
    assert.ok(Math.abs(Math.atan2(Math.sin(result.theta0 - opts.theta0), Math.cos(result.theta0 - opts.theta0))) < 0.08);
    assert.equal(result.direction, 1);
});

test('mirrored webcam picture: markers still found and the ring mapped correctly', () => {
    const opts = { theta0: 1.3, direction: 1 };
    const frame = renderFrame({ camFromMat: slanted, ring: makeRing(opts) });
    const { width, height, data } = frame;
    const flipped = new Uint8ClampedArray(data.length);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4, j = (y * width + (width - 1 - x)) * 4;
        for (let c = 0; c < 4; c++) flipped[j + c] = data[i + c];
    }
    const mirror = { width, height, data: flipped };
    const detector = new AR.Detector({ dictionaryName: MAT.dictionary });
    assert.deepEqual(detectMarkers(mirror, detector).map((m) => m.id).sort(), [0, 1, 2, 3]);
    const result = calibrateFrame(mirror, detector, { expectedRadius: 30 });
    assert.equal(result.ok, true, result.reason);
    // Same physical ring, same angles in mat mm: the mirror is undone by the homography.
    assert.ok(Math.abs(Math.atan2(Math.sin(result.theta0 - opts.theta0), Math.cos(result.theta0 - opts.theta0))) < 0.08);
    assert.equal(result.direction, 1);
});

/* ---------- Without the mat ---------- */
import { calibrateWithoutMat } from '../Frontend/Scripts/vision/markerless.js';

const angleOff = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
// Camera straight down at 2.4 px/mm, or slightly tilted (top of the view squeezed).
const topDown = computeHomography(
    [{ x: -100, y: 100 }, { x: 100, y: 100 }, { x: 100, y: -100 }, { x: -100, y: -100 }],
    [{ x: 240, y: 120 }, { x: 720, y: 120 }, { x: 720, y: 600 }, { x: 240, y: 600 }]);
const tilted = computeHomography(
    [{ x: -100, y: 100 }, { x: 100, y: 100 }, { x: 100, y: -100 }, { x: -100, y: -100 }],
    [{ x: 270, y: 150 }, { x: 690, y: 150 }, { x: 730, y: 600 }, { x: 230, y: 600 }]);

for (const [name, camFromMat] of [['straight down', topDown], ['slightly tilted', tilted]]) {
    for (const opts of [{ theta0: 0.4, direction: 1 }, { theta0: 4.0, direction: -1 }]) {
        test(`no mat (${name}, direction ${opts.direction}): ring, start and direction found`, () => {
            const frame = renderFrame({ camFromMat, ring: makeRing({ ...opts, centre: { x: 12, y: -8 } }), markers: false, paperHalf: 400 });
            const detector = new AR.Detector({ dictionaryName: MAT.dictionary });
            const result = calibrateFrame(frame, detector, { expectedRadius: 30 });
            assert.equal(result.ok, true, result.reason);
            assert.equal(result.markerless, true);
            assert.equal(result.direction, opts.direction);
            // θ0 is measured in the markerless view; check it by mapping a camera point at the true start
            const trueStart = applyHomography(camFromMat, { x: 12 + 30 * Math.cos(opts.theta0), y: -8 + 30 * Math.sin(opts.theta0) });
            const later = applyHomography(camFromMat, { x: 12 + 30 * Math.cos(opts.theta0 + opts.direction * Math.PI / 2), y: -8 + 30 * Math.sin(opts.theta0 + opts.direction * Math.PI / 2) });
            const p0 = fingerToProgress(trueStart, result.matFromCam, result.centre, result.theta0, result.direction, result.radius);
            const p1 = fingerToProgress(later, result.matFromCam, result.centre, result.theta0, result.direction, result.radius);
            const off = Math.min(p0.progress, 1 - p0.progress);
            assert.ok(off < 0.02, `start maps to ${p0.progress}`);
            assert.ok(Math.abs(p1.progress - 0.25) < (name === 'straight down' ? 0.02 : 0.05), `quarter maps to ${p1.progress}`);
            assert.ok(Math.abs(p0.offset) < 3, `start is ${p0.offset} mm off the ring`);
        });
    }
}

test('no mat, ring straight on a darker table (no paper)', () => {
    const frame = renderFrame({ camFromMat: topDown, ring: makeRing({ theta0: 2, direction: 1 }), markers: false, paperHalf: 0 });
    const result = calibrateWithoutMat(frame, { expectedRadius: 30 });
    assert.equal(result.ok, true, result.reason);
    assert.equal(result.direction, 1);
});

test('nothing in view: a clear failure, not a wrong calibration', () => {
    const frame = renderFrame({ camFromMat: topDown, markers: false, paperHalf: 400 });
    const result = calibrateFrame(frame, new AR.Detector({ dictionaryName: MAT.dictionary }), { expectedRadius: 30 });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'nothing-found');
});

for (const [name, table] of [['black', [25, 25, 28]], ['dark wood', [70, 45, 30]], ['mid grey', [110, 110, 110]]]) {
    test(`no mat: white ring on a ${name} table`, () => {
        const opts = { theta0: 5.1, direction: -1 };
        const frame = renderFrame({ camFromMat: tilted, ring: makeRing(opts), ringColour: [240, 238, 232], markers: false, paperHalf: 0, tableColour: table });
        const result = calibrateFrame(frame, new AR.Detector({ dictionaryName: MAT.dictionary }), { expectedRadius: 30 });
        assert.equal(result.ok, true, result.reason);
        assert.equal(result.markerless, true);
        assert.equal(result.direction, opts.direction);
        const start = applyHomography(tilted, { x: 30 * Math.cos(opts.theta0), y: 30 * Math.sin(opts.theta0) });
        const p0 = fingerToProgress(start, result.matFromCam, result.centre, result.theta0, result.direction, result.radius);
        assert.ok(Math.min(p0.progress, 1 - p0.progress) < 0.02, `start maps to ${p0.progress}`);
    });
}

test('no-mat re-check: skips the mat search and needs no detector', () => {
    const frame = renderFrame({ camFromMat: topDown, ring: makeRing({ theta0: 1, direction: 1 }), markers: false, paperHalf: 400 });
    const result = calibrateFrame(frame, null, { expectedRadius: 30, markerless: true });
    assert.equal(result.ok, true, result.reason);
    assert.equal(result.markerless, true);
    assert.equal(result.frameWidth, frame.width);
});

test('no-mat re-check on a half-size frame maps fingertips like a full-size one', () => {
    // The same scene seen at half size: small = (full - 0.5) / 2
    const half = [0.5, 0, -0.25, 0, 0.5, -0.25, 0, 0, 1];
    const H = topDown, halfCam = [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => half[r * 3] * H[c] + half[r * 3 + 1] * H[3 + c] + half[r * 3 + 2] * H[6 + c]));
    const opts = { theta0: 2.5, direction: -1, centre: { x: 15, y: 10 } };
    const small = renderFrame({ width: 480, height: 360, camFromMat: halfCam, ring: makeRing(opts), markers: false, paperHalf: 400 });
    const found = calibrateFrame(small, null, { expectedRadius: 30, markerless: true });
    assert.equal(found.ok, true, found.reason);
    const result = toFullSize(found, 2, 960, 720);
    assert.equal(result.frameWidth, 960);
    for (const [angle, expected] of [[opts.theta0, 0], [opts.theta0 - Math.PI / 2, 0.25], [opts.theta0 + Math.PI, 0.5]]) {
        const p = applyHomography(topDown, { x: 15 + 30 * Math.cos(angle), y: 10 + 30 * Math.sin(angle) });
        const m = fingerToProgress(p, result.matFromCam, result.centre, result.theta0, result.direction, result.radius);
        const off = Math.abs(((m.progress - expected + 1.5) % 1) - 0.5);
        assert.ok(off < 0.03, `angle ${angle.toFixed(2)} maps to ${m.progress}, expected ${expected}`);
        assert.ok(Math.abs(m.offset) < 3, `${m.offset} mm off the ring`);
    }
});
