/* One Euro filter (Casiez, Roussel & Vogel, CHI 2012): smooths a noisy signal with little lag.
   Slow movement -> heavy smoothing (no jitter); fast movement -> light smoothing (no lag).
   Tuning: lower minCutoff = less jitter when still; higher beta = less lag when moving fast.
   Defaults are for positions in video pixels (about 640-1280 wide). */

export const ONE_EURO_DEFAULTS = Object.freeze({
    minCutoff: 1.5,   // Hz
    beta: 0.01,       // how much the cutoff rises with speed (per pixel/second)
    dCutoff: 1.0,     // Hz, smoothing of the speed estimate
});

function alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
}

export class OneEuroFilter {
    constructor(options = {}) {
        this.options = { ...ONE_EURO_DEFAULTS, ...options };
        this.reset();
    }

    reset() {
        this.x = null;      // last filtered value
        this.dx = 0;        // last filtered speed
        this.t = null;      // last time (seconds)
    }

    /** @param {number} value  @param {number} t time in seconds */
    filter(value, t) {
        if (this.x === null || this.t === null || t <= this.t) {
            this.x = value;
            this.t = t;
            this.dx = 0;
            return value;
        }
        const { minCutoff, beta, dCutoff } = this.options;
        const dt = t - this.t;
        const rawSpeed = (value - this.x) / dt;
        this.dx += alpha(dCutoff, dt) * (rawSpeed - this.dx);
        const cutoff = minCutoff + beta * Math.abs(this.dx);
        this.x += alpha(cutoff, dt) * (value - this.x);
        this.t = t;
        return this.x;
    }
}

/** Filters an {x, y} point with one One Euro filter per axis. */
export class PointFilter {
    constructor(options = {}) {
        this.fx = new OneEuroFilter(options);
        this.fy = new OneEuroFilter(options);
    }
    reset() { this.fx.reset(); this.fy.reset(); }
    filter({ x, y }, t) { return { x: this.fx.filter(x, t), y: this.fy.filter(y, t) }; }
}
