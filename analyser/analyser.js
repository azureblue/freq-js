import { Transform } from "../transform.js"
import { FFT } from "../fft.js";
import { Note } from "../music.js";
import { NoteFinder } from "../noteFinder.js";
import { FrequencyPeeksFilter, PeekFinder, QuadraticPeekInterpolator } from "../peeks.js";
import { BuffersAverage } from "../buffersAverage.js";
import { GaussianWindow, HanningWindow } from "../window.js";
import { Pipeline } from "../pipeline.js";
import { LogMagnitude } from "../logMagnitude.js";
import { AnalyserGraph } from "../graph/analyserGraph.js";
import { Graph } from "../graph/graph.js";
import { NoteCentsFreqLabelManager, NoteCentsFreqLabelStyle } from "../graph/labels.js";
import { LineStyle, TextStyle } from "../graph/style.js";
import { CONFIG } from "../config.js";
import { createNoiseFloor } from "../noiseFloor.js";
import { PeakTracker } from "../peakTracker.js";

/**
 * @param {number} sampleSize
 * @param {number} sampleRate
 * @param {Array<number>} frequencyRange
 * @param {AnalyserGraph} logFFTGraph
 */
export function Analyser(sampleSize, sampleRate, frequencyRange, logFFTGraph) {
    function binToFreq(bin) {
        return bin * sampleRate / sampleSize;
    }

    function freqToBin(freq) {
        return Math.ceil(freq * sampleSize / sampleRate);
    }

    const labelStyle = new NoteCentsFreqLabelStyle(
        new TextStyle(
            CONFIG.get("graph.peeks.noteStyle.font").asString(),
            CONFIG.get("graph.peeks.noteStyle.fontSize").toPxUIScaled() + "px",
            CONFIG.get("graph.peeks.noteStyle.color").asString()),
        new TextStyle(
            CONFIG.get("graph.peeks.centsStyle.font").asString(),
            CONFIG.get("graph.peeks.centsStyle.fontSize").toPxUIScaled() + "px",
            CONFIG.get("graph.peeks.centsStyle.color").asString()),
        new TextStyle(
            CONFIG.get("graph.peeks.freqStyle.font").asString(),
            CONFIG.get("graph.peeks.freqStyle.fontSize").toPxUIScaled() + "px",
            CONFIG.get("graph.peeks.freqStyle.color").asString()),

        CONFIG.get("graph.peeks.spacing").toPxUIScaled(),
        CONFIG.get("graph.peeks.line.color").asString(),
        CONFIG.get("graph.peeks.line.width").toPxUIScaled()
    )
    //NoteCentsFreqLabelStyle.defaultStyle.clone();

    // labelStyle.spacing = [5, 7, 7, 7];
    // labelStyle.freq.font = "0.9rem Oswald";
    const labels = new NoteCentsFreqLabelManager(logFFTGraph, labelStyle, "analyser-label");
    labels.showUnlabeledLines = CONFIG.getOrDefault("graph.peeks.unlabeledLines", () => true).asBool();
    const noiseFloorStyle = new LineStyle(
        CONFIG.get("graph.style.plot.noiseFloor.width").toPxUIScaled(),
        CONFIG.get("graph.style.plot.noiseFloor.color").asString());
    // const noiseFloorStyle = new LineStyle(2.5, "rgba(50, 84, 200, 0.5)");
    // const pickLineStyle = new LineStyle(2.5, "rgba(150, 4, 90, 0.5)");
    const pickLineStyle = new LineStyle(
        CONFIG.get("graph.style.plot.peeksFloor.width").toPxUIScaled(),
        CONFIG.get("graph.style.plot.peeksFloor.color").asString());
    const magStyle = new LineStyle(
        CONFIG.get("graph.style.plot.magnitude.width").toPxUIScaled(),
        CONFIG.get("graph.style.plot.magnitude.color").asString());

    const processingSize = freqToBin(frequencyRange[1]);
    const fftData = new Float32Array(sampleSize);
    const noiseFloor = new Float32Array(processingSize);
    const peekFloor = new Float32Array(processingSize);
    const logMag = new Float32Array(processingSize);

    // Gaussian window + parabolic interpolation on dB magnitude: a Gaussian is an exact parabola in log scale,
    // so the interpolated peak frequency is practically bias-free (sigma ~0.3 is the best accuracy/noise trade-off)
    const windowName = CONFIG.getOrDefault("window.name", () => "Gaussian").asString().toLowerCase();
    const windowTransform = windowName.startsWith("hann")
        ? new HanningWindow(sampleSize)
        : new GaussianWindow(sampleSize, CONFIG.getOrDefault("window.params.sigma", () => 0.3).asNumber());
    const fftPipeline = new Pipeline([windowTransform, new FFT(sampleSize)]);
    const logMagPipeline = new Pipeline([new BuffersAverage(processingSize, CONFIG.getOrDefault("magnitude.averageFrames", () => 2).asNumber()), LogMagnitude.dBFS(windowTransform, sampleSize)]);
    const noiseFloorPipeline = createNoiseFloor(
        CONFIG.getOrDefault("noiseFloor.method", () => "twoPass").asString(),
        processingSize, sampleSize / 512,
        CONFIG.getOrDefault("noiseFloor", () => ({})).asObject());

    const wavefftxs = new Float32Array(processingSize);

    for (let i = 0; i < processingSize; i++)
        wavefftxs[i] = binToFreq(i);

    const peekFinder = new PeekFinder(1);
    const peekFreqFilter = new FrequencyPeeksFilter();
    const peekInterpolator = new QuadraticPeekInterpolator();
    const notes = [];
    Note.A4Freq = CONFIG.getOrDefault("music.a4", () => 440).asNumber();
    const preferSharps = CONFIG.getOrDefault("music.preferSharps", () => true).asBool();
    for (let note = Note.parse('C1'), limit = Note.parse('B9'); note.midiNumber <= limit.midiNumber; note = note.add(1)) {
        notes.push(new Note(note.octave, note.halftones, preferSharps));
    }

    let peekHeight = CONFIG.get("analyser.peeks.minHeight").asNumber();
    const binWidth = sampleRate / sampleSize;
    const peakTracker = new PeakTracker({
        holdMs: CONFIG.getOrDefault("analyser.peeks.holdMs", () => 500).asNumber(),
        averageLength: CONFIG.getOrDefault("analyser.peeks.averageFrames", () => 4).asNumber(),
        minHits: CONFIG.getOrDefault("analyser.peeks.minFrames", () => 2).asNumber()
    });
    let plotNoiseFloor = CONFIG.get("graph.plotNoiseFloor").asBool();
    let plotPeeksMinHeight = CONFIG.get("graph.plotPeeksMinHeight").asBool();
    /**
     * @param {numer} freq
     * @returns {Note}
     */
    function findClosestNote(freq) {
        return notes.reduce((/**@type {Note}*/a, /**@type {Note}*/b) => (Math.abs(a.frequency() - freq) < Math.abs(b.frequency() - freq)
            ? a : b));
    }
    /**
     * @param {Float32Array} waveData
     */
    this.update = function (waveData) {
        fftData.set(waveData);
        fftPipeline.apply(fftData);
        logMag.set(fftData.subarray(0, processingSize));
        logMagPipeline.apply(logMag);
        logFFTGraph.clearPlot();
        labels.reuseAll();
        noiseFloor.set(logMag);
        noiseFloorPipeline.apply(noiseFloor);
        Transform.transform(noiseFloor, v => v + 0.002);
        peekFloor.set(noiseFloor);
        Transform.transform(peekFloor, v => v + peekHeight);

        peekFreqFilter.reset();

        logFFTGraph.plotData(wavefftxs, logMag, 1, magStyle);

        if (plotNoiseFloor)
            logFFTGraph.plotData(wavefftxs, noiseFloor, 1, noiseFloorStyle);
        if (plotPeeksMinHeight)
            logFFTGraph.plotData(wavefftxs, peekFloor, 1, pickLineStyle);

        peekFinder.forEachPeek(logMag, (bin) => {
            // prominence: height above the noise floor - used to pick the strongest peak nearby and label priority
            const prominence = logMag[bin] - noiseFloor[bin];
            if (logMag[bin] - peekFloor[bin] < 0)
                return;

            const ip = peekInterpolator.interpolatePeek(logMag[bin - 1], logMag[bin], logMag[bin + 1]);
            const peekFreq = binToFreq(bin + ip);

            // peaks closer than ~2 bins can't be resolved anyway, ~50 cents apart are merged
            peekFreqFilter.handlePeek(peekFreq, prominence, Math.max(2 * binWidth, peekFreq * 0.03));
        });

        const detected = [];
        peekFreqFilter.forEachPeek((peekFreq, prominence) => {
            if (peekFreq > frequencyRange[1] || peekFreq < frequencyRange[0])
                return;
            detected.push({ freq: peekFreq, value: prominence });
        });

        // all peaks are tracked; labels are placed by prominence so they don't overlap (weaker ones get a line only)
        labels.placeLabels(peakTracker.update(detected).map(track => {
            const peekFreq = track.freq;
            const note = findClosestNote(peekFreq);
            const centInterval = Math.round(Note.intervalInCents(note.frequency(), peekFreq));
            const noteName = note.name[0].toUpperCase() + note.name.substring(1);
            return {
                freq: peekFreq,
                key: track,
                // held (fading) peaks give way to active ones
                priority: track.value - (1 - track.fade) * 20,
                opacity: 0.25 + 0.75 * track.fade,
                data: {
                    note: noteName,
                    cents: (centInterval < 0 ? "" : "+") + centInterval,
                    freq: peekFreq.toFixed(1)
                }
            };
        }));
        labels.cleanNotUsed();
    }
}
