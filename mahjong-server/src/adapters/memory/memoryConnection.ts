import type { ClientEnvelope, ServerEnvelope, ServerMessageType } from '../../core/protocol.js';
import type { Connection, ConnectionHandler } from '../../ports/connection.js';

let connectionCounter = 0;

/** 内存连接：测试中直接驱动核心消息收发。 */
export class MemoryConnection implements Connection {
  readonly id: string;
  readonly remoteAddress = 'memory';
  readonly sent: ServerEnvelope[] = [];
  closed = false;
  closeInfo: { code: number; reason: string } | null = null;

  private readonly messageHandlers = new Set<(raw: string) => void>();
  private readonly closeHandlers = new Set<() => void>();

  constructor(id?: string) {
    connectionCounter += 1;
    this.id = id ?? `mem-${connectionCounter}`;
  }

  attach(handler: ConnectionHandler): void {
    handler.onConnection(this);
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
    if (this.closed) return;
    this.sent.push(envelope);
  }

  close(code = 1000, reason = ''): void {
    if (this.closed) return;
    this.closed = true;
    this.closeInfo = { code, reason };
    for (const handler of [...this.closeHandlers]) handler();
  }

  /** 模拟客户端向服务端发送一条原始消息。 */
  sendRaw(raw: string): void {
    if (this.closed) throw new Error('connection closed');
    for (const handler of [...this.messageHandlers]) handler(raw);
  }

  sendEnvelope(envelope: ClientEnvelope): void {
    this.sendRaw(JSON.stringify(envelope));
  }

  messagesOfType<K extends ServerMessageType>(type: K): ServerEnvelope[] {
    return this.sent.filter((envelope) => envelope.type === type);
  }

  lastOfType<K extends ServerMessageType>(type: K): ServerEnvelope | undefined {
    const all = this.messagesOfType(type);
    return all[all.length - 1];
  }

  clearSent(): void {
    this.sent.length = 0;
  }
}

/** 测试小工具：把若干 MemoryConnection 接到核心上。 */
export class MemoryClientPool {
  private readonly connections: MemoryConnection[] = [];

  constructor(private readonly handler: ConnectionHandler) {}

  connect(id?: string): MemoryConnection {
    const conn = new MemoryConnection(id);
    this.connections.push(conn);
    conn.attach(this.handler);
    return conn;
  }

  dispose(): void {
    for (const conn of this.connections) {
      if (!conn.closed) conn.close(1000, 'test done');
    }
    this.connections.length = 0;
  }
}
