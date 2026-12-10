import { AverageBuffer } from "./average.js";
import { Note } from "./music.js";

/**
 * @typedef {Object} TrackedPeak
 * @property {number} freq - smoothed (running average) frequency
 * @property {number} value - magnitude from the last detection
 * @property {number} lastSeen - timestamp (ms) of the last detection
 * @property {number} hits - number of frames the peak was detected in
 * @property {boolean} active - detected in the current frame
 * @property {number} fade - 1 while active, decreasing to 0 over the hold time
 */

/**
 * Tracks spectral peaks across frames:
 *  - matches each detected peak to the closest existing track (within maxCentsDist),
 *  - smooths a track's frequency with a running average over the last `averageLength` detections,
 *  - keeps a track alive for `holdMs` after it was last detected (so labels don't vanish instantly),
 *  - reports a track only after it was seen in `minHits` frames (suppresses one-frame flickers).
 */
export class PeakTracker {
    constructor({ maxCentsDist = 40, holdMs = 500, averageLength = 4, minHits = 2 } = {}) {
        this.maxCentsDist = maxCentsDist;
        this.holdMs = holdMs;
        this.averageLength = averageLength;
        this.minHits = minHits;
        /** @type {Array<TrackedPeak & {_avg: AverageBuffer}>} */
        this._tracks = [];
    }

    /**
     * @param {Array<{freq: number, value: number}>} peaks - detections from the current frame
     * @param {number} now - timestamp in ms
     * @returns {Array<TrackedPeak>} visible tracks, sorted by frequency
     */
    update(peaks, now = performance.now()) {
        const tracks = this._tracks;
        tracks.forEach(t => t.active = false);

        // strongest detections claim tracks first
        const sorted = [...peaks].sort((a, b) => b.value - a.value);
        for (const peak of sorted) {
            let best = null, bestDist = this.maxCentsDist;
            for (const t of tracks) {
                if (t.active)
                    continue;
                const dist = Math.abs(Note.intervalInCents(t.freq, peak.freq));
                if (dist < bestDist)
                    [best, bestDist] = [t, dist];
            }
            if (best === null) {
                best = { _avg: new AverageBuffer(this.averageLength), hits: 0 };
                tracks.push(best);
            }
            best._avg.putValue(peak.freq);
            best.freq = best._avg.average();
            best.value = peak.value;
            best.lastSeen = now;
            best.hits++;
            best.active = true;
        }

        for (let i = tracks.length - 1; i >= 0; i--) {
            const t = tracks[i];
            const age = now - t.lastSeen;
            // tracks that never got confirmed die immediately, confirmed ones are held
            if ((!t.active && t.hits < this.minHits) || age > this.holdMs)
                tracks.splice(i, 1);
            else
                t.fade = t.active ? 1 : 1 - age / this.holdMs;
        }

        return tracks.filter(t => t.hits >= this.minHits).sort((a, b) => a.freq - b.freq);
    }

    reset() {
        this._tracks.length = 0;
    }
}

/**
 * Stabilizes NoteFinder output for a tuner display:
 *  - running average of the estimated fundamental frequency while the note stays the same,
 *  - a different note must be detected in `switchFrames` consecutive frames before the display switches,
 *  - the last note is held for `holdMs` after the signal disappears (reported as `held`).
 */
export class NoteHold {
    constructor({ holdMs = 1500, averageLength = 4, switchFrames = 2 } = {}) {
        this.holdMs = holdMs;
        this.switchFrames = switchFrames;
        this._avg = new AverageBuffer(averageLength);
        /** @type {Note} */
        this._note = null;
        this._lastSeen = 0;
        this._candidate = null;
        this._candidateHits = 0;
    }

    reset() {
        this._note = null;
        this._candidate = null;
        this._avg.reset();
    }

    /**
     * @param {{note: Note, frequency: number} | undefined} result - NoteFinder result for the current frame
     * @param {number} now - timestamp in ms
     * @returns {{note: Note, frequency: number, cents: number, held: boolean, fade: number} | null}
     */
    update(result, now = performance.now()) {
        if (result) {
            const sameNote = this._note && result.note.midiNumber === this._note.midiNumber;
            if (sameNote) {
                this._candidate = null;
                this._avg.putValue(result.frequency);
                this._lastSeen = now;
            } else {
                if (this._candidate && this._candidate.midiNumber === result.note.midiNumber)
                    this._candidateHits++;
                else
                    [this._candidate, this._candidateHits] = [result.note, 1];

                if (!this._note || this._candidateHits >= this.switchFrames) {
                    this._note = result.note;
                    this._candidate = null;
                    this._avg.reset();
                    this._avg.putValue(result.frequency);
                    this._lastSeen = now;
                }
            }
        }

        if (!this._note)
            return null;
        const age = now - this._lastSeen;
        if (age > this.holdMs) {
            this._note = null;
            this._avg.reset();
            return null;
        }
        const frequency = this._avg.average();
        const held = age > 0;
        return {
            note: this._note,
            frequency: frequency,
            cents: Note.intervalInCents(this._note.frequency(), frequency),
            held: held,
            fade: held ? 1 - age / this.holdMs : 1
        };
    }
}
