// Copies the MediaPipe WASM files, OpenCV.js and js-aruco2, and downloads the hand landmark model into Frontend/public,
// so the browser loads them from this app and never from a third party at runtime.
// Run once after `npm install`: npm run setup:vision
import { copyFile, mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wasmSrc = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const wasmDest = join(root, 'Frontend', 'public', 'vendor', 'mediapipe', 'wasm');
const modelDest = join(root, 'Frontend', 'public', 'models', 'hand_landmarker.task');
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

async function exists(path) {
    try { return (await stat(path)).size > 0; } catch { return false; }
}

await mkdir(wasmDest, { recursive: true });
for (const file of await readdir(wasmSrc)) {
    await copyFile(join(wasmSrc, file), join(wasmDest, file));
}
console.log(`Copied MediaPipe WASM to ${wasmDest}`);

// js-aruco2 (mat markers) is a classic script that sets window.AR, so it is served as-is, not bundled.
const arucoSrc = join(root, 'node_modules', 'js-aruco2', 'src');
const arucoDest = join(root, 'Frontend', 'public', 'vendor', 'js-aruco2');
await mkdir(arucoDest, { recursive: true });
for (const file of ['cv.js', 'aruco.js']) {
    await copyFile(join(arucoSrc, file), join(arucoDest, file));
}
await copyFile(join(root, 'node_modules', 'js-aruco2', 'LICENSE.txt'), join(arucoDest, 'LICENSE.txt'));
console.log(`Copied js-aruco2 to ${arucoDest}`);

// OpenCV.js (mat markers and ring outline in the calibration worker): one ~10 MB UMD file with its WASM inside
const opencvSrc = join(root, 'node_modules', '@techstark', 'opencv-js', 'dist', 'opencv.js');
const opencvDest = join(root, 'Frontend', 'public', 'vendor', 'opencv');
await mkdir(opencvDest, { recursive: true });
await copyFile(opencvSrc, join(opencvDest, 'opencv.js'));
console.log(`Copied OpenCV.js to ${opencvDest}`);

if (await exists(modelDest) && !process.argv.includes('--force')) {
    console.log(`Model already present: ${modelDest} (use --force to download again)`);
} else {
    await mkdir(dirname(modelDest), { recursive: true });
    const response = await fetch(MODEL_URL);
    if (!response.ok) throw new Error(`Model download failed: ${response.status} ${response.statusText}`);
    await writeFile(modelDest, Buffer.from(await response.arrayBuffer()));
    console.log(`Downloaded hand landmark model to ${modelDest}`);
}
