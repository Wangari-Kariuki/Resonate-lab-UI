/* Mat corner markers with OpenCV's ArucoDetector (same printed mat and dictionary as js-aruco2).
   OpenCV thresholds over several window sizes and refines corners to sub-pixel, so it reads the small,
   soft squares of a real webcam picture at full size; js-aruco2 needed the frame shrunk first.

   createCvMarkerDetector() returns an object shaped like a js-aruco2 Detector, so detectMarkers() and
   calibrateFrame() use either one: detect(image) -> [{id, corners: [{x, y} x4]}], corners in the same order
   as js-aruco2 (checked on a real frame: top-left, top-right, bottom-right, bottom-left of the marker). */
import { MAT } from './mat.js';

export function createCvMarkerDetector(cv, dictionaryName = MAT.dictionary) {
    const dictId = cv[`DICT_${dictionaryName}`];
    if (typeof dictId !== 'number' || typeof cv.aruco_ArucoDetector !== 'function') {
        throw new Error(`This OpenCV.js build cannot read ${dictionaryName} markers`);
    }
    const dictionary = cv.getPredefinedDictionary(dictId);
    const params = new cv.aruco_DetectorParameters();
    // sub-pixel corners: the homography is only as good as the corners
    if ('cornerRefinementMethod' in params) params.cornerRefinementMethod = cv.CORNER_REFINE_SUBPIX ?? 1;
    // Read only the middle of each cell. 3D-printed markers have raised walls and seams at the cell edges,
    // which the default 0.13 lets in (a real 4x4 printed mat: id 1 was rejected at 0.13, read at 0.3).
    params.perspectiveRemoveIgnoredMarginPerCell = 0.3;
    const refine = new cv.aruco_RefineParameters(10, 3, true);
    const detector = new cv.aruco_ArucoDetector(dictionary, params, refine);

    return {
        kind: 'opencv',
        scales: [1, 2],   // full size is usually enough; half size helps a very soft picture
        detect(image) {
            const src = cv.matFromImageData(image);
            const gray = new cv.Mat();
            const corners = new cv.MatVector();
            const ids = new cv.Mat();
            const rejected = new cv.MatVector();
            try {
                cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
                detector.detectMarkers(gray, corners, ids, rejected);
                const found = [];
                for (let i = 0; i < corners.size(); i++) {
                    const c = corners.get(i);
                    const d = c.data32F;
                    found.push({ id: ids.data32S[i], corners: [0, 1, 2, 3].map((k) => ({ x: d[2 * k], y: d[2 * k + 1] })) });
                    c.delete();
                }
                return found;
            } finally {
                src.delete(); gray.delete(); corners.delete(); ids.delete(); rejected.delete();
            }
        },
        delete() {
            detector.delete(); refine.delete(); params.delete(); dictionary.delete();
        },
    };
}
