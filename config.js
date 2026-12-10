import {isNumeric, createGetParamsMap } from "./utils.js";
import { DOMElementOwner } from "./base.js";

const storage = window.localStorage;

export class MissingConfig {

    constructor(path) {
        this._path = path;
    }

    get message() {
        return "missing config: " + this._path;
    }
}
const linkRegex = /@\S+/g;
const calcRegex = /^[0-9.+-/*()\s]+$/g;

export class Config {
    constructor(configName, config, sourceConfig) {
        this.configName = configName;
        this.config = config;
        this.sourceConfig = sourceConfig;
    }

    /**
     * @param {string} path
     */
    get(path) {
        let node = this.config;
        for (let part of path.split(".")) {
            node = node[part];
            if (node == undefined)
                return null;
        }
        if (typeof node == "string") {
            return this.resolve(node);
        }
        return node;
    }

    /**
     * @param {string} path
     * @param {any} value
     */
    set(path, value) {
        let node = this.config;
        const pathElements = path.split(".");

        for (let i = 0; i < pathElements.length - 1; i++) {
            const part = pathElements[i];
            if (node[part] == null) {
                node[part] = {}
            }
            node = node[part];
            if (node == undefined)
                return null;
        }
        if (isNumeric(value)) {
            value = Number.isInteger(value) ? Number.parseInt(value) : Number.parseFloat(value);
        }

        if (value === "true")
            value = true;
        else if (value === "false")
            value = false;
        node[pathElements[pathElements.length - 1]] = value;
    }

    /**
     * @param {string} value
     */
    resolveCalc(value) {
        linkRegex.lastIndex = 0;
        value = value.replaceAll(linkRegex, link => this.get(link.substring(1)));
        calcRegex.lastIndex = 0;
        if (!calcRegex.test(value)) {
            throw "invalid calc substitution: " + value;
        }
        /**@type {number} */
        let res = eval(value);
        if (Number.isInteger(res))
            return Math.round(res);
        else
            return res;
    }

    /**
     * @param {string} value
     */
    resolve(value) {
        const len = value.length;
        if (value[0] == "@") {
            const link = value.substring(1);
            return this.get(link);
        } else if (value.startsWith("${")) {
            if (!value.endsWith("}")) {
                throw "invalid ${} substitution";
            }
            return this.resolveCalc(value.substring(2, len - 1));
        }
        return value;
    }

    resolveAll(node = this.config) {
        if (typeof node == "object") {
            if (Array.isArray(node)) {
                for (let i = 0; i < node.length; i++) {
                    if (typeof node[i] == "string") {
                        node[i] = this.resolve(node[i]);
                    } else {
                        this.resolveAll(node[i]);
                    }
                }
            } else {
                for (let prop in node) {
                    if (typeof node[prop] == "string")
                        node[prop] = this.resolve(node[prop]);
                    else
                        this.resolveAll(node[prop])
                }
            }
        }
    }
}

/**
 * @type {Config}
 */
let currentConfig = new Config({});

export class ConfigValue {
    constructor(value) {
        this.value = value;
    }

    toPx() {
        if (Array.isArray(this.value)) {
            return this.value.map(v => convertToPx(v));
        }
        return convertToPx(this.value);
    }

    toPxUIScaled() {
        if (Array.isArray(this.value)) {
            return this.value.map(v => convertToPx(v, true));
        }
        return convertToPx(this.value, true);
    }

    asNumber() {
        const res = Number.parseFloat(this.value);
        if (!Number.isFinite(res)) {
            throw "invalid number: " + this.value;
        }
        return res;
    }

    asObject() {
        if (typeof this.value != "object") {
            throw "invalid type, expected object: " + this.value;
        }
        return this.value;
    }

    asString() {
        if (typeof this.value != "string") {
            throw "invalid type, expected string: " + this.value;
        }
        return this.value;
    }

    asBool() {
        if (typeof this.value != "boolean") {
            throw "invalid type, expected boolean: " + this.value;
        }
        return this.value;
    }

}

/**
 * Changed defaults per config version: a stored value equal to the old default is replaced by the new default
 * (values the user customized are kept); `remove` deletes an obsolete setting.
 */
const CONFIG_MIGRATIONS = {
    // v2: dB scale fixed (was 10*log10(fftSize) ~ 39 dB too low), so the magnitude axis moved up
    2: [
        { path: "graph.scales.y.range", oldDefault: [-140, 0] },
        // was never used by the code, replaced by noiseFloor.method / quantile / exclusion / dilation
        { path: "noiseFloor.processing", remove: true },
    ],
    // v3 (analyser): 16384-sample FFT (2.9 Hz bins: semitones resolved from ~100 Hz instead of ~200 Hz),
    // fixed 4096-sample hop (same update rate), window/magnitude sections are now actually used
    3: [
        { path: "source.sampleSize", oldDefault: "${1024 * 8}" },
        { path: "source.windowStep", oldDefault: "${@source.sampleSize / 2}" },
        { path: "window.params.sigma", oldDefault: 0.2 },
        { path: "magnitude.processing", remove: true },
    ],
    // v4 (analyser): new spectrum every 2048 samples (~22 instead of ~11 updates/s, like the tuner); 3 frames are
    // averaged so the averaged time span and the false peak rate stay the same as with 4096 x 2
    4: [
        { path: "source.windowStep", oldDefault: 4096 },
        { path: "magnitude.averageFrames", oldDefault: 2 },
    ],
};

function getPath(obj, path) {
    return path.split(".").reduce((node, part) => node == null ? undefined : node[part], obj);
}

function setPath(obj, path, value) {
    const parts = path.split(".");
    const last = parts.pop();
    const node = parts.reduce((n, part) => (n[part] ??= {}), obj);
    node[last] = value;
}

/** adds keys present in defaults but missing in config (recursively), returns true if anything was added */
function fillMissing(config, defaults) {
    let changed = false;
    for (const key of Object.keys(defaults)) {
        const dv = defaults[key];
        if (!(key in config)) {
            config[key] = JSON.parse(JSON.stringify(dv));
            changed = true;
        } else if (dv && typeof dv == "object" && !Array.isArray(dv)
            && config[key] && typeof config[key] == "object" && !Array.isArray(config[key])) {
            changed = fillMissing(config[key], dv) || changed;
        }
    }
    return changed;
}

/**
 * Upgrades a stored config to the version of the defaults.
 * @returns {boolean} true if the config was changed
 */
function migrateConfig(config, defaults) {
    const from = config.configVersion || 1;
    const to = defaults.configVersion || 1;
    let changed = false;
    for (let v = from + 1; v <= to; v++) {
        for (const m of CONFIG_MIGRATIONS[v] || []) {
            if (m.remove) {
                const parent = getPath(config, m.path.split(".").slice(0, -1).join("."));
                if (parent && typeof parent == "object")
                    delete parent[m.path.split(".").pop()];
            } else if (JSON.stringify(getPath(config, m.path)) === JSON.stringify(m.oldDefault)) {
                setPath(config, m.path, JSON.parse(JSON.stringify(getPath(defaults, m.path))));
                console.info(`config migrated to v${v}: ${m.path} = ${JSON.stringify(getPath(defaults, m.path))}`);
            }
        }
    }
    if (from < to) {
        config.configVersion = to;
        changed = true;
    }
    // new settings appear in stored configs (and in the settings editor) with their default values
    return fillMissing(config, defaults) || changed;
}

export const CONFIG = {
    getJson: function(spaces = 4) {
        return JSON.stringify(currentConfig.sourceConfig, null, spaces);
    },

    save: function(configName, json) {
        const parsed = JSON.parse(json);
        storage.setItem(configName, JSON.stringify(parsed));
    },

    loadConfig: async function(configName, defaultConfigFile, forceReset = false) {
        let storedJson = storage.getItem(configName);
        let defaults = null;
        try {
            defaults = await (await fetch(defaultConfigFile, {cache: "no-cache"})).json();
        } catch (ex) {
            if (storedJson == null || forceReset) {
                console.error("unable to load default config: " + ex);
                return;
            }
            console.warn("unable to load default config, using the stored one: " + ex);
        }
        try {
            let config;
            if (storedJson == null || forceReset) {
                config = defaults;
                storage.setItem(configName, JSON.stringify(config));
            } else {
                config = JSON.parse(storedJson);
                if (defaults != null && migrateConfig(config, defaults))
                    storage.setItem(configName, JSON.stringify(config));
            }
            const configSource = JSON.parse(JSON.stringify(config));
            const urlParams = createGetParamsMap();
            currentConfig = new Config(configName, config, configSource);
            urlParams.forEach((v, k) => {
                currentConfig.set(k, v == undefined ? true : v);
            })
            currentConfig.resolveAll();
            return true;
        } catch (ex) {
            console.error("unable to load config: " + ex);
        }
    },

    /**
     * @param {string} path
     */
    get: function(path) {
        const res = currentConfig.get(path);
        if (res == null)
            throw "missing path: " + path;
        return new ConfigValue(res);
    },


    /**
     * @param {string} path
     * @param {Function} defaultValueSupplier
     */
    getOrDefault: function(path, defaultValueSupplier) {
        const res = currentConfig.get(path);
        if (res == null)
            return new ConfigValue(defaultValueSupplier());

        return new ConfigValue(res);
    }

};

const divUnitConv = new DOMElementOwner("div", ["positionable-element"]);
divUnitConv.addToParentOrDOM();

export function convertToPx(cssSize, uiScaled = false) {
    const scaling = uiScaled ? CONFIG.get("ui.scaling").asNumber() : 1;
    if (Number.isFinite(cssSize))
        return cssSize * scaling;
    divUnitConv.style.width = cssSize;
    return parseFloat(window.getComputedStyle(divUnitConv.element).width) * scaling;
}
