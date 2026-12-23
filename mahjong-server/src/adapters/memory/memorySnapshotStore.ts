import type { SnapshotStore } from '../../ports/snapshotStore.js';
import type { RoomSnapshot } from '../../core/types.js';

/** 内存快照存储：用 structuredClone 模拟一次序列化往返。 */
export class MemorySnapshotStore implements SnapshotStore {
  private readonly snapshots = new Map<string, RoomSnapshot>();

  async load(roomId: string): Promise<RoomSnapshot | null> {
    const snapshot = this.snapshots.get(roomId);
    return snapshot ? structuredClone(snapshot) : null;
  }

  async save(roomId: string, snapshot: RoomSnapshot): Promise<void> {
    this.snapshots.set(roomId, structuredClone(snapshot));
  }

  async remove(roomId: string): Promise<void> {
    this.snapshots.delete(roomId);
  }

  async listRoomIds(): Promise<string[]> {
    return Array.from(this.snapshots.keys());
  }

  ids(): string[] {
    return Array.from(this.snapshots.keys());
  }
}
