# Finger scrubbing: granular audio + computer vision

The plan for letting a user run a fingertip around their printed torus and hear the matching moment
of the sound. It covers two parts:

- **Part A:** integrating the granular sound scrubber (Steps 0–2)
- **Part B:** adding computer vision (Steps 3–7)

Sources: the task brief in `Frontend/prompt.txt`, and the plans and notes from earlier Claude Code
sessions on branch `feature/finger-scrub` (10 and 12 November 2026). Status is as of 22 November 2026.

| Step | What | Status |
|---|---|---|
| 0 | Inspect both repos | ✅ Done |
| 1 | Granular engine module | ✅ `bd9afd2` |
| 2 | Connect real sounds | ✅ `f5216c3` |
| 3 | Fingertip tracking | ✅ `70a1d1b`, `1aed194` |
| — | Visible notch at θ = 0 in the STL | ✅ Built (`--camera-tab`), now passed by `Backend/app.js` |
| 4 | Calibration | ✅ Built (not committed); needs a check with a real camera and printed mat |
| 5 | Fingertip to time | ✅ Built (not committed) |
| 6 | UI integration | ✅ Built (not committed) |
| 7 | Tests and measurement | ⏳ Not started |

---

## Step 0: Facts that both parts depend on

**Reference scrubber** ([Resonate-Data-Lab/audio-scrubber](https://github.com/Resonate-Data-Lab/audio-scrubber), `app.js`, MIT license):
- `GranularScrubber(audioCtx, buffer)` has `setPosition(secs)` (in **seconds**, clamped to a
  hard-coded `DURATION = 10`), `start()` and `stop()`. There is no `dispose`.
- Grains: 200 ms long, overlap ×4 (a new grain every 50 ms), 40 ms fades, scheduled 100 ms ahead,
  ±15 ms random jitter. Master gain ramps to 1/4 over 50 ms on start and to 0 over 120 ms on stop.
  Grains are scheduled with `setInterval`.
- `_ringProgress`: `atan2(dy, dx)`, then (θ + π/2) / 2π. That puts 0 at the top and runs **clockwise**.
- Audio is cut or padded to 10 s (`normalize10s`).

**This app:**
- **Audio storage:** Blobs in IndexedDB (`projectstore.js`, key `current`), in the fields `trimmedWav`
  and `originalAudio`. The STL is made from `trimmedWav`.
- **My Sounds:** `my-sounds.html` + `my_sounds.js`, playing through `<audio>` → `StereoPannerNode`.
  Activate, Restart and Deactivate already exist. The torus is drawn by `ringScene.js` (Three.js from
  a CDN import map). The only shared AudioContext is in `sound.js`.
- **Duration:** the WAV's real length. No start angle is stored. The ring diameter chosen on
  Printing options is not saved in the project.
- **Time direction:** θ = 2π·t/T, **counter-clockwise seen from above**, starting at +X
  (`Backend/audio_ring_to_stl.py`). This is the **opposite** of the reference scrubber, and a ring
  turned upside down looks clockwise, so the direction must come from calibration.
- **Time zero:** a raised sawtooth bump at θ = 0 (`add_start_marker`). It can be felt, but a webcam
  probably can't see it.
- **Amplitude** (200–1000 Hz band level) controls **tube thickness**, not distance from the centre.
  The ring's centre line is a true circle, so the finger's angle around the centre is enough to find
  the time.

---

## Part A: Integrating the granular sound scrubber

### Step 1: Extract the engine ✅ (`bd9afd2`)

1. Create `Frontend/Scripts/audio/granularScrubber.js` with no mouse or canvas code.
2. Interface: `load(audioBuffer)`, `setPosition(progress0to1)`, `start()`, `stop()`, `dispose()`.
   Note that the reference uses seconds; the module takes 0–1.
3. Keep the reference grain settings (200 ms grains, 4× overlap, 40 ms fades, 100 ms lookahead,
   15 ms jitter) and expose them as options.
4. End the module in a gain node so fades are possible.
5. Reuse the shared AudioContext from `sound.js` and resume it on a user gesture (autoplay rules).
6. Add a temporary debug slider (`Frontend/Scripts/audio/scrubDebug.js`) behind `?debug=scrub`.

**Acceptance:** the slider drives `setPosition` and the audio plays at the right spot without clicks.

### Step 2: Connect it to saved sounds ✅ (`f5216c3`)

1. Add `Frontend/Scripts/audio/soundBuffer.js`.
2. Decode the saved `trimmedWav` blob at the AudioContext's own sample rate (My Sounds previously
   forced 44.1 kHz).
3. Mix stereo down to mono.
4. Take the duration from the buffer; don't assume 10 s.
5. Decode on the user's click.

**Acceptance:** the slider scrubs a real saved sound.

**Test results:** on a 7.3 s sound, positions 0 → 0 s, 0.5 → 3.65 s, 1 → 7.1 s (end minus one
grain). Bad or out-of-range values clamp safely. Mono mixdown averages channels correctly; mono
input passes through unchanged.

### How the scrubber sounds

| Finger movement | What you hear |
|---|---|
| Still | A steady texture of that one moment |
| Slow | The sound stretched out |
| Normal speed | Close to normal playback |
| Backwards | The sound in reverse order |

---

## Part B: Adding computer vision

### Setup assumed

- The ring lies **flat and still** on a mat; a camera looks **down** from above.
- The camera follows the **index fingertip**, not the ring.
- Holding the ring up and moving it would invalidate calibration. Supporting that would mean finding
  the ring in every frame, which is a much bigger job.

### Decisions already made

| Question | Answer |
|---|---|
| Where does θ = 0 come from? | A **visible notch added to the STL** in `audio_ring_to_stl.py` (not a mat marker). Keep it small and additive, behind a CLI flag, with the audio-to-shape mapping unchanged. |
| Who calibrates? | A **sighted helper** does first-time setup (mat and camera). Later sessions must work for a blind user alone. |
| Dependencies | **npm + Vite**, with the MediaPipe WASM and model **hosted by the app**. |
| Which sound? | `trimmedWav`, the audio the print is made from. |

### Per-frame pipeline

| # | Stage | What it does | Step |
|---|---|---|---|
| 1 | Camera | `getUserMedia` at 1280×720, explained to the user first; stopped on Deactivate and `pagehide` | 3 ✅ |
| 2 | Hand detection | MediaPipe HandLandmarker (VIDEO mode, 1 hand) finds 21 points | 3 ✅ |
| 3 | Fingertip | Point 8 (index fingertip) in camera pixels | 3 ✅ |
| 4 | Smoothing | One Euro filter (`minCutoff 1.5`, `beta 0.01`) | 3 ✅ |
| 5 | Straighten the view | Homography from mat calibration → top-down plane | 4 ✅ |
| 6 | Angle | `atan2(finger − centre)`, measured from θ₀, in the calibrated direction | 5 ✅ |
| 7 | On the ring? | Within a band around the ring → play; outside → fade out | 5 ✅ |
| 8 | Progress | `θ / 2π` → `scrubber.setPosition(progress)` | 5 ✅ |
| 9 | Sound | Granular scrubber plays `trimmedWav` at that point | 1–2 ✅ |

### Step 3: Fingertip tracking ✅ (`70a1d1b`, `1aed194`)

1. Install `@mediapipe/tasks-vision` via npm.
2. Add `npm run setup:vision` (`scripts/setup-vision.mjs`). It copies the WASM files to
   `Frontend/public/vendor/mediapipe/wasm/` and downloads `hand_landmarker.task` (float16, ~7.8 MB)
   to `Frontend/public/models/` (gitignored; `-- --force` re-downloads).
3. Add `Frontend/Scripts/vision/handTracker.js`: HandLandmarker in VIDEO mode, landmark 8.
4. Add `Frontend/Scripts/vision/oneEuroFilter.js` (our own ~50 lines, no package).
5. Explain the camera before asking permission; stop every track on Deactivate and `pagehide`.
6. Add a debug overlay (`Frontend/Scripts/vision/trackerDebug.js`) behind `?debug=finger`, using
   shapes and text labels, not colour alone. Show frame rate and capture-to-fingertip time.
7. Show a clear message when the camera fails inside an embedded preview.

**Acceptance:** fingertip tracked at an interactive frame rate on a mid-range laptop. **Still needs a
browser check by you.**

**Test results:** with a still finger, jitter drops from ~7.9 px to ~3.6 px. At 600 px/s the filter
lags ~16 ms.

**Known limits:** the video isn't mirrored (it's meant to look down at the mat). It only works under
`npm run dev`; `vite build` only outputs `Frontend/index.html`, so pages under `Pages/` aren't deployed.

### Before Step 4: Add the visible notch to the STL ✅

1. In `Backend/audio_ring_to_stl.py`, add separate geometry at θ = 0 that a webcam can pick out
   (the existing sawtooth is the same height as the loudest point, so it's tactile only).
2. Put it behind a CLI flag; don't touch the audio-to-shape mapping.
3. Check the mesh is still closed (every edge shared by exactly 2 faces), as was done for the start marker.

**What was built:** `build_camera_tab()`, turned on with `--camera-tab` (off by default). It's a
raised tab rather than a cut-in notch, for the same reason as the start marker: θ = 0 is the thinnest part of the tube.
- **Shape:** a flat fin pointing outward, the only thing that breaks the ring's round outline from
  above. Its straight radial edge is exactly at θ = 0, and its slope runs back to the ring in the
  direction the sound plays (counter-clockwise from above), echoing the tactile sawtooth. If the ring
  is upside down, the fin looks mirrored, so **one feature gives both θ₀ and the direction** (Step 4.4).
- **Size:** relative to the ring, so it works in mm and in the default metre units. It sticks out
  20 % of the ring radius past the tube (6 mm on a 60 mm ring) and is about 0.04 × the radius thick,
  thicker where needed to reach well into the tube.
- **Printing:** a separate closed shell overlapping the tube (slicers merge overlapping shells). Its
  bottom is flush with the ring's lowest point, so it needs no support and the ring still lies flat.
  It's never taller than the ring.
- **Tested:** app settings (60/3/64, 40/0.5/24, 80/6/160 without the start marker) and the defaults.
  Both shells are closed and wound the same way, the ring part is byte-identical to output without
  the flag, and a top-down render shows the fin at +X.
- **Now on:** `Backend/app.js` passes `--camera-tab` for `/api/stl`, so new prints from the app have the fin.
- **Found while testing:** the ring's own faces are wound **inward** (negative signed volume), and
  this predates the tab. The tab copies the ring's winding so both shells match. Most slicers
  fix inverted meshes, but it's worth fixing in `mesh_to_triangles` separately.

### Step 4: Calibration ✅ (built)

1. Add `Frontend/Scripts/vision/calibration.js`.
2. Detect ArUco markers on a printable mat (include a PDF of the mat) and compute a homography from
   camera pixels to a top-down plane.
3. Find the ring centre and radius from the mat's printed outline, with a click-to-calibrate
   fallback for the sighted helper.
4. Find θ = 0 by detecting the **STL notch** (the `--camera-tab` fin: its straight edge is θ = 0),
   and work out the direction from which side its slope is on (a flipped ring runs clockwise).
5. Save calibration in `sessionStorage`; add a **Recalibrate** button. If the camera or mat has moved,
   tell the user to ask the helper to recalibrate.
6. Library choice (ask before adding either):
   - **A. OpenCV.js** (named in the brief): ~8 MB, and the standard build may not include ArUco.
   - **B. js-aruco2** (small, pure JS) plus ~40 lines of our own homography code. **Recommended.**

**Calibration flow:**
- *First time (helper):* place mat and camera, put the ring on the outline → app finds corner
  markers → finds centre, radius and notch (or the helper clicks them) → saved.
- *Later (user alone):* put the ring back on the outline by touch, bump at the marked start → saved
  calibration is reused.

**What was built:**
- **Library:** js-aruco2 2.0.0 (option B). It's a classic script that sets `window.AR`, so
  `npm run setup:vision` copies `cv.js` and `aruco.js` to `Frontend/public/vendor/js-aruco2/` and
  `calibration.js` loads them with `<script>` tags. The Node tests `require` it directly.
- **Mat:** `Frontend/Assets/calibration-mat.pdf`, made by `npm run make:mat` (`scripts/make-mat.mjs`,
  a hand-written PDF, no dependency). The layout lives in `vision/mat.js`: 4 markers of 30 mm
  (dictionary `ARUCO_MIP_36h12`, ids 0–3 clockwise from top left) centred at ±75 mm, light grey
  dashed guide circles for 40/50/60/70/80 mm rings, a centre cross and a 100 mm check line. It fits
  A4 and Letter at 100 %. **One mat works for every ring.** It suggests a felt bump on the centre
  cross so the ring can be placed by touch.
- **Homography:** `vision/homography.js` (normalised DLT, least squares over all marker corners;
  2 visible markers are enough). Mat coordinates are mm with y towards the top of the paper, so
  angles run counter-clockwise from above, like the STL.
- **Ring, θ₀ and direction:** `vision/ringFinder.js`. 720 rays in the top-down plane find the tube,
  and a circle is fitted to the middle of the tube (its edges follow the sound). The fin is wherever
  the outer edge sticks out past `R + (R − inner)`. Its steep end is θ₀; the side its slope is on
  gives the direction (+1 counter-clockwise, −1 for an upside-down ring). Ring vs paper: darker than
  65 % of the paper's brightness, or a saturated colour (yellow works; a white ring won't).
- **Ring size:** Printing options now saves `ringDiameter` in the project, which guides the search.
- **Click fallback** (sighted helper): the 4 marker centres, and/or the ring centre, the start (fin
  edge) and a point a little further along.
- **Saved in `localStorage`, not `sessionStorage`** (changed from the plan): sessionStorage is
  cleared when the tab closes, which would break "later sessions work for a blind user alone".
- **Fixes itself:** while no hand is in view, the markers and ring are checked every 3 s. If the
  camera moved (> 6 px) or the ring moved or turned (> 3 mm or ~3.5°) and two checks agree, the
  calibration updates and the user is told. If the mat is visible but the ring isn't found, the
  user is told to put the ring back or ask the helper.

**Tested** (`npm test`, `tests/vision.test.mjs` with drawn frames from `tests/syntheticMat.mjs`):
through a slanted perspective, all 4 markers are found with the right corner order; θ₀ is within
0.04 rad with the right direction for upright and flipped rings, 40–80 mm rings, off-centre rings, a
yellow ring, and a frame with noise and uneven light. In headless Edge with a fake camera playing a
drawn mat video, the page calibrated to θ₀ = 2.195 rad (drawn at 2.2), direction −1, radius
30.08 mm (drawn at 30).

### Step 5: Fingertip to time ✅ (built)

1. Write a pure, DOM-free function: `fingerToProgress(point, H, centre, θ0, direction)`.
2. Transform the fingertip through the homography, take `atan2` around the centre, subtract θ₀,
   apply direction, normalise to 0–1, call `setPosition(progress)`.
3. **Ring band:** if the distance from the centre is outside a tolerance band, fade out.
4. **Seam:** a short crossfade where 1 wraps to 0, so it doesn't click.
5. **Hand lost:** ~250 ms grace period, then fade out.
6. **Sound cues and announcements:** "hand found", "hand lost", "off the ring", only on change.

**Acceptance:** moving a finger around a printed or on-screen torus plays the correct moments;
dead zones behave as described.

**What was built:**
- `vision/fingerMapping.js`: `fingerToProgress(point, matFromCam, centre, θ0, direction, radius)`
  (pure), `RingBand` (on within ±10 mm of the centre line, off past ±13 mm) and `crossedSeam`.
- `vision/fingerScrub.js` (`FingerScrub`): HandTracker frame → mapping → scrubber. Off the ring for
  more than 120 ms → `scrubber.stop()` (its own 120 ms fade). Crossing the seam → the new
  `GranularScrubber.duck()`, a dip timed to the first new grain. Hand gone for more than 250 ms →
  fade out. Status events fire only on change. It keeps the average capture-to-`setPosition` time
  for Step 7.
- **Still to check by hand:** real latency, and whether ±10 mm suits real fingers.

### Step 6: UI integration ✅ (built)

1. On My Sounds, add an **Auto play / Follow my finger** radio group (keyboard and screen-reader friendly).
2. Auto play keeps today's Restart / Deactivate behaviour exactly.
3. Follow my finger turns on the camera path; the on-screen torus shows the finger's position.
4. Status lines (Camera on, Hand detected, Calibrated) shown as text and spoken through the existing
   announcer, only when they change.
5. Keyboard and mouse alternatives: the slider and arrow keys drive `setPosition` directly.
6. All camera processing stays in the browser; no frames are uploaded.

**What was built:** `my-sounds.html` + `vision/followUi.js`, wired into `my_sounds.js`.
- A **How to play** radio group (Auto play / Follow my finger) above the buttons. Auto play is
  unchanged. Switching modes while active deactivates first.
- Follow my finger: Activate starts the camera and decodes `trimmedWav`; Restart is hidden; Deactivate
  turns the camera off. The torus stays still and the orange dot shows where the finger is.
- Status list (Camera, Hand, Finger on the ring, Calibrated) as text. Announced only on change:
  "Hand found", "Hand lost", "Off the ring", "Calibrated", camera or ring moved, needs the helper.
  Short tones for the same events when sound effects are on.
- A **Place in the sound** slider (mouse and arrow keys) drives `setPosition`, and still works if the
  camera fails. It follows the finger while it doesn't have focus.
- **Camera and calibration (for a sighted helper)** `<details>`: setup steps, the mat PDF link,
  Calibrate / Recalibrate, the click fallbacks, the camera view with an overlay (ring, start line,
  direction arrow, fingertip; shapes and labels, not colour alone) and frame rate and latency.
- The old test panels are back behind `?debug=scrub,finger`.
- **Tested** in headless Edge with a fake camera: mode switch, Activate (camera on, status and
  announcement), slider text, calibration messages, Deactivate (camera off), no console errors.

### Step 7: Tests and measurement ⏳

1. Tests with `node --test` (built in, no dependency): known angles → progress, including the seam,
   a flipped direction and a θ₀ offset.
2. Log end-to-end latency (frame capture → `setPosition`, via `performance.now`). Target < ~100 ms.
3. Manual checklist: lighting changes, left and right hands, a hand leaving the frame, moving the print slightly.
4. README section: setup, calibration, known limits (a single overhead camera can't tell touching
   from hovering), and how to tune the smoothing and ring tolerance.
5. Summary of assumptions, unresolved questions and follow-ups.

---

## Modules

| Module | Role | Where |
|---|---|---|
| `@mediapipe/tasks-vision` (^1.2.2, npm) | HandLandmarker, 21 hand points | `vision/handTracker.js` |
| `hand_landmarker.task` (float16) | The trained model | `Frontend/public/models/` |
| MediaPipe WASM | Runs the model in the browser | `Frontend/public/vendor/mediapipe/wasm/` |
| One Euro filter (own code) | Fingertip smoothing | `vision/oneEuroFilter.js` |
| getUserMedia | Camera | `vision/handTracker.js` |
| Web Audio API | Plays the grains | `audio/granularScrubber.js`, `audio/soundBuffer.js` |
| Granular scrubber (ported, MIT) | Plays any position, forward, back or held | `audio/granularScrubber.js` |
| Vite | Resolves the MediaPipe import in dev | `npm run dev` |
| Three.js (CDN) | On-screen torus | `ringScene.js` |
| js-aruco2 (^2.0.0, npm, MIT) | Mat marker detection | `vision/calibration.js`, served from `/vendor/js-aruco2/` |
| Homography, ring finder (own code) | Top-down view, ring centre, θ₀, direction | `vision/homography.js`, `vision/ringFinder.js` |

## How to try what exists today

1. `npm install` and `npm run setup:vision` (run it again so js-aruco2 is copied), then `npm run dev`.
   `npm test` runs the vision tests.
2. Print `Frontend/Assets/calibration-mat.pdf` at 100 %, tape it under a camera looking down, and put
   a ring printed **with the fin** (any new print from the app) on its circle.
3. Open `http://127.0.0.1:5173/Pages/my-sounds.html`, choose **Follow my finger**, then Activate.
4. Open **Camera and calibration**, keep hands out of view and press **Calibrate**. Check that the
   start line sits on the fin's straight edge and the arrow points the way the sound runs.
5. Run a fingertip around the ring. Note the latency line (target < 100 ms).

Old test panels: `my-sounds.html?debug=scrub,finger`.

## Constraints from the brief

- Match the existing code style and bundler; add only the dependencies needed.
- No Python/Blender changes except the agreed notch.
- One small commit per step, each leaving the app runnable. Don't stage unrelated edits,
  `Backend/tmp/` or `node_modules` (which is tracked in this repo).
- Don't break existing features.
- Accessibility: keyboard and mouse alternatives; overlays don't rely on colour alone.

## Links

- Reference scrubber: https://github.com/Resonate-Data-Lab/audio-scrubber
- MediaPipe Hand Landmarker (web): https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker/web_js
- `@mediapipe/tasks-vision`: https://www.npmjs.com/package/@mediapipe/tasks-vision
- Model: https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task
- One Euro filter: https://gery.casiez.net/1euro/
- Web Audio API: https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API
- getUserMedia: https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia
- OpenCV.js: https://docs.opencv.org/4.x/d5/d10/tutorial_js_root.html
- ArUco detection: https://docs.opencv.org/4.x/d5/dae/tutorial_aruco_detection.html
- js-aruco2: https://github.com/damianofalcioni/js-aruco2
- Node test runner: https://nodejs.org/api/test.html
