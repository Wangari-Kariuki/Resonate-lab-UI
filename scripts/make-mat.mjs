// Writes the printable calibration mat: Frontend/Assets/calibration-mat.pdf (npm run make:mat).
// The layout comes from Frontend/Scripts/vision/mat.js and the marker patterns from js-aruco2's own
// dictionary, so the printed mat always matches what the detector looks for.
// Plain PDF written by hand (vector shapes + a standard font), no extra dependency.
// Fits A4 and US Letter when printed at 100% / actual size.
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAT, PAPER_MAT, markerCentreMm, useMat } from '../Frontend/Scripts/vision/mat.js';

useMat(PAPER_MAT);   // this script prints the paper sheet; the 3D-printed plate is designed in Tinkercad

const require = createRequire(import.meta.url);
const { AR } = require('js-aruco2');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outPath = join(root, 'Frontend', 'Assets', 'calibration-mat.pdf');

const PAGE = { w: 210, h: 297 };            // mm, A4
const ORIGIN = { x: 105, y: 150 };          // mat centre on the page (mm from bottom left)
const MM = 72 / 25.4;
const f = (n) => Number(n.toFixed(3)).toString();
const page = (p) => ({ x: ORIGIN.x + p.x, y: ORIGIN.y + p.y });
const ops = [`${f(MM)} 0 0 ${f(MM)} 0 0 cm`];   // draw in millimetres from here on

const rect = (x, y, w, h) => ops.push(`${f(x)} ${f(y)} ${f(w)} ${f(h)} re f`);
const gray = (g) => { ops.push(`${f(g)} g ${f(g)} G`); };
const text = (x, y, size, str) => {
    const safe = str.replace(/[\\()]/g, (c) => `\\${c}`);
    ops.push(`BT /F1 ${f(size)} Tf ${f(x)} ${f(y)} Td (${safe}) Tj ET`);
};
function circle(cx, cy, r) {
    const k = 0.5523 * r;
    ops.push(`${f(cx + r)} ${f(cy)} m`,
        `${f(cx + r)} ${f(cy + k)} ${f(cx + k)} ${f(cy + r)} ${f(cx)} ${f(cy + r)} c`,
        `${f(cx - k)} ${f(cy + r)} ${f(cx - r)} ${f(cy + k)} ${f(cx - r)} ${f(cy)} c`,
        `${f(cx - r)} ${f(cy - k)} ${f(cx - k)} ${f(cy - r)} ${f(cx)} ${f(cy - r)} c`,
        `${f(cx + k)} ${f(cy - r)} ${f(cx + r)} ${f(cy - k)} ${f(cx + r)} ${f(cy)} c`, 'S');
}

// Guide circles and centre cross: thin and light grey, so the camera ignores them (ringFinder.js)
gray(0.78);
ops.push('0.3 w [2 1.5] 0 d');
const c = page({ x: 0, y: 0 });
for (const d of MAT.guideDiameters) circle(c.x, c.y, d / 2);
ops.push('[] 0 d', `${f(c.x - 6)} ${f(c.y)} m ${f(c.x + 6)} ${f(c.y)} l S`, `${f(c.x)} ${f(c.y - 6)} m ${f(c.x)} ${f(c.y + 6)} l S`);

// Markers: black square with a 1-cell black border, white cells where the code has a 1
const dictionary = new AR.Dictionary(MAT.dictionary);
const cells = dictionary.markSize;
const cell = MAT.markerSize / cells;
for (const { id, name } of MAT.markers) {
    const centre = page(markerCentreMm(id));
    const left = centre.x - MAT.markerSize / 2;
    const top = centre.y + MAT.markerSize / 2;
    gray(0);
    rect(left, top - MAT.markerSize, MAT.markerSize, MAT.markerSize);
    gray(1);
    const bits = dictionary.codeList[id];
    for (let row = 0; row < cells - 2; row++) {
        for (let col = 0; col < cells - 2; col++) {
            if (bits[row * (cells - 2) + col] === '1') rect(left + (col + 1) * cell, top - (row + 2) * cell, cell, cell);
        }
    }
    gray(0.35);
    const below = markerCentreMm(id).y < 0;
    text(left, below ? top - MAT.markerSize - 5 : top + 2, 3, `Marker ${id} (${name})`);
}

// Words and the 100 mm check line, outside the area the camera searches
gray(0);
text(15, 280, 6, 'Resonate Lab finger tracking mat');
text(15, 272, 3.6, 'Print at 100% ("Actual size"), not "Fit to page". The black line at the bottom must be 100 mm long.');
text(15, 267, 3.6, 'Tape the mat flat under the camera so all 4 squares are in view. Keep them uncovered.');
text(15, 262, 3.6, 'Put the ring on the circle that matches its size, centred on the cross. Any side can face the camera.');
text(15, 44, 3.6, 'Circles: 40, 50, 60, 70 and 80 mm ring sizes (smallest inside). The same mat works for every ring.');
text(15, 39, 3.6, 'Tip for finding the spot by touch: stick a small felt bump on the centre cross. The ring goes around it.');
text(15, 34, 3.6, 'A dark or coloured ring is easier for the camera to see than a white one.');
ops.push('0.6 w', `${f(55)} ${f(24)} m ${f(155)} ${f(24)} l S`, `${f(55)} 21 m 55 27 l S`, `155 21 m 155 27 l S`);
text(92, 17, 3.6, '100 mm');

const content = ops.join('\n');
const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(PAGE.w * MM)} ${f(PAGE.h * MM)}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`,
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
];
let pdf = '%PDF-1.4\n';
const offsets = [];
objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
});
const xref = Buffer.byteLength(pdf, 'latin1');
pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
pdf += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

await writeFile(outPath, pdf, 'latin1');
console.log(`Wrote ${outPath}`);
