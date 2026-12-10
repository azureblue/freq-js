import { Transform } from "./transform.js";
import { AvlOSTree } from "./tree.js";

function CyclicBuffer(size, ArrayType = Array) {
    const buffer = new ArrayType(size);
    let position = 0;

    this.add = function (el) {
        buffer[position] = el;
        position = (position + 1) % size;
    };

    this.getFirst = function () {
        return buffer[position];
    };
}

/**
 * Rolling quantile (median by default) over a window of 2 * spread + 1 elements.
 * For noise floor estimation a low quantile (e.g. 0.2) is more robust than the median when the window
 * is densely populated with peaks (e.g. harmonics of low notes).
 */
export class RollingMedian extends Transform {

    /**
     * @param {number} spread
     * @param {number} quantile - 0..1, 0.5 = median
     */
    constructor(spread, quantile = 0.5) {
        super();
        this._spread = spread;
        this._quantile = quantile;
        this._medianLength = spread * 2 + 1;
        this._buffer = new CyclicBuffer(this._medianLength);
    }

    _select(tree) {
        return tree.selectKey(Math.min(tree.size() - 1, Math.floor(tree.size() * this._quantile)));
    }

    apply(data) {
        const tree = new AvlOSTree();

        for (let i = 0; i < this._medianLength - 1; i++) {
            const el = data[i];
            this._buffer.add(el);
            tree.insert(el);
            if (i < this._spread)
                data[i] = this._select(tree);
        }
        for (let i = this._spread; i < data.length - this._spread; i++) {
            const el = data[i + this._spread];
            this._buffer.add(el);
            tree.insert(el);
            data[i] = this._select(tree);
            tree.delete(this._buffer.getFirst());
        }

        for (let i = data.length - this._spread; i < data.length; i++) {
            this._buffer.add(0);
            data[i] = this._select(tree);
            tree.delete(this._buffer.getFirst());
        }
    }
}

RollingMedian.create = function(n, params = {spread: 4, quantile: 0.5}) {
    return new RollingMedian(params.spread, params.quantile);
}
