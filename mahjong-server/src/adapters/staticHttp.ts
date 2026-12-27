import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { Logger } from '../ports/logger.js';
import { listLanAddresses } from './udpDiscovery.js';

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
    res.statusCode = 200;
    res.setHeader('Content-Type', MIME_TYPES[ext] ?? 'application/octet-stream');
    res.setHeader('Content-Length', String(info.size));
    res.setHeader('Cache-Control', ext === '.html' ? 'no-cache' : 'public, max-age=3600');
    if (method === 'HEAD') {
      res.end();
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
