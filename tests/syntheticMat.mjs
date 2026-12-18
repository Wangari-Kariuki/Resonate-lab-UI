// Draws a fake camera frame of the calibration mat with a ring on it, for the vision tests.
// Everything is computed per pixel through a homography, so the view can be slanted like a real camera.
import { createRequire } from 'node:module';
import { applyHomography, invertHomography } from '../Frontend/Scripts/vision/homography.js';
import { MAT, PAPER_MAT, markerCentreMm, useMat } from '../Frontend/Scripts/vision/mat.js';

// The synthetic frames show the paper mat (6x6 markers js-aruco2 can draw and read). Every test file
// imports this module, so this also selects the paper mat for the code under test.
useMat(PAPER_MAT);

const require = createRequire(import.meta.url);
export const AR = require('js-aruco2').AR ?? require('js-aruco2/src/aruco.js').AR;

const dictionary = new AR.Dictionary(MAT.dictionary);
const TAU = 2 * Math.PI;

/** Marker cell colour at mat point, or null if the point is not on a marker. true = black. */
function markerInk(x, y) {
    const cells = dictionary.markSize;               // 8 for 6x6 bits + black border
    for (const { id } of MAT.markers) {
        const c = markerCentreMm(id);
        const h = MAT.markerSize / 2;
        const u = (x - (c.x - h)) / MAT.markerSize;   // 0..1 left to right
        const v = ((c.y + h) - y) / MAT.markerSize;   // 0..1 top to bottom
        if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
        const cx = Math.floor(u * cells), cy = Math.floor(v * cells);
        if (cx === 0 || cy === 0 || cx === cells - 1 || cy === cells - 1) return true;
        const bits = dictionary.codeList[id];
        return bits[(cy - 1) * (cells - 2) + (cx - 1)] !== '1';
    }
    return null;
}

/**
 * A ring like audio_ring_to_stl.py makes, seen from above, in mat mm.
 * theta0: angle of the fin's straight edge; direction: +1 counter-clockwise (right way up), -1 flipped.
 */
export function makeRing({ centre = { x: 0, y: 0 }, radius = 30, theta0 = 0, direction = 1, tube = (p) => 1.2 + 2 * Math.abs(Math.sin(p * 9)) } = {}) {
    const peak = 3.2;
    const rTip = radius + peak + 0.2 * radius;
    const alpha = Math.min(1.5 * (rTip - radius) / radius, 0.8 * Math.acos(radius / rTip));
    // fin outline in the ring's own frame (time runs counter-clockwise from +x)
    const outline = [{ x: rTip, y: 0 }];
    for (let i = 0; i <= 16; i++) {
        const a = alpha - (alpha * i) / 16;
        outline.push({ x: radius * Math.cos(a), y: radius * Math.sin(a) });
    }
    const inPolygon = (p) => {
        let inside = false;
        for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
            const a = outline[i], b = outline[j];
            if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
        }
        return inside;
    };
    return (x, y) => {
        const dx = x - centre.x, dy = y - centre.y;
        // into the ring's own frame: undo θ0, then mirror if flipped
        const ang = Math.atan2(dy, dx) - theta0;
        const d = Math.hypot(dx, dy);
        const local = { x: d * Math.cos(ang), y: direction * d * Math.sin(ang) };
        const p = ((Math.atan2(local.y, local.x) % TAU) + TAU) % TAU / TAU;
        if (Math.abs(d - radius) <= tube(p)) return true;
        return inPolygon(local);
    };
}

/** RGBA frame {width, height, data} of the mat (and ring) through camFromMat. */
export function renderFrame({ width = 960, height = 720, camFromMat, ring = null, ringColour = [200, 40, 40], shade = 235, markers = true, paperHalf = 105, tableColour = [90, 80, 70] }) {
    const matFromCam = invertHomography(camFromMat);
    const data = new Uint8ClampedArray(width * height * 4);
    for (let py = 0; py < height; py++) {
        for (let px = 0; px < width; px++) {
            const m = applyHomography(matFromCam, { x: px + 0.5, y: py + 0.5 });
            let rgb = tableColour;                                    // table
            if (m && Math.abs(m.x) <= paperHalf && Math.abs(m.y) <= paperHalf) {
                rgb = [shade, shade, shade];                          // paper
                const ink = markers ? markerInk(m.x, m.y) : null;
                if (ink === true) rgb = [20, 20, 20];
                else if (ring && ring(m.x, m.y)) rgb = ringColour;
                else if (markers && MAT.guideDiameters.some((dia) => Math.abs(Math.hypot(m.x, m.y) - dia / 2) < 0.15)) rgb = [200, 200, 200];
            } else if (m && ring && ring(m.x, m.y)) {
                rgb = ringColour;                                     // ring straight on the table
            }
            const i = (py * width + px) * 4;
            data[i] = rgb[0]; data[i + 1] = rgb[1]; data[i + 2] = rgb[2]; data[i + 3] = 255;
        }
    }
    return { width, height, data };
}
