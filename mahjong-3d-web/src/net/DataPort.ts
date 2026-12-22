import { PROTOCOL_VERSION } from './protocol';
import type { ClientEnvelope } from './protocol';

/**
 * 前端上送口：所有动作都会包装成协议信封沉淀在 outbox 中，
 * 外部宿主可通过 onSend 挂钩接管（发送到 WebSocket / 原生桥 / 自动化脚本）。
 */
export class DataPort {
  private seq = 0;
  private readonly handlers = new Set<(envelope: ClientEnvelope) => void>();
  private readonly outbox: ClientEnvelope[] = [];
  private readonly maxOutbox = 80;

  emit<T>(type: string, payload: T): ClientEnvelope<T> {
    this.seq += 1;
    const envelope: ClientEnvelope<T> = {
      v: PROTOCOL_VERSION,
      type,
      seq: this.seq,
      payload,
    };
    this.outbox.push(envelope);
    if (this.outbox.length > this.maxOutbox) this.outbox.shift();
    this.handlers.forEach((cb) => cb(envelope));
    return envelope;
  }

  onSend(cb: (envelope: ClientEnvelope) => void): () => void {
    this.handlers.add(cb);
    return () => this.handlers.delete(cb);
  }

  getOutbox(): readonly ClientEnvelope[] {
    return this.outbox;
  }

  getSeq(): number {
    return this.seq;
  }
}
