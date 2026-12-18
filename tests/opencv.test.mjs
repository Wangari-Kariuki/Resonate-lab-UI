// node --test: OpenCV.js mat markers and ring finding (the calibration worker's detectors).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { applyHomography, computeHomography } from '../Frontend/Scripts/vision/homography.js';
import { calibrateFrame, detectMarkers } from '../Frontend/Scripts/vision/calibration.js';
import { whenCvReady } from '../Frontend/Scripts/vision/cvLoader.js';
import { createCvMarkerDetector } from '../Frontend/Scripts/vision/cvMarkers.js';
import { findRingCv } from '../Frontend/Scripts/vision/cvRing.js';
import { fingerToProgress } from '../Frontend/Scripts/vision/fingerMapping.js';
import { MAT, PAPER_MAT, PRINTED_MAT, useMat } from '../Frontend/Scripts/vision/mat.js';
import { homographyFromMarkers } from '../Frontend/Scripts/vision/calibration.js';
import { AR, makeRing, renderFrame } from './syntheticMat.mjs';
import { readPng } from './png.mjs';

const require = createRequire(import.meta.url);
const cv = await whenCvReady(require('@techstark/opencv-js'));
const cvDetector = createCvMarkerDetector(cv, MAT.dictionary);
const jsDetector = new AR.Detector({ dictionaryName: MAT.dictionary });

const square = (pts) => computeHomography(
    [{ x: -100, y: 100 }, { x: 100, y: 100 }, { x: 100, y: -100 }, { x: -100, y: -100 }], pts);
const topDown = square([{ x: 240, y: 120 }, { x: 720, y: 120 }, { x: 720, y: 600 }, { x: 240, y: 600 }]);
const tilted = square([{ x: 270, y: 150 }, { x: 690, y: 150 }, { x: 730, y: 600 }, { x: 230, y: 600 }]);

test('OpenCV reads all 4 mat markers, with the same corners as js-aruco2', () => {
    const frame = renderFrame({ camFromMat: tilted });
    const fromCv = detectMarkers(frame, cvDetector);
    const fromJs = detectMarkers(frame, jsDetector);
    assert.deepEqual(fromCv.map((m) => m.id).sort(), [0, 1, 2, 3]);
    for (const m of fromCv) {
        const js = fromJs.find((j) => j.id === m.id);
        m.corners.forEach((c, k) => assert.ok(Math.hypot(c.x - js.corners[k].x, c.y - js.corners[k].y) < 2, `marker ${m.id} corner ${k}`));
    }
});

test('OpenCV markers: full calibration on the mat', () => {
    const opts = { theta0: 1.2, direction: 1 };
    const frame = renderFrame({ camFromMat: topDown, ring: makeRing(opts) });
    const result = calibrateFrame(frame, cvDetector, { expectedRadius: 30, cv });
    assert.equal(result.ok, true, result.reason);
    assert.equal(result.direction, 1);
    assert.ok(result.markerError < 1, `marker error ${result.markerError} mm`);
});

for (const [name, camFromMat, colour, table] of [
    ['red ring, straight down', topDown, [200, 40, 40], [90, 80, 70]],
    ['white ring on a black table, tilted', tilted, [240, 238, 232], [25, 25, 28]],
    ['white ring on a mid grey table', topDown, [240, 238, 232], [110, 110, 110]],
]) {
    test(`OpenCV ring without the mat: ${name}`, () => {
        const opts = { theta0: 4.0, direction: -1, centre: { x: 10, y: -5 } };
        const frame = renderFrame({ camFromMat, ring: makeRing(opts), ringColour: colour, markers: false, paperHalf: 0, tableColour: table });
        const result = calibrateFrame(frame, null, { expectedRadius: 30, markerless: true, cv });
        assert.equal(result.ok, true, result.reason);
        assert.equal(result.method, 'opencv');
        assert.equal(result.direction, -1);
        const start = applyHomography(camFromMat, { x: 10 + 30 * Math.cos(opts.theta0), y: -5 + 30 * Math.sin(opts.theta0) });
        const p = fingerToProgress(start, result.matFromCam, result.centre, result.theta0, result.direction, result.radius);
        assert.ok(Math.min(p.progress, 1 - p.progress) < 0.02, `start maps to ${p.progress}`);
        assert.ok(Math.abs(p.offset) < 3, `start is ${p.offset} mm off the ring`);
    });
}

test('OpenCV ring: nothing found on an empty table or a bare mat', () => {
    assert.equal(findRingCv(cv, renderFrame({ camFromMat: topDown, markers: false, paperHalf: 0 })), null);
    assert.equal(findRingCv(cv, renderFrame({ camFromMat: topDown })), null);
});

// A real webcam frame (DroidCam, 1280x720): white printed ring on a dark tablet cover. This print has no
// camera fin, so the ring must be found but no start claimed.
const REAL = new URL('../Frontend/Assets/camera-frame-1280x7202.png', import.meta.url);
test('real frame: the ring is found, and no start is invented without a fin', { skip: !existsSync(REAL) && 'frame not present' }, () => {
    const frame = readPng(REAL);
    const ring = findRingCv(cv, frame);
    assert.ok(ring, 'ring not found');
    assert.ok(Math.hypot(ring.centre.x - 395, ring.centre.y - 370) < 10, `centre ${JSON.stringify(ring.centre)}`);
    const result = calibrateFrame(frame, cvDetector, { expectedRadius: 30, cv });
    assert.equal(result.markerless, true);
    assert.equal(result.ok, false);
    assert.match(result.reason, /^fin-/);
});

// The real 3D-printed plate (4x4 markers, quarter-turned), hand covering marker 2.
const PLATE = new URL('../Frontend/Assets/camera-frame-1280x720.png', import.meta.url);
test('real printed plate: OpenCV reads its 4x4 markers and they fit the PRINTED_MAT layout', { skip: !existsSync(PLATE) && 'frame not present' }, () => {
    useMat(PRINTED_MAT);
    try {
        const detector = createCvMarkerDetector(cv, PRINTED_MAT.dictionary);
        const found = detectMarkers(readPng(PLATE), detector);
        assert.deepEqual(found.map((m) => m.id).sort(), [0, 1, 3]);   // 2 is under the hand
        const plane = homographyFromMarkers(found);
        assert.equal(plane.ok, true, `${plane.reason} (${plane.error?.toFixed(2)} mm)`);
        assert.ok(plane.error < 1, `markers disagree by ${plane.error} mm`);
        detector.delete();
    } finally {
        useMat(PAPER_MAT);
    }
});
