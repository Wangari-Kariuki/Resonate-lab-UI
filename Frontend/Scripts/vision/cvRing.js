/* Finding the ring in a camera frame with OpenCV: a shape with one big, centred, elliptical hole.

   The frame is blurred and split into light and dark with Otsu's threshold, once each way round (a white ring
   on a dark table, or a dark ring on a light one). Contours are traced with their holes; a ring is an outer
   contour that is close to an ellipse, whose biggest hole is also an ellipse with nearly the same centre, and
   whose hole takes up a ring-like share of it. A filled disc, a marker square (small hole) or a large dark
   surface with the ring cut out of it (off-centre hole) do not pass.

   Returns the ring's centre and the outer and inner edge points (camera pixels), plus a light/dark mask of the
   frame, which findRing then uses to trace the tube and the fin precisely. Plain numbers only: all OpenCV
   memory is freed before returning. */

const MIN_OUTER_PX = 40;          // outer edge at least this wide
const HOLE_SHARE = [0.3, 0.95];   // hole area / outer area: ring-shaped, not a disc and not a thread
const MIN_FILL = 0.85;            // contour area / its fitted ellipse's area: smooth and elliptical
const MAX_CENTRE_GAP = 0.08;      // outer and hole centres closer than this share of the outer width
const MAX_ASPECT = 2.5;           // stronger squash means the camera is far too tilted

const ellipseArea = (e) => (Math.PI * e.size.width * e.size.height) / 4;

function contourPoints(contour) {
    const d = contour.data32S;
    const pts = [];
    for (let k = 0; k < d.length; k += 2) pts.push({ x: d[k], y: d[k + 1] });
    return pts;
}

/**
 * @param {object} cv  a ready OpenCV.js module
 * @param {{width, height, data}} image  RGBA
 * @returns {null | {centre:{x,y}, outer:[{x,y}], inner:[{x,y}], mask: Uint8Array, polarity: 'light'|'dark', score: number}}
 */
export function findRingCv(cv, image) {
    const { width, height } = image;
    const mats = [];
    const keep = (m) => { mats.push(m); return m; };
    try {
        const src = keep(cv.matFromImageData(image));
        const gray = keep(new cv.Mat());
        const blur = keep(new cv.Mat());
        cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
        const k = Math.max(3, 2 * Math.round(Math.min(width, height) / 300) + 1);   // 5 px at 720p
        cv.GaussianBlur(gray, blur, new cv.Size(k, k), 0);
        const close = keep(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(k, k)));

        let best = null;
        for (const [polarity, type] of [['light', cv.THRESH_BINARY], ['dark', cv.THRESH_BINARY_INV]]) {
            const bin = keep(new cv.Mat());
            cv.threshold(blur, bin, 0, 255, type + cv.THRESH_OTSU);
            cv.morphologyEx(bin, bin, cv.MORPH_CLOSE, close);   // seal hairline gaps (layer lines, glare)
            const contours = keep(new cv.MatVector());
            const hierarchy = keep(new cv.Mat());
            cv.findContours(bin, contours, hierarchy, cv.RETR_CCOMP, cv.CHAIN_APPROX_NONE);
            const h = hierarchy.data32S;

            for (let i = 0; i < contours.size(); i++) {
                if (h[i * 4 + 3] !== -1) continue;                       // outer contours only
                const outer = contours.get(i);
                const outerArea = cv.contourArea(outer);
                const box = cv.boundingRect(outer);
                const touchesEdge = box.x <= 0 || box.y <= 0 || box.x + box.width >= width || box.y + box.height >= height;
                if (touchesEdge || box.width < MIN_OUTER_PX || box.height < MIN_OUTER_PX || outer.rows < 5) { outer.delete(); continue; }

                let hole = -1, holeArea = 0;                             // biggest hole of this contour
                for (let c = h[i * 4 + 2]; c !== -1; c = h[c * 4]) {
                    const child = contours.get(c);
                    const a = cv.contourArea(child);
                    if (a > holeArea && child.rows >= 5) { holeArea = a; hole = c; }
                    child.delete();
                }
                const share = holeArea / outerArea;
                if (hole < 0 || share < HOLE_SHARE[0] || share > HOLE_SHARE[1]) { outer.delete(); continue; }

                const inner = contours.get(hole);
                const eo = cv.fitEllipse(outer);
                const ei = cv.fitEllipse(inner);
                const fillOuter = outerArea / ellipseArea(eo);
                const fillInner = holeArea / ellipseArea(ei);
                const outerWidth = Math.max(eo.size.width, eo.size.height);
                const gap = Math.hypot(eo.center.x - ei.center.x, eo.center.y - ei.center.y) / outerWidth;
                const aspect = outerWidth / Math.max(1, Math.min(eo.size.width, eo.size.height));
                const ok = fillOuter > MIN_FILL && fillInner > MIN_FILL && gap < MAX_CENTRE_GAP && aspect < MAX_ASPECT;
                if (ok) {
                    // bigger and more elliptical wins
                    const score = outerArea * Math.min(fillOuter, 1) * Math.min(fillInner, 1) * (1 - gap);
                    if (!best || score > best.score) {
                        best = {
                            score,
                            polarity,
                            centre: { x: (eo.center.x + ei.center.x) / 2, y: (eo.center.y + ei.center.y) / 2 },
                            outer: contourPoints(outer),
                            inner: contourPoints(inner),
                            mask: Uint8Array.from(bin.data),
                        };
                    }
                }
                inner.delete();
                outer.delete();
            }
        }
        return best;
    } finally {
        for (const m of mats) m.delete();
    }
}
