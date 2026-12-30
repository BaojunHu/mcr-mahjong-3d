/**
 * Web 端性能基准：用无头 Chrome 加载构建产物（单机模式 + 静态 Mock 牌面），
 * 统计首屏时间、首屏音频请求量、静止状态下的帧循环次数 / JS 帧耗时 / WebGL draw call 次数，
 * 以及构建产物体积。
 *
 * 用法：node bench/bench-web.mjs --label web-baseline
 * 前置：先在 mahjong-3d-web 执行 npm run build
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '../../mahjong-3d-web');
const DIST_DIR = path.join(WEB_ROOT, 'dist');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const args = process.argv.slice(2);
let label = 'web-run';
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--label' && args[i + 1]) label = args[i + 1];
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        let filePath = path.join(DIST_DIR, decodeURIComponent(url.pathname));
        if (!filePath.startsWith(DIST_DIR)) {
          res.writeHead(403);
          res.end();
          return;
        }
        let stat = await fs.stat(filePath).catch(() => null);
        if (!stat || stat.isDirectory()) {
          filePath = path.join(DIST_DIR, 'index.html');
          stat = await fs.stat(filePath).catch(() => null);
        }
        if (!stat) {
          res.writeHead(404);
          res.end('not found');
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME[ext] ?? 'application/octet-stream',
          'Content-Length': stat.size,
          'Cache-Control': 'no-store',
        });
        fsSync.createReadStream(filePath).pipe(res);
      } catch (err) {
        res.writeHead(500);
        res.end(String(err));
      }
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({ server, port: address.port });
    });
  });
}

function launchChrome() {
  return new Promise((resolve, reject) => {
    const userDataDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'mahjong-chrome-'));
    const useSoftwareGl = process.env.BENCH_SOFTWARE_GL === '1';
    const chromeArgs = [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      '--window-size=1280,800',
      '--hide-scrollbars',
      ...(useSoftwareGl
        ? ['--enable-unsafe-swiftshader', '--use-angle=swiftshader']
        : ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-webgl']),
      'about:blank',
    ];
    const child = spawn(CHROME, chromeArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new Error(`Chrome 启动超时:\n${stderr}`));
    }, 15000);
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ child, browserWs: match[1], userDataDir });
      }
    });
    child.once('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Chrome 提前退出 code=${code}:\n${stderr}`));
    });
  });
}

class Cdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.seq = 0;
    this.pending = new Map();
    this.events = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
    this.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    this.ws.close();
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function readDistStats() {
  const files = [];
  async function walk(dir) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else {
        const stat = await fs.stat(full);
        files.push({ file: path.relative(DIST_DIR, full), bytes: stat.size });
      }
    }
  }
  await walk(DIST_DIR);
  const assets = files
    .filter((f) => /\.(js|css)$/.test(f.file))
    .sort((a, b) => b.bytes - a.bytes);
  const jsBytes = assets.filter((f) => f.file.endsWith('.js')).reduce((s, f) => s + f.bytes, 0);
  const cssBytes = assets.filter((f) => f.file.endsWith('.css')).reduce((s, f) => s + f.bytes, 0);
  return { jsBytes, cssBytes, assets: assets.slice(0, 12) };
}

const INSTRUMENT_SCRIPT = `
(() => {
  const bench = (window.__phase0bench = {
    raf: 0,
    rafMs: 0,
    draws: 0,
    readyAt: 0,
    overlayHiddenAt: 0,
  });
  const origRaf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => origRaf((t) => {
    bench.raf += 1;
    const s = performance.now();
    try { cb(t); } finally { bench.rafMs += performance.now() - s; }
  });
  const wrapProto = (proto) => {
    if (!proto) return;
    for (const name of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) {
      const orig = proto[name];
      if (typeof orig !== 'function') continue;
      proto[name] = function (...a) { bench.draws += 1; return orig.apply(this, a); };
    }
  };
  wrapProto(window.WebGLRenderingContext && WebGLRenderingContext.prototype);
  wrapProto(window.WebGL2RenderingContext && WebGL2RenderingContext.prototype);
  setInterval(() => {
    if (window.__mahjong && !bench.readyAt) bench.readyAt = performance.now();
    const ov = document.querySelector('.loading-overlay');
    if (ov && ov.classList.contains('hidden') && !bench.overlayHiddenAt) {
      bench.overlayHiddenAt = performance.now();
    }
  }, 16);
})();
`;

async function main() {
  if (!fsSync.existsSync(path.join(DIST_DIR, 'index.html'))) {
    throw new Error('未找到 mahjong-3d-web/dist，请先执行 npm run build');
  }
  const distStats = await readDistStats();
  const { server, port } = await startStaticServer();
  const { child, browserWs, userDataDir } = await launchChrome();
  let cdp;
  try {
    // 通过浏览器级 ws 创建新页签，再附加到页面
    const browser = new Cdp(browserWs);
    await browser.ready;
    const targets = await browser.send('Target.getTargets');
    let pageTarget = targets.targetInfos.find((t) => t.type === 'page');
    if (!pageTarget) {
      const created = await browser.send('Target.createTarget', { url: 'about:blank' });
      pageTarget = { targetId: created.targetId };
    }
    const attach = await browser.send('Target.attachToTarget', {
      targetId: pageTarget.targetId,
      flatten: true,
    });
    // 用 flatten 模式的 sessionId 发送页面级命令
    const sendSession = async (method, params = {}) => {
      await browser.ready;
      const id = ++browser.seq;
      return new Promise((resolve, reject) => {
        browser.pending.set(id, { resolve, reject });
        browser.ws.send(
          JSON.stringify({ id, method, params, sessionId: attach.sessionId }),
        );
      });
    };
    const evalJs = async (expression, awaitPromise = false) => {
      const res = await sendSession('Runtime.evaluate', {
        expression,
        awaitPromise,
        returnByValue: true,
      });
      if (res.exceptionDetails) {
        throw new Error(`页面脚本异常: ${JSON.stringify(res.exceptionDetails)}`);
      }
      return res.result?.value;
    };

    await sendSession('Page.enable');
    await sendSession('Runtime.enable');
    await sendSession('Page.addScriptToEvaluateOnNewDocument', { source: INSTRUMENT_SCRIPT });
    await sendSession('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 2,
      mobile: false,
    });

    const url = `http://127.0.0.1:${port}/?mode=local&mock=other-ting`;
    const navStart = Date.now();
    await sendSession('Page.navigate', { url });

    // 等待应用初始化 + 加载层结束
    let readyState = null;
    for (let i = 0; i < 600; i += 1) {
      await sleep(100);
      try {
        readyState = await evalJs(`(() => {
          const b = window.__phase0bench;
          if (!window.__mahjong || !b) return null;
          return {
            readyAt: b.readyAt,
            overlayHiddenAt: b.overlayHiddenAt,
            tiles: window.__mahjong.getTileIds().length,
            hasWebGL: !!document.querySelector('canvas'),
          };
        })()`);
      } catch {
        readyState = null;
      }
      if (readyState && readyState.overlayHiddenAt > 0) break;
    }
    if (!readyState) throw new Error('页面在 60 秒内未完成初始化');

    // 等入场动画与初始 tween 结束
    await sleep(3500);

    const audioResources = await evalJs(`(() => {
      const entries = performance.getEntriesByType('resource')
        .filter((e) => e.name.includes('/audio/'));
      return {
        count: entries.length,
        transferBytes: entries.reduce((s, e) => s + (e.transferSize || 0), 0),
        decodedBytes: entries.reduce((s, e) => s + (e.decodedBodySize || 0), 0),
        sample: entries.slice(0, 3).map((e) => e.name.split('/').pop()),
      };
    })()`);

    // 重置计数器，测量静止状态 4 秒的帧循环与绘制次数
    await evalJs(`(() => {
      const b = window.__phase0bench;
      b.raf = 0; b.rafMs = 0; b.draws = 0;
    })()`);
    const measureMs = 4000;
    await sleep(measureMs);
    const perf = await evalJs(`(() => {
      const b = window.__phase0bench;
      return {
        raf: b.raf,
        rafMs: b.rafMs,
        draws: b.draws,
        readyAt: b.readyAt,
        overlayHiddenAt: b.overlayHiddenAt,
        tiles: window.__mahjong ? window.__mahjong.getTileIds().length : 0,
        heap: performance.memory ? performance.memory.usedJSHeapSize : null,
      };
    })()`);
    const heap = await sendSession('Runtime.getHeapUsage').catch(() => null);
    const pageErrors = browser.events
      .filter((ev) => ev.method === 'Runtime.exceptionThrown')
      .map((ev) => ev.params?.exceptionDetails?.text ?? 'exception');

    const result = {
      label,
      timestamp: new Date().toISOString(),
      bundle: distStats,
      pageErrors: pageErrors.slice(0, 5),
      boot: {
        sceneReadyMs: Math.round(readyState.readyAt),
        overlayHiddenMs: Math.round(readyState.overlayHiddenAt),
        tiles: readyState.tiles,
      },
      audioPreload: {
        requests: audioResources.count,
        transferBytes: audioResources.transferBytes,
        decodedBytes: audioResources.decodedBytes,
      },
      idle: {
        windowMs: measureMs,
        framesPerSec: Math.round((perf.raf / measureMs) * 1000 * 10) / 10,
        drawCallsPerSec: Math.round((perf.draws / measureMs) * 1000),
        avgFrameJsMs: perf.raf > 0 ? Math.round((perf.rafMs / perf.raf) * 100) / 100 : 0,
        frameCount: perf.raf,
        drawCalls: perf.draws,
        tiles: perf.tiles,
      },
      heap: heap
        ? { usedMB: Math.round((heap.usedSize / 1048576) * 10) / 10, totalMB: Math.round((heap.totalSize / 1048576) * 10) / 10 }
        : null,
      navigationTotalMs: Date.now() - navStart,
    };

    const outDir = path.resolve('bench/results');
    await fs.mkdir(outDir, { recursive: true });
    const outFile = path.join(outDir, `${label}.json`);
    await fs.writeFile(outFile, JSON.stringify(result, null, 2), 'utf8');
    console.log(JSON.stringify(result, null, 2));
    console.log(`\n结果已写入 ${outFile}`);
    cdp = browser;
  } finally {
    try {
      cdp?.close();
    } catch {}
    try {
      child.kill('SIGKILL');
    } catch {}
    server.close();
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
