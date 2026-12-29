<p align="center">
  <img src="web/icon.png" alt="CamHeartRate OBS" width="128" height="128" />
</p>

<h1 align="center">CamHeartRate OBS v1.0</h1>

<p align="center">
  <strong>Webcam-based rPPG heart rate monitor &amp; transparent OBS Studio overlay</strong><br/>
  Zero external hardware • Available as <strong>Windows Desktop Installer</strong> (with auto-updates &amp; System Tray) or <strong>Portable <code>.exe</code></strong>
</p>

Uses **rPPG (remote Photoplethysmography)** with the **POS (Plane-Orthogonal-to-Skin)** algorithm, zero-phase bandpass filtering, and 2048-point FFT to estimate your heart rate directly from your webcam or **OBS Virtual Camera**, plus an offline grayscale **Pico.js** face tracker that works even in low light.

## Download

Get the latest release from the [Releases](https://github.com/ZioMame/CamHeartRateOBS/releases/latest) page:

- **Windows Installer (Recommended)** — `CamHeartRateOBS-Setup-1.0.0.exe`
  - Standalone native desktop window (no Edge/Chrome required).
  - System Tray icon with live BPM tooltip & background monitoring while gaming fullscreen.
  - Optional **Start with Windows** (minimized to tray).
  - Built-in **automatic updates** via GitHub Releases & full Windows uninstaller.
- **Portable Edition** — `CamHeartRateOBS.v1.0.exe`
  - Single standalone `.exe`, zero installation required.

## Features

- **100% Local & Offline**: No cloud APIs, no heart-rate strap or smartwatch required.
- **Real Face Tracking (Pico.js)**: Grayscale cascade face detector with low-light auto-contrast boost + editable ROI (move/resize corners & edges directly on the preview).
- **10 Built-in OBS Overlay Styles**:
  - `Monitor Medico ECG`
  - `Minimale Trasparente`
  - `Cyberpunk Neon`
  - `Horror / Survival`
  - `Retro Arcade`
  - `Glassmorphism`
  - `Twitch Purple`
  - `Tactical HUD`
  - `Luxury Gold`
  - `Frost / Ice Blue`
- **ECG-Synced Heart Animation**: Heart pulse scale and glow are locked frame-by-frame to the live ECG wave, with a configurable high-BPM alert threshold.
- **Streamer-Friendly**:
  - Background-safe Web Worker loop keeps analyzing at 30 FPS while gaming fullscreen.
  - Option to automatically hide the overlay in OBS when the app closes.
  - Remembers all settings (`%APPDATA%\CamHeartRateOBS\config.json`), including camera, ROI, style, mirror, and auto-start.
  - Built-in **Demo Mode** for positioning the overlay in OBS without a camera.

## OBS Studio Setup

1. Install and launch **CamHeartRate OBS** (or run the portable `CamHeartRateOBS.v1.0.exe`).
2. Select your webcam — if your camera is already in use by OBS, start **OBS Virtual Camera** in OBS and select it in the app.
3. Click **Copia URL** (`http://127.0.0.1:8765/overlay`).
4. In OBS, add a **Browser Source**:
   - **URL**: `http://127.0.0.1:8765/overlay`
   - **Width**: `420` | **Height**: `120`
   - Recommended: check **"Refresh browser when scene becomes active"**.

## Running from Source

Requires **Node.js 20+**.

```bash
npm start
```

## Disclaimer & Tips

- **Not a medical device** — designed for streaming and entertainment.
- Best accuracy is achieved with steady front lighting and minimal head movement.

## Credits

- Face detection cascade powered by [pico.js](https://github.com/nenadmarkus/picojs) (MIT License).
- rPPG algorithm based on **POS** (*Wang et al., IEEE TBME 2017*).

## License

MIT — see [LICENSE](LICENSE).