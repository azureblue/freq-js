import { OverlappingDataSource, UserAudioDataSource } from "./audioSource.js"
import { Transform } from "./transform.js"
import { FFT } from "./fft.js";
import { Note } from "./music.js";
import { HarmonicProfiles, NoteFinder } from "./noteFinder.js";
import { PeekFinder, QuadraticPeekInterpolator } from "./peeks.js";
import { createNoiseFloor } from "./noiseFloor.js";
import { BuffersAverage } from "./buffersAverage.js";
import { GaussianWindow } from "./window.js";
import { Pipeline } from "./pipeline.js";
import { LogMagnitude } from "./logMagnitude.js";
import { AxisTicksGenerator, LinearScale, NoteIndicator } from "./graph/graph.js";
import { AnalyserGraph } from "./graph/analyserGraph.js";
import { startAudio } from "./startOverlay.js";
import { createGetParamsMap, injectCSS } from "./utils.js";
import { NoteCentsFreqLabelManager, NoteCentsFreqLabelStyle } from "./graph/labels.js";
import { CONFIG } from "./config.js";
import { NoteHold, PeakTracker } from "./peakTracker.js";

CONFIG.loadConfig("tuner", "./config.json").then(() => {
    const getParams = createGetParamsMap();

    // 8192 samples: ~5.9 Hz bins @48 kHz, needed to resolve harmonics of low notes (E2 and below);
    // analysed every 2048 samples (75% overlap) for ~23 updates/s
    const sampleSize = CONFIG.getOrDefault("tuner.sampleSize", () => 8192).asNumber();
    const hopSize = CONFIG.getOrDefault("tuner.hopSize", () => 2048).asNumber();
    let audioSource = new UserAudioDataSource(hopSize);
    const sampleRate = audioSource.sampleRate;
    const overlapper = new OverlappingDataSource(sampleRate, hopSize, sampleSize);

    console.debug("sample rate: " + sampleRate);
    console.debug("frame time: " + (sampleSize / sampleRate));

    const waveScales = [new LinearScale(0, sampleSize), new LinearScale(-1, 1)];
    // const logFftScales = [new LogarithmicScale(40, 10000), new LinearScale(-140, 0)];
    const yRange = CONFIG.getOrDefault("graph.scales.y.range", () => [-120, 0]).asObject();
    const logFftScales = [new LinearScale(40, 5000), new LinearScale(yRange[0], yRange[1])];
    const waveGraph = new AnalyserGraph(waveScales[0], waveScales[1],
        AxisTicksGenerator.generateLinearTicks(0, sampleSize, 512, AxisTicksGenerator.sequence(0, sampleSize, 1024)),
        AxisTicksGenerator.generateLinearTicks(-1, 1, 0.2, [-1, 0, 1], v => v.toFixed(1)));
    const logFFTGraph = new AnalyserGraph(logFftScales[0], logFftScales[1],
        // AxisTicksGenerator.generateLog10ScaleTicks(40, 10000, AxisTicksGenerator.useKPrefix),
        AxisTicksGenerator.generateLinearTicks(0, 5000, 100, [1000, 2000, 3000, 4000, 5000], AxisTicksGenerator.useKPrefix),
        AxisTicksGenerator.generateLinearTicks(yRange[0], yRange[1], 20, []),
        );

    const noteIndicator = new NoteIndicator();
    const ur = document.getElementById('ur');
    noteIndicator.addToParentOrDOM(ur);
    waveGraph.addToParentOrDOM(document.getElementById("ul"));
    logFFTGraph.addToParentOrDOM(document.getElementById("lr"));

    function updateSizes() {
        const urRect = ur.getBoundingClientRect();
        noteIndicator.width = urRect.width;
        noteIndicator.height = urRect.height;
        noteIndicator.updateSize();
        waveGraph.updateSize();
        logFFTGraph.updateSize();
    }
    updateSizes();
    let resizeTimeout = 0;
    window.addEventListener("resize", () => {
        clearTimeout(resizeTimeout);
        resizeTimeout = setTimeout(updateSizes, 200);
    });

    const analyser = new Analyser(sampleSize, sampleRate, waveGraph, logFFTGraph, noteIndicator);

    function start() {
        // analyse + draw on the next animation frame, only the latest data: if a (slow) device can't keep up,
        // frames are dropped instead of queuing up and lagging behind the audio
        let requestedFrame = -1;
        overlapper.setConsumer({
            accept: data => {
                if (requestedFrame != -1)
                    return;
                requestedFrame = window.requestAnimationFrame(() => {
                    requestedFrame = -1;
                    analyser.update(data);
                });
            }
        });
        const consumer = overlapper;
        if (getParams.has("test"))
            return audioSource.startTest(consumer, [220, 440, 660, 880, 1100]); // A3 + harmonics
        return audioSource.start(consumer);
    }

    startAudio(start, audioSource);
});

function Analyser(sampleSize, sampleRate, waveGraph, logFFTGraph, noteIndicator) {

    let labelStyle = NoteCentsFreqLabelStyle.defaultStyle.clone();
    labelStyle.spacing[1] = 0;
    labelStyle.spacing[2] = 0;
    const labels = new NoteCentsFreqLabelManager(logFFTGraph, labelStyle, "analyser-label");

    injectCSS(".analyser-label.note {display: none;}");
    injectCSS(".analyser-label.cents {display: none;}");

    const halfSize = sampleSize / 2;
    const fftData = new Float32Array(sampleSize);
    const noiseFloor = new Float32Array(halfSize);
    const logMag = new Float32Array(halfSize);

    // Gaussian window + parabolic interpolation on dB magnitude: a Gaussian is an exact parabola in log scale,
    // so the interpolated peak frequency is practically bias-free
    const windowTransform = new GaussianWindow(sampleSize, 0.3);
    const fftPipeline = new Pipeline([windowTransform, new FFT(sampleSize)]);
    const logMagPipeline = new Pipeline([new BuffersAverage(halfSize, 2), LogMagnitude.dBFS(windowTransform, sampleSize)]);
    const noiseFloorPipeline = createNoiseFloor(
        CONFIG.getOrDefault("noiseFloor.method", () => "twoPass").asString(),
        halfSize, sampleSize / 512,
        CONFIG.getOrDefault("noiseFloor", () => ({})).asObject());

    const peekFinder = new PeekFinder(1);
    const peekInterpolator = new QuadraticPeekInterpolator();
    const notes = [];
    for (let note = Note.parse('C1'), limit = Note.parse('C8'); note.midiNumber <= limit.midiNumber; note = note.add(1))
        notes.push(note);
    const noteFinder = new NoteFinder(HarmonicProfiles[loadInstrument()]);
    createInstrumentSelect(document.getElementById("ur"), noteFinder.profile.name, name => {
        noteFinder.profile = HarmonicProfiles[name];
        noteHold.reset();
    });
    const noteHold = new NoteHold({
        holdMs: CONFIG.getOrDefault("tuner.holdMs", () => 1500).asNumber(),
        averageLength: CONFIG.getOrDefault("tuner.averageFrames", () => 4).asNumber()
    });
    const peakTracker = new PeakTracker({ holdMs: 500, averageLength: 4, minHits: 2 });
    const peekHeight = 15;
    const minFreq = 25; // ignore DC / rumble
    const wavexs = new Float32Array(sampleSize);
    const wavefftxs = new Float32Array(halfSize);

    for (let i = 0; i < sampleSize; i++)
        wavexs[i] = i;
    for (let i = 0; i < halfSize; i++)
        wavefftxs[i] = binToFreq(i);

    function binToFreq(i) {
        return i * sampleRate / sampleSize;
    }

    /**
     * @param {Float32Array} waveData
     */
    this.update = function (waveData) {
        fftData.set(waveData);
        fftPipeline.apply(fftData);
        logMag.set(fftData.subarray(0, halfSize));
        logMagPipeline.apply(logMag);
        waveGraph.clearPlot();
        labels.reuseAll();
        waveGraph.plotData(wavexs, waveData, 10);
        logFFTGraph.clearPlot();
        logFFTGraph.plotData(wavefftxs, logMag);
        noiseFloor.set(logMag);
        noiseFloorPipeline.apply(noiseFloor);
        logFFTGraph.plotData(wavefftxs, noiseFloor);

        const peeks = [], peekWeights = [], detected = [];
        peekFinder.forEachPeek(logMag, peek => {
            const height = logMag[peek] - noiseFloor[peek];
            if (height < peekHeight)
                return;
            const ip = peekInterpolator.interpolatePeek(logMag[peek - 1], logMag[peek], logMag[peek + 1]);
            const peekFreq = binToFreq(peek + ip);
            if (peekFreq < minFreq)
                return;
            peeks.push(peekFreq);
            peekWeights.push(height);
            detected.push({ freq: peekFreq, value: height });
        });

        labels.placeLabels(peakTracker.update(detected).map(track => ({
            freq: track.freq,
            key: track,
            priority: track.value - (1 - track.fade) * 20,
            opacity: 0.25 + 0.75 * track.fade,
            data: { note: "#", cents: "#", freq: track.freq.toFixed(1) }
        })));

        const held = noteHold.update(noteFinder.findBestNote(peeks, notes, peekWeights));
        if (held)
            noteIndicator.drawNote(held.note, held.cents, held.frequency, held.fade);
        else
            noteIndicator.clear();
        labels.cleanNotUsed();
    }
}

const INSTRUMENT_STORAGE_KEY = "tuner.instrument";

/** instrument (harmonic profile): URL param / config "tuner.instrument", then last choice, then guitar */
function loadInstrument() {
    const params = createGetParamsMap();
    let name = params.has("tuner.instrument") ? CONFIG.get("tuner.instrument").asString() : null;
    if (!name) {
        try { name = window.localStorage.getItem(INSTRUMENT_STORAGE_KEY); } catch (e) { }
    }
    if (!name)
        name = CONFIG.getOrDefault("tuner.instrument", () => "guitar").asString();
    return HarmonicProfiles[name] ? name : "guitar";
}

function createInstrumentSelect(parent, current, onChange) {
    const labels = { harmonic: "pure / harmonic", guitar: "guitar / bass", piano: "piano" };
    const select = document.createElement("select");
    select.id = "instrument-select";
    select.title = "harmonic model: how much sharper than k·f0 the upper partials may be (string stiffness)";
    Object.keys(HarmonicProfiles).forEach(name => {
        const opt = document.createElement("option");
        opt.value = name;
        opt.textContent = labels[name] || name;
        select.appendChild(opt);
    });
    select.value = current;
    select.addEventListener("change", () => {
        try { window.localStorage.setItem(INSTRUMENT_STORAGE_KEY, select.value); } catch (e) { }
        onChange(select.value);
    });
    parent.appendChild(select);
}
