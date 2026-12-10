# freq-js
Real-time sound processing in JS.


Spectrum visualization, pitch detection, digital tuner:
https://azureblue.github.io/freq-js

Spectrum analyser, peek detection:
https://azureblue.github.io/freq-js/analyser/

Analyser settings:
https://azureblue.github.io/freq-js/analyser/config

Settings can be overridden using URL params (but not saved), for example https://azureblue.github.io/freq-js/analyser/?ui.scalling=1.25&music.a4=435

Useful params:
- `noiseFloor.method=twoPass|quantile|median` - noise floor estimator (default `twoPass`), `noiseFloor.quantile=0.25`
- `graph.peeks.unlabeledLines=false` - hide the thin lines of peaks whose label didn't fit
- `tuner.instrument=harmonic|guitar|piano` - harmonic model used by the tuner (how sharp the upper partials of stiff strings may be)

Magnitudes are in dBFS: a full-scale sine reads 0 dB.


Browser Web Audio Test:
https://azureblue.github.io/freq-js/analyser/?test
You should see constant and stable peeks at those exact frequencies: 45, 74, 100, 150.4, 220, 502, 915.5. Some wobbling at the bottom part of the plot is normal.

Dense spectrum test (C major chord of sawtooth waves - lots of harmonics, labels must not overlap):
https://azureblue.github.io/freq-js/analyser/?test=chord

Tuner self-test (A3 with harmonics, no microphone needed):
https://azureblue.github.io/freq-js/?test

## Running locally / on a phone
Microphone access and AudioWorklet only work in a *secure context*: `https://` or `http://localhost`.
Opening `http://<LAN-IP>:8080` from a phone (or even from the same PC) won't work. Options:
- Android + USB: `adb reverse tcp:8080 tcp:8080`, then open `http://localhost:8080` on the phone.
- Serve over https with a self-signed cert, and accept the warning on the phone:
  `openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj /CN=freq-js -keyout key.pem -out cert.pem`
  `npx http-server -S -C cert.pem -K key.pem -p 8443`
- Push to GitHub Pages.
