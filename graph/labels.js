import { PositionableElement, RectBoundElement } from "../base.js";
import { Graph } from "./graph.js";
import { FontSizeCache, measureTextDiv } from "../utils.js";
import { TextStyle } from "./style.js";

class LabelManager {
    /**
     * @param {Graph} graph
     */
    constructor(graph) {
        this._graph = graph;
    }

    clearLabels() {
    }

    /**
     *
     * @param {*} graphRect
     * @param {*} labelData
     */
    addLabel() {
    }
}


export class NoteCentsFreqLabelStyle {

    /**
     * @param {TextStyle} note
     * @param {TextStyle} cents
     * @param {TextStyle} freq
     * @param {Array<number>} spacing
     * @param {string} lineColor
     * @param {number} lineWidth
     */
    constructor(note, cents, freq, spacing, lineColor, lineWidth) {
        this.note = note;
        this.cents = cents;
        this.freq = freq;
        this.spacing = spacing;
        this.lineColor = lineColor;
        this.lineWidth = lineWidth;
    }

    clone() {
        return new NoteCentsFreqLabelStyle(this.note.clone(), this.cents.clone(), this.freq.clone(),
            new Array(...this.spacing), this.lineColor, this.lineWidth);
    }
}

NoteCentsFreqLabelStyle.defaultStyle = new NoteCentsFreqLabelStyle(
    Graph.defaultStyle.labelStyle.textStyle,
    Graph.defaultStyle.labelStyle.textStyle,
    Graph.defaultStyle.labelStyle.textStyle,
    [10, 10, 10, 10],
    "rgb(158, 87, 190)",
    2
);


export class NoteCentsFreqLabelManager extends LabelManager {

    /**
     * @param {Graph} graph
     * @param {NoteCentsFreqLabelStyle} labelStyle
     */
    constructor(graph, labelStyle, uniqueName) {
        super(graph);
        this._fontWidthCache = new FontSizeCache();
        this._fontCentsWidthCache = new FontSizeCache();
        this.labelConstructor = () => new NoteCentsFreqLabel(uniqueName, labelStyle.spacing, this._fontCentsWidthCache, this._fontWidthCache);

        /** @type {NoteFreqCentsLabelCache<NoteCentsFreqLabel>} */
        this._cache = new NoteFreqCentsLabelCache(this.labelConstructor);
        /** @type {Array<NoteCentsFreqLabel>} */
        this._added = [];
        this._graphScreenRect = this._graph.calculateGraphScreenRect();
        this._graphUpdateSizeListener = () => {
            this._graphScreenRect = this._graph.calculateGraphScreenRect();
        }
        this._graph.addUpdateSizeListener(this._graphUpdateSizeListener);
        this._reuseIdx = 0;
        this._uniqueClassName = uniqueName;
        this._style = labelStyle;
        /** extra px between neighbouring labels */
        this.labelGap = 4;
        /** priority bonus for items that had a label in the previous frame (reduces flicker) */
        this.stickiness = 6;
        /** draw a faint line (no text) for peaks whose label didn't fit */
        this.showUnlabeledLines = true;
        this._labelWidth = undefined;
        this._labeledKeys = new Set();
        this.updateStyle();
        // fonts (Oswald) may load after the first measurement
        if (document.fonts && document.fonts.ready)
            document.fonts.ready.then(() => this._labelWidth = undefined);
    }

    updateStyle() {

        /**@type {HTMLStyleElement} */
        let customStyles = document.getElementById("custom-style")

        let label = this.labelConstructor();
        label.change({
            note: "G",
            cents: "+123",
            freq: "123.1"
        });

        let idx;
        idx = customStyles.sheet.insertRule(`.${this._uniqueClassName}.note {
            ${this._style.note.asStyle()};
        }`);

        const noteHeight = measureTextDiv(label.note.element).height;
        customStyles.sheet.deleteRule(idx);
        customStyles.sheet.insertRule(`.${this._uniqueClassName}.note {
            ${this._style.note.asStyle()};
            line-height: ${noteHeight}px;
        }`);

        idx = customStyles.sheet.insertRule(`.${this._uniqueClassName}.cents {
            ${this._style.cents.asStyle()};
        }`);

        const centsHeight = measureTextDiv(label.cents.element).height;
        customStyles.sheet.deleteRule(idx);

        customStyles.sheet.insertRule(`.${this._uniqueClassName}.cents {
            ${this._style.cents.asStyle()};
            line-height: ${centsHeight}px;
        }`);

        idx = customStyles.sheet.insertRule(`.${this._uniqueClassName}.freq {
            ${this._style.freq.asStyle()};
        }`);

        const freqHeight = measureTextDiv(label.cents.element).height;
        customStyles.sheet.deleteRule(idx);

        customStyles.sheet.insertRule(`.${this._uniqueClassName}.freq {
            ${this._style.freq.asStyle()};
            line-height: ${freqHeight}px;
        }`);

        customStyles.sheet.insertRule(`.${this._uniqueClassName}.absolutelabel-vertical-line {
            width: ${this._style.lineWidth}px;
            background-color: ${this._style.lineColor};
        }`)
        // peaks whose label didn't fit: thin line only
        customStyles.sheet.insertRule(`.${this._uniqueClassName}.absolutelabel-vertical-line.line-only {
            width: 1px;
        }`)

        label.remove();

        this._fontWidthCache.calculate(this._style.freq.fontString(), "0123456789.");
        this._fontCentsWidthCache.calculate(this._style.cents.fontString(), "0123456789+-");
    }

    reuseAll() {
        this._reuseIdx = 0;
    }

    /**
     * Width (px) of the widest visible part of a label (note / cents / vertical freq text), measured on a real
     * label so it follows the actual fonts, styles and any CSS hiding parts of it.
     */
    measureLabelWidth() {
        const label = this.labelConstructor();
        label.change({ note: "G#8", cents: "-50", freq: "8888.8" });
        const x = 500;
        label.position({ x: x, topY: 0, bottomY: 300 });
        // horizontal extent around x of all visible parts (cents is shifted for sign alignment, so not centered)
        let halfWidth = 0;
        for (const part of [label.note, label.cents, label.freq]) {
            const r = part.element.getBoundingClientRect();
            if (r.width > 0)
                halfWidth = Math.max(halfWidth, x - r.left, r.right - x);
        }
        label.remove();
        return 2 * halfWidth;
    }

    /**
     * Places labels without overlaps: items are taken by priority (highest first, +stickiness for items labeled
     * in the previous frame) and get a label only if it doesn't collide with an already placed one; the rest get
     * a line only (or nothing if showUnlabeledLines is false). Only affects the display, not peak detection.
     *
     * @param {Array<{freq: number, data: NoteCentsFreqLabelData, priority: number, opacity?: number, key?: any}>} items
     */
    placeLabels(items) {
        if (this._labelWidth === undefined)
            this._labelWidth = this.measureLabelWidth();
        const minDist = this._labelWidth + this.labelGap;
        const prev = this._labeledKeys;
        const next = new Set();
        const sorted = items
            .map(it => ({ it, x: this._graph.xpos(it.freq), p: it.priority + (it.key !== undefined && prev.has(it.key) ? this.stickiness : 0) }))
            .sort((a, b) => b.p - a.p);
        const placed = [];
        for (const { it, x } of sorted) {
            const opacity = it.opacity ?? 1;
            if (placed.every(px => Math.abs(px - x) >= minDist)) {
                placed.push(x);
                if (it.key !== undefined)
                    next.add(it.key);
                this.addLabel(it.freq, it.data, opacity);
            } else if (this.showUnlabeledLines) {
                this.addLabel(it.freq, null, opacity * 0.35, false);
            }
        }
        this._labeledKeys = next;
    }

    /**
     * @param {number} freq
     * @param {NoteCentsFreqLabelData} labelData
     * @param {number} opacity
     * @param {boolean} textVisible - false: only the vertical line is shown
     */
    addLabel(freq, labelData, opacity = 1, textVisible = true) {
        const graphRect = this._graphScreenRect;
        const xMid = Math.ceil(this._graph.xpos(freq) * 10) / 10;
        /**@type {NoteCentsFreqLabel} */
        let lab;
        if (this._reuseIdx < this._added.length)
            lab = this._added[this._reuseIdx];
        else {
            lab = this._cache.get();
            this._added.push(lab);
        }
        if (labelData)
            lab.change(labelData);
        lab.setTextVisible(textVisible);
        lab.setOpacity(opacity);
        lab.position({
            x: graphRect.x + xMid,
            topY: graphRect.y,
            bottomY: graphRect.y + graphRect.height
        });
        this._reuseIdx++;
    }

    cleanNotUsed() {
        for (let i = this._reuseIdx; i < this._added.length; i++) {
            this._cache.ret(this._added.pop());
        }
    }

    cleanAll() {
        this._added.forEach(lab => this._cache.ret(lab));
        this._added.length = 0;
    }
}

/**
 * @typedef {Object} NoteCentsFreqLabelData
 * @property {string} note
 * @property {number} cents
 * @property {number} freq
 */

/**
* @typedef {Object} NoteCentsFreqLabelPosition
* @property {integer} x
* @property {integer} topY
* @property {integer} bottomY
*/

/**
 * @typedef {Object NoteCentsFreqLabelSizeCache}
 * @property {number} noteHeight
 * @property {number} centsHeight
 * @property {number} freqHeight
 */

export class NoteCentsFreqLabel {

    /**
     * @param {string} groupClassName
     * @param {FontSizeCache} freqFontWidthCache
     * @param {FontSizeCache} centsFontWidthCache
     */
    constructor(groupClassName = "", spacing = [0, 0, 0, 0], centsFontWidthCache, freqFontWidthCache) {
        this._spacing = spacing;
        this._freqFontWidthCache = freqFontWidthCache;
        this._centsFontWidthCache = centsFontWidthCache;
        this.note = new PositionableElement($(/*html*/`<div class = "absolutelabel note ${groupClassName}"></div>`)[0]);
        this.cents = new PositionableElement($(/*html*/`<div class = "absolutelabel cents ${groupClassName}"></div>`)[0]);
        this.freq = new RectBoundElement($(/*html*/`<div class = "absolutelabel freq ${groupClassName}"></div>`)[0]);
        this.verticalLine = new RectBoundElement($(/*html*/`<div class = "absolutelabel-vertical-line ${groupClassName}"></div>`)[0]);
        this.verticalLine.rounding = true;
        this.note.addToParentOrDOM();
        this.cents.addToParentOrDOM();
        this.freq.addToParentOrDOM();
        this._centsOffset = 0;
        this.verticalLine.addToParentOrDOM();
        /** @type {NoteCentsFreqLabelSizeCache} */
        this._sizeCache = {};
    }

    /**
     * @param {NoteCentsFreqLabelPosition} position
     */
    position(position) {
        let currentH = position.topY + this._spacing[0];

        this.note.position(position.x, currentH);

        currentH += this._cachedHeight("noteHeight", this.note) + this._spacing[1];

        this.cents.position(position.x + this._centsOffset, currentH);

        currentH += this._cachedHeight("centsHeight", this.cents) + this._spacing[2];


        this.freq.position(position.x, currentH);

        currentH += this.freq.height + this._spacing[3];

        this.verticalLine.position(position.x - 1, currentH);
        this.verticalLine.height = position.bottomY - currentH;
    }

    /** element height, cached only once the element has text (an empty label - e.g. line-only - would cache ~0) */
    _cachedHeight(name, part) {
        let h = this._sizeCache[name];
        if (h === undefined) {
            h = part.getScreenRect().height;
            if (part.element.textContent)
                this._sizeCache[name] = h;
        }
        return h;
    }

    setTextVisible(visible) {
        const value = visible ? "" : "hidden";
        if (this._textVisibility === value)
            return;
        this._textVisibility = value;
        this.note.style.visibility = value;
        this.cents.style.visibility = value;
        this.freq.style.visibility = value;
        this.verticalLine.element.classList.toggle("line-only", !visible);
    }

    setOpacity(opacity) {
        const value = opacity >= 1 ? "" : opacity.toFixed(2);
        if (this._opacity === value)
            return;
        this._opacity = value;
        this.note.style.opacity = value;
        this.cents.style.opacity = value;
        this.freq.style.opacity = value;
        this.verticalLine.style.opacity = value;
    }

    hide() {
        this.note.x = -500;
        this.cents.x = -500;
        this.freq.x = -500;
        this.verticalLine.x = -500;
    }

    remove() {
        this.note.remove();
        this.cents.remove();
        this.freq.remove();
        this.verticalLine.remove();
    }

    /**
     * @param {NoteCentsFreqLabelData} params
     */
    change(params = {}) {
        for (let prop in params) {
            /**@type {HTMLElement} */
            let el = this[prop].element;
            if (el != undefined) {
                const value = params[prop];
                el.textContent = value;
                if (prop == "freq") {
                    this.freq.height = this._freqFontWidthCache.calculateWidth(value);
                } else if (prop == "cents") {
                    if (value.length > 2) {
                        this._centsOffset = - this._centsFontWidthCache._widthSet.get(value.charAt(0)) - this._centsFontWidthCache._widthSet.get(value.charAt(1))
                            + this._centsFontWidthCache._widthSet.get(value.substring(0, 2));
                    } else {
                        this._centsOffset = - this._centsFontWidthCache._widthSet.get(value.charAt(0)) - this._centsFontWidthCache._widthSet.get(value.charAt(1)) / 2
                            - this._centsFontWidthCache._widthSet.get(value.substring(0, 2));
                    }
                }
            }
        }
    }
}

class NoteFreqCentsLabelCache {

    constructor(constructor) {
        this._constructor = constructor;
        this.cache = [];
    }

    /**
     * @returns {NoteCentsFreqLabel}
     */
    get() {
        if (this.cache.length > 0) {
            let label = this.cache.pop();
            return label;
        } else {
            let label = this._constructor();
            return label;
        }
    }

    /**
     * @param {NoteCentsFreqLabel} label
     */
    ret(label) {
        label.hide();
        this.cache.push(label);
    }
}
