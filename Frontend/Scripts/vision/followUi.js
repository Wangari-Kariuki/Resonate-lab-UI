/* "Follow my finger" panel on My Sounds (computervision.md Step 6).
   Status is shown as text and announced only when it changes; the slider and arrow keys are the
   keyboard/mouse alternative; the camera view and calibration tools are for a sighted helper. */
import { GranularScrubber } from '../audio/granularScrubber.js';
import { decodeForScrubbing, loadScrubSoundBlob } from '../audio/soundBuffer.js';
import { loadProject } from '../projectstore.js';
import { getAudioContext, playTone } from '../sound.js';
import { calibrationMessage, isComplete } from './calibration.js';
import { FingerScrub } from './fingerScrub.js';
import { cameraErrorMessage } from './handTracker.js';
import { applyHomography } from './homography.js';

const MAT_CLICKS = ['top left', 'top right', 'bottom right', 'bottom left'];
const RING_CLICKS = [
    'the centre of the ring',
    'the start of the sound: where the straight edge of the fin meets the ring',
    'a point a little further along the ring, the way the fin slopes (the way the sound runs)',
];
const SLIDER_IDLE_MS = 1500;

function formatTime(seconds) {
    const s = Math.max(0, Math.floor(seconds || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * @param {object} options
 * @param {(message: string) => void} options.announce  the page's polite announcer
 * @param {(progress: number) => void} options.onProgress  NaN when the finger is not on the ring
 */
export function createFollowUi({ announce, onProgress }) {
    const $ = (id) => document.getElementById(id);
    const panel = $('follow');
    if (!panel || !$('follow-overlay')) {
        // Page markup without the Follow my finger panel (e.g. an old my-sounds.html): keep the rest of My Sounds working
        console.error('Follow my finger: the #follow panel is missing from my-sounds.html');
        return { start() {}, stop() {}, follow: null, scrubber: null, lastFrame: null };
    }
    const errorText = $('follow-error');
    const slider = $('follow-slider');
    const setup = $('follow-setup');
    const calibrateBtn = $('follow-calibrate');
    const clickMatBtn = $('follow-click-mat');
    const clickRingBtn = $('follow-click-ring');
    const cancelBtn = $('follow-click-cancel');
    const calibrateMsg = $('follow-calibrate-message');
    const video = $('follow-video');
    const overlay = $('follow-overlay');
    const latencyText = $('follow-latency');
    const ctx = overlay.getContext('2d');
    const statusEl = Object.fromEntries([...panel.querySelectorAll('#follow-status [data-k]')].map((el) => [el.dataset.k, el]));

    const scrubber = new GranularScrubber({ getContext: getAudioContext });
    let expectedRadius;
    loadProject().then((record) => {
        const d = Number(record?.ringDiameter);
        if (d > 0) expectedRadius = d / 2;
    }).catch(() => {});
    const follow = new FingerScrub({ video, scrubber, expectedRadius: () => expectedRadius });

    let clickMode = null;      // 'mat' | 'ring' | null
    let clicks = [];
    let sliderTimer = 0;
    let lastSliderSync = 0;
    let lastLatencyText = 0;
    let lastFrame = null;

    /* ---------- Status text and announcements ---------- */
    const words = {
        camera: { off: 'off', starting: 'starting…', on: 'on' },
        hand: { none: 'not seen', found: 'found', lost: 'lost' },
        ring: { on: 'yes', off: 'no' },
    };
    function showStatus(s) {
        statusEl.camera.textContent = words.camera[s.camera];
        statusEl.hand.textContent = words.hand[s.hand];
        statusEl.ring.textContent = words.ring[s.ring];
        statusEl.calibrated.textContent = s.needsHelper
            ? 'no: the ring is not where it was saved (moved, covered or not there). Put it back, or calibrate again.'
            : s.calibrated && s.camera === 'on' && !s.confirmed ? 'looking for the ring…'
            : s.calibrated ? 'yes' : 'no. A sighted helper needs to set up the camera once (Camera and calibration, below).';
        calibrateBtn.textContent = s.calibrated ? 'Recalibrate' : 'Calibrate';
    }
    follow.addEventListener('status', ({ detail: s }) => {
        showStatus(s);
        const c = s.changed;
        if (c.includes('ring') && s.ring === 'off') onProgress(NaN);
        if (c.includes('needsHelper') && s.needsHelper) {
            announce('The camera or the ring seems to have moved. Put the ring back on its spot, or ask your helper to recalibrate.');
        } else if (c.includes('calibrated') && s.calibrated) {
            announce('Calibrated.');
        } else if (c.includes('hand') && s.hand === 'found') {
            playTone({ freq: 880, duration: 0.06, volume: 0.08 });
            announce('Hand found.');
        } else if (c.includes('hand') && s.hand === 'lost') {
            playTone({ freq: 440, duration: 0.08, volume: 0.08 });
            announce('Hand lost.');
        } else if (c.includes('ring') && s.ring === 'off' && s.hand === 'found') {
            playTone({ freq: 330, duration: 0.1, type: 'triangle', volume: 0.08 });
            announce('Off the ring.');
        }
    });
    follow.addEventListener('recalibrated', ({ detail }) => {
        announce(detail.cameraMoved ? 'The camera moved. Calibration updated.' : 'The ring moved. Calibration updated.');
    });

    /* ---------- Per frame: torus, slider, overlay ---------- */
    follow.addEventListener('frame', ({ detail }) => {
        lastFrame = detail;
        const { frame, mapped, onRing } = detail;
        if (onRing && mapped) {
            onProgress(mapped.progress);
            if (document.activeElement !== slider && frame.detectedAt - lastSliderSync > 100) {
                lastSliderSync = frame.detectedAt;
                slider.value = String(Math.round(mapped.progress * 1000));
                describeSlider(mapped.progress);
            }
        }
        if (frame.detectedAt - lastLatencyText > 500) {
            lastLatencyText = frame.detectedAt;
            const latency = follow.latency;
            latencyText.textContent = `Frames per second: ${frame.fps}.` + (Number.isFinite(latency)
                ? ` Camera to sound position: ${latency.toFixed(0)} ms on average (aim: under 100 ms).` : '');
        }
        if (setup.open) drawOverlay(detail);
    });

    function drawOverlay({ frame, mapped }) {
        if (overlay.width !== frame.width || overlay.height !== frame.height) {
            overlay.width = frame.width;
            overlay.height = frame.height;
        }
        ctx.clearRect(0, 0, overlay.width, overlay.height);
        const s = Math.max(2, frame.width / 320);
        const stroke = (draw, width = 2 * s, color = '#ffd400') => {
            for (const [c, w] of [['#000000', width + 2 * s], [color, width]]) {   // dark outline for contrast
                ctx.strokeStyle = c; ctx.lineWidth = w; ctx.beginPath(); draw(); ctx.stroke();
            }
        };
        const label = (str, x, y) => {
            ctx.font = `${8 * s}px sans-serif`;
            ctx.lineWidth = 2 * s; ctx.strokeStyle = '#000000'; ctx.fillStyle = '#ffffff';
            ctx.strokeText(str, x, y); ctx.fillText(str, x, y);
        };

        const c = follow.calibration;
        const view = follow.currentView;
        if (view) {
            const toCam = (p) => applyHomography(view.camFromMat, p);
            // Drawn only once the camera has seen the ring there since it was turned on
            if (isComplete(c) && !follow.view && follow.status.confirmed && !follow.status.needsHelper) {
                const at = (angle, r) => toCam({ x: c.centre.x + r * Math.cos(angle), y: c.centre.y + r * Math.sin(angle) });
                ctx.setLineDash([6 * s, 4 * s]);
                stroke(() => {
                    for (let k = 0; k <= 72; k++) {
                        const p = at((k / 72) * 2 * Math.PI, c.radius);
                        if (k) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y);
                    }
                }, s, '#ffffff');
                ctx.setLineDash([]);
                const centre = toCam(c.centre);
                stroke(() => { ctx.moveTo(centre.x - 8 * s, centre.y); ctx.lineTo(centre.x + 8 * s, centre.y); ctx.moveTo(centre.x, centre.y - 8 * s); ctx.lineTo(centre.x, centre.y + 8 * s); });
                const a = at(c.theta0, c.radius - 8), b = at(c.theta0, c.radius + 14);
                stroke(() => { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }, 2 * s, '#00e0ff');
                label('start', b.x + 4 * s, b.y);
                // arrow a short way along the ring in the playing direction
                const arc = [];
                for (let k = 0; k <= 8; k++) arc.push(at(c.theta0 + c.direction * (0.15 + k * 0.05), c.radius + 10));
                const tip = arc[arc.length - 1], prev = arc[arc.length - 2];
                const ang = Math.atan2(tip.y - prev.y, tip.x - prev.x);
                stroke(() => {
                    arc.forEach((p, k) => (k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
                    ctx.moveTo(tip.x, tip.y); ctx.lineTo(tip.x - 8 * s * Math.cos(ang - 0.5), tip.y - 8 * s * Math.sin(ang - 0.5));
                    ctx.moveTo(tip.x, tip.y); ctx.lineTo(tip.x - 8 * s * Math.cos(ang + 0.5), tip.y - 8 * s * Math.sin(ang + 0.5));
                }, 2 * s, '#00e0ff');
            }
        }
        for (const p of clicks) {
            stroke(() => { ctx.rect(p.x - 5 * s, p.y - 5 * s, 10 * s, 10 * s); }, 2 * s, '#ff5ad1');
        }
        if (frame.tip) {
            const { x, y } = frame.tip;
            stroke(() => {
                ctx.arc(x, y, 10 * s, 0, 2 * Math.PI);
                ctx.moveTo(x - 14 * s, y); ctx.lineTo(x + 14 * s, y);
                ctx.moveTo(x, y - 14 * s); ctx.lineTo(x, y + 14 * s);
            });
            label(mapped ? `fingertip ${Math.round(mapped.progress * 100)}%` : 'fingertip', x + 14 * s, y - 14 * s);
        }
    }

    /* ---------- Slider: keyboard and mouse alternative ---------- */
    function describeSlider(p) {
        const d = scrubber.buffer?.duration ?? 0;
        slider.setAttribute('aria-valuetext', `${Math.round(p * 100)}%, ${formatTime(p * d)} of ${formatTime(d)}`);
    }
    slider.addEventListener('input', () => {
        const p = Number(slider.value) / 1000;
        describeSlider(p);
        onProgress(p);
        if (!scrubber.buffer) return;
        scrubber.setPosition(p);
        if (!scrubber.active) scrubber.start();
        clearTimeout(sliderTimer);
        sliderTimer = setTimeout(() => {
            if (follow.status.ring !== 'on') { scrubber.stop(); onProgress(NaN); }
        }, SLIDER_IDLE_MS);
    });

    /* ---------- Calibration (helper) ---------- */
    function needCamera() {
        if (follow.running) return false;
        calibrateMsg.textContent = 'Turn the camera on first: choose Follow my finger and Activate.';
        return true;
    }
    calibrateBtn.addEventListener('click', async () => {
        if (needCamera()) return;
        stopClicking();
        calibrateBtn.disabled = true;
        calibrateMsg.textContent = 'Looking for the mat and the ring…';
        try {
            const result = await follow.calibrateNow();
            calibrateMsg.textContent = result.ok ? describeCalibration(result) : calibrationMessage(result);
            if (!result.ok) {
                console.info('Calibration details:', {
                    reason: result.reason, markerIds: result.markerIds, markerError: result.markerError,
                    video: `${follow.video.videoWidth}x${follow.video.videoHeight}`,
                });
            }
        } catch (error) {
            console.error('Calibration failed:', error);
            calibrateMsg.textContent = calibrationMessage(null) + ' ' + (error?.message ?? '');
        } finally {
            calibrateBtn.disabled = false;
        }
    });
    // Saves the exact frame calibration sees (full camera size), so detection problems can be reproduced.
    $('follow-save-frame')?.addEventListener('click', () => {
        if (needCamera()) return;
        const video = follow.video;
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => {
            if (!blob) { calibrateMsg.textContent = 'Could not save the camera picture.'; return; }
            const link = document.createElement('a');
            link.href = URL.createObjectURL(blob);
            link.download = `camera-frame-${canvas.width}x${canvas.height}.png`;
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 5000);
            calibrateMsg.textContent = `Saved ${link.download} to your downloads. It stays on this computer.`;
        }, 'image/png');
    });

    function describeCalibration(c) {
        const way = c.direction > 0 ? 'anticlockwise' : 'clockwise (the ring is upside down, which is fine)';
        if (c.markerless) {
            return `Calibrated without the mat: the ring was found on its own, and the sound runs ${way} seen from above. Saved for next time. Keep the camera and the ring where they are; if either moves, choose Calibrate again.`;
        }
        return `Calibrated. The ring is about ${Math.round(c.radius * 2)} mm across, and the sound runs ${way} seen from above. Saved for next time.`;
    }

    function startClicking(mode) {
        if (needCamera()) return;
        if (mode === 'ring' && !follow.currentView) {
            calibrateMsg.textContent = 'First the mat: choose Calibrate, or click the mat corners yourself.';
            return;
        }
        clickMode = mode;
        clicks = [];
        setup.open = true;
        overlay.classList.add('clicking');
        cancelBtn.hidden = false;
        promptClick();
    }
    function stopClicking() {
        clickMode = null;
        clicks = [];
        overlay.classList.remove('clicking');
        cancelBtn.hidden = true;
    }
    function promptClick() {
        const n = clicks.length;
        calibrateMsg.textContent = clickMode === 'mat'
            ? `On the camera picture, click the centre of the ${MAT_CLICKS[n]} black square (${n + 1} of 4).`
            : `On the camera picture, click ${RING_CLICKS[n]} (${n + 1} of 3).`;
    }
    clickMatBtn.addEventListener('click', () => startClicking('mat'));
    clickRingBtn.addEventListener('click', () => startClicking('ring'));
    cancelBtn.addEventListener('click', () => { stopClicking(); calibrateMsg.textContent = 'Clicking cancelled.'; });

    overlay.addEventListener('click', async (event) => {
        if (!clickMode || !video.videoWidth) return;
        const rect = overlay.getBoundingClientRect();
        clicks.push({
            x: ((event.clientX - rect.left) / rect.width) * video.videoWidth,
            y: ((event.clientY - rect.top) / rect.height) * video.videoHeight,
        });
        if (clickMode === 'mat' && clicks.length === 4) {
            const plane = follow.setMatFromClicks(clicks);
            stopClicking();
            if (!plane.ok) { calibrateMsg.textContent = calibrationMessage(plane); return; }
            calibrateMsg.textContent = 'Mat found. Looking for the ring…';
            const result = await follow.findRingAgain();
            calibrateMsg.textContent = result.ok ? describeCalibration(result) : `${calibrationMessage(result)} Choose “Click the ring myself”.`;
        } else if (clickMode === 'ring' && clicks.length === 3) {
            const result = follow.setRingFromClicks(clicks);
            stopClicking();
            calibrateMsg.textContent = result.ok ? describeCalibration(result) : calibrationMessage(result);
        } else {
            promptClick();
        }
    });

    /* ---------- Start / stop (from the page's Activate / Deactivate) ---------- */
    let soundReady = null;
    async function loadSound() {
        const blob = await loadScrubSoundBlob();
        if (!blob) throw new Error('No trimmed sound saved');
        scrubber.load(await decodeForScrubbing(getAudioContext(), blob));
        describeSlider(Number(slider.value) / 1000);
    }

    /** Call from a user action (Activate). */
    async function start() {
        getAudioContext();                                    // create/resume inside the click, before any await
        panel.hidden = false;
        errorText.textContent = '';
        showStatus(follow.status);
        soundReady ??= loadSound().catch((error) => {
            soundReady = null;
            console.error('Could not read the trimmed sound:', error);
            errorText.textContent = 'Could not read your trimmed sound. Go back to New project and trim a sound first.';
        });
        await soundReady;
        try {
            await follow.start();
            announce(follow.status.calibrated
                ? 'Camera on. Run one fingertip around your ring.'
                : 'Camera on. Not calibrated yet: a sighted helper needs to set up the camera once. You can use the slider meanwhile.');
        } catch (error) {
            console.error('Could not start the camera:', error);
            errorText.textContent = `${cameraErrorMessage(error)} You can still use the slider.`;
        }
    }

    function stop() {
        clearTimeout(sliderTimer);
        stopClicking();
        follow.stop();
        scrubber.stop();
        ctx.clearRect(0, 0, overlay.width, overlay.height);
        latencyText.textContent = '';
        panel.hidden = true;
        onProgress(NaN);
    }

    window.addEventListener('pagehide', stop);
    return { start, stop, follow, scrubber, get lastFrame() { return lastFrame; } };
}
