/* TEMPORARY test panel for fingertip tracking. Only loaded on my-sounds.html?debug=finger.
   Shows the camera with an overlay: fingertip, ring center and progress (center and progress
   arrive with calibration in Step 4/5). The final UI comes in Step 6. */
import { HandTracker, cameraErrorMessage } from './handTracker.js';

export function mountTrackerDebug(container) {
    const panel = document.createElement('section');
    panel.className = 'card';
    panel.setAttribute('aria-labelledby', 'finger-debug-heading');
    panel.innerHTML = `
        <h2 id="finger-debug-heading">Finger tracking test (temporary)</h2>
        <p id="finger-debug-why">This test uses your camera to find your index fingertip.
            The video stays on this computer. It is not recorded or sent anywhere.
            Your browser will ask for permission.</p>
        <button type="button" id="finger-debug-toggle" aria-pressed="false" aria-describedby="finger-debug-why">Turn camera on</button>
        <p id="finger-debug-error" role="alert"></p>
        <div id="finger-debug-stage" hidden style="position:relative;max-width:640px">
            <video id="finger-debug-video" muted playsinline style="width:100%;display:block"></video>
            <canvas id="finger-debug-overlay" aria-hidden="true" style="position:absolute;inset:0;width:100%;height:100%"></canvas>
        </div>
        <p>Overlay key: circle with a cross = smoothed fingertip; small square = raw fingertip;
            plus sign = ring center (after calibration).</p>
        <dl id="finger-debug-status">
            <dt>Camera</dt><dd data-k="camera">off</dd>
            <dt>Hand</dt><dd data-k="hand">-</dd>
            <dt>Fingertip (video pixels)</dt><dd data-k="tip">-</dd>
            <dt>Ring center</dt><dd data-k="center">not calibrated yet (Step 4)</dd>
            <dt>Progress</dt><dd data-k="progress">needs calibration (Step 4)</dd>
            <dt>Frames per second</dt><dd data-k="fps">-</dd>
            <dt>Tracking time per frame</dt><dd data-k="latency">-</dd>
        </dl>
        <p id="finger-debug-live" class="visually-hidden" role="status" aria-live="polite"></p>`;
    container.appendChild(panel);

    const $ = (sel) => panel.querySelector(sel);
    const toggle = $('#finger-debug-toggle');
    const errorText = $('#finger-debug-error');
    const stage = $('#finger-debug-stage');
    const video = $('#finger-debug-video');
    const overlay = $('#finger-debug-overlay');
    const live = $('#finger-debug-live');
    const ctx = overlay.getContext('2d');
    const status = Object.fromEntries([...panel.querySelectorAll('[data-k]')].map((el) => [el.dataset.k, el]));

    let lastDetected = null;
    let lastStatusUpdate = 0;
    const latencies = [];

    const tracker = new HandTracker({ video, onFrame: draw });

    function draw(frame) {
        if (overlay.width !== frame.width || overlay.height !== frame.height) {
            overlay.width = frame.width;
            overlay.height = frame.height;
        }
        ctx.clearRect(0, 0, overlay.width, overlay.height);
        const s = Math.max(2, frame.width / 320);   // line scale for any camera size
        if (frame.rawTip) {
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = s;
            ctx.strokeRect(frame.rawTip.x - 3 * s, frame.rawTip.y - 3 * s, 6 * s, 6 * s);
        }
        if (frame.tip) {
            const { x, y } = frame.tip;
            ctx.lineWidth = 2 * s;
            for (const [color, width] of [['#000000', 4 * s], ['#ffd400', 2 * s]]) {   // dark outline for contrast
                ctx.strokeStyle = color;
                ctx.lineWidth = width;
                ctx.beginPath();
                ctx.arc(x, y, 10 * s, 0, 2 * Math.PI);
                ctx.moveTo(x - 14 * s, y); ctx.lineTo(x + 14 * s, y);
                ctx.moveTo(x, y - 14 * s); ctx.lineTo(x, y + 14 * s);
                ctx.stroke();
            }
            ctx.font = `${8 * s}px sans-serif`;
            ctx.fillStyle = '#ffffff';
            ctx.strokeStyle = '#000000';
            ctx.lineWidth = 2 * s;
            ctx.strokeText('fingertip', x + 14 * s, y - 14 * s);
            ctx.fillText('fingertip', x + 14 * s, y - 14 * s);
        }

        latencies.push(frame.detectedAt - frame.capturedAt);
        if (latencies.length > 60) latencies.shift();

        // Text status at most 4 times a second (not a live region, so it is not read out)
        if (frame.detectedAt - lastStatusUpdate > 250) {
            lastStatusUpdate = frame.detectedAt;
            status.hand.textContent = frame.detected ? `detected${frame.handedness ? ` (${frame.handedness.toLowerCase()} hand)` : ''}` : 'not detected';
            status.tip.textContent = frame.tip ? `x ${Math.round(frame.tip.x)}, y ${Math.round(frame.tip.y)}` : '-';
            status.fps.textContent = String(frame.fps);
            const avg = latencies.reduce((a, b) => a + b, 0) / latencies.length;
            status.latency.textContent = `${avg.toFixed(0)} ms (capture to fingertip, average of last ${latencies.length})`;
        }
        // Announce only changes, so screen readers are not flooded
        if (frame.detected !== lastDetected) {
            lastDetected = frame.detected;
            live.textContent = frame.detected ? 'Hand detected.' : 'Hand not detected.';
        }
    }

    function setOn(on) {
        toggle.setAttribute('aria-pressed', String(on));
        toggle.textContent = on ? 'Turn camera off' : 'Turn camera on';
        stage.hidden = !on;
        status.camera.textContent = on ? 'on' : 'off';
        if (!on) {
            ctx.clearRect(0, 0, overlay.width, overlay.height);
            status.hand.textContent = '-';
            lastDetected = null;
            latencies.length = 0;
        }
    }

    toggle.addEventListener('click', async () => {
        errorText.textContent = '';
        if (tracker.running) {
            tracker.stop();
            setOn(false);
            live.textContent = 'Camera off.';
            return;
        }
        toggle.disabled = true;
        status.camera.textContent = 'starting…';
        try {
            await tracker.start();
            setOn(true);
            live.textContent = 'Camera on.';
            console.info('[finger] tracking with', tracker.usesFrameCallback ? 'requestVideoFrameCallback' : 'requestAnimationFrame');
        } catch (error) {
            console.error('Could not start finger tracking:', error);
            tracker.stop();
            setOn(false);
            errorText.textContent = cameraErrorMessage(error);
        } finally {
            toggle.disabled = false;
        }
    });

    // Leaving the page always turns the camera off
    window.addEventListener('pagehide', () => tracker.stop());

    return { tracker, panel };
}
