import { CONFIG } from "./config.js";
import { toggleFullScreen } from "./utils.js";

/**
 * @param {() => (void | Promise<void>)} startCallback - called from the click handler (user gesture);
 *        if it throws / rejects, the error is shown on the overlay (useful on phones with no console).
 */
export function startWithOverlay(startCallback = () => { }, text = "START") {
    const overlay = document.createElement("div");
    overlay.setAttribute("id", "start-overlay");
    overlay.classList.add("overlay", "splash");
    const startButton = document.createElement("button");
    startButton.setAttribute("id", "start-button");
    startButton.classList.add("button", "center");
    startButton.innerText = text;

    overlay.appendChild(startButton);
    document.body.appendChild(overlay);

    startButton.addEventListener("click", async () => {
        if (CONFIG.getOrDefault("ui.fullscreen", () => false).asBool())
            toggleFullScreen();

        overlay.style.display = "none";
        try {
            await startCallback();
            overlay.remove();
        } catch (ex) {
            console.error(ex);
            showError(overlay, startButton, ex);
        }
    });
}

function showError(overlay, startButton, ex) {
    startButton.remove();
    const msg = document.createElement("div");
    msg.classList.add("center", "start-error");
    const name = ex && ex.name;
    if (name === "NotAllowedError")
        msg.innerText = "Microphone access was denied. Allow it in the browser's site settings and reload.";
    else if (name === "NotFoundError")
        msg.innerText = "No microphone found.";
    else
        msg.innerText = (ex && ex.message) || String(ex);
    overlay.appendChild(msg);
    overlay.style.display = "";
}
