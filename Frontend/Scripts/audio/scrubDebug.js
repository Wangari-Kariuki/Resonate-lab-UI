/* TEMPORARY test panel for the granular scrubber. Only loaded on my-sounds.html?debug=scrub.
   A slider drives setPosition(); remove once "Follow my finger" is in place (Step 6). */
import { GranularScrubber } from './granularScrubber.js';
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

export function mountScrubDebug(container) {
    const scrubber = new GranularScrubber({ getContext: getAudioContext });

    const panel = document.createElement('section');
    panel.className = 'card';
    panel.setAttribute('aria-labelledby', 'scrub-debug-heading');
    panel.innerHTML = `
        <h2 id="scrub-debug-heading">Scrubber test (temporary)</h2>
        <p id="scrub-debug-help">Test sound: a tone that rises from low (start) to high (end).</p>
        <button type="button" id="scrub-debug-toggle" aria-pressed="false">Start scrubbing</button>
        <label for="scrub-debug-slider">Position in the sound</label>
        <input type="range" id="scrub-debug-slider" min="0" max="1000" step="1" value="0" aria-describedby="scrub-debug-help">
        <p id="scrub-debug-readout">0.0%</p>`;
    container.appendChild(panel);

    const toggle = panel.querySelector('#scrub-debug-toggle');
    const slider = panel.querySelector('#scrub-debug-slider');
    const readout = panel.querySelector('#scrub-debug-readout');

    function showPosition() {
        const p = Number(slider.value) / 1000;
        const text = `${(p * 100).toFixed(1)}%`;
        readout.textContent = text;
        slider.setAttribute('aria-valuetext', text);
        scrubber.setPosition(p);
    }

    toggle.addEventListener('click', () => {
        if (scrubber.active) {
            scrubber.stop();
        } else {
            if (!scrubber.buffer) scrubber.load(makeSweep(getAudioContext()));   // click = user action
            showPosition();
            scrubber.start();
        }
        toggle.setAttribute('aria-pressed', String(scrubber.active));
        toggle.textContent = scrubber.active ? 'Stop scrubbing' : 'Start scrubbing';
    });
    slider.addEventListener('input', showPosition);
    window.addEventListener('pagehide', () => scrubber.dispose());

    return { scrubber, panel };
}
