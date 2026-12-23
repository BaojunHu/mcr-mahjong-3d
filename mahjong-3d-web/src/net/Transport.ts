import { TransportState } from './enums';

export interface Transport {
  connect(url: string): Promise<void>;
  close(code?: number, reason?: string): void;
  send(raw: string): void;
  onOpen(cb: () => void): () => void;
  onMessage(cb: (raw: string) => void): () => void;
  onClose(cb: (info: { code: number; reason: string; wasClean: boolean }) => void): () => void;
  onError(cb: (err: unknown) => void): () => void;
  readonly state: TransportState;
}

/**
 * 前端数据端口：默认用于把上送消息抛给外部挂钩（控制台 / 宿主 WebView / 自动化测试），
 * 不需要任何服务端实现。外部可通过 receive() 注入服务端回包来驱动 RemoteGateway。
 */
export class PortTransport implements Transport {
  state: TransportState = TransportState.Open;

  private readonly openHandlers = new Set<() => void>();
  private readonly messageHandlers = new Set<(raw: string) => void>();
  private readonly closeHandlers = new Set<(info: { code: number; reason: string; wasClean: boolean }) => void>();
  private readonly errorHandlers = new Set<(err: unknown) => void>();
  private readonly sentHandlers = new Set<(raw: string) => void>();

  async connect(_url: string): Promise<void> {
    this.state = TransportState.Open;
    this.openHandlers.forEach((cb) => cb());
  }

  close(code = 1000, reason = ''): void {
    this.state = TransportState.Closed;
    this.closeHandlers.forEach((cb) => cb({ code, reason, wasClean: true }));
  }

  send(raw: string): void {
    this.sentHandlers.forEach((cb) => cb(raw));
  }

  receive(raw: string): void {
    this.messageHandlers.forEach((cb) => cb(raw));
  }

  injectError(err: unknown): void {
    this.errorHandlers.forEach((cb) => cb(err));
  }

  onSend(cb: (raw: string) => void): () => void {
    this.sentHandlers.add(cb);
    return () => this.sentHandlers.delete(cb);
  }

  onOpen(cb: () => void): () => void {
    this.openHandlers.add(cb);
    return () => this.openHandlers.delete(cb);
  }

  onMessage(cb: (raw: string) => void): () => void {
    this.messageHandlers.add(cb);
    return () => this.messageHandlers.delete(cb);
  }

  onClose(cb: (info: { code: number; reason: string; wasClean: boolean }) => void): () => void {
    this.closeHandlers.add(cb);
    return () => this.closeHandlers.delete(cb);
  }

  onError(cb: (err: unknown) => void): () => void {
    this.errorHandlers.add(cb);
    return () => this.errorHandlers.delete(cb);
  }
}

/** 真实 WebSocket 传输。 */
export class WebSocketTransport implements Transport {
  state: TransportState = TransportState.Closed;

  private socket: WebSocket | null = null;
  private readonly openHandlers = new Set<() => void>();
  private readonly messageHandlers = new Set<(raw: string) => void>();
  private readonly closeHandlers = new Set<(info: { code: number; reason: string; wasClean: boolean }) => void>();
  private readonly errorHandlers = new Set<(err: unknown) => void>();

  connect(url: string): Promise<void> {
    this.disposeSocket();
    this.state = TransportState.Connecting;
    return new Promise((resolve, reject) => {
      let settled = false;
      const socket = new WebSocket(url);
      this.socket = socket;
      socket.onopen = () => {
        if (this.socket !== socket) return;
        this.state = TransportState.Open;
        this.openHandlers.forEach((cb) => cb());
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      socket.onmessage = (ev) => {
        if (this.socket !== socket) return;
        if (typeof ev.data === 'string') this.messageHandlers.forEach((cb) => cb(ev.data));
      };
      socket.onerror = (ev) => {
        if (this.socket !== socket) return;
        this.errorHandlers.forEach((cb) => cb(ev));
        if (!settled) {
          settled = true;
          reject(new Error('WebSocket connection failed'));
        }
      };
      socket.onclose = (ev) => {
        if (this.socket !== socket) return;
        this.socket = null;
        this.state = TransportState.Closed;
        this.closeHandlers.forEach((cb) => cb({ code: ev.code, reason: ev.reason, wasClean: ev.wasClean }));
        if (!settled) {
          settled = true;
          reject(new Error('WebSocket closed before open'));
        }
      };
    });
  }

  close(code = 1000, reason = ''): void {
    this.disposeSocket(code, reason);
    this.state = TransportState.Closed;
  }

  send(raw: string): void {
    if (this.socket && this.state === TransportState.Open) this.socket.send(raw);
  }

  onOpen(cb: () => void): () => void {
    this.openHandlers.add(cb);
    return () => this.openHandlers.delete(cb);
  }

  onMessage(cb: (raw: string) => void): () => void {
    this.messageHandlers.add(cb);
    return () => this.messageHandlers.delete(cb);
  }

  onClose(cb: (info: { code: number; reason: string; wasClean: boolean }) => void): () => void {
    this.closeHandlers.add(cb);
    return () => this.closeHandlers.delete(cb);
  }

  onError(cb: (err: unknown) => void): () => void {
    this.errorHandlers.add(cb);
    return () => this.errorHandlers.delete(cb);
  }

  private disposeSocket(code = 1000, reason = ''): void {
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    try {
      socket.close(code, reason);
    } catch {
      // ignore close errors
    }
  }
}
