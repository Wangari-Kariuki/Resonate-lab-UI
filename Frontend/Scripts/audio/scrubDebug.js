/* TEMPORARY test panel for the granular scrubber. Only loaded on my-sounds.html?debug=scrub.
   A slider drives setPosition(); remove once "Follow my finger" is in place (Step 6). */
import { GranularScrubber } from './granularScrubber.js';
import { decodeForScrubbing, loadScrubSoundBlob } from './soundBuffer.js';
import { getAudioContext } from '../sound.js';

// 4 s sweep from 220 Hz to 880 Hz: the pitch you hear tells you the position (low = start, high = end).
function makeSweep(ac, seconds = 4) {
    const buffer = ac.createBuffer(1, Math.round(seconds * ac.sampleRate), ac.sampleRate);
    const data = buffer.getChannelData(0);
    let phase = 0;
    for (let i = 0; i < data.length; i++) {
        const t = i / data.length;
        phase += (2 * Math.PI * 220 * 2 ** (2 * t)) / ac.sampleRate;
        data[i] = 0.3 * Math.sin(phase);
    }
    return buffer;
}

function formatSeconds(s) { return `${s.toFixed(2)} s`; }

export async function mountScrubDebug(container) {
    const scrubber = new GranularScrubber({ getContext: getAudioContext });
    const blob = await loadScrubSoundBlob().catch(() => null);

    const panel = document.createElement('section');
    panel.className = 'card';
    panel.setAttribute('aria-labelledby', 'scrub-debug-heading');
    panel.innerHTML = `
        <h2 id="scrub-debug-heading">Scrubber test (temporary)</h2>
        <fieldset>
            <legend>Sound to scrub</legend>
            <label><input type="radio" name="scrub-debug-source" value="trimmed" ${blob ? 'checked' : 'disabled'}>
                Your trimmed sound${blob ? '' : ' (none saved yet)'}</label>
            <label><input type="radio" name="scrub-debug-source" value="tone" ${blob ? '' : 'checked'}>
                Test tone (rises from low at the start to high at the end)</label>
        </fieldset>
        <button type="button" id="scrub-debug-toggle" aria-pressed="false">Start scrubbing</button>
        <label for="scrub-debug-slider">Position in the sound</label>
        <input type="range" id="scrub-debug-slider" min="0" max="1000" step="1" value="0">
        <p id="scrub-debug-readout" aria-live="off">Not loaded</p>
        <p id="scrub-debug-info"></p>`;
    container.appendChild(panel);

    const toggle = panel.querySelector('#scrub-debug-toggle');
    const slider = panel.querySelector('#scrub-debug-slider');
    const readout = panel.querySelector('#scrub-debug-readout');
    const info = panel.querySelector('#scrub-debug-info');
    const sources = panel.querySelectorAll('input[name="scrub-debug-source"]');
    const chosenSource = () => panel.querySelector('input[name="scrub-debug-source"]:checked').value;
    let loadedSource = null;

    function showPosition() {
        const p = Number(slider.value) / 1000;
        scrubber.setPosition(p);
        const d = scrubber.buffer?.duration ?? 0;
        const text = `${(p * 100).toFixed(1)}% · ${formatSeconds(p * d)} of ${formatSeconds(d)}`;
        readout.textContent = text;
        slider.setAttribute('aria-valuetext', text);
    }

    // Called from a click, so creating/resuming the AudioContext is allowed.
    async function loadChosen() {
        const source = chosenSource();
        if (source === loadedSource) return;
        const ac = getAudioContext();
        const buffer = source === 'tone' ? makeSweep(ac) : await decodeForScrubbing(ac, blob);
        scrubber.load(buffer);
        loadedSource = source;
        info.textContent = `${buffer.numberOfChannels} channel, ${buffer.sampleRate} Hz, ${formatSeconds(buffer.duration)}`;
    }

    function syncToggle() {
        toggle.setAttribute('aria-pressed', String(scrubber.active));
        toggle.textContent = scrubber.active ? 'Stop scrubbing' : 'Start scrubbing';
    }

    toggle.addEventListener('click', async () => {
        if (scrubber.active) {
            scrubber.stop();
        } else {
            getAudioContext();                     // create/resume inside the click, before any await
            try {
                await loadChosen();
            } catch (error) {
                console.error('Could not decode the sound for scrubbing:', error);
                info.textContent = 'Could not read this sound.';
                return;
            }
            showPosition();
            scrubber.start();
        }
        syncToggle();
    });
    sources.forEach((input) => input.addEventListener('change', async () => {
        if (!scrubber.active) return;
        try { await loadChosen(); showPosition(); } catch (error) { console.error(error); }
    }));
    slider.addEventListener('input', showPosition);
    window.addEventListener('pagehide', () => scrubber.dispose());

    return { scrubber, panel };
}
