import { createServer, type RequestListener, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';
import type { ServerEnvelope } from '../core/protocol.js';
import type { Connection, ConnectionHandler } from '../ports/connection.js';
import type { Logger } from '../ports/logger.js';

/** 默认 WebSocket 端口，避开 8080 等高频占用端口 */
export const DEFAULT_WS_PORT = 9527;

class WsConnection implements Connection {
  private readonly messageHandlers = new Set<(raw: string) => void>();
  private readonly closeHandlers = new Set<() => void>();

  constructor(
    private readonly ws: WebSocket,
    readonly id: string,
    readonly remoteAddress: string,
  ) {
    ws.on('message', (data) => {
      const raw = typeof data === 'string' ? data : Buffer.from(data as Buffer).toString('utf8');
      for (const handler of [...this.messageHandlers]) handler(raw);
    });
    ws.on('close', () => {
      for (const handler of [...this.closeHandlers]) handler();
    });
    ws.on('error', () => {
      // 具体错误由 close 流程处理，避免未监听 error 导致进程退出
    });
  }

  onMessage(callback: (raw: string) => void): () => void {
    this.messageHandlers.add(callback);
    return () => this.messageHandlers.delete(callback);
  }

  onClose(callback: () => void): () => void {
    this.closeHandlers.add(callback);
    return () => this.closeHandlers.delete(callback);
  }

  send(envelope: ServerEnvelope): void {
    if (this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(envelope));
    }
  }

  close(code = 1000, reason = ''): void {
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
      this.ws.close(code, reason);
    }
  }
}

export interface WsServerOptions {
  host: string;
  port: number;
  handler: ConnectionHandler;
  logger: Logger;
  heartbeatIntervalMs?: number;
  /** 传入后启用同端口 HTTP 服务（静态页面/接口），WebSocket 挂载在同一端口上 */
  requestListener?: RequestListener;
}

export class WsServer {
  private wss: WebSocketServer | null = null;
  private httpServer: HttpServer | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private readonly alive = new WeakMap<WebSocket, boolean>();
  private connectionCounter = 0;

  constructor(private readonly options: WsServerOptions) {}

  start(): Promise<{ host: string; port: number }> {
    if (this.options.requestListener) {
      return this.startWithHttp(this.options.requestListener);
    }
    return new Promise((resolve, reject) => {
      const wss = new WebSocketServer({ host: this.options.host, port: this.options.port });
      this.wss = wss;

      const onError = (err: Error) => {
        wss.off('listening', onListening);
        this.wss = null;
        reject(err);
      };
      const onListening = () => {
        wss.off('error', onError);
        const address = wss.address();
        const port = typeof address === 'object' && address ? (address as AddressInfo).port : this.options.port;
        resolve({ host: this.options.host, port });
      };
      wss.once('error', onError);
      wss.once('listening', onListening);
      this.bindWss(wss);
    });
  }

  private startWithHttp(requestListener: RequestListener): Promise<{ host: string; port: number }> {
    return new Promise((resolve, reject) => {
      const httpServer = createServer(requestListener);
      this.httpServer = httpServer;
      const wss = new WebSocketServer({ server: httpServer });
      this.wss = wss;

      const onError = (err: Error) => {
        httpServer.off('listening', onListening);
        this.httpServer = null;
        this.wss = null;
        reject(err);
      };
      const onListening = () => {
        httpServer.off('error', onError);
        const address = httpServer.address();
        const port = typeof address === 'object' && address ? address.port : this.options.port;
        resolve({ host: this.options.host, port });
      };
      httpServer.once('error', onError);
      httpServer.once('listening', onListening);
      httpServer.listen(this.options.port, this.options.host);
      this.bindWss(wss);
    });
  }

  private bindWss(wss: WebSocketServer): void {
    wss.on('connection', (ws, req) => {
      this.connectionCounter += 1;
      const id = `ws-${this.connectionCounter}`;
      const remoteAddress = req.socket.remoteAddress ?? 'unknown';
      this.alive.set(ws, true);
      ws.on('pong', () => this.alive.set(ws, true));
      const conn = new WsConnection(ws, id, remoteAddress);
      this.options.handler.onConnection(conn);
    });

    const interval = this.options.heartbeatIntervalMs ?? 30_000;
    if (interval > 0) {
      this.heartbeat = setInterval(() => {
        for (const ws of wss.clients) {
          if (!this.alive.get(ws)) {
            ws.terminate();
            continue;
          }
          this.alive.set(ws, false);
          ws.ping();
        }
      }, interval);
      this.heartbeat.unref?.();
    }
  }

  async stop(): Promise<void> {
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
    const wss = this.wss;
    const httpServer = this.httpServer;
    this.wss = null;
    this.httpServer = null;
    if (wss) {
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
    }
    if (httpServer) {
      httpServer.closeAllConnections?.();
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
    }
  }
}
