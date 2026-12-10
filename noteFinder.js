import { Note } from "./music.js";

/**
 * Harmonic model of the instrument. Partial k (k = 1, 2, ...) of a stiff string is at
 *     f_k = k * f0 * sqrt(1 + B * k^2)        (B = inharmonicity coefficient)
 * i.e. it is  600 * log2(1 + B k^2)  cents sharp of the ideal k * f0.
 * A profile bounds B: 0 for ideal harmonic sources, typical maxima for guitar / piano strings.
 *
 * @typedef {Object} HarmonicProfile
 * @property {string} name
 * @property {number} maxB - upper bound of the inharmonicity coefficient (0 = pure harmonic series)
 */

/** @type {Object<string, HarmonicProfile>} */
export const HarmonicProfiles = Object.freeze({
    /** ideal harmonic series: voice, wind/brass, bowed strings, synths, test tones */
    harmonic: { name: "harmonic", maxB: 0 },
    /** guitar / bass / ukulele: B ~ 1e-5 .. 5e-4 */
    guitar: { name: "guitar", maxB: 1e-3 },
    /** piano: B ~ 1e-4 (mid range) .. 1e-2+ (top treble) */
    piano: { name: "piano", maxB: 2e-2 },
});

/** cents offset of partial k caused by inharmonicity B */
export function inharmonicityCents(B, k) {
    return 600 * Math.log2(1 + B * k * k);
}

/** linearization constant: inharmonicityCents(B, k) ~= LIN * B * k^2 for small B k^2 */
const LIN = 600 / Math.LN2;

/**
 * Finds the note whose harmonic series best matches the detected spectral peaks
 * and estimates the cents offset of its fundamental (compensating for inharmonicity).
 */
export function NoteFinder(profile = HarmonicProfiles.harmonic) {
    this.minAdjacentHarmonicsNum = 3;
    this.minHarmonicsNum = 4;
    this.harmonicsToCheck = 7;
    /** max distance (cents) between a predicted harmonic position and a peak */
    this.maxHarmonicDist = 50;
    /** if a peak lies this close (cents) to the midpoint of two adjacent harmonics, the real fundamental is likely lower */
    this.midpointDist = 20;
    /** @type {HarmonicProfile} */
    this.profile = profile;

    function findClosestPeek(peeks, freq, from = 0, to = peeks.length) {
        let best = undefined;
        let dist = Number.MAX_VALUE;
        let a = from, b = to;
        while (b > a) {
            const mid = (a + b) / 2 | 0;
            const diff = Note.intervalInCents(freq, peeks[mid]);
            if (Math.abs(diff) < Math.abs(dist))
                [dist, best] = [diff, mid];
            if (diff < 0)
                a = mid + 1;
            else
                b = mid;
        }
        return best !== undefined ? {idx: best, value: peeks[best], dist: dist} : undefined;
    }

    /**
     * Quick linearized fit  cents(k) = c0 + LIN * B * k^2,  B clamped to [0, maxB].
     * Used while matching harmonics to predict where the next one should be.
     */
    function quickFit(ks, ys, ws, maxB) {
        let sw = 0, sx = 0, sy = 0;
        for (let i = 0; i < ks.length; i++) {
            const x = ks[i] * ks[i];
            sw += ws[i]; sx += ws[i] * x; sy += ws[i] * ys[i];
        }
        const mx = sx / sw, my = sy / sw;
        if (maxB <= 0 || ks.length < 2)
            return { c0: my, B: 0 };
        let sxx = 0, sxy = 0;
        for (let i = 0; i < ks.length; i++) {
            const dx = ks[i] * ks[i] - mx;
            sxx += ws[i] * dx * dx;
            sxy += ws[i] * dx * (ys[i] - my);
        }
        const slope = sxx > 0 ? sxy / sxx : 0;
        const B = Math.min(maxB, Math.max(0, slope / LIN));
        return { c0: my - LIN * B * mx, B: B };
    }

    /**
     * Exact weighted least squares fit of  cents(k) = c0 + inharmonicityCents(B, k)  over B in [0, maxB]
     * (for a fixed B, c0 is the weighted mean of the residuals; B is found by a grid search + refinement).
     */
    function exactFit(ks, ys, ws, maxB) {
        const evalB = B => {
            let sw = 0, s = 0;
            for (let i = 0; i < ks.length; i++) {
                sw += ws[i];
                s += ws[i] * (ys[i] - inharmonicityCents(B, ks[i]));
            }
            const c0 = s / sw;
            let err = 0;
            for (let i = 0; i < ks.length; i++) {
                const r = ys[i] - inharmonicityCents(B, ks[i]) - c0;
                err += ws[i] * r * r;
            }
            return { c0, B, err };
        };
        let best = evalB(0);
        if (maxB <= 0 || ks.length < 3)
            return best;
        const steps = 48, minB = 1e-6;
        const ratio = Math.pow(maxB / minB, 1 / steps);
        let bestStep = -1;
        for (let i = 0, B = minB; i <= steps; i++, B *= ratio) {
            const r = evalB(B);
            if (r.err < best.err)
                [best, bestStep] = [r, i];
        }
        if (bestStep >= 0) {
            // golden section refinement between neighbouring grid points
            let lo = best.B / ratio, hi = Math.min(maxB, best.B * ratio);
            for (let it = 0; it < 20; it++) {
                const m1 = lo + (hi - lo) * 0.382, m2 = lo + (hi - lo) * 0.618;
                if (evalB(m1).err < evalB(m2).err) hi = m2; else lo = m1;
            }
            const r = evalB((lo + hi) / 2);
            if (r.err < best.err)
                best = r;
        }
        return best;
    }

    /**
     * @param {Array<number>} peeks - peak frequencies, sorted ascending
     * @param {Array<Note>} notes - candidate notes
     * @param {Array<number>} [peekWeights] - optional per-peak weights (e.g. dB above noise floor)
     * @returns {{note: Note, avgCentDiff: number, frequency: number, inharmonicity: number} | undefined}
     */
    this.findBestNote = function (peeks, notes, peekWeights = undefined) {
        const hLength = this.harmonicsToCheck;
        const maxB = this.profile.maxB;
        let bestNote = undefined;
        let bestHarmonics = undefined;
        let bestScore = 0;
        if (peeks.length === 0)
            return undefined;
        const weight = peek => peekWeights ? Math.max(1e-3, peekWeights[peek.idx]) : 1;

        notes.forEach(no => {
                const harmonicsPeeks = new Array(hLength);
                let harmonicsPresentNum = 0;
                const ks = [], ys = [], ws = [];
                let fit = { c0: 0, B: 0 };
                for (let h = 0; h < hLength; h++) {
                    const k = h + 1;
                    // predicted position of this partial from the harmonics matched so far
                    const predictedCents = fit.c0 + inharmonicityCents(fit.B, k);
                    const expected = no.frequency(h) * Math.pow(2, predictedCents / 1200);
                    const peek = findClosestPeek(peeks, expected);
                    if (Math.abs(peek.dist) < this.maxHarmonicDist) {
                        // store the offset relative to the ideal harmonic k * f_note
                        peek.dist = Note.intervalInCents(no.frequency(h), peek.value);
                        harmonicsPeeks[h] = peek;
                        harmonicsPresentNum++;
                        ks.push(k); ys.push(peek.dist); ws.push(weight(peek));
                        fit = quickFit(ks, ys, ws, maxB);
                    }
                }
                if (harmonicsPresentNum < this.minHarmonicsNum)
                    return;

                let adjHarmonicsPresent = 0;

                for (let i = 1; i < harmonicsPeeks.length; i++)
                    if (harmonicsPeeks[i] && harmonicsPeeks[i - 1]) {
                        const peekA = harmonicsPeeks[i - 1];
                        const peekB = harmonicsPeeks[i];
                        const midFreq = (peekB.value + peekA.value) / 2;
                        // search strictly between the two harmonics
                        const midPeek = findClosestPeek(peeks, midFreq, peekA.idx + 1, peekB.idx);
                        if (midPeek && Math.abs(midPeek.dist) < this.midpointDist)
                            continue;
                        adjHarmonicsPresent++;
                    }

                if (adjHarmonicsPresent < this.minAdjacentHarmonicsNum)
                    return;

                const score = harmonicsPresentNum + adjHarmonicsPresent * 1.5;
                if (score > bestScore) {
                    bestScore = score;
                    bestNote = no;
                    bestHarmonics = harmonicsPeeks;
                }
            }
        );

        if (bestNote === undefined)
            return undefined;

        const ks = [], ys = [], ws = [];
        bestHarmonics.forEach((peek, h) => {
            if (peek === undefined)
                return;
            ks.push(h + 1); ys.push(peek.dist); ws.push(weight(peek));
        });
        const fit = exactFit(ks, ys, ws, maxB);
        return {
            note: bestNote,
            avgCentDiff: fit.c0,
            frequency: bestNote.frequency() * Math.pow(2, fit.c0 / 1200),
            inharmonicity: fit.B
        };
    }
}
