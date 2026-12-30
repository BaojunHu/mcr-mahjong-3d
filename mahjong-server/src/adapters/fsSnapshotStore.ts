import fs from 'node:fs/promises';
import path from 'node:path';
import writeFileAtomic from 'write-file-atomic';
import type { SnapshotStore } from '../ports/snapshotStore.js';
import type { RoomSnapshot } from '../core/types.js';
import { FsErrorCode } from '../core/enums.js';

/** 本地文件快照：write-file-atomic 内部即临时文件 + fsync + rename。 */
export class FileSnapshotStore implements SnapshotStore {
  constructor(private readonly dir: string) {}

  async load(roomId: string): Promise<RoomSnapshot | null> {
    const target = this.filePath(roomId);
    let text: string;
    try {
      text = await fs.readFile(target, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === FsErrorCode.NotExist) return null;
      throw err;
    }
    try {
      return JSON.parse(text) as RoomSnapshot;
    } catch {
      const backup = `${target}.corrupt.${Date.now()}`;
      await fs.rename(target, backup).catch(() => {});
      return null;
    }
  }

  async save(roomId: string, snapshot: RoomSnapshot): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    // 紧凑 JSON：快照只给程序回读，无需缩进，体积约减半且序列化更快
    const text = JSON.stringify(snapshot);
    await writeFileAtomic(this.filePath(roomId), text, {
      encoding: 'utf8',
      mode: 0o600,
    });
  }

  async remove(roomId: string): Promise<void> {
    await fs.rm(this.filePath(roomId), { force: true });
  }

  async listRoomIds(): Promise<string[]> {
    let entries: string[];
    try {
      entries = await fs.readdir(this.dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === FsErrorCode.NotExist) return [];
      throw err;
    }
    return entries
      .filter((name) => name.endsWith('.json') && !name.startsWith('.'))
      .map((name) => name.slice(0, -'.json'.length));
  }

  private filePath(roomId: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(roomId)) {
      throw new Error(`非法的房间号：${roomId}`);
    }
    return path.join(this.dir, `${roomId}.json`);
  }
}
