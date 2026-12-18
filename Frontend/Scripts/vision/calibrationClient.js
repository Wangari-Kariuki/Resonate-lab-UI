/* Runs calibrateFrame in a Web Worker (calibrationWorker.js) so hand tracking keeps its frame rate.
   If the worker cannot start, the same work runs on the main thread, as before. */
import { calibrateFrame } from './calibration.js';
import { getVisionTools } from './visionTools.js';

export class CalibrationClient {
    constructor() {
        this.worker = null;
        this.pending = new Map();
        this.nextId = 1;
        try {
            this.worker = new Worker(new URL('./calibrationWorker.js', import.meta.url), { type: 'module' });
            this.worker.onmessage = ({ data }) => this._settle(data);
            this.worker.onerror = (event) => {
                console.warn('Calibration worker failed; calibrating on the main thread instead:', event.message ?? event);
                this._dropWorker();
            };
        } catch (error) {
            console.warn('Calibration worker unavailable; calibrating on the main thread instead:', error);
        }
    }

    /**
     * calibrateFrame(image, detector, options), off the main thread when possible.
     * The image's pixel buffer is handed to the worker, so do not use `image` afterwards.
     */
    run(image, options = {}) {
        if (!this.worker) return this._runHere(image, options);
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject, image, options });
            const { width, height, data } = image;
            this.worker.postMessage({ id, image: { width, height, data }, options }, [data.buffer]);
        });
    }

    terminate() {
        this.worker?.terminate();
        this.worker = null;
        for (const { reject } of this.pending.values()) reject(new Error('Calibration stopped'));
        this.pending.clear();
    }

    _settle({ id, result, error }) {
        const job = this.pending.get(id);
        if (!job) return;
        this.pending.delete(id);
        if (error) job.reject(new Error(error));
        else job.resolve(result);
    }

    // The worker died (for example a blocked module worker): pending jobs lost their pixels, so they fail.
    _dropWorker() {
        this.worker?.terminate();
        this.worker = null;
        for (const { reject } of this.pending.values()) reject(new Error('Calibration worker stopped'));
        this.pending.clear();
    }

    async _runHere(image, options) {
        const { cv, detector } = await getVisionTools({ needMarkers: !(options.markerless && !options.view) });
        return calibrateFrame(image, detector, { ...options, cv });
    }
}
