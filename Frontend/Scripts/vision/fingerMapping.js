/* Fingertip (camera pixels) -> place in the sound (0..1). Pure, no DOM, tested with node --test.

   matFromCam maps camera pixels to mat millimetres (top-down, y towards the top of the paper,
   angles counter-clockwise). theta0 is the angle of the fin's straight edge around the ring
   centre, and direction is +1 when the sound runs counter-clockwise seen from above
   (ring the right way up) or -1 when the ring lies upside down. */
import { applyHomography } from './homography.js';

const TAU = 2 * Math.PI;

export const BAND_DEFAULTS = Object.freeze({
    tolerance: 10,      // mm either side of the ring's centre line that still counts as "on the ring"
    hysteresis: 3,      // mm extra before "on" turns into "off", so noise at the edge does not flicker
});

/**
 * @returns {{progress: number, angle: number, distance: number, offset: number, mat: {x, y}} | null}
 *   progress 0..1 (0 = start of the sound), angle in radians from θ0 in the playing direction,
 *   distance from the ring centre (mm) and offset = distance - radius (mm, + is outside the ring).
 */
export function fingerToProgress(point, matFromCam, centre, theta0, direction, radius = NaN) {
    if (!point || !matFromCam) return null;
    const mat = applyHomography(matFromCam, point);
    if (!mat) return null;
    const dx = mat.x - centre.x;
    const dy = mat.y - centre.y;
    const distance = Math.hypot(dx, dy);
    const raw = Math.atan2(dy, dx);
    const angle = ((((direction < 0 ? -1 : 1) * (raw - theta0)) % TAU) + TAU) % TAU;
    return { progress: angle / TAU, angle, distance, offset: distance - radius, mat };
}

/** On/off-the-ring decision with hysteresis. update(offset) returns true while on the ring. */
export class RingBand {
    constructor(options = {}) {
        this.options = { ...BAND_DEFAULTS, ...options };
        this.on = false;
    }
    reset() { this.on = false; }
    update(offset) {
        if (!Number.isFinite(offset)) { this.on = false; return false; }
        const { tolerance, hysteresis } = this.options;
        const limit = this.on ? tolerance + hysteresis : tolerance;
        this.on = Math.abs(offset) <= limit;
        return this.on;
    }
}

/** True when going from progress a to b crossed the start/end seam (e.g. 0.98 -> 0.02) instead of moving across the ring. */
export function crossedSeam(a, b) {
    return Number.isFinite(a) && Number.isFinite(b) && Math.abs(b - a) > 0.5;
}
