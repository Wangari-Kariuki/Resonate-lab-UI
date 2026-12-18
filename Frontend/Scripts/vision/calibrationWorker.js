/* Calibration off the main thread. Finding the mat and the ring takes 30-120 ms per frame, which would
   otherwise stall hand tracking (same thread) and make the fingertip lag. Messages:
     in:  { id, image: {width, height, data: Uint8ClampedArray}, options }   (options as calibrateFrame)
     out: { id, result } or { id, error }

   OpenCV.js reads the mat's corner markers and finds the ring. If OpenCV cannot load, js-aruco2 reads
   the markers and the plain-JS search finds the ring, as before. */
import { calibrateFrame } from './calibration.js';
import { getVisionTools } from './visionTools.js';

self.onmessage = async ({ data: { id, image, options = {} } }) => {
    try {
        // A no-mat re-check needs no marker detector, only OpenCV (if it loads)
        const needMarkers = !(options.markerless && !options.view);
        const { cv, detector } = await getVisionTools({ needMarkers });
        self.postMessage({ id, result: calibrateFrame(image, detector, { ...options, cv }) });
    } catch (error) {
        self.postMessage({ id, error: error?.message ?? String(error) });
    }
};
