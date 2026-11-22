/* Layout of the printable calibration mat (Frontend/Assets/calibration-mat.pdf, made by
   `npm run make:mat`). One mat works for every ring: the markers only fix the table plane.

   Mat coordinates are millimetres with the origin at the centre cross, x to the right and
   y towards the top edge of the paper (so angles grow counter-clockwise seen from above,
   the same way audio_ring_to_stl.py lays out time). */

export const MAT = Object.freeze({
    dictionary: 'ARUCO_MIP_36h12',     // js-aruco2 default: 6x6 bits, robust to misreads
    markerSize: 30,                    // mm, outer black square
    markerOffset: 75,                  // mm from the centre to each marker centre, in x and in y
    // marker id -> which corner of the mat it sits in (sx, sy are the signs of its centre)
    markers: Object.freeze([
        { id: 0, name: 'top left',     sx: -1, sy: 1 },
        { id: 1, name: 'top right',    sx: 1,  sy: 1 },
        { id: 2, name: 'bottom right', sx: 1,  sy: -1 },
        { id: 3, name: 'bottom left',  sx: -1, sy: -1 },
    ]),
    guideDiameters: Object.freeze([40, 50, 60, 70, 80]),   // mm, the ring diameters Printing options allows
    searchRadius: 62,                  // mm, the ring (with its fin) always fits inside this
});

export function markerCentreMm(id) {
    const m = MAT.markers.find((marker) => marker.id === id);
    return m ? { x: m.sx * MAT.markerOffset, y: m.sy * MAT.markerOffset } : null;
}

/** The 4 corners of a marker in mat mm, in the order js-aruco2 reports them
    (top-left, top-right, bottom-right, bottom-left of the upright marker). */
export function markerCornersMm(id) {
    const c = markerCentreMm(id);
    if (!c) return null;
    const h = MAT.markerSize / 2;
    return [
        { x: c.x - h, y: c.y + h },
        { x: c.x + h, y: c.y + h },
        { x: c.x + h, y: c.y - h },
        { x: c.x - h, y: c.y - h },
    ];
}
