import {
  PROTOCOL_VERSION,
  type ActionResult,
  type ClientAction,
  type ClientEnvelope,
  type ConnectionState,
  type GameGateway,
  type GameSnapshot,
  type RuleEvent,
  type ServerEnvelope,
} from './protocol';
import type { Transport } from './Transport';

/**
 * 连接外部服务端的 Gateway 骨架（本次不实现服务端逻辑）。
 * 收到的 player_view / room_state / game_event / action_result 与 protocol.ts 对齐后即可直接驱动同一套 3D 场景。
 */
export class RemoteGateway implements GameGateway {
  readonly mode = 'remote' as const;

  private snapshot: GameSnapshot | null = null;
  private readonly snapshotHandlers = new Set<(s: GameSnapshot) => void>();
  private readonly eventHandlers = new Set<(e: RuleEvent) => void>();
  private readonly connectionHandlers = new Set<(s: ConnectionState) => void>();
  private readonly pending = new Map<string, (result: ActionResult) => void>();
  private readonly unsubscribers: Array<() => void> = [];

  constructor(
    private readonly transport: Transport,
    readonly viewerId: string,
  ) {}

  async init(): Promise<void> {
    this.emitConnection({ status: 'connecting' });
    this.unsubscribers.push(
      this.transport.onMessage((raw) => this.onMessage(raw)),
      this.transport.onClose(() => {
        this.emitConnection({ status: 'reconnecting', attempt: 0, nextDelayMs: 1000 });
      }),
    );
    await this.transport.connect('');
    this.emitConnection({ status: 'connected' });
  }

  getSnapshot(): GameSnapshot | null {
    return this.snapshot;
  }

  submit(action: ClientAction): Promise<ActionResult> {
    const envelope: ClientEnvelope<{ roomId?: string; action: ClientAction }> = {
      v: PROTOCOL_VERSION,
      type: 'action',
      seq: Date.now(),
      payload: { roomId: this.snapshot?.roomId, action },
    };
    this.transport.send(JSON.stringify(envelope));
    return new Promise((resolve) => {
      this.pending.set(action.clientActionId, resolve);
      window.setTimeout(() => {
        const resolver = this.pending.get(action.clientActionId);
        if (!resolver) return;
        this.pending.delete(action.clientActionId);
        resolver({
          clientActionId: action.clientActionId,
          ok: false,
          error: { code: 'timeout', message: '等待服务端确认超时' },
        });
      }, 8000);
    });
  }

  onSnapshot(cb: (snapshot: GameSnapshot) => void): () => void {
    this.snapshotHandlers.add(cb);
    return () => this.snapshotHandlers.delete(cb);
  }

  onEvent(cb: (event: RuleEvent) => void): () => void {
    this.eventHandlers.add(cb);
    return () => this.eventHandlers.delete(cb);
  }

  onConnection(cb: (state: ConnectionState) => void): () => void {
    this.connectionHandlers.add(cb);
    return () => this.connectionHandlers.delete(cb);
  }

  close(): void {
    this.unsubscribers.forEach((off) => off());
    this.unsubscribers.length = 0;
    this.transport.close();
  }

  private emitConnection(state: ConnectionState): void {
    this.connectionHandlers.forEach((cb) => cb(state));
  }

  private onMessage(raw: string): void {
    let envelope: ServerEnvelope<unknown>;
    try {
      envelope = JSON.parse(raw) as ServerEnvelope<unknown>;
    } catch {
      return;
    }
    const payload = envelope.payload as Record<string, unknown> | null;
    if (!payload) return;

    if (envelope.type === 'player_view' || envelope.type === 'room_state') {
      const candidate = payload.playerView ?? payload.snapshot ?? payload;
      if (candidate && typeof candidate === 'object' && 'view' in (candidate as object)) {
        this.snapshot = candidate as GameSnapshot;
        this.snapshotHandlers.forEach((cb) => cb(this.snapshot!));
      }
      return;
    }
    if (envelope.type === 'game_event' && 'event' in payload) {
      this.eventHandlers.forEach((cb) => cb(payload.event as RuleEvent));
      return;
    }
    if (envelope.type === 'action_result') {
      const result = payload as unknown as ActionResult;
      const resolver = result.clientActionId ? this.pending.get(result.clientActionId) : undefined;
      if (resolver) {
        this.pending.delete(result.clientActionId);
        resolver(result);
      }
    }
  }
}
