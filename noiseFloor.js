import { Transform } from "./transform.js";
import { AvlOSTree } from "./tree.js";
import { RollingMedian } from "./rollingMedian.js";
import { MovingAverage } from "./average.js";

/**
 * Noise floor estimators for a log-magnitude (dB) spectrum. All of them work on a sliding window of bins
 * kept in an order-statistic tree (insert/delete/select k-th in O(log w)), so nothing is ever sorted:
 * one pass over the spectrum costs O(n log w).
 */

/**
 * Rolling quantile + moving average smoothing.
 * quantile 0.5 = rolling median: unbiased in pure noise, but pulled up when peaks fill
 * half of the window (harmonics of low notes); lower quantiles are more robust to peaks, but sit below
 * the true noise level and get noisier (the low tail of a dB noise spectrum is long).
 */
export class QuantileNoiseFloor extends Transform {
    /**
     * @param {number} spread - half window size (bins)
     * @param {number} quantile - 0..1
     */
    constructor(spread, quantile = 0.25) {
        super();
        this._quantile = new RollingMedian(spread, quantile);
        this._smoothing = new MovingAverage(spread);
    }

    apply(data) {
        this._quantile.apply(data);
        this._smoothing.apply(data);
    }
}

/**
 * Two-pass estimator: "median of everything that is not a peak".
 *  1. rough floor: rolling low quantile (robust to peaks, but biased low),
 *  2. mask every bin that sticks out more than `exclusion` dB above the rough floor, plus `dilation` bins
 *     on each side (the peak's main lobe / skirt),
 *  3. rolling median over the unmasked bins only (window 2 * spread2 + 1), falling back to the rough floor
 *     where fewer than `minCount` bins are left (e.g. between dense, strong harmonics),
 *  4. moving average smoothing.
 * Result: as unbiased and stable as the median in noise, without being pulled up by peaks.
 * Cost: ~2x the quantile estimator (two sliding-tree passes).
 */
export class TwoPassNoiseFloor extends Transform {
    /**
     * @param {number} size - spectrum length
     * @param {number} spread - half window size (bins) of the rough pass and of the smoothing
     */
    constructor(size, spread, { roughQuantile = 0.25, exclusion = 6, dilation = 3, spread2 = 2 * spread, minCount = 5 } = {}) {
        super();
        this._rough = new QuantileNoiseFloor(spread, roughQuantile);
        this._smoothing = new MovingAverage(spread);
        this._exclusion = exclusion;
        this._dilation = dilation;
        this._spread2 = spread2;
        this._minCount = minCount;
        this._roughFloor = new Float32Array(size);
        this._out = new Float32Array(size);
        this._mask = new Uint8Array(size);
    }

    apply(data) {
        const n = data.length;
        const rough = this._roughFloor.length === n ? this._roughFloor : (this._roughFloor = new Float32Array(n));
        const out = this._out.length === n ? this._out : (this._out = new Float32Array(n));
        const mask = this._mask.length === n ? this._mask : (this._mask = new Uint8Array(n));

        // 1. rough floor
        rough.set(data);
        this._rough.apply(rough);

        // 2. mask peaks (+ dilation)
        mask.fill(0);
        const d = this._dilation, excl = this._exclusion;
        for (let i = 0; i < n; i++) {
            if (data[i] > rough[i] + excl) {
                const to = Math.min(n - 1, i + d);
                for (let j = Math.max(0, i - d); j <= to; j++)
                    mask[j] = 1;
            }
        }

        // 3. sliding median of the unmasked bins: window [i - w, i + w]
        const w = this._spread2;
        const tree = new AvlOSTree();
        for (let j = 0; j <= Math.min(w, n - 1); j++)
            if (!mask[j])
                tree.insert(data[j]);
        for (let i = 0; i < n; i++) {
            const size = tree.size();
            out[i] = size >= this._minCount ? tree.selectKey(size >> 1) : rough[i];
            const leaving = i - w, entering = i + w + 1;
            if (leaving >= 0 && !mask[leaving])
                tree.delete(data[leaving]);
            if (entering < n && !mask[entering])
                tree.insert(data[entering]);
        }

        // 4. smoothing
        this._smoothing.apply(out);
        data.set(out);
    }
}

export const NoiseFloorMethods = Object.freeze(["twoPass", "quantile", "median"]);

/**
 * @param {string} method - "twoPass" | "quantile" | "median"
 * @param {number} size - spectrum length (bins)
 * @param {number} spread - half window size (bins)
 * @param {{quantile?: number, exclusion?: number, dilation?: number}} params
 * @returns {Transform}
 */
export function createNoiseFloor(method, size, spread, params = {}) {
    switch (method) {
        case "median":
            return new QuantileNoiseFloor(spread, 0.5);
        case "quantile":
            return new QuantileNoiseFloor(spread, params.quantile ?? 0.25);
        case "twoPass":
            return new TwoPassNoiseFloor(size, spread, {
                roughQuantile: params.quantile ?? 0.25,
                exclusion: params.exclusion ?? 6,
                dilation: params.dilation ?? 3
            });
        default:
            throw "unknown noise floor method: " + method + " (expected one of: " + NoiseFloorMethods.join(", ") + ")";
    }
}
