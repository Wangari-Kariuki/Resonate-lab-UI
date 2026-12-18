/* The detectors calibration uses, loaded once per page or worker: OpenCV.js (markers and ring) when it
   loads, otherwise js-aruco2 (markers) and the plain-JS ring search. */
import { loadAruco } from './calibration.js';
import { loadOpenCv } from './cvLoader.js';
import { createCvMarkerDetector } from './cvMarkers.js';
import { MAT } from './mat.js';

let cvState = null;         // Promise<cv | null>
let markerDetector = null;  // Promise<detector>

function getCv() {
    cvState ??= loadOpenCv().catch((error) => {
        console.warn('OpenCV.js unavailable; using js-aruco2 and the plain ring search:', error);
        return null;
    });
    return cvState;
}

async function makeMarkerDetector(cv) {
    if (cv) {
        try {
            return createCvMarkerDetector(cv, MAT.dictionary);
        } catch (error) {
            console.warn('OpenCV marker detection unavailable; using js-aruco2:', error);
        }
    }
    if (!MAT.jsAruco) {
        // js-aruco2 has no 4x4 dictionary: without OpenCV only the ring-on-its-own search is left
        console.warn(`The ${MAT.name} needs OpenCV to read its markers; looking for the ring on its own instead.`);
        return null;
    }
    const AR = await loadAruco();
    return new AR.Detector({ dictionaryName: MAT.dictionary });
}

/** @returns {Promise<{cv: object|null, detector: object|null}>} */
export async function getVisionTools({ needMarkers = true } = {}) {
    const cv = await getCv();
    if (!needMarkers) return { cv, detector: null };
    markerDetector ??= makeMarkerDetector(cv);
    markerDetector.catch(() => { markerDetector = null; });
    return { cv, detector: await markerDetector };
}
