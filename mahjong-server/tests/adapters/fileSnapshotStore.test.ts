import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileSnapshotStore } from '../../src/adapters/fsSnapshotStore.js';
import { BotLevel, FeltTheme, RoomStatus, Wind } from '../../src/core/enums.js';
import type { RoomSnapshot } from '../../src/core/types.js';

function makeSnapshot(roomId: string): RoomSnapshot {
  return {
    version: 1,
    room: {
      id: roomId,
      name: `房间 ${roomId}`,
      hostPlayerId: 'p0',
      createdAt: 1,
      status: RoomStatus.Waiting,
      settings: {
        requireEightFan: false,
        roundWind: Wind.East,
        botLevel: BotLevel.Easy,
        feltTheme: FeltTheme.Indigo,
        soundEnabled: false,
      },
      seed: null,
    },
    players: [
      { id: 'p0', name: '甲', token: 'token-aaaa', seat: 0, ready: false },
    ],
    game: null,
  };
}

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mahjong-snap-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('FileSnapshotStore', () => {
  it('保存、读取、列出与删除', async () => {
    const dir = await makeTempDir();
    const store = new FileSnapshotStore(path.join(dir, 'rooms'));
    const snapshot = makeSnapshot('A1B2');

    expect(await store.listRoomIds()).toEqual([]);
    expect(await store.load('A1B2')).toBeNull();

    await store.save('A1B2', snapshot);
    expect(await store.listRoomIds()).toEqual(['A1B2']);
    expect(await store.load('A1B2')).toEqual(snapshot);

    await store.remove('A1B2');
    expect(await store.listRoomIds()).toEqual([]);
    expect(await store.load('A1B2')).toBeNull();
  });

  it('损坏文件被备份并从空状态启动', async () => {
    const dir = await makeTempDir();
    const roomsDir = path.join(dir, 'rooms');
    const store = new FileSnapshotStore(roomsDir);
    await fs.mkdir(roomsDir, { recursive: true });
    await fs.writeFile(path.join(roomsDir, 'BAD1.json'), '{broken', 'utf8');

    expect(await store.load('BAD1')).toBeNull();
    const entries = await fs.readdir(roomsDir);
    expect(entries.some((name) => name.startsWith('BAD1.json.corrupt.'))).toBe(true);
    expect(await store.listRoomIds()).toEqual([]);
  });

  it('拒绝带路径分隔符的房间号', async () => {
    const dir = await makeTempDir();
    const store = new FileSnapshotStore(dir);
    await expect(store.load('../escape')).rejects.toThrow('非法的房间号');
    await expect(store.save('a/b', makeSnapshot('a/b'))).rejects.toThrow('非法的房间号');
  });
});
