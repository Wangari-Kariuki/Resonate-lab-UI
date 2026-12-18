/* Granular scrubber: plays a sound at any position using short overlapping grains.
   Extracted from the audio engine in Resonate-Data-Lab/audio-scrubber (app.js, MIT license),
   without the mouse or canvas code. Position is a 0..1 fraction of the sound, not seconds,
   so it works for any duration. */

export const GRAIN_DEFAULTS = Object.freeze({
    grainDuration: 0.20,   // s, length of one grain
    overlap: 4,            // grains playing at once; a new grain starts every grainDuration / overlap (50 ms)
    fade: 0.04,            // s, fade in/out at each end of a grain (no clicks)
    lookahead: 0.10,       // s, how far ahead each grain is scheduled
    jitter: 0.015,         // s, random +/- offset per grain so repeated grains do not buzz
    startRamp: 0.05,       // s, master fade in on start()
    stopRamp: 0.12,        // s, master fade out on stop()
});

export class GranularScrubber {
    /**
     * @param {object} options
     * @param {() => AudioContext} options.getContext  returns the (shared) AudioContext; called lazily
     * @param {AudioNode} [options.destination]         where the sound goes; defaults to context.destination
     * Any key of GRAIN_DEFAULTS can be passed to override it.
     */
    constructor({ getContext, destination = null, ...grain } = {}) {
        if (typeof getContext !== 'function') throw new TypeError('GranularScrubber needs a getContext function');
        this.getContext = getContext;
        this.destination = destination;
        this.options = { ...GRAIN_DEFAULTS, ...grain };
        this.buffer = null;
        this.progress = 0;
        this.active = false;
        this.timer = null;
        this.master = null;   // created on first start(), so nothing touches audio before a user action
    }

    /** Use this AudioBuffer from now on. Safe to call while playing. */
    load(audioBuffer) {
        this.buffer = audioBuffer ?? null;
        if (!this.buffer) this.stop();
    }

    /** Where to play, as a fraction of the sound (0 = start, 1 = end). */
    setPosition(progress) {
        const p = Number(progress);
        this.progress = Number.isFinite(p) ? Math.min(1, Math.max(0, p)) : 0;
    }

    /** Start playing grains. Call the first time from a user action (click/key) so the browser allows audio. */
    start() {
        if (this.active || !this.buffer) return;
        const ac = this.getContext();
        if (ac.state === 'suspended') ac.resume().catch(() => {});
        this._ensureMaster(ac);
        this.active = true;
        const { overlap, grainDuration, startRamp } = this.options;
        this._rampMaster(1 / overlap, startRamp);
        this._scheduleGrain();
        this.timer = setInterval(() => { if (this.active) this._scheduleGrain(); }, (grainDuration / overlap) * 1000);
    }

    /** Fade out and stop scheduling grains. */
    stop() {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
        if (!this.active) return;
        this.active = false;
        this._rampMaster(0, this.options.stopRamp);
    }

    /**
     * Short dip in volume, used when the finger crosses the start/end seam: the old grains fade out
     * and the grains for the new position (scheduled `lookahead` ahead) fade in, so the jump does not click.
     */
    duck(seconds = 0.06) {
        if (!this.active || !this.master) return;
        const gain = this.master.gain;
        const now = this.master.context.currentTime;
        const full = 1 / this.options.overlap;
        const low = now + this.options.lookahead;           // when the first new grain starts
        gain.cancelScheduledValues(now);
        gain.setValueAtTime(gain.value, now);
        gain.linearRampToValueAtTime(0.05 * full, low);
        gain.linearRampToValueAtTime(full, low + seconds);
    }

    /** Stop and release audio nodes. The scrubber can be started again after a new load(). */
    dispose() {
        this.stop();
        if (this.master) this.master.disconnect();
        this.master = null;
        this.buffer = null;
    }

    _ensureMaster(ac) {
        if (this.master && this.master.context === ac) return;
        this.master = ac.createGain();
        this.master.gain.value = 0;
        this.master.connect(this.destination ?? ac.destination);
    }

    _rampMaster(value, seconds) {
        if (!this.master) return;
        const gain = this.master.gain;
        const now = this.master.context.currentTime;
        gain.cancelScheduledValues(now);
        gain.setValueAtTime(gain.value, now);
        gain.linearRampToValueAtTime(value, now + seconds);
    }

    _scheduleGrain() {
        const { buffer, master } = this;
        if (!buffer || !master) return;
        const ac = master.context;
        const { grainDuration, fade, lookahead, jitter } = this.options;
        const startTime = ac.currentTime + lookahead;
        const pos = this.progress * buffer.duration + (Math.random() * 2 - 1) * jitter;
        const offset = Math.max(0, Math.min(buffer.duration - grainDuration, pos));

        const src = ac.createBufferSource();
        src.buffer = buffer;
        const env = ac.createGain();
        src.connect(env);
        env.connect(master);

        env.gain.setValueAtTime(0, startTime);
        env.gain.linearRampToValueAtTime(1, startTime + fade);
        env.gain.setValueAtTime(1, startTime + grainDuration - fade);
        env.gain.linearRampToValueAtTime(0, startTime + grainDuration);

        src.start(startTime, offset, grainDuration);
        src.onended = () => { src.disconnect(); env.disconnect(); };
    }
}
