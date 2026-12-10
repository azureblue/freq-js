import { CyclicBuffer } from "./cyclicBuffer.js";
import { relativeTo } from "./utils.js";

const audioWorklet = './bufferedAudioSource.js';

export class AudioDataConsumer {

    /**
     * @param {Float32Array} data
     */
    accept(data) {
    }
}

export class UserAudioDataSource {

    /**
     * @param {number} sampleSize - Needs to be a power of 2 (and >= 128, the AudioWorklet render quantum).
     */
    constructor(sampleSize) {
        /**@type AudioContext*/
        this._audioContext = new UserAudioDataSource.AudioContext();
        this._sampleSize = sampleSize;
        this._consumer = null;
        /**@type {AudioWorkletNode} */
        this._processor = null;
    }

    get sampleSize() {
        return this._sampleSize
    }

    get sampleRate() {
        return this._audioContext.sampleRate;
    }

    /**
     * Throws a descriptive error when the page can't capture/process audio.
     * AudioWorklet and getUserMedia are only exposed in secure contexts
     * (https:// or http://localhost), so opening the page via a LAN IP over plain http won't work.
     */
    static checkSupport() {
        if (!window.isSecureContext)
            throw new Error("This page needs a secure context: open it via https:// or http://localhost "
                + "(plain http on a LAN IP disables microphone access and AudioWorklet).");
        if (window.AudioWorkletNode === undefined)
            throw new Error("This browser doesn't support AudioWorklet.");
    }

    /**
     * @param {AudioDataConsumer} audioDataConsumer
     */
    async _initProcessor(audioDataConsumer) {
        if (this._processor != null)
            throw new Error("already started");
        UserAudioDataSource.checkSupport();
        this._consumer = audioDataConsumer;

        await this._audioContext.audioWorklet.addModule(relativeTo(import.meta.url, audioWorklet));
        this._processor = new AudioWorkletNode(this._audioContext, 'BufferedAudioSource_0', {
            /**@type {BufferedAudioSourceOptions} */
            processorOptions: {
                sampleSize: this.sampleSize
            }
        });

        /** @param {MessageEvent} msgEvent */
        this._processor.port.onmessage = msgEvent => this._consumer.accept(msgEvent.data);
        // the worklet outputs silence; connecting it keeps it pulled by the graph in every browser
        this._processor.connect(this._audioContext.destination);
    }

    /**
     * Plays test tones into the processor. If the browser's autoplay policy keeps the AudioContext suspended,
     * nothing runs until resume() is called from a user gesture (see `running`).
     * @param {AudioDataConsumer} audioDataConsumer
     * @param {Array<number>} frequencies
     * @param {OscillatorType} type - "sine" for pure tones, "sawtooth" for harmonic-rich tones
     */
    async startTest(audioDataConsumer, frequencies, type = "sine") {
        this.resume().catch(() => { }); // stays suspended without a user gesture - see startAudio()
        await this._initProcessor(audioDataConsumer);
        this.streamSource = this._audioContext.createGain();
        this.streamSource.gain.value = 1 / frequencies.length;

        frequencies.forEach(fr => {
            let oscillator = this._audioContext.createOscillator();
            oscillator.type = type;
            oscillator.frequency.setValueAtTime(fr, this._audioContext.currentTime);
            oscillator.connect(this.streamSource);
            oscillator.start();
        })
        this.streamSource.connect(this._processor);
    }

    /**
     * Starts capturing the microphone (no user gesture needed for that). If the browser's autoplay policy keeps the
     * AudioContext suspended, nothing is processed until resume() is called from a user gesture (see `running`).
     * @param {AudioDataConsumer} audioDataConsumer
     */
    async start(audioDataConsumer) {
        this.resume().catch(() => { }); // stays suspended without a user gesture - see startAudio()
        UserAudioDataSource.checkSupport();
        const [stream] = await Promise.all([
            navigator.mediaDevices.getUserMedia({
                audio: {
                    // phones apply voice processing by default, which distorts/suppresses steady tones
                    echoCancellation: false,
                    noiseSuppression: false,
                    autoGainControl: false
                },
                video: false
            }),
            this._initProcessor(audioDataConsumer)
        ]);
        this.streamSource = this._audioContext.createMediaStreamSource(stream);
        this.streamSource.connect(this._processor);
    }

    /** true when the AudioContext is actually processing (not suspended by the autoplay policy) */
    get running() {
        return this._audioContext.state === "running";
    }

    /**
     * Resumes the AudioContext. Browsers allow this only after a user gesture (unless autoplay is allowed for the
     * site), so call it from a click / tap / key handler. The returned promise may never settle without a gesture.
     */
    resume() {
        return this._audioContext.resume();
    }

    stop() {
        this.streamSource.disconnect();
        this._processor.disconnect();
    }
}

UserAudioDataSource.AudioContext = window.AudioContext || window.webkitAudioContext;

export class OverlappingDataSource extends AudioDataConsumer {

    /**
     * @param {number} sampleRate
     * @param {number} sourceSampleSize
     * @param {number} outputSampleSize
     */
    constructor(sampleRate, sourceSampleSize, outputSampleSize) {
        super();
        this._sampleRate = sampleRate;
        this._sampleSize = sourceSampleSize;
        this._outputSampleSize = outputSampleSize;
        this._consumer = null;
        this._outputBuffer = new CyclicBuffer(outputSampleSize);
        console.debug("overlapping window:" + this._outputSampleSize + " / " + this._sampleSize);
        this._outputBuffer.fill(0);
        this._output = new Float32Array(outputSampleSize);
    }

    /**
     * @param {Float32Array} data
     */
    accept(data) {
        this._outputBuffer.addAll(data);
        if (this._outputBuffer.isFull()) {
            this._outputBuffer.output(this._output);
            this._consumer.accept(this._output);
        }
    }

    /**
     * @param {AudioDataConsumer} audioDataConsumer
     */
    setConsumer(audioDataConsumer) {
        this._consumer = audioDataConsumer;
    }
}
