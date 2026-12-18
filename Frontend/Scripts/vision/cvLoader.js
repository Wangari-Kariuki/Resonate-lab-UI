/* Loads OpenCV.js (copied to /vendor/opencv by `npm run setup:vision`, about 10 MB) once per page or worker.
   OpenCV.js is a UMD script that sets `cv`. On a page it is added with a <script> tag; in a worker (no document)
   it is fetched and run in the worker's global scope, which is what a <script> tag would do.

   The `cv` object it sets is "thenable" until its WebAssembly is ready. Its `then` is removed before it is
   returned, otherwise awaiting it would never finish (a promise resolved with a thenable waits on it again). */
const OPENCV_URL = '/vendor/opencv/opencv.js';
let cvPromise = null;

/** Resolve a freshly loaded OpenCV module object once its WebAssembly runtime is ready. */
export function whenCvReady(module) {
    return new Promise((resolve) => {
        const done = (cv) => {
            if (typeof cv.then === 'function') delete cv.then;
            resolve(cv);
        };
        if (module.Mat) done(module);
        else if (typeof module.then === 'function') module.then(done);
        else module.onRuntimeInitialized = () => done(module);
    });
}

async function runScript(src) {
    if (typeof document !== 'undefined') {
        await new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = src;
            script.async = true;
            script.onload = resolve;
            script.onerror = () => reject(new Error(`Could not load ${src}. Run npm run setup:vision.`));
            document.head.appendChild(script);
        });
        return;
    }
    const response = await fetch(src);
    if (!response.ok) throw new Error(`Could not load ${src}. Run npm run setup:vision.`);
    (0, eval)(await response.text());   // indirect eval: global scope, like a <script> tag
}

export function loadOpenCv() {
    if (!cvPromise) {
        cvPromise = (async () => {
            if (!globalThis.cv) await runScript(OPENCV_URL);
            if (!globalThis.cv) throw new Error('OpenCV.js did not load');
            return whenCvReady(globalThis.cv);
        })();
        cvPromise.catch(() => { cvPromise = null; });
    }
    return cvPromise;
}
