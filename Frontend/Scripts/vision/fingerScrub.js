/* Follow my finger: fingertip -> place in the sound -> granular scrubber (computervision.md Step 5).

   Per camera frame: HandTracker gives the smoothed index fingertip, the saved calibration turns it
   into a top-down angle around the ring, and the scrubber plays that moment of the sound.
   - Off the ring (outside a band around its centre line): the sound fades out.
   - Crossing the start/end seam: a short dip so the jump does not click.
   - Hand lost: 250 ms grace, then the sound fades out.
   - While no hand is in view, the mat and ring are checked again every few seconds, so a bumped
     camera or a moved ring fixes itself without a helper.
   Everything runs in this tab; no frames leave the computer.

   Events (EventTarget): 'status' {detail: status} only when something changes,
   'frame' {detail: {frame, mapped, onRing}} every frame (for the on-screen torus and the overlay). */
import { HandTracker } from './handTracker.js';
import { crossedSeam, fingerToProgress, RingBand } from './fingerMapping.js';
import {
    clearCalibration, grabFrame, homographyFromClicks, isComplete,
    loadCalibration, ringFromCameraClicks, saveCalibration, toFullSize, viewShift,
} from './calibration.js';
import { CalibrationClient } from './calibrationClient.js';

export const FOLLOW_DEFAULTS = Object.freeze({
    handLostGrace: 250,     // ms without a hand before the sound fades out
    offRingGrace: 120,      // ms off the ring before the sound fades out (ignores single noisy frames)
    recheckEvery: 3000,     // ms between automatic mat/ring checks while no hand is in view
    recheckEveryMarkerless: 1000, // without the mat the ring itself is the reference, so check it more often
    recheckScaleMarkerless: 0.5,  // no-mat re-checks look at a half-size frame (the ring is large; 4x fewer pixels)
    recheckAfterHand: 1000, // ms the hand must be gone before checking (the arm may cover the mat)
    startupRetry: 500,      // ms between fresh looks for the mat/ring after the camera starts
    startupTries: 6,        // fresh looks before falling back to the slower background checks
    moveThreshold: 6,       // camera pixels the mat may shift before the view is updated
    ringMoveMm: 3,          // mm the ring centre may move before it is updated
    ringTurn: 0.06,         // radians θ0 may change before it is updated (~3.5°)
});

export class FingerScrub extends EventTarget {
    /**
     * @param {object} options
     * @param {HTMLVideoElement} options.video
     * @param {import('../audio/granularScrubber.js').GranularScrubber} options.scrubber  already loaded with the sound
     * @param {() => number|undefined} [options.expectedRadius]  ring centre-line radius in mm, if known
     * @param {object} [options.band]  RingBand options (tolerance, hysteresis in mm)
     */
    constructor({ video, scrubber, expectedRadius = () => undefined, band = {}, ...rest } = {}) {
        super();
        this.options = { ...FOLLOW_DEFAULTS, ...rest };
        this.video = video;
        this.scrubber = scrubber;
        this.expectedRadius = expectedRadius;
        this.band = new RingBand(band);
        this.tracker = new HandTracker({ video, onFrame: (frame) => this._onFrame(frame) });
        this.calibration = loadCalibration();
        this.calibrator = new CalibrationClient();   // mat/ring finding runs in a worker, not in the frame loop
        this.status = { camera: 'off', hand: 'none', ring: 'off', calibrated: isComplete(this.calibration), needsHelper: false, confirmed: false };
        // confirmed: the saved calibration has been seen to match the camera since it was turned on
        this.lastHandAt = -Infinity;
        this.offRingSince = null;
        this.lastProgress = NaN;
        this.lastCheck = 0;
        this.checking = false;
        this.startupCheck = false;   // look for the mat/ring as soon as the camera starts
        this.startupTries = 0;
        this.lastStartupTry = -Infinity;
        this.pendingChange = null;   // an automatic update must be seen twice before it replaces the saved one
        this.latencies = [];
    }

    get running() { return this.tracker.running; }

    /** Turn the camera on and start following. Call from a user action. Throws camera errors. */
    async start() {
        this._set({ camera: 'starting' });
        try {
            await this.tracker.start();
        } catch (error) {
            this._set({ camera: 'off' });
            throw error;
        }
        // The saved calibration may be from another day, camera or ring position: look again straight away
        this.startupCheck = true;
        this.startupTries = 0;
        this.lastStartupTry = -Infinity;
        this._set({ camera: 'on', hand: 'none', confirmed: false });
    }

    /** Camera off, sound off. */
    stop() {
        this.tracker.stop();
        this.scrubber.stop();
        this.band.reset();
        this.offRingSince = null;
        this.lastProgress = NaN;
        this.pendingChange = null;
        this.startupCheck = false;
        this._set({ camera: 'off', hand: 'none', ring: 'off', confirmed: false });
    }

    /** Average capture-to-setPosition time of the last frames, in ms (computervision.md Step 7). */
    get latency() {
        return this.latencies.length ? this.latencies.reduce((a, b) => a + b, 0) / this.latencies.length : NaN;
    }

    /* ---------- Calibration (helper) ---------- */

    /** Find the mat, ring, start and direction in the current frame. Saves and returns the result when it works. */
    async calibrateNow() {
        const image = grabFrame(this.video);
        if (!image) return { ok: false, reason: 'no-frame' };
        const { width, height } = image;
        const result = await this.calibrator.run(image, { expectedRadius: this.expectedRadius() });
        if (result.ok) this._accept(result);
        else if (result.matFromCam) this.view = { matFromCam: result.matFromCam, camFromMat: result.camFromMat, markerIds: result.markerIds, error: result.markerError, ok: true, frameWidth: width, frameHeight: height };
        return result;
    }

    /** Fallback: the helper clicked the 4 marker centres (camera pixels, top left first, clockwise). */
    setMatFromClicks(clicks) {
        const plane = homographyFromClicks(clicks);
        if (plane.ok) this.view = { ...plane, frameWidth: this.video.videoWidth, frameHeight: this.video.videoHeight };
        return plane;
    }

    /** The mat view to use for ring clicks: the one just found, else the saved one. */
    get currentView() {
        return this.view ?? (this.calibration && { ok: true, matFromCam: this.calibration.matFromCam, camFromMat: this.calibration.camFromMat });
    }

    /** Fallback: the helper clicked the ring centre, the start of the sound, and a point a bit further along. */
    setRingFromClicks(clicks) {
        const view = this.currentView;
        if (!view) return { ok: false, reason: 'markers-not-found', markerIds: [] };
        const ring = ringFromCameraClicks(view.matFromCam, clicks);
        if (ring.ok) {
            this._accept({ ...ring, matFromCam: view.matFromCam, camFromMat: view.camFromMat, frameWidth: this.video.videoWidth, frameHeight: this.video.videoHeight });
        }
        return ring;
    }

    /** If automatic detection only found the mat, let the helper try the ring again with this view. */
    async findRingAgain() {
        const view = this.currentView;
        if (!view) return this.calibrateNow();
        const image = grabFrame(this.video);
        if (!image) return { ok: false, reason: 'no-frame' };
        const result = await this.calibrator.run(image, { expectedRadius: this.expectedRadius(), view: { ok: view.ok, matFromCam: view.matFromCam, camFromMat: view.camFromMat, markerIds: view.markerIds, error: view.error } });
        if (result.ok) this._accept(result);
        return result;
    }

    forgetCalibration() {
        clearCalibration();
        this.calibration = null;
        this.view = null;
        this.scrubber.stop();
        this._set({ calibrated: false, ring: 'off' });
    }

    _accept(result) {
        this.calibration = saveCalibration(result);
        this.view = null;
        this.pendingChange = null;
        this.band.reset();
        this.startupCheck = false;
        this._set({ calibrated: true, needsHelper: false, confirmed: true });
    }

    /* ---------- Per frame ---------- */

    _onFrame(frame) {
        const now = frame.detectedAt;
        if (frame.detected) {
            this.lastHandAt = now;
            if (this.status.hand !== 'found') this._set({ hand: 'found' });
        } else if (this.status.hand === 'found' && now - this.lastHandAt > this.options.handLostGrace) {
            this._set({ hand: 'lost', ring: 'off' });
            this.scrubber.stop();
            this.band.reset();
        }

        const c = this.calibration;
        let mapped = null;
        let onRing = false;
        // Only a calibration the camera has confirmed since it was turned on may drive the sound:
        // a saved one from earlier says nothing about whether the ring is there now.
        const usable = isComplete(c) && this.status.confirmed && !this.status.needsHelper;
        if (!usable && this.status.ring === 'on') {
            this.scrubber.stop();
            this.lastProgress = NaN;
            this._set({ ring: 'off' });
        }
        if (frame.tip && usable) {
            mapped = fingerToProgress(this._scaleToCalibration(frame.tip, frame), c.matFromCam, c.centre, c.theta0, c.direction, c.radius);
            onRing = Boolean(mapped) && this.band.update(mapped.offset);
            if (onRing) {
                this.offRingSince = null;
                if (this.scrubber.active && crossedSeam(this.lastProgress, mapped.progress)) this.scrubber.duck();
                this.scrubber.setPosition(mapped.progress);
                if (!this.scrubber.active) this.scrubber.start();
                this.lastProgress = mapped.progress;
                this.latencies.push(performance.now() - frame.capturedAt);
                if (this.latencies.length > 60) this.latencies.shift();
                if (this.status.ring !== 'on') this._set({ ring: 'on' });
            } else if (this.status.ring === 'on') {
                this.offRingSince ??= now;
                if (now - this.offRingSince > this.options.offRingGrace) {
                    this.scrubber.stop();
                    this.lastProgress = NaN;
                    this._set({ ring: 'off' });
                }
            }
        }
        this.dispatchEvent(new CustomEvent('frame', { detail: { frame, mapped, onRing } }));

        if (this.startupCheck) {
            if (!frame.detected && !this.checking && now - this.lastStartupTry > this.options.startupRetry) {
                this.lastStartupTry = now;
                this._startupLook();
            }
        } else if (!frame.detected && now - this.lastHandAt > this.options.recheckAfterHand && now - this.lastCheck > this._recheckInterval()) {
            this.lastCheck = now;
            this._recheck();
        }
    }

    // The calibration was made at one video size; if the camera now gives another, scale the point to match.
    _scaleToCalibration(tip, frame) {
        const c = this.calibration;
        if (!c.frameWidth || !frame.width || (c.frameWidth === frame.width && c.frameHeight === frame.height)) return tip;
        return { x: (tip.x * c.frameWidth) / frame.width, y: (tip.y * c.frameHeight) / frame.height };
    }

    // Right after the camera starts: a full calibration (mat, or the ring on its own), accepted on the first success.
    async _startupLook() {
        if (this.checking) return;
        this.checking = true;
        const c = this.calibration;
        try {
            const image = grabFrame(this.video);
            if (!image) return;
            const result = await this.calibrator.run(image, { expectedRadius: this.expectedRadius() ?? c?.radius });
            if (!this.running || !this.startupCheck || this.calibration !== c) return;
            if (result.ok) {
                this._accept({ ...result, method: 'auto-start' });
                return;
            }
            if (++this.startupTries < this.options.startupTries) return;
            // Not found in ~3 s: the saved setup is not used. Background checks carry on and bring it back
            // if the ring turns up where it was; otherwise the helper calibrates again.
            this.startupCheck = false;
            if (c) this._set({ needsHelper: true, confirmed: false });
        } catch (error) {
            console.warn('Startup calibration check failed:', error);
        } finally {
            this.checking = false;
        }
    }

    _recheckInterval() {
        return this.calibration?.markerless ? this.options.recheckEveryMarkerless : this.options.recheckEvery;
    }

    // While no hand is in view: has the camera or the ring moved? Update only on two agreeing checks.
    // Runs in the calibration worker; only the frame copy happens here (at half size without the mat).
    async _recheck() {
        const c = this.calibration;
        if (this.checking || !isComplete(c)) return;
        if (this.video.videoWidth !== c.frameWidth || this.video.videoHeight !== c.frameHeight) return;
        this.checking = true;
        try {
            const scale = c.markerless ? this.options.recheckScaleMarkerless : 1;
            const image = grabFrame(this.video, scale);
            if (!image) return;
            const f = c.frameWidth / image.width;
            const found = await this.calibrator.run(image, { expectedRadius: c.radius, markerless: Boolean(c.markerless) });
            // The helper may have recalibrated, or the camera stopped, while the worker was busy
            if (this.calibration !== c || !this.running) return;
            const result = toFullSize(found, f, c.frameWidth, c.frameHeight);
            if (!result.matFromCam) {
                // With the mat: it is covered or out of view, so keep what we have.
                // Without the mat the ring is the only reference: not seeing it means the saved ring is stale.
                if (c.markerless) { this.pendingChange = null; this._set({ needsHelper: true, confirmed: false }); }
                return;
            }
            const moved = viewShift(c.camFromMat, result.camFromMat) > this.options.moveThreshold;
            if (!result.ok) {
                // The mat is visible but the ring or fin is not where it was: only a helper can fix that.
                if (moved || result.reason === 'ring-not-found') this._set({ needsHelper: true, confirmed: false });
                return;
            }
            const turned = Math.abs(Math.atan2(Math.sin(result.theta0 - c.theta0), Math.cos(result.theta0 - c.theta0)));
            const changed = moved
                || Math.hypot(result.centre.x - c.centre.x, result.centre.y - c.centre.y) > this.options.ringMoveMm
                || turned > this.options.ringTurn
                || result.direction !== c.direction;
            if (!changed) { this.pendingChange = null; this._set({ needsHelper: false, confirmed: true }); return; }
            const p = this.pendingChange;
            // Without the mat each check has its own ring-centred view, so compare the views too, not just the centres.
            const agrees = p && p.direction === result.direction
                && viewShift(p.camFromMat, result.camFromMat) <= this.options.moveThreshold
                && Math.hypot(p.centre.x - result.centre.x, p.centre.y - result.centre.y) < this.options.ringMoveMm
                && Math.abs(Math.atan2(Math.sin(p.theta0 - result.theta0), Math.cos(p.theta0 - result.theta0))) < this.options.ringTurn;
            if (agrees) {
                this._accept({ ...result, method: 'auto-update' });
                this.dispatchEvent(new CustomEvent('recalibrated', { detail: { cameraMoved: moved } }));
            } else {
                this.pendingChange = result;
            }
        } catch (error) {
            console.warn('Automatic calibration check failed:', error);
        } finally {
            this.checking = false;
        }
    }

    _set(partial) {
        const changed = Object.keys(partial).filter((k) => this.status[k] !== partial[k]);
        if (!changed.length) return;
        this.status = { ...this.status, ...partial };
        this.dispatchEvent(new CustomEvent('status', { detail: { ...this.status, changed } }));
    }
}
