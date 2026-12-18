/* Turns a saved sound (Blob from projectstore.js) into a mono AudioBuffer for the granular scrubber.
   Duration and sample rate come from the file itself; nothing assumes 10 s. */
import { loadProject } from '../projectstore.js';

// Finger scrubbing uses only the trimmed audio: it is the sound the printed torus is made from.
export const SCRUB_FIELD = 'trimmedWav';

/** Average all channels into one. Returns the same buffer if it is already mono. */
export function mixToMono(ac, buffer) {
    if (buffer.numberOfChannels === 1) return buffer;
    const mono = ac.createBuffer(1, buffer.length, buffer.sampleRate);
    const out = mono.getChannelData(0);
    const n = buffer.numberOfChannels;
    for (let c = 0; c < n; c++) {
        const data = buffer.getChannelData(c);
        for (let i = 0; i < data.length; i++) out[i] += data[i] / n;
    }
    return mono;
}

const cache = new WeakMap();   // Blob -> Promise<AudioBuffer>

/**
 * Decode a Blob with the given AudioContext (resampled to ac.sampleRate by the browser) and mix to mono.
 * Results are cached per Blob, so switching back and forth does not decode again.
 */
export function decodeForScrubbing(ac, blob) {
    if (!cache.has(blob)) {
        const job = blob.arrayBuffer()
            .then((bytes) => ac.decodeAudioData(bytes))
            .then((decoded) => mixToMono(ac, decoded));
        job.catch(() => cache.delete(blob));          // allow a retry after a failure
        cache.set(blob, job);
    }
    return cache.get(blob);
}

/** The trimmed sound saved in the current project, or null if there is none. */
export async function loadScrubSoundBlob() {
    const record = await loadProject();
    return record?.[SCRUB_FIELD] ?? null;
}
