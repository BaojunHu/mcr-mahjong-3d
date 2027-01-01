import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants as zlibConstants, gzip } from 'node:zlib';
import type { Logger } from '../ports/logger.js';
import { listLanAddresses } from './udpDiscovery.js';

const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

type ContentEncoding = 'br' | 'gzip';

/** 文本类静态资源才值得压缩；音频/图片等本身已压缩，跳过减少 CPU 与内存缓存 */
const COMPRESSIBLE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.html',
  '.js',
  '.mjs',
  '.css',
  '.json',
  '.map',
  '.svg',
  '.txt',
]);
const COMPRESS_MIN_BYTES = 1024;
/** 带 hash 的构建产物可长期强缓存；index.html 与未带 hash 的 public 资源保持可更新 */
const HASHED_ASSET_PATTERN = /-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/;

interface CompressionCacheEntry {
  mtimeMs: number;
  size: number;
  br?: Buffer;
  gzip?: Buffer;
}

function acceptsEncoding(header: string, name: ContentEncoding): boolean {
  for (const part of header.split(',')) {
    const [rawName, ...params] = part.trim().split(';');
    if (rawName?.trim().toLowerCase() !== name) continue;
    const qParam = params.find((param) => param.trim().startsWith('q='));
    if (!qParam) return true;
    const q = Number(qParam.trim().slice(2));
    return Number.isFinite(q) && q > 0;
  }
  return false;
}

function pickEncoding(header: string | undefined): ContentEncoding | null {
  if (!header) return null;
  if (acceptsEncoding(header, 'br')) return 'br';
  if (acceptsEncoding(header, 'gzip')) return 'gzip';
  return null;
}

export interface HostInfo {
  port: number;
  lanIps: string[];
  urls: string[];
}

export interface StaticHttpOptions {
  /** 可选：传入后同时托管 Web 静态文件；不传时只提供 /api/* 接口 */
  staticDir?: string;
  /** 返回服务实际监听的端口（端口为 0 时由系统分配，启动后才能确定） */
  getPort: () => number;
  /** 客户端通过 /api/client-logs 发送上来的日志保存目录 */
  clientLogDir?: string;
  logger?: Logger;
}

const CLIENT_LOG_MAX_BODY_BYTES = 2 * 1024 * 1024;
const CLIENT_LOG_MAX_FILES = 100;
const CLIENT_LOG_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatStamp(date: Date): string {
  const p = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}-${p(date.getMilliseconds(), 3)}`;
}

function readRequestBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      total += buf.length;
      if (total > maxBytes) {
        fail(new Error('body_too_large'));
        req.resume();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => fail(err instanceof Error ? err : new Error(String(err))));
  });
}

function setCorsHeaders(res: ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Length', String(Buffer.byteLength(html)));
  res.setHeader('Cache-Control', 'no-store');
  res.end(html);
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

/** 常见局域网网段优先（192.168.x.x > 10.x.x.x > 172.16-31.x.x），链路本地地址排后 */
function lanAddressPriority(ip: string): number {
  if (ip.startsWith('192.168.')) return 0;
  if (ip.startsWith('10.')) return 1;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 2;
  if (ip.startsWith('169.254.')) return 9;
  return 5;
}

export function buildHostInfo(port: number): HostInfo {
  const lanIps = [...new Set(listLanAddresses())].sort(
    (a, b) => lanAddressPriority(a) - lanAddressPriority(b) || a.localeCompare(b),
  );
  return {
    port,
    lanIps,
    urls: lanIps.map((ip) => `http://${ip}:${port}`),
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', String(Buffer.byteLength(text)));
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  res.end(text);
}

function sendText(res: ServerResponse, status: number, text: string): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Length', String(Buffer.byteLength(text)));
  res.end(text);
}

async function statFile(filePath: string) {
  try {
    return await stat(filePath);
  } catch {
    return null;
  }
}

/**
 * 同端口 HTTP 处理：向客机浏览器托管 Web 静态文件，并提供 /api/host-info 给 App 读取局域网地址。
 * WebSocket 升级请求由 wsServer 处理，不会进入这里。
 */
export function createStaticHttpHandler(options: StaticHttpOptions): (req: IncomingMessage, res: ServerResponse) => void {
  const root = options.staticDir ? path.resolve(options.staticDir) : null;
  const indexFile = root ? path.join(root, 'index.html') : '';
  const clientLogDir = options.clientLogDir ? path.resolve(options.clientLogDir) : null;
  const compressionCache = new Map<string, CompressionCacheEntry>();

  async function compressedFor(
    filePath: string,
    info: { mtimeMs: number; size: number },
    encoding: ContentEncoding,
  ): Promise<Buffer> {
    let entry = compressionCache.get(filePath);
    if (!entry || entry.mtimeMs !== info.mtimeMs || entry.size !== info.size) {
      entry = { mtimeMs: info.mtimeMs, size: info.size };
      compressionCache.set(filePath, entry);
    }
    const cached = entry[encoding];
    if (cached) return cached;
    const raw = await readFile(filePath);
    const compressed =
      encoding === 'br'
        ? await brotliCompressAsync(raw, {
            params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 },
          })
        : await gzipAsync(raw, { level: 6 });
    entry[encoding] = compressed;
    return compressed;
  }

  async function pruneClientLogs(dir: string): Promise<void> {
    const names = await readdir(dir).catch(() => [] as string[]);
    const files: Array<{ name: string; mtimeMs: number }> = [];
    for (const name of names) {
      if (!name.endsWith('.log')) continue;
      const info = await stat(path.join(dir, name)).catch(() => null);
      if (info?.isFile()) files.push({ name, mtimeMs: info.mtimeMs });
    }
    if (files.length <= CLIENT_LOG_MAX_FILES) return;
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const file of files.slice(CLIENT_LOG_MAX_FILES)) {
      await unlink(path.join(dir, file.name)).catch(() => {});
    }
  }

  async function handleClientLogs(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    method: string,
  ): Promise<void> {
    setCorsHeaders(res);
    if (method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }
    if (!clientLogDir) {
      sendJson(res, 503, { ok: false, error: 'client_logs_disabled' });
      return;
    }
    const dir = clientLogDir;

    // 查看单个日志：GET /api/client-logs/<id>
    if (url.pathname.startsWith('/api/client-logs/')) {
      if (method !== 'GET' && method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
        return;
      }
      let id: string;
      try {
        id = decodeURIComponent(url.pathname.slice('/api/client-logs/'.length));
      } catch {
        sendJson(res, 400, { ok: false, error: 'bad_id' });
        return;
      }
      if (!CLIENT_LOG_ID_PATTERN.test(id)) {
        sendJson(res, 400, { ok: false, error: 'bad_id' });
        return;
      }
      let content: string;
      try {
        content = await readFile(path.join(dir, `${id}.log`), 'utf8');
      } catch {
        sendJson(res, 404, { ok: false, error: 'not_found' });
        return;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Length', String(Buffer.byteLength(content)));
      res.setHeader('Cache-Control', 'no-store');
      if (url.searchParams.get('download') === '1') {
        res.setHeader('Content-Disposition', `attachment; filename="${id}.log"`);
      }
      res.end(method === 'HEAD' ? undefined : content);
      return;
    }

    // 上传日志：POST /api/client-logs
    if (method === 'POST') {
      let raw: Buffer;
      try {
        raw = await readRequestBody(req, CLIENT_LOG_MAX_BODY_BYTES);
      } catch (err) {
        const tooLarge = err instanceof Error && err.message === 'body_too_large';
        sendJson(res, tooLarge ? 413 : 400, {
          ok: false,
          error: tooLarge ? 'body_too_large' : 'read_failed',
        });
        return;
      }
      const text = raw.toString('utf8');
      let logsText = '';
      let meta: unknown = null;
      try {
        const parsed = JSON.parse(text) as { logs?: unknown; meta?: unknown };
        if (parsed && typeof parsed === 'object' && typeof parsed.logs === 'string') {
          logsText = parsed.logs;
          meta = parsed.meta ?? null;
        } else {
          logsText = text;
        }
      } catch {
        logsText = text;
      }
      logsText = logsText.trim();
      if (!logsText) {
        sendJson(res, 400, { ok: false, error: 'logs_required' });
        return;
      }
      const now = new Date();
      const id = `log-${formatStamp(now)}-${randomBytes(3).toString('hex')}`;
      const header = [
        '===== client log upload =====',
        `receivedAt: ${now.toISOString()}`,
        `remote: ${req.socket.remoteAddress ?? 'unknown'}`,
        `userAgent: ${req.headers['user-agent'] ?? 'unknown'}`,
        `meta: ${meta === null ? 'null' : JSON.stringify(meta)}`,
        '----- logs -----',
        '',
      ].join('\n');
      const content = `${header}${logsText}\n`;
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, `${id}.log`), content, 'utf8');
      await pruneClientLogs(dir);
      options.logger?.info('收到客户端日志', {
        id,
        bytes: Buffer.byteLength(logsText),
        remote: req.socket.remoteAddress ?? 'unknown',
      });
      sendJson(res, 200, {
        ok: true,
        id,
        size: Buffer.byteLength(content),
        url: `/api/client-logs/${id}`,
      });
      return;
    }

    // 查看全部日志列表：GET /api/client-logs
    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD, POST, OPTIONS');
      sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      return;
    }
    const names = await readdir(dir).catch(() => [] as string[]);
    const logs: Array<{ id: string; size: number; receivedAt: string; url: string }> = [];
    for (const name of names) {
      if (!name.endsWith('.log')) continue;
      const id = name.slice(0, -4);
      if (!CLIENT_LOG_ID_PATTERN.test(id)) continue;
      const info = await stat(path.join(dir, name)).catch(() => null);
      if (!info?.isFile()) continue;
      logs.push({
        id,
        size: info.size,
        receivedAt: info.mtime.toISOString(),
        url: `/api/client-logs/${id}`,
      });
    }
    logs.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
    const wantsJson =
      url.searchParams.get('format') === 'json' ||
      (req.headers.accept ?? '').includes('application/json');
    if (wantsJson) {
      sendJson(res, 200, { ok: true, count: logs.length, logs });
      return;
    }
    const rows = logs
      .map((log) => {
        const href = escapeHtml(log.url);
        const time = escapeHtml(log.receivedAt.replace('T', ' ').slice(0, 19));
        return `<li><a href="${href}">${escapeHtml(log.id)}</a><span>${time} · ${(log.size / 1024).toFixed(1)} KB</span><a href="${href}?download=1">下载</a></li>`;
      })
      .join('');
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>客户端日志</title><style>body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;margin:24px;background:#f7f3ea;color:#222}li{display:flex;gap:12px;align-items:center;padding:8px 0;border-bottom:1px solid #ddd;flex-wrap:wrap}li span{color:#777;font-size:13px}li a:last-child{margin-left:auto}</style></head><body><h1>客户端日志（${logs.length}）</h1><p>刷新页面查看最新发送的日志；点击文件名查看全文，或点击“下载”。</p>${logs.length > 0 ? `<ul>${rows}</ul>` : '<p>暂无客户端日志</p>'}</body></html>`;
    sendHtml(res, 200, html);
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', 'http://localhost');

    if (url.pathname === '/api/client-logs' || url.pathname.startsWith('/api/client-logs/')) {
      await handleClientLogs(req, res, url, method);
      return;
    }

    if (url.pathname === '/api/host-info') {
      if (method !== 'GET' && method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        sendJson(res, 405, { error: 'method_not_allowed' });
        return;
      }
      const payload = buildHostInfo(options.getPort());
      if (method === 'HEAD') {
        res.statusCode = 200;
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cache-Control', 'no-store');
        res.end();
        return;
      }
      sendJson(res, 200, payload);
      return;
    }

    if (!root) {
      sendText(res, 404, 'Not Found');
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      sendText(res, 405, 'Method Not Allowed');
      return;
    }

    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      sendText(res, 400, 'Bad Request');
      return;
    }
    if (pathname.includes('\0')) {
      sendText(res, 400, 'Bad Request');
      return;
    }
    // 不暴露隐藏文件与隐藏目录
    if (pathname.split('/').some((segment) => segment.startsWith('.') && segment.length > 1)) {
      sendText(res, 404, 'Not Found');
      return;
    }

    const relative = pathname.replace(/^\/+/, '');
    let filePath = path.resolve(root, relative || 'index.html');
    if (filePath !== root && !filePath.startsWith(root + path.sep)) {
      sendText(res, 404, 'Not Found');
      return;
    }

    let info = await statFile(filePath);
    if (info?.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
      info = await statFile(filePath);
    }
    if (!info?.isFile()) {
      // 前端使用 hash 路由；无扩展名的未知路径回退到 index.html
      if (!path.extname(relative)) {
        filePath = indexFile;
        info = await statFile(filePath);
      }
      if (!info?.isFile()) {
        sendText(res, 404, 'Not Found');
        return;
      }
    }

    const ext = path.extname(filePath).toLowerCase();
    const compressible = COMPRESSIBLE_EXTENSIONS.has(ext);
    const cacheControl =
      ext === '.html'
        ? 'no-cache'
        : HASHED_ASSET_PATTERN.test(path.basename(filePath))
          ? 'public, max-age=31536000, immutable'
          : 'public, max-age=3600';
    let encoding: ContentEncoding | null = null;
    let compressed: Buffer | null = null;
    if (compressible && info.size >= COMPRESS_MIN_BYTES) {
      encoding = pickEncoding(req.headers['accept-encoding']);
      if (encoding) {
        try {
          compressed = await compressedFor(filePath, info, encoding);
        } catch (err) {
          options.logger?.error('静态资源压缩失败，回退原始文件', {
            file: path.relative(root, filePath),
            encoding,
            err: err instanceof Error ? err.message : String(err),
          });
          encoding = null;
        }
      }
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', MIME_TYPES[ext] ?? 'application/octet-stream');
    res.setHeader('Cache-Control', cacheControl);
    if (compressible) res.setHeader('Vary', 'Accept-Encoding');
    if (encoding && compressed) {
      res.setHeader('Content-Encoding', encoding);
      res.setHeader('Content-Length', String(compressed.length));
    } else {
      res.setHeader('Content-Length', String(info.size));
    }
    if (method === 'HEAD') {
      res.end();
      return;
    }
    if (compressed) {
      res.end(compressed);
      return;
    }

    await new Promise<void>((resolve) => {
      const stream = createReadStream(filePath);
      stream.on('error', () => {
        if (!res.headersSent) sendText(res, 500, 'Internal Server Error');
        else res.end();
        resolve();
      });
      stream.on('end', resolve);
      res.on('close', () => {
        stream.destroy();
        resolve();
      });
      stream.pipe(res);
    });
  }

  return (req, res) => {
    void handleRequest(req, res).catch((err: unknown) => {
      options.logger?.error('静态资源请求处理失败', {
        err: err instanceof Error ? err.message : String(err),
      });
      if (!res.headersSent) sendText(res, 500, 'Internal Server Error');
      else res.end();
    });
  };
}
