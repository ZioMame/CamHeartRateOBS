<p align="center">
  <img src="web/icon.png" alt="CamHeartRate OBS" width="128" height="128" />
</p>

<h1 align="center">CamHeartRate OBS v1.3</h1>

<p align="center">
  <strong>Webcam-based rPPG heart rate monitor &amp; transparent OBS Studio overlay</strong><br/>
  Zero external hardware • Zero installation required (portable Windows <code>.exe</code>)
</p>

Uses **rPPG (remote Photoplethysmography)** with the **POS (Plane-Orthogonal-to-Skin)** algorithm, zero-phase bandpass filtering, and 2048-point FFT to estimate your heart rate directly from your webcam or **OBS Virtual Camera**, plus an offline grayscale **Pico.js** face tracker that works even in low light.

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
  - Automatic GitHub update notifications right inside the control panel when a new release is published.
  - Multi-language UI & OBS overlay status (`Italiano`, `English`, `Español`, `Français`, `Deutsch`, `Português`).
  - Collapsible **Hardware Webcam Controls** (Zoom, White Balance, Exposure, Brightness, Contrast, Saturation, Sharpness, Focus, Pan/Tilt — automatically shown only for supported UVC webcams, hidden on OBS Virtual Camera, with per-camera persistence).
  - Built-in **Demo Mode** for positioning the overlay in OBS without a camera.

## OBS Studio Setup

> [!TIP]
> **Using only one webcam?** On Windows, a physical webcam cannot be opened by OBS Studio and another app at the same time. If you only have one camera, click **Start Virtual Camera** in OBS Studio and select **OBS Virtual Camera** inside CamHeartRate OBS!

1. Launch `CamHeartRateOBS v1.3.exe` (or run `npm start`).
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

## Building the Portable Windows `.exe`

Requires **Node.js 26+** (uses native `node --build-sea`) on Windows PowerShell:

```powershell
npm run build
```

This generates `dist/CamHeartRateOBS v1.3.exe` with all assets, custom icon, and GUI subsystem (no terminal window).

## Disclaimer & Tips

- **Not a medical device** — designed for streaming and entertainment.
- Best accuracy is achieved with steady front lighting and minimal head movement.

## Credits

- Face detection cascade powered by [pico.js](https://github.com/nenadmarkus/picojs) (MIT License).
- rPPG algorithm based on **POS** (*Wang et al., IEEE TBME 2017*).

## License

MIT — see [LICENSE](LICENSE).
