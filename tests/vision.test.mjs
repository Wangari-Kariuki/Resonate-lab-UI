// node --test: calibration and fingertip-to-time maths (computervision.md Steps 4 and 5).
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyHomography, computeHomography, invertHomography } from '../Frontend/Scripts/vision/homography.js';
import { findRing, ringFromClicks, fitCircle } from '../Frontend/Scripts/vision/ringFinder.js';
import { calibrateFrame, homographyFromClicks, homographyFromMarkers, viewShift } from '../Frontend/Scripts/vision/calibration.js';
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
