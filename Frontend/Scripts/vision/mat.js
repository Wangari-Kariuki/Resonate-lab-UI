/* Calibration mats. Mat coordinates are millimetres with the origin at the mat's centre, x to the right and
   y towards the top edge (so angles grow counter-clockwise seen from above, the same way
   audio_ring_to_stl.py lays out time). The markers only fix the table plane: one mat works for every ring.

   Two mats are described here; MAT is the one in use.
   - PRINTED_MAT: the 3D-printed plate (Tinkercad, 102.5 x 200 mm) with raised 4x4 ArUco markers
     (OpenCV DICT_4X4_50, ids 0-3) and a black guide ring the printed ring sits on. Read by OpenCV only
     (js-aruco2 has no 4x4 dictionary). Seen with its long side left to right: id 1 top left, id 3 top right,
     id 2 bottom right, id 0 bottom left, each marker turned a quarter turn (checked on a real camera frame,
     Frontend/Assets/camera-frame-1280x720.png).
   - PAPER_MAT: the printable A4/Letter sheet (Frontend/Assets/calibration-mat.pdf, `npm run make:mat`) with
     6x6 ARUCO_MIP_36h12 markers, readable by js-aruco2 and OpenCV. The tests draw this one. */

export const PRINTED_MAT = Object.freeze({
    name: 'printed plate (4x4 markers)',
    dictionary: '4X4_50',               // OpenCV name (cv.DICT_4X4_50)
    jsAruco: false,                     // js-aruco2 cannot read this dictionary
    // TO CONFIRM with a ruler or in Tinkercad: a single camera picture fixes only the proportions of the
    // layout (marker size : spacing ~ 1 : 3.3 : 1.8), not its size. Placeholders from the Tinkercad export.
    markerSize: 20,                     // mm, outer black square
    offsetX: 65.5,                      // mm from the mat centre to each marker centre, along the long side
    offsetY: 36.5,                      // mm, along the short side
    markers: Object.freeze([            // top left first, clockwise (the order for clicking the 4 centres)
        { id: 1, name: 'top left',     sx: -1, sy: 1,  turns: 3 },
        { id: 3, name: 'top right',    sx: 1,  sy: 1,  turns: 3 },
        { id: 2, name: 'bottom right', sx: 1,  sy: -1, turns: 3 },
        { id: 0, name: 'bottom left',  sx: -1, sy: -1, turns: 3 },
    ]),
    // The ring lies on a black guide ring: on this mat the printed ring is the LIGHT thing, and only light
    // pixels inside the guide count (the white plate inside and outside it must not look like a ring).
    ringLooks: 'light-on-guide',
    guide: Object.freeze({ inner: 25, outer: 48 }),   // mm radii of the black guide, TO CONFIRM
    guideDiameters: Object.freeze([]),
    searchRadius: 62,                   // mm, the ring (with its fin) always fits inside this
});

export const PAPER_MAT = Object.freeze({
    name: 'paper sheet (6x6 markers)',
    dictionary: 'ARUCO_MIP_36h12',      // js-aruco2 default: 6x6 bits, robust to misreads
    jsAruco: true,
    markerSize: 30,                     // mm, outer black square
    offsetX: 75,                        // mm from the centre to each marker centre, in x and in y
    offsetY: 75,
    markers: Object.freeze([
        { id: 0, name: 'top left',     sx: -1, sy: 1,  turns: 0 },
        { id: 1, name: 'top right',    sx: 1,  sy: 1,  turns: 0 },
        { id: 2, name: 'bottom right', sx: 1,  sy: -1, turns: 0 },
        { id: 3, name: 'bottom left',  sx: -1, sy: -1, turns: 0 },
    ]),
    ringLooks: 'dark-on-paper',         // paper is bright and grey; the ring is darker or coloured
    guide: null,
    guideDiameters: Object.freeze([40, 50, 60, 70, 80]),   // mm, the ring diameters Printing options allows
    searchRadius: 62,
});

/** The mat in use. A live binding: importers see a change made with useMat(). */
export let MAT = PRINTED_MAT;

/** Switch mats (the tests and the paper-mat PDF generator use PAPER_MAT). */
export function useMat(mat) {
    MAT = mat;
}

export function markerCentreMm(id) {
    const m = MAT.markers.find((marker) => marker.id === id);
    return m ? { x: m.sx * MAT.offsetX, y: m.sy * MAT.offsetY } : null;
}

// q quarter turns clockwise seen from above (y up)
function turn({ x, y }, q) {
    for (let k = 0; k < q; k++) [x, y] = [y, -x];
    return { x, y };
}

/** The 4 corners of a marker in mat mm, in the order the detectors report them
    (top-left, top-right, bottom-right, bottom-left of the marker itself, then turned as it lies on the mat). */
export function markerCornersMm(id) {
    const m = MAT.markers.find((marker) => marker.id === id);
    if (!m) return null;
    const c = markerCentreMm(id);
    const h = MAT.markerSize / 2;
    return [{ x: -h, y: h }, { x: h, y: h }, { x: h, y: -h }, { x: -h, y: -h }]
        .map((p) => turn(p, m.turns ?? 0))
        .map((p) => ({ x: c.x + p.x, y: c.y + p.y }));
}
