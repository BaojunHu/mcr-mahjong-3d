import type { RoomSnapshot } from '../core/types.js';

/** 房间快照存储抽象：局域网用本地文件，远程部署可换成数据库/对象存储。 */
export interface SnapshotStore {
  load(roomId: string): Promise<RoomSnapshot | null>;
  save(roomId: string, snapshot: RoomSnapshot): Promise<void>;
  remove(roomId: string): Promise<void>;
  listRoomIds(): Promise<string[]>;
}
