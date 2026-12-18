/* Plane-to-plane homography (3x3 matrix, row-major array of 9 numbers, H[8] = 1).
   Used to turn the slanted camera view of the mat into a straight top-down view in millimetres.
   Pure functions, no DOM, so they run in node --test as well. */

/** Map one point {x, y} through H. Returns null if the point lands at infinity. */
export function applyHomography(H, { x, y }) {
    const w = H[6] * x + H[7] * y + H[8];
    if (Math.abs(w) < 1e-12) return null;
    return { x: (H[0] * x + H[1] * y + H[2]) / w, y: (H[3] * x + H[4] * y + H[5]) / w };
}

/** Inverse of a 3x3 matrix, scaled so the last entry is 1. Returns null if it cannot be inverted. */
export function invertHomography(m) {
    const [a, b, c, d, e, f, g, h, i] = m;
    const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
    const det = a * A + b * B + c * C;
    if (Math.abs(det) < 1e-12) return null;
    const inv = [
        A, -(b * i - c * h), b * f - c * e,
        B, a * i - c * g, -(a * f - c * d),
        C, -(a * h - b * g), a * e - b * d,
    ].map((v) => v / det);
    return Math.abs(inv[8]) > 1e-12 ? inv.map((v) => v / inv[8]) : inv;
}

// Hartley normalisation: move points to their centroid and scale to mean distance √2 (keeps the solve stable).
function normaliser(points) {
    const n = points.length;
    const cx = points.reduce((s, p) => s + p.x, 0) / n;
    const cy = points.reduce((s, p) => s + p.y, 0) / n;
    const mean = points.reduce((s, p) => s + Math.hypot(p.x - cx, p.y - cy), 0) / n || 1;
    const k = Math.SQRT2 / mean;
    return [k, 0, -k * cx, 0, k, -k * cy, 0, 0, 1];
}

function multiply(A, B) {
    const out = new Array(9).fill(0);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) out[r * 3 + c] += A[r * 3 + k] * B[k * 3 + c];
    return out;
}

// Solve the square system M x = v (Gaussian elimination with partial pivoting). Returns null if singular.
function solve(M, v) {
    const n = v.length;
    const a = M.map((row, r) => [...row, v[r]]);
    for (let col = 0; col < n; col++) {
        let pivot = col;
        for (let r = col + 1; r < n; r++) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
        if (Math.abs(a[pivot][col]) < 1e-12) return null;
        [a[col], a[pivot]] = [a[pivot], a[col]];
        for (let r = 0; r < n; r++) {
            if (r === col) continue;
            const f = a[r][col] / a[col][col];
            for (let c = col; c <= n; c++) a[r][c] -= f * a[col][c];
        }
    }
    return a.map((row, r) => row[n] / row[r]);
}

/**
 * Homography H with dst ≈ H(src), least squares over 4 or more point pairs (direct linear transform).
 * Returns null when the points do not define a plane mapping (fewer than 4, or 3 in a line).
 */
export function computeHomography(src, dst) {
    if (src.length !== dst.length || src.length < 4) return null;
    const Ts = normaliser(src);
    const Td = normaliser(dst);
    const s = src.map((p) => applyHomography(Ts, p));
    const d = dst.map((p) => applyHomography(Td, p));

    // Normal equations (AᵀA h = Aᵀb) for the 8 unknowns, with h33 fixed at 1
    const AtA = Array.from({ length: 8 }, () => new Array(8).fill(0));
    const Atb = new Array(8).fill(0);
    const addRow = (row, rhs) => {
        for (let r = 0; r < 8; r++) {
            Atb[r] += row[r] * rhs;
            for (let c = 0; c < 8; c++) AtA[r][c] += row[r] * row[c];
        }
    };
    for (let k = 0; k < s.length; k++) {
        const { x, y } = s[k];
        const { x: u, y: v } = d[k];
        addRow([x, y, 1, 0, 0, 0, -u * x, -u * y], u);
        addRow([0, 0, 0, x, y, 1, -v * x, -v * y], v);
    }
    const h = solve(AtA, Atb);
    if (!h || h.some((v) => !Number.isFinite(v))) return null;
    const Hn = [...h, 1];
    const TdInv = invertHomography(Td);
    const H = multiply(multiply(TdInv, Hn), Ts);
    return Math.abs(H[8]) > 1e-12 ? H.map((v) => v / H[8]) : null;
}

/** Root-mean-square distance between H(src) and dst, in dst units. */
export function reprojectionError(H, src, dst) {
    let sum = 0;
    for (let k = 0; k < src.length; k++) {
        const p = applyHomography(H, src[k]);
        if (!p) return Infinity;
        sum += (p.x - dst[k].x) ** 2 + (p.y - dst[k].y) ** 2;
    }
    return Math.sqrt(sum / src.length);
}
