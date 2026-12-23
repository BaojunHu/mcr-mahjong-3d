import type { ServerEnvelope } from '../core/protocol.js';

/** 单个客户端连接的传输抽象；核心不关心底层是 ws、内存流还是未来的反向代理。 */
export interface Connection {
  readonly id: string;
  readonly remoteAddress: string;
  send(envelope: ServerEnvelope): void;
  close(code?: number, reason?: string): void;
  onMessage(callback: (raw: string) => void): () => void;
  onClose(callback: () => void): () => void;
}

export interface ConnectionHandler {
  onConnection(conn: Connection): void;
}
