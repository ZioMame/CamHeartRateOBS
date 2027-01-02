'use strict';

process.on('uncaughtException', () => {});
process.on('unhandledRejection', () => {});

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const APP_VERSION = '1.3';
const GITHUB_REPO = 'ZioMame/CamHeartRateOBS';

let sea = null;
try {
  sea = require('node:sea');
} catch (_) {}

function loadAsset(name, fallbackRelPath) {
  if (sea && typeof sea.isSea === 'function' && sea.isSea()) {
    return sea.getAsset(name, 'utf8');
  }
  return fs.readFileSync(path.join(__dirname, fallbackRelPath), 'utf8');
}

function loadBinaryAsset(name, fallbackRelPath) {
  if (sea && typeof sea.isSea === 'function' && sea.isSea()) {
    return Buffer.from(sea.getRawAsset(name));
  }
  return fs.readFileSync(path.join(__dirname, fallbackRelPath));
}

const PANEL_HTML = loadAsset('panel.html', 'web/panel.html');
const OVERLAY_HTML = loadAsset('overlay.html', 'web/overlay.html');
const RPPG_JS = loadAsset('rppg.js', 'web/rppg.js');
const I18N_JS = loadAsset('i18n.js', 'web/i18n.js');
const PICO_JS = loadAsset('pico.js', 'web/pico.js');
const FACEFINDER_BIN = loadBinaryAsset('facefinder.bin', 'web/facefinder.bin');
const ICON_PNG = loadBinaryAsset('icon.png', 'web/icon.png');
const ICON_ICO = loadBinaryAsset('icon.ico', 'web/icon.ico');

const DEFAULT_CONFIG = {
  port: 8765,
  lang: 'it',
  deviceId: '',
  deviceLabel: '',
  mirror: true,
  autoStartCam: true,
  style: 'ecg',
  showEcg: true,
  showQuality: true,
  hideOnClose: false,
  alertBpm: 105,
  roiMode: 'auto',
  manualRoi: { x: 0.35, y: 0.18, w: 0.30, h: 0.24 },
  minBpm: 45,
  maxBpm: 180,
  smoothing: 0.22,
};

const appDataDir = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const configDir = path.join(appDataDir, 'CamHeartRateOBS');
try {
  fs.mkdirSync(configDir, { recursive: true });
} catch (_) {}
const configPath = path.join(configDir, 'config.json');

let config = { ...DEFAULT_CONFIG };
try {
  if (fs.existsSync(configPath)) {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (parsed && typeof parsed === 'object') {
      config = { ...DEFAULT_CONFIG, ...parsed };
    }
  } else {
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  }
} catch (_) {}

let latestPulse = JSON.stringify({
  bpm: 0,
  rawBpm: 0,
  quality: 0,
  bufferPct: 0,
  status: 'waiting',
  faceDetected: false,
  wave: 0,
  beat: false,
  style: config.style,
  lang: config.lang || 'it',
  showEcg: config.showEcg,
  showQuality: config.showQuality,
  hideOnClose: !!config.hideOnClose,
  alertBpm: config.alertBpm,
});

const sseClients = new Set();
let shutdownTimer = null;
let activePanelId = '';

function exitCleanly() {
  broadcastOffline();
  setTimeout(() => process.exit(0), 200);
}

function broadcastOffline() {
  broadcastPulse(JSON.stringify({
    bpm: 0,
    rawBpm: 0,
    quality: 0,
    bufferPct: 0,
    status: 'offline',
    faceDetected: false,
    wave: 0,
    beat: false,
    style: config.style,
    lang: config.lang || 'it',
    showEcg: config.showEcg,
    showQuality: config.showQuality,
    hideOnClose: !!config.hideOnClose,
    alertBpm: config.alertBpm,
  }));
}

function cancelPendingShutdown() {
  if (shutdownTimer) {
    clearTimeout(shutdownTimer);
    shutdownTimer = null;
  }
}

function scheduleShutdownIfClosed(panelId) {
  if (panelId && activePanelId && panelId !== activePanelId) {
    return; // Ignore stale/older panel window closing
  }
  broadcastOffline();
  if (shutdownTimer) clearTimeout(shutdownTimer);
  shutdownTimer = setTimeout(() => {
    exitCleanly();
  }, 1500);
}

function broadcastPulse(payloadStr) {
  latestPulse = payloadStr;
  const chunk = `data: ${payloadStr.replace(/\r?\n/g, ' ')}\n\n`;
  for (const res of sseClients) {
    if (res.writableEnded || res.destroyed) {
      sseClients.delete(res);
      continue;
    }
    try {
      res.write(chunk);
    } catch (_) {
      sseClients.delete(res);
    }
  }
}

// Keep-alive ping for SSE clients (named event so overlay watchdog knows connection is alive)
setInterval(() => {
  for (const res of sseClients) {
    if (res.writableEnded || res.destroyed) {
      sseClients.delete(res);
      continue;
    }
    try {
      res.write('event: ping\ndata: {}\n\n');
    } catch (_) {
      sseClients.delete(res);
    }
  }
}, 3000).unref();

function launchUiWindow(url) {
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];

  const profileDir = path.join(configDir, 'edge-profile');
  try {
    fs.mkdirSync(profileDir, { recursive: true });
  } catch (_) {}

  for (const exe of candidates) {
    if (fs.existsSync(exe)) {
      try {
        const child = spawn(
          exe,
          [
            `--app=${url}`,
            `--user-data-dir=${profileDir}`,
            '--disable-background-mode',
            '--disable-backgrounding-occluded-windows',
            '--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling',
            '--no-first-run',
            '--no-default-browser-check',
            '--window-size=1080,780',
            '--disable-background-timer-throttling',
            '--disable-renderer-backgrounding',
          ],
          { detached: true, stdio: 'ignore' }
        );
        child.unref();
        return;
      } catch (_) {}
    }
  }

  try {
    const child = spawn('cmd', ['/C', 'start', '', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  } catch (_) {}
}

function readBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res, status, contentType, body) {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

function compareVersions(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

let updateCache = null;
let updateCacheTime = 0;

function checkGitHubUpdate() {
  const now = Date.now();
  if (updateCache && (now - updateCacheTime) < 30 * 60 * 1000) {
    return Promise.resolve(updateCache);
  }
  return new Promise((resolve) => {
    const fallback = {
      currentVersion: APP_VERSION,
      latestVersion: APP_VERSION,
      updateAvailable: false,
      releaseUrl: `https://github.com/${GITHUB_REPO}/releases/latest`,
    };
    const req = https.get(
      {
        hostname: 'api.github.com',
        path: `/repos/${GITHUB_REPO}/releases/latest`,
        headers: {
          'User-Agent': `CamHeartRateOBS/${APP_VERSION}`,
          'Accept': 'application/vnd.github+json',
        },
        timeout: 4000,
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          resolve(fallback);
          return;
        }
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          try {
            const data = JSON.parse(raw);
            const latestTag = String(data.tag_name || '').trim();
            const latestVer = latestTag.replace(/^v/i, '');
            const exeAsset = Array.isArray(data.assets)
              ? data.assets.find(a => a && typeof a.name === 'string' && a.name.toLowerCase().endsWith('.exe'))
              : null;
            const result = {
              currentVersion: APP_VERSION,
              latestVersion: latestVer || APP_VERSION,
              latestTag: latestTag || ('v' + APP_VERSION),
              updateAvailable: !!latestVer && compareVersions(latestVer, APP_VERSION) > 0,
              releaseUrl: data.html_url || fallback.releaseUrl,
              downloadUrl: (exeAsset && exeAsset.browser_download_url) || data.html_url || fallback.releaseUrl,
            };
            updateCache = result;
            updateCacheTime = Date.now();
            resolve(result);
          } catch (_) {
            resolve(fallback);
          }
        });
      }
    );
    req.on('error', () => resolve(fallback));
    req.on('timeout', () => { req.destroy(); resolve(fallback); });
  });
}

let activePort = Number(config.port) || 8765;

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  const method = req.method || 'GET';

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  if (method === 'GET' && (urlPath === '/' || urlPath === '/panel')) {
    cancelPendingShutdown();
    activePanelId = String(Date.now()) + '-' + Math.random().toString(36).slice(2, 8);
    const html = PANEL_HTML
      .replace(/__PORT__/g, String(activePort))
      .replace(/__PANEL_ID__/g, activePanelId);
    send(res, 200, 'text/html; charset=utf-8', html);
    return;
  }

  if (method === 'GET' && urlPath === '/overlay') {
    send(res, 200, 'text/html; charset=utf-8', OVERLAY_HTML);
    return;
  }

  if (method === 'GET' && urlPath === '/rppg.js') {
    send(res, 200, 'application/javascript; charset=utf-8', RPPG_JS);
    return;
  }

  if (method === 'GET' && urlPath === '/i18n.js') {
    send(res, 200, 'application/javascript; charset=utf-8', I18N_JS);
    return;
  }

  if (method === 'GET' && urlPath === '/pico.js') {
    send(res, 200, 'application/javascript; charset=utf-8', PICO_JS);
    return;
  }

  if (method === 'GET' && urlPath === '/facefinder.bin') {
    send(res, 200, 'application/octet-stream', FACEFINDER_BIN);
    return;
  }

  if (method === 'GET' && urlPath === '/icon.png') {
    send(res, 200, 'image/png', ICON_PNG);
    return;
  }

  if (method === 'GET' && (urlPath === '/favicon.ico' || urlPath === '/icon.ico')) {
    send(res, 200, 'image/x-icon', ICON_ICO);
    return;
  }

  if (method === 'GET' && urlPath === '/api/config') {
    send(res, 200, 'application/json; charset=utf-8', JSON.stringify(config, null, 2));
    return;
  }

  if (method === 'POST' && urlPath === '/api/config') {
    try {
      const body = await readBody(req);
      const parsed = JSON.parse(body);
      if (parsed && typeof parsed === 'object') {
        config = { ...config, ...parsed };
        fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
        send(res, 200, 'application/json', '{"ok":true}');
        return;
      }
    } catch (_) {}
    send(res, 400, 'application/json', '{"ok":false}');
    return;
  }

  if (method === 'POST' && urlPath === '/api/pulse') {
    try {
      const body = await readBody(req);
      if (body.trim().startsWith('{')) {
        const parsed = JSON.parse(body);
        if (parsed.panelId && activePanelId && parsed.panelId !== activePanelId) {
          send(res, 200, 'application/json', '{"ok":true,"ignored":true}');
          return;
        }
        cancelPendingShutdown();
        broadcastPulse(body);
        send(res, 200, 'application/json', '{"ok":true}');
        return;
      }
    } catch (_) {}
    send(res, 400, 'application/json', '{"ok":false}');
    return;
  }

  if (method === 'POST' && urlPath === '/api/panel-closed') {
    let pid = '';
    try {
      const body = await readBody(req);
      const parsed = JSON.parse(body);
      if (parsed && parsed.panelId) pid = String(parsed.panelId);
    } catch (_) {}
    scheduleShutdownIfClosed(pid);
    send(res, 200, 'application/json', '{"ok":true}');
    return;
  }

  if (method === 'GET' && urlPath === '/api/latest') {
    send(res, 200, 'application/json; charset=utf-8', latestPulse);
    return;
  }

  if (method === 'GET' && urlPath === '/api/update-check') {
    const info = await checkGitHubUpdate();
    send(res, 200, 'application/json; charset=utf-8', JSON.stringify(info));
    return;
  }

  if (method === 'GET' && urlPath === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    });
    const cleanup = () => sseClients.delete(res);
    res.on('error', cleanup);
    res.on('close', cleanup);
    req.on('error', cleanup);
    req.on('close', cleanup);
    try {
      res.write(`data: ${latestPulse.replace(/\r?\n/g, ' ')}\n\n`);
      sseClients.add(res);
    } catch (_) {
      sseClients.delete(res);
    }
    return;
  }

  if (method === 'POST' && urlPath === '/api/shutdown') {
    send(res, 200, 'application/json', '{"ok":true}');
    exitCleanly();
    return;
  }

  send(res, 404, 'text/plain; charset=utf-8', 'Not Found');
});

function requestExistingShutdown(port) {
  return new Promise((resolve) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: '/api/shutdown', method: 'POST', timeout: 800 },
      () => resolve(true)
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.end();
  });
}

function startListening(port, triesLeft, retriedOld = false) {
  server.once('error', async (err) => {
    if (err.code === 'EADDRINUSE' && !retriedOld) {
      await requestExistingShutdown(port);
      setTimeout(() => startListening(port, triesLeft, true), 350);
    } else if (err.code === 'EADDRINUSE' && triesLeft > 0) {
      startListening(port + 1, triesLeft - 1, true);
    } else {
      console.error('Errore avvio server:', err.message);
      process.exit(1);
    }
  });

  server.listen(port, '127.0.0.1', () => {
    activePort = server.address().port;
    const panelUrl = `http://127.0.0.1:${activePort}/panel`;
    const overlayUrl = `http://127.0.0.1:${activePort}/overlay`;
    const headless = process.argv.includes('--headless') || process.argv.includes('--no-browser');

    console.log('====================================================');
    console.log('  CamHeartRate OBS - Portable rPPG Heart Rate App');
    console.log('====================================================');
    console.log(`  Pannello controllo : ${panelUrl}`);
    console.log(`  Overlay OBS        : ${overlayUrl}`);
    console.log('  (Chiudi questa finestra o clicca "Chiudi App")');
    console.log('====================================================');

    if (!headless) {
      setTimeout(() => launchUiWindow(panelUrl), 250);
    }
  });
}

startListening(activePort, 20);
