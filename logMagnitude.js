import { Transform } from "./transform.js";

export class LogMagnitude extends Transform {
    /**
     * data[i] = m * log10(data[i] / s)
     * @param {number} m - 20 for amplitude (magnitude) spectra
     * @param {number} s - reference magnitude (0 dB)
     */
    constructor(m, s) {
        super();
        this._m = m;
        this._s = s;
    }

    apply(data) {
        const n = data.length;
        for (let i = 0; i < n; i++)
            data[i] = this._m * Math.log10(data[i] / this._s);
    }
}

/**
 * dBFS scale for magnitudes produced by FFT (see fft.js): a full-scale sine reads 0 dB.
 *
 * A sine of amplitude A windowed by w gives a peak of A * sum(w) / 2 in an unnormalized DFT. fft.js scales every
 * butterfly stage by 1/sqrt(2), i.e. the whole transform by 1/sqrt(N) (unitary DFT), so the reference has to
 * include that factor too - without it everything reads 10 * log10(N) dB too low (-39 dB for N = 8192).
 *
 * @param {import("./window.js").Window} window - the window applied before the FFT
 * @param {number} fftSize
 */
LogMagnitude.dBFS = function (window, fftSize) {
    return new LogMagnitude(20, window.sum / 2 / Math.sqrt(fftSize));
};
