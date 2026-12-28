/**
 * CamHeartRate OBS - rPPG Engine (POS + Bandpass + Zero-Padded FFT)
 * 100% offline, zero external dependencies.
 *
 * Implements:
 * - YCbCr + HSV skin-pixel detection & face bounding-box tracker (with EMA smoothing)
 * - Manual locked ROI support (for maximum stability while streaming)
 * - Plane-Orthogonal-to-Skin (POS, Wang et al., IEEE TBME 2017)
 * - Uniform 30 Hz resampling via linear interpolation of exact timestamps
 * - 2nd-order zero-phase Butterworth bandpass filter (0.75 Hz - 3.0 Hz -> 45 - 180 BPM)
 * - 2048-point radix-2 FFT with Hann window & parabolic peak interpolation
 * - Signal Quality Index (SNR) & outlier-resistant adaptive BPM smoothing
 */

(function (global) {
  'use strict';

  const TARGET_FS = 30;            // Uniform resampled frequency (Hz)
  const WINDOW_SEC = 10;           // Analysis window length (seconds)
  const POS_WIN_SEC = 1.6;         // POS temporal normalization window (~48 samples)
  const FFT_SIZE = 2048;           // Zero-padded FFT size (~0.88 BPM bin resolution)
  const MIN_SAMPLES_SEC = 4.5;     // Minimum buffer before first BPM estimate

  /**
   * Skin pixel classifier in RGB -> YCbCr + RGB rules (robust across lighting)
   */
  function isSkinPixel(r, g, b) {
    // Reject light sources / blown-out highlights and very dark shadows
    if (r > 238 || g > 235 || b > 235) return false;
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    if (luma > 218 || luma < 28) return false;

    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
    return (
      cb >= 77 && cb <= 127 &&
      cr >= 133 && cr <= 178 &&
      r > g && r > b &&
      (r - g) > 8
    );
  }

  /**
   * Iterative Radix-2 Cooley-Tukey FFT (in-place)
   */
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        let tmp = re[i]; re[i] = re[j]; re[j] = tmp;
        tmp = im[i]; im[i] = im[j]; im[j] = tmp;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (-2 * Math.PI) / len;
      const wlenRe = Math.cos(ang);
      const wlenIm = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let wRe = 1, wIm = 0;
        const half = len >> 1;
        for (let j = 0; j < half; j++) {
          const uRe = re[i + j];
          const uIm = im[i + j];
          const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
          const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
          re[i + j] = uRe + vRe;
          im[i + j] = uIm + vIm;
          re[i + j + half] = uRe - vRe;
          im[i + j + half] = uIm - vIm;
          const nextWRe = wRe * wlenRe - wIm * wlenIm;
          wIm = wRe * wlenIm + wIm * wlenRe;
          wRe = nextWRe;
        }
      }
    }
  }

  /**
   * 2nd-order Biquad Bandpass Filter (forward + backward for zero phase)
   */
  function designBandpass(fs, fLow, fHigh) {
    const f0 = Math.sqrt(fLow * fHigh);
    const bw = fHigh - fLow;
    const w0 = (2 * Math.PI * f0) / fs;
    const alpha = Math.sin(w0) * Math.sinh((Math.LN2 / 2) * (bw / f0) * (w0 / Math.sin(w0)));
    const a0 = 1 + alpha;
    return {
      b0: alpha / a0,
      b1: 0,
      b2: -alpha / a0,
      a1: (-2 * Math.cos(w0)) / a0,
      a2: (1 - alpha) / a0,
    };
  }

  function applyBiquad(x, c) {
    const y = new Float64Array(x.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) {
      const xi = x[i];
      const yi = c.b0 * xi + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
      y[i] = yi;
      x2 = x1; x1 = xi;
      y2 = y1; y1 = yi;
    }
    return y;
  }

  function filtfiltBandpass(signal, fs, fLow, fHigh) {
    const coeff = designBandpass(fs, fLow, fHigh);
    // Forward pass
    const fwd = applyBiquad(signal, coeff);
    // Reverse
    const rev = new Float64Array(fwd.length);
    for (let i = 0; i < fwd.length; i++) rev[i] = fwd[fwd.length - 1 - i];
    // Backward pass
    const bwd = applyBiquad(rev, coeff);
    // Reverse back
    const out = new Float64Array(bwd.length);
    for (let i = 0; i < bwd.length; i++) out[i] = bwd[bwd.length - 1 - i];
    return out;
  }

  /**
   * Detrend by subtracting a moving average (1.0s window)
   */
  function detrend(signal, winLen) {
    const n = signal.length;
    const out = new Float64Array(n);
    const half = Math.floor(winLen / 2);
    let prefix = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + signal[i];
    for (let i = 0; i < n; i++) {
      const s = Math.max(0, i - half);
      const e = Math.min(n, i + half + 1);
      const mean = (prefix[e] - prefix[s]) / (e - s);
      out[i] = signal[i] - mean;
    }
    return out;
  }

  class RppgEngine {
    constructor(options) {
      this.minBpm = (options && options.minBpm) || 45;
      this.maxBpm = (options && options.maxBpm) || 180;
      this.smoothing = (options && options.smoothing) || 0.22;

      this.times = [];
      this.rBuf = [];
      this.gBuf = [];
      this.bBuf = [];

      // Smoothed auto-ROI (normalized 0..1)
      this.autoRoi = { x: 0.34, y: 0.18, w: 0.32, h: 0.28 };
      this.hasAutoRoi = false;

      // Output state
      this.smoothedBpm = 0;
      this.rawBpm = 0;
      this.quality = 0;
      this.lastValidTime = 0;
      this.faceDetected = false;
      this.skinRatio = 0;
      this.latestWave = 0;
      this.lastWaveVal = 0;
      this.lastBeatTime = 0;
      this.lastComputeTime = 0;
      this.spectrum = null;
    }

    setOptions(opts) {
      if (opts.minBpm !== undefined) this.minBpm = Number(opts.minBpm) || 45;
      if (opts.maxBpm !== undefined) this.maxBpm = Number(opts.maxBpm) || 180;
      if (opts.smoothing !== undefined) this.smoothing = Math.max(0.05, Math.min(0.8, Number(opts.smoothing)));
    }

    reset() {
      this.times = [];
      this.rBuf = [];
      this.gBuf = [];
      this.bBuf = [];
      this.smoothedBpm = 0;
      this.rawBpm = 0;
      this.quality = 0;
      this.latestWave = 0;
      this.hasAutoRoi = false;
    }

    /**
     * Fast connected-component skin-density face tracker on small frame (e.g. 160x120).
     * Isolates the actual face blob (rejecting background, hands, and neck) and
     * actively follows head movement with adaptive velocity smoothing.
     */
    detectAutoRoi(imageData, width, height, externalFaceBox) {
      let target = null;

      if (externalFaceBox && externalFaceBox.w > 0.06 && externalFaceBox.h > 0.06) {
        // Use hardware-accelerated native FaceDetector box (focus forehead + cheeks)
        const insetX = externalFaceBox.w * 0.14;
        const insetTop = externalFaceBox.h * 0.08;
        target = {
          x: Math.max(0, externalFaceBox.x + insetX),
          y: Math.max(0, externalFaceBox.y + insetTop),
          w: Math.min(1, externalFaceBox.w - insetX * 2),
          h: Math.min(1, externalFaceBox.h * 0.72),
        };
      } else {
        const data = imageData.data;
        const cellSize = 4;
        const gw = Math.floor(width / cellSize);   // 40
        const gh = Math.floor(height / cellSize);  // 30
        const grid = new Uint8Array(gw * gh);

        // 1. Build 4x4 skin-density grid
        for (let gy = 0; gy < gh; gy++) {
          const py0 = gy * cellSize;
          for (let gx = 0; gx < gw; gx++) {
            const px0 = gx * cellSize;
            let skin = 0;
            for (let dy = 0; dy < cellSize; dy += 2) {
              const rowOff = (py0 + dy) * width;
              for (let dx = 0; dx < cellSize; dx += 2) {
                const idx = (rowOff + px0 + dx) * 4;
                if (isSkinPixel(data[idx], data[idx + 1], data[idx + 2])) {
                  skin++;
                }
              }
            }
            // Sampled 4 pixels per cell (2x2 stride): >=2 means >=50% skin
            grid[gy * gw + gx] = skin;
          }
        }

        // 2. Find connected skin blobs via BFS
        const visited = new Uint8Array(gw * gh);
        const queue = new Int32Array(gw * gh);
        let bestScore = -1;
        let bestBlob = null;

        const prevCx = this.hasAutoRoi ? (this.autoRoi.x + this.autoRoi.w * 0.5) * gw : gw * 0.5;
        const prevCy = this.hasAutoRoi ? (this.autoRoi.y + this.autoRoi.h * 0.5) * gh : gh * 0.38;

        for (let gy = 1; gy < gh - 1; gy++) {
          for (let gx = 1; gx < gw - 1; gx++) {
            const startIdx = gy * gw + gx;
            if (visited[startIdx] || grid[startIdx] < 2) continue;

            let qHead = 0, qTail = 0;
            queue[qTail++] = startIdx;
            visited[startIdx] = 1;

            let mass = 0, cells = 0;
            let sumX = 0, sumY = 0;
            let minX = gx, maxX = gx, minY = gy, maxY = gy;

            while (qHead < qTail) {
              const cur = queue[qHead++];
              const cx = cur % gw;
              const cy = (cur - cx) / gw;
              const val = grid[cur];

              cells++;
              mass += val;
              sumX += cx * val;
              sumY += cy * val;
              if (cx < minX) minX = cx;
              if (cx > maxX) maxX = cx;
              if (cy < minY) minY = cy;
              if (cy > maxY) maxY = cy;

              // 4-neighbors
              if (cx > 0 && !visited[cur - 1] && grid[cur - 1] >= 2) { visited[cur - 1] = 1; queue[qTail++] = cur - 1; }
              if (cx < gw - 1 && !visited[cur + 1] && grid[cur + 1] >= 2) { visited[cur + 1] = 1; queue[qTail++] = cur + 1; }
              if (cy > 0 && !visited[cur - gw] && grid[cur - gw] >= 2) { visited[cur - gw] = 1; queue[qTail++] = cur - gw; }
              if (cy < gh - 1 && !visited[cur + gw] && grid[cur + gw] >= 2) { visited[cur + gw] = 1; queue[qTail++] = cur + gw; }
            }

            if (cells < 8) continue;

            const bw = maxX - minX + 1;
            const bh = maxY - minY + 1;
            const bCx = sumX / mass;
            const bCy = sumY / mass;

            // Reject huge background walls (>70% of frame)
            if (bw > gw * 0.72 && bh > gh * 0.72) continue;

            // Aspect ratio score (faces are roughly oval 0.55..1.5)
            const aspect = bw / bh;
            const aspectScore = (aspect >= 0.45 && aspect <= 1.75) ? 1.0 : 0.45;

            // Upper-frame bias (faces sit higher than hands/arms)
            const upperBias = 1.25 - (bCy / gh) * 0.55;

            // Temporal continuity bonus toward previously tracked face
            const dist = Math.hypot((bCx - prevCx) / gw, (bCy - prevCy) / gh);
            const continuity = this.hasAutoRoi ? Math.exp(-dist * 2.4) * 1.45 + 0.55 : 1.0;

            const score = mass * aspectScore * upperBias * continuity;
            if (score > bestScore) {
              bestScore = score;
              bestBlob = { minX, maxX, minY, maxY, bw, bh, bCx, bCy };
            }
          }
        }

        if (!bestBlob) return null;

        // Trim neck if blob is tall: face height is roughly <= 1.15 * face width
        const faceW = bestBlob.bw / gw;
        const rawH = bestBlob.bh / gh;
        const faceH = Math.min(rawH, faceW * 1.18);

        // Focus cleanly on forehead + upper cheeks of the tracked face
        const insetX = faceW * 0.12;
        const roiW = Math.max(0.11, Math.min(0.48, faceW - insetX * 2));
        const roiH = Math.max(0.11, Math.min(0.44, faceH * 0.78));
        const roiX = Math.max(0, Math.min(1 - roiW, (bestBlob.minX / gw) + insetX));
        const roiY = Math.max(0, Math.min(1 - roiH, (bestBlob.minY / gh) + faceH * 0.06));

        target = { x: roiX, y: roiY, w: roiW, h: roiH };
      }

      if (!this.hasAutoRoi) {
        this.autoRoi = target;
        this.hasAutoRoi = true;
      } else {
        // Adaptive velocity smoothing: fast follow when moving, smooth lock when still
        const moveDist = Math.hypot(
          (target.x + target.w * 0.5) - (this.autoRoi.x + this.autoRoi.w * 0.5),
          (target.y + target.h * 0.5) - (this.autoRoi.y + this.autoRoi.h * 0.5)
        );
        const posAlpha = moveDist > 0.035 ? 0.42 : (moveDist > 0.015 ? 0.26 : 0.14);
        const sizeAlpha = 0.16;

        this.autoRoi.x += (target.x - this.autoRoi.x) * posAlpha;
        this.autoRoi.y += (target.y - this.autoRoi.y) * posAlpha;
        this.autoRoi.w += (target.w - this.autoRoi.w) * sizeAlpha;
        this.autoRoi.h += (target.h - this.autoRoi.h) * sizeAlpha;
      }

      return { ...this.autoRoi };
    }

    /**
     * Process one video frame (ImageData from small offscreen canvas, e.g. 160x120)
     */
    processFrame(imageData, timestampMs, roiMode, manualRoi, externalFaceBox, externalDetectorActive) {
      const w = imageData.width;
      const h = imageData.height;
      const data = imageData.data;

      let activeRoi = manualRoi;
      if (roiMode === 'auto') {
        if (externalDetectorActive) {
          // Trust Pico.js exclusively so warm lamps behind the user never hijack the box
          if (externalFaceBox) {
            activeRoi = this.detectAutoRoi(imageData, w, h, externalFaceBox);
          } else if (this.hasAutoRoi) {
            activeRoi = this.autoRoi;
          }
        } else {
          const detected = this.detectAutoRoi(imageData, w, h, externalFaceBox);
          if (detected) {
            activeRoi = detected;
          } else if (this.hasAutoRoi) {
            activeRoi = this.autoRoi;
          }
        }
      }

      const x0 = Math.max(0, Math.floor(activeRoi.x * w));
      const y0 = Math.max(0, Math.floor(activeRoi.y * h));
      const x1 = Math.min(w, Math.floor((activeRoi.x + activeRoi.w) * w));
      const y1 = Math.min(h, Math.floor((activeRoi.y + activeRoi.h) * h));

      let sumR = 0, sumG = 0, sumB = 0;
      let skinCount = 0;
      let totalCount = 0;
      let allR = 0, allG = 0, allB = 0;

      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const idx = (y * w + x) * 4;
          const r = data[idx];
          const g = data[idx + 1];
          const b = data[idx + 2];
          totalCount++;
          allR += r; allG += g; allB += b;
          if (isSkinPixel(r, g, b)) {
            sumR += r;
            sumG += g;
            sumB += b;
            skinCount++;
          }
        }
      }

      this.skinRatio = totalCount > 0 ? skinCount / totalCount : 0;
      const hasEnoughSkin = skinCount >= 20 && this.skinRatio >= 0.10;
      if (roiMode === 'auto' && externalDetectorActive) {
        this.faceDetected = !!externalFaceBox;
      } else {
        this.faceDetected = !!externalFaceBox || hasEnoughSkin || (roiMode === 'manual' && totalCount > 25);
      }

      if (!this.faceDetected) {
        return this.getResult(activeRoi, timestampMs, false);
      }

      // Use skin-only mean when enough skin pixels exist; fallback to full ROI mean under RGB/colored lighting
      const meanR = hasEnoughSkin ? sumR / skinCount : allR / totalCount;
      const meanG = hasEnoughSkin ? sumG / skinCount : allG / totalCount;
      const meanB = hasEnoughSkin ? sumB / skinCount : allB / totalCount;

      this.times.push(timestampMs);
      this.rBuf.push(meanR);
      this.gBuf.push(meanG);
      this.bBuf.push(meanB);

      // Keep last WINDOW_SEC + 1 seconds
      const cutoff = timestampMs - (WINDOW_SEC + 1) * 1000;
      while (this.times.length > 0 && this.times[0] < cutoff) {
        this.times.shift();
        this.rBuf.shift();
        this.gBuf.shift();
        this.bBuf.shift();
      }

      // Compute BPM ~4 times per second, update wave every frame
      const elapsedSec = this.times.length > 1
        ? (this.times[this.times.length - 1] - this.times[0]) / 1000
        : 0;

      let beat = false;
      if (elapsedSec >= MIN_SAMPLES_SEC) {
        if (timestampMs - this.lastComputeTime >= 220) {
          this.lastComputeTime = timestampMs;
          this.computeHeartRate(timestampMs);
        }
        // Lightweight live wave sample from recent normalized green/POS delta
        const n = this.gBuf.length;
        if (n >= 20) {
          let gMean = 0, rMean = 0, bMean = 0;
          const k = Math.min(30, n);
          for (let i = n - k; i < n; i++) {
            rMean += this.rBuf[i];
            gMean += this.gBuf[i];
            bMean += this.bBuf[i];
          }
          rMean /= k; gMean /= k; bMean /= k;
          const rn = this.rBuf[n - 1] / (rMean || 1);
          const gn = this.gBuf[n - 1] / (gMean || 1);
          const bn = this.bBuf[n - 1] / (bMean || 1);
          // Inverted green-blue/red projection approximates BVP pulse wave
          const rawW = ((gn - bn) + (gn + bn - 2 * rn) * 0.5) * 80;
          this.latestWave = this.latestWave * 0.65 + Math.max(-1.5, Math.min(1.5, rawW)) * 0.35;
          if (this.latestWave > 0.35 && this.lastWaveVal <= 0.35 && (timestampMs - this.lastBeatTime) > 350) {
            beat = true;
            this.lastBeatTime = timestampMs;
          }
          this.lastWaveVal = this.latestWave;
        }
      }

      return this.getResult(activeRoi, timestampMs, beat);
    }

    /**
     * Core POS + Bandpass + FFT estimation
     */
    computeHeartRate(nowMs) {
      const t0 = this.times[0];
      const tEnd = this.times[this.times.length - 1];
      const duration = (tEnd - t0) / 1000;
      const N = Math.floor(duration * TARGET_FS);
      if (N < Math.floor(MIN_SAMPLES_SEC * TARGET_FS)) return;

      // 1. Uniformly resample R, G, B to TARGET_FS (30 Hz)
      const R = new Float64Array(N);
      const G = new Float64Array(N);
      const B = new Float64Array(N);

      let srcIdx = 0;
      const srcLen = this.times.length;
      for (let i = 0; i < N; i++) {
        const targetT = t0 + (i / TARGET_FS) * 1000;
        while (srcIdx < srcLen - 2 && this.times[srcIdx + 1] < targetT) {
          srcIdx++;
        }
        const tA = this.times[srcIdx];
        const tB = this.times[srcIdx + 1];
        const frac = tB > tA ? (targetT - tA) / (tB - tA) : 0;
        const c = Math.max(0, Math.min(1, frac));
        R[i] = this.rBuf[srcIdx] + (this.rBuf[srcIdx + 1] - this.rBuf[srcIdx]) * c;
        G[i] = this.gBuf[srcIdx] + (this.gBuf[srcIdx + 1] - this.gBuf[srcIdx]) * c;
        B[i] = this.bBuf[srcIdx] + (this.bBuf[srcIdx + 1] - this.bBuf[srcIdx]) * c;
      }

      // 2. POS (Plane-Orthogonal-to-Skin) overlap-add
      const L = Math.max(16, Math.round(POS_WIN_SEC * TARGET_FS));
      const H = new Float64Array(N);

      for (let t = 0; t <= N - L; t++) {
        let mR = 0, mG = 0, mB = 0;
        for (let i = 0; i < L; i++) {
          mR += R[t + i];
          mG += G[t + i];
          mB += B[t + i];
        }
        mR = mR / L || 1;
        mG = mG / L || 1;
        mB = mB / L || 1;

        const s1 = new Float64Array(L);
        const s2 = new Float64Array(L);
        let mean1 = 0, mean2 = 0;
        for (let i = 0; i < L; i++) {
          const rn = R[t + i] / mR;
          const gn = G[t + i] / mG;
          const bn = B[t + i] / mB;
          s1[i] = gn - bn;
          s2[i] = gn + bn - 2 * rn;
          mean1 += s1[i];
          mean2 += s2[i];
        }
        mean1 /= L;
        mean2 /= L;

        let var1 = 0, var2 = 0;
        for (let i = 0; i < L; i++) {
          const d1 = s1[i] - mean1;
          const d2 = s2[i] - mean2;
          var1 += d1 * d1;
          var2 += d2 * d2;
        }
        const std1 = Math.sqrt(var1 / L);
        const std2 = Math.sqrt(var2 / L);
        const alpha = std2 > 1e-8 ? std1 / std2 : 0;

        for (let i = 0; i < L; i++) {
          H[t + i] += (s1[i] - mean1) + alpha * (s2[i] - mean2);
        }
      }

      // 3. Detrend + Zero-phase Bandpass Filter
      const fLow = this.minBpm / 60;
      const fHigh = this.maxBpm / 60;
      const detrended = detrend(H, TARGET_FS);
      const filtered = filtfiltBandpass(detrended, TARGET_FS, fLow, fHigh);

      // Normalize filtered wave for display
      let fStd = 0;
      for (let i = 0; i < N; i++) fStd += filtered[i] * filtered[i];
      fStd = Math.sqrt(fStd / N) || 1;
      this.latestWave = Math.max(-1.5, Math.min(1.5, filtered[N - 1] / (fStd * 2.2)));

      // 4. Hann window + Zero-padded FFT
      const re = new Float64Array(FFT_SIZE);
      const im = new Float64Array(FFT_SIZE);
      for (let i = 0; i < N; i++) {
        const win = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (N - 1)));
        re[i] = (filtered[i] / fStd) * win;
      }
      fft(re, im);

      // 5. Find spectral peak & Signal Quality Index (SNR) in [fLow, fHigh]
      const binHz = TARGET_FS / FFT_SIZE;
      const minBin = Math.max(1, Math.floor(fLow / binHz));
      const maxBin = Math.min(FFT_SIZE / 2 - 2, Math.ceil(fHigh / binHz));

      let bestBin = minBin;
      let bestPower = -1;
      let totalPower = 0;

      const powers = new Float64Array(maxBin + 2);
      for (let k = minBin; k <= maxBin; k++) {
        const p = re[k] * re[k] + im[k] * im[k];
        powers[k] = p;
        totalPower += p;
        if (p > bestPower) {
          bestPower = p;
          bestBin = k;
        }
      }

      // Parabolic interpolation around peak bin for sub-bin accuracy
      let refinedBin = bestBin;
      if (bestBin > minBin && bestBin < maxBin) {
        const pL = powers[bestBin - 1];
        const pC = powers[bestBin];
        const pR = powers[bestBin + 1];
        const denom = (pL - 2 * pC + pR);
        if (Math.abs(denom) > 1e-12) {
          const delta = 0.5 * (pL - pR) / denom;
          if (Math.abs(delta) < 1) refinedBin = bestBin + delta;
        }
      }

      // Signal power within +-0.14 Hz around peak
      const halfBandBins = Math.max(2, Math.round(0.14 / binHz));
      let peakBandPower = 0;
      for (let k = Math.max(minBin, bestBin - halfBandBins); k <= Math.min(maxBin, bestBin + halfBandBins); k++) {
        peakBandPower += powers[k];
      }

      const sqi = totalPower > 1e-12 ? peakBandPower / totalPower : 0;
      const estimatedBpm = refinedBin * binHz * 60;

      this.rawBpm = Math.round(estimatedBpm);
      // Map SQI (typical good POS peak concentration 0.18..0.65) to 0..100%
      const qualityPct = Math.round(Math.max(0, Math.min(100, ((sqi - 0.12) / 0.42) * 100)));
      this.quality = qualityPct;

      // Adaptive outlier rejection & smoothing
      if (qualityPct >= 22 && estimatedBpm >= this.minBpm && estimatedBpm <= this.maxBpm) {
        this.lastValidTime = nowMs;
        if (this.smoothedBpm === 0) {
          this.smoothedBpm = estimatedBpm;
        } else {
          const diff = Math.abs(estimatedBpm - this.smoothedBpm);
          // Dampen sudden implausible jumps (>22 BPM in 0.25s) unless quality is very high
          let alpha = this.smoothing;
          if (diff > 22 && qualityPct < 65) {
            alpha *= 0.25;
          } else if (qualityPct > 70) {
            alpha = Math.min(0.45, alpha * 1.35);
          }
          this.smoothedBpm = this.smoothedBpm + (estimatedBpm - this.smoothedBpm) * alpha;
        }
      }
    }

    getResult(roi, nowMs, beat) {
      const elapsedSec = this.times.length > 1
        ? (this.times[this.times.length - 1] - this.times[0]) / 1000
        : 0;
      const bufferPct = Math.min(100, Math.round((elapsedSec / MIN_SAMPLES_SEC) * 100));

      let status = 'ok';
      if (!this.faceDetected) {
        status = 'no_face';
      } else if (elapsedSec < MIN_SAMPLES_SEC) {
        status = 'calibrating';
      } else if (this.smoothedBpm === 0 || (nowMs - this.lastValidTime) > 8000) {
        status = 'weak';
      }

      return {
        bpm: Math.round(this.smoothedBpm),
        rawBpm: this.rawBpm,
        quality: this.quality,
        bufferPct,
        status,
        faceDetected: this.faceDetected,
        skinRatio: Math.round(this.skinRatio * 100),
        wave: Number(this.latestWave.toFixed(3)),
        beat,
        roi,
      };
    }
  }

  global.RppgEngine = RppgEngine;
})(window);
