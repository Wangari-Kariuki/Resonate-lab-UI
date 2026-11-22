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
    calibrateFrame, clearCalibration, grabFrame, homographyFromClicks, isComplete,
    loadAruco, loadCalibration, ringFromCameraClicks, saveCalibration, viewShift,
} from './calibration.js';
import { MAT } from './mat.js';

export const FOLLOW_DEFAULTS = Object.freeze({
    handLostGrace: 250,     // ms without a hand before the sound fades out
    offRingGrace: 120,      // ms off the ring before the sound fades out (ignores single noisy frames)
    recheckEvery: 3000,     // ms between automatic mat/ring checks while no hand is in view
    recheckAfterHand: 1000, // ms the hand must be gone before checking (the arm may cover the mat)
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
        this.detector = null;
        this.status = { camera: 'off', hand: 'none', ring: 'off', calibrated: isComplete(this.calibration), needsHelper: false };
        this.lastHandAt = -Infinity;
        this.offRingSince = null;
        this.lastProgress = NaN;
        this.lastCheck = 0;
        this.checking = false;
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
        this._set({ camera: 'on', hand: 'none' });
        loadAruco().then((AR) => { this.detector = new AR.Detector({ dictionaryName: MAT.dictionary }); })
            .catch((error) => console.warn('Marker detection unavailable:', error));
    }

    /** Camera off, sound off. */
    stop() {
        this.tracker.stop();
        this.scrubber.stop();
        this.band.reset();
        this.offRingSince = null;
        this.lastProgress = NaN;
        this.pendingChange = null;
        this._set({ camera: 'off', hand: 'none', ring: 'off' });
    }

    /** Average capture-to-setPosition time of the last frames, in ms (computervision.md Step 7). */
    get latency() {
        return this.latencies.length ? this.latencies.reduce((a, b) => a + b, 0) / this.latencies.length : NaN;
    }

    /* ---------- Calibration (helper) ---------- */

    async _ensureDetector() {
        if (!this.detector) {
            const AR = await loadAruco();
            this.detector = new AR.Detector({ dictionaryName: MAT.dictionary });
        }
        return this.detector;
    }

    /** Find the mat, ring, start and direction in the current frame. Saves and returns the result when it works. */
    async calibrateNow() {
        const detector = await this._ensureDetector();
        const image = grabFrame(this.video);
        if (!image) return { ok: false, reason: 'no-frame' };
        const result = calibrateFrame(image, detector, { expectedRadius: this.expectedRadius() });
        if (result.ok) this._accept(result);
        else if (result.matFromCam) this.view = { matFromCam: result.matFromCam, camFromMat: result.camFromMat, markerIds: result.markerIds, error: result.markerError, ok: true, frameWidth: image.width, frameHeight: image.height };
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
        const detector = await this._ensureDetector();
        const image = grabFrame(this.video);
        if (!image) return { ok: false, reason: 'no-frame' };
        const result = calibrateFrame(image, detector, { expectedRadius: this.expectedRadius(), view });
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
        this._set({ calibrated: true, needsHelper: false });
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
        if (frame.tip && isComplete(c)) {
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

        if (!frame.detected && now - this.lastHandAt > this.options.recheckAfterHand && now - this.lastCheck > this.options.recheckEvery) {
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

    // While no hand is in view: has the camera or the ring moved? Update only on two agreeing checks.
    _recheck() {
        if (this.checking || !this.detector || !isComplete(this.calibration)) return;
        this.checking = true;
        try {
            const image = grabFrame(this.video);
            if (!image || image.width !== this.calibration.frameWidth) return;
            const result = calibrateFrame(image, this.detector, { expectedRadius: this.calibration.radius });
            if (!result.matFromCam) return;                  // mat covered or out of view: keep what we have
            const c = this.calibration;
            const moved = viewShift(c.camFromMat, result.camFromMat) > this.options.moveThreshold;
            if (!result.ok) {
                // The mat is visible but the ring or fin is not where it was: only a helper can fix that.
                if (moved || result.reason === 'ring-not-found') this._set({ needsHelper: true });
                return;
            }
            const turned = Math.abs(Math.atan2(Math.sin(result.theta0 - c.theta0), Math.cos(result.theta0 - c.theta0)));
            const changed = moved
                || Math.hypot(result.centre.x - c.centre.x, result.centre.y - c.centre.y) > this.options.ringMoveMm
                || turned > this.options.ringTurn
                || result.direction !== c.direction;
            if (!changed) { this.pendingChange = null; if (this.status.needsHelper) this._set({ needsHelper: false }); return; }
            const p = this.pendingChange;
            const agrees = p && p.direction === result.direction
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
