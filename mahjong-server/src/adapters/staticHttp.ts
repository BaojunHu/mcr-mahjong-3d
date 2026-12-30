import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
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
  staticDir: string;
  /** 返回服务实际监听的端口（端口为 0 时由系统分配，启动后才能确定） */
  getPort: () => number;
  logger?: Logger;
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
  const root = path.resolve(options.staticDir);
  const indexFile = path.join(root, 'index.html');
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

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', 'http://localhost');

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
