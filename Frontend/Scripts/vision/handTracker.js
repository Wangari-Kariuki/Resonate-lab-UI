/* Fingertip tracking with MediaPipe HandLandmarker. Everything runs in this browser tab:
   video frames are never uploaded. WASM and model are served by this app (npm run setup:vision). */
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { PointFilter } from './oneEuroFilter.js';

const WASM_PATH = '/vendor/mediapipe/wasm';
const MODEL_PATH = '/models/hand_landmarker.task';
export const INDEX_FINGERTIP = 8;

let landmarkerPromise = null;   // the model is loaded once per page and shared

function loadLandmarker() {
    if (!landmarkerPromise) {
        landmarkerPromise = (async () => {
            const fileset = await FilesetResolver.forVisionTasks(WASM_PATH);
            const options = (delegate) => ({
                baseOptions: { modelAssetPath: MODEL_PATH, delegate },
                runningMode: 'VIDEO',
                numHands: 1,
                minHandDetectionConfidence: 0.5,
                minHandPresenceConfidence: 0.5,
                minTrackingConfidence: 0.5,
            });
            try {
                return await HandLandmarker.createFromOptions(fileset, options('GPU'));
            } catch (error) {
                console.warn('GPU hand tracking unavailable, using CPU:', error);
                return HandLandmarker.createFromOptions(fileset, options('CPU'));
            }
        })();
        landmarkerPromise.catch(() => { landmarkerPromise = null; });   // allow a retry
    }
    return landmarkerPromise;
}

/** A friendly sentence for a getUserMedia / model loading error. */
export function cameraErrorMessage(error) {
    // Embedded previews (for example the VS Code built-in browser) block the camera for the page they show.
    if (window.self !== window.top && ['NotAllowedError', 'SecurityError', 'NotFoundError'].includes(error?.name)) {
        return 'This page is shown inside another app (such as the VS Code preview), which does not allow the camera. Open the page in Chrome, Edge or Firefox instead.';
    }
    switch (error?.name) {
        case 'NotAllowedError':
        case 'SecurityError':
            return 'Camera permission was not given. To use Follow my finger, allow the camera for this site in your browser settings, then try again.';
        case 'NotFoundError':
        case 'OverconstrainedError':
            return 'No camera was found. Connect a camera and try again.';
        case 'NotReadableError':
            return 'The camera is being used by another app. Close that app and try again.';
        default:
            return 'The camera or hand tracking could not start. Try again, or use the slider instead.';
    }
}

export class HandTracker {
    /**
     * @param {object} options
     * @param {HTMLVideoElement} options.video   element that shows the camera (muted, playsinline)
     * @param {(frame: object) => void} options.onFrame  called for every processed frame
     * @param {object} [options.filter]  One Euro options (minCutoff, beta, dCutoff)
     */
    constructor({ video, onFrame, filter = {} }) {
        this.video = video;
        this.onFrame = onFrame;
        this.smoother = new PointFilter(filter);
        this.stream = null;
        this.landmarker = null;
        this.running = false;
        this.handle = 0;
        this.lastVideoTime = -1;
        this.lastTimestamp = 0;
        this.fps = 0;
        this.frameTimes = [];
    }

    get usesFrameCallback() { return 'requestVideoFrameCallback' in HTMLVideoElement.prototype; }

    /** Ask for the camera and start tracking. Call from a user action. Throws on failure (see cameraErrorMessage). */
    async start() {
        if (this.running) return;
        if (!navigator.mediaDevices?.getUserMedia) {
            throw Object.assign(new Error('getUserMedia not supported'), { name: 'NotFoundError' });
        }
        const [landmarker, stream] = await Promise.all([
            loadLandmarker(),
            navigator.mediaDevices.getUserMedia({
                audio: false,
                video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'environment' },
            }),
        ]);
        this.landmarker = landmarker;
        this.stream = stream;
        this.video.srcObject = stream;
        await this.video.play();
        this.smoother.reset();
        this.running = true;
        this._next();
    }

    /** Stop tracking and turn the camera off (camera light goes out). */
    stop() {
        this.running = false;
        if (this.handle) {
            if (this.usesFrameCallback) this.video.cancelVideoFrameCallback(this.handle);
            else cancelAnimationFrame(this.handle);
        }
        this.handle = 0;
        this.stream?.getTracks().forEach((track) => track.stop());
        this.stream = null;
        this.video.pause();
        this.video.srcObject = null;
        this.lastVideoTime = -1;
        this.frameTimes = [];
        this.fps = 0;
    }

    _next() {
        if (!this.running) return;
        this.handle = this.usesFrameCallback
            ? this.video.requestVideoFrameCallback((now, meta) => this._process(now, meta))
            : requestAnimationFrame((now) => this._process(now, null));
    }

    _process(now, meta) {
        if (!this.running) return;
        const video = this.video;
        // Without requestVideoFrameCallback, skip animation frames that show the same video frame.
        if (!meta && video.currentTime === this.lastVideoTime) { this._next(); return; }
        this.lastVideoTime = video.currentTime;

        // When the browser reports it, captureTime is when the camera took the frame (for latency).
        const capturedAt = meta?.captureTime ?? now;
        const timestamp = Math.max(this.lastTimestamp + 1, performance.now());   // must increase
        this.lastTimestamp = timestamp;

        let result = null;
        try {
            result = this.landmarker.detectForVideo(video, timestamp);
        } catch (error) {
            console.error('Hand tracking failed on a frame:', error);
        }
        const detectedAt = performance.now();
        this._countFrame(detectedAt);

        const width = video.videoWidth;
        const height = video.videoHeight;
        const hand = result?.landmarks?.[0];
        let tip = null;
        let rawTip = null;
        if (hand) {
            const p = hand[INDEX_FINGERTIP];
            rawTip = { x: p.x * width, y: p.y * height };
            tip = this.smoother.filter(rawTip, detectedAt / 1000);
        } else {
            this.smoother.reset();   // do not smooth from an old position when the hand comes back
        }

        this.onFrame?.({
            detected: Boolean(hand),
            tip,                     // smoothed index fingertip, video pixels
            rawTip,
            handedness: result?.handedness?.[0]?.[0]?.categoryName ?? null,
            width,
            height,
            capturedAt,              // performance.now() time of capture (or callback time)
            detectedAt,
            fps: this.fps,
        });
        this._next();
    }

    _countFrame(t) {
        this.frameTimes.push(t);
        while (this.frameTimes.length && t - this.frameTimes[0] > 1000) this.frameTimes.shift();
        this.fps = this.frameTimes.length;
    }
}
