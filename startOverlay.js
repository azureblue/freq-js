import { CONFIG } from "./config.js";
import { toggleFullScreen } from "./utils.js";

/**
 * Starts audio without a start button when the browser allows it.
 *
 * Microphone capture doesn't need a user gesture (the browser asks for permission once), but the autoplay policy
 * keeps an AudioContext "suspended" until the user interacts with the page, unless the site is allowed to autoplay
 * (frequently used, installed as an app, ...). So: start right away; if the context stays suspended, show a light
 * "tap to start" hint and resume on the first click / tap / key press anywhere.
 * Errors (no secure context, microphone denied, ...) are shown on screen, phones have no console.
 *
 * @param {() => Promise<void>} startFn - starts the audio source (mic or test tones)
 * @param {{running: boolean, resume: () => Promise<void>}} audioSource
 */
export async function startAudio(startFn, audioSource, hintText = "tap anywhere to start") {
    // fullscreen also needs a gesture: requested on the first interaction
    if (CONFIG.getOrDefault("ui.fullscreen", () => false).asBool())
        onFirstGesture(() => toggleFullScreen());

    try {
        await startFn();
    } catch (ex) {
        console.error(ex);
        showMessage(errorText(ex), true);
        return;
    }

    if (await waitUntilRunning(audioSource, 300))
        return;

    const hint = showMessage(hintText, false);
    onFirstGesture(() => {
        // must be called synchronously inside the gesture handler
        audioSource.resume().catch(ex => console.error(ex));
        hint.remove();
    });
}

function waitUntilRunning(audioSource, timeoutMs) {
    if (audioSource.running)
        return Promise.resolve(true);
    return new Promise(resolve => {
        const start = performance.now();
        const check = () => {
            if (audioSource.running)
                resolve(true);
            else if (performance.now() - start > timeoutMs)
                resolve(false);
            else
                setTimeout(check, 30);
        };
        check();
    });
}

/** calls fn once, on the first pointer / key interaction anywhere on the page */
function onFirstGesture(fn) {
    const events = ["pointerdown", "keydown", "touchend"];
    const handler = () => {
        events.forEach(e => window.removeEventListener(e, handler, true));
        fn();
    };
    events.forEach(e => window.addEventListener(e, handler, true));
}

function errorText(ex) {
    const name = ex && ex.name;
    if (name === "NotAllowedError")
        return "Microphone access was denied. Allow it in the browser's site settings and reload.";
    if (name === "NotFoundError")
        return "No microphone found.";
    return (ex && ex.message) || String(ex);
}

/**
 * @param {string} text
 * @param {boolean} isError - errors block the page, the start hint only dims it (any tap goes through)
 */
function showMessage(text, isError) {
    const overlay = document.createElement("div");
    overlay.classList.add("overlay", "splash", isError ? "start-error-overlay" : "start-hint-overlay");
    const msg = document.createElement("div");
    msg.classList.add("center", isError ? "start-error" : "start-hint");
    msg.innerText = text;
    overlay.appendChild(msg);
    document.body.appendChild(overlay);
    return overlay;
}
