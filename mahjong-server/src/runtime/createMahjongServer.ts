import path from 'node:path';
import { FileSnapshotStore } from '../adapters/fsSnapshotStore.js';
import { createStaticHttpHandler } from '../adapters/staticHttp.js';
import { UdpDiscovery } from '../adapters/udpDiscovery.js';
import { WsServer } from '../adapters/wsServer.js';
import { MahjongService } from '../core/mahjongService.js';
import { DEFAULT_ACTIVE_DISCONNECT_GRACE_MS } from '../core/roomManager.js';
import { ServerMode } from '../core/enums.js';
import { createSystemClock } from '../ports/clock.js';
import type { Clock } from '../ports/clock.js';
import type { Discovery } from '../ports/discovery.js';
import { createConsoleLogger } from '../ports/logger.js';
import type { Logger } from '../ports/logger.js';
import type { SnapshotStore } from '../ports/snapshotStore.js';
import type { SeatPlayerId } from '../core/types.js';

export interface MahjongServerConfig {
  mode: ServerMode;
  host: string;
  port: number;
  snapshotDir?: string;
  discoveryPort?: number;
  /** 传入后与 WebSocket 同端口托管该目录下的 Web 静态文件，并提供 /api/host-info */
  staticDir?: string;
  /** 客户端上传日志的保存目录，默认与快照目录同级的 client-logs */
  clientLogDir?: string;
  heartbeatIntervalMs?: number;
  disconnectGraceMs?: number;
  /** 开局后的断线宽限，默认 5 分钟；等待房间仍使用 disconnectGraceMs */
  activeDisconnectGraceMs?: number;
  /** 以下为测试/嵌入可注入项 */
  logger?: Logger;
  clock?: Clock;
  snapshotStore?: SnapshotStore;
  discovery?: Discovery | null;
  /** 首次开局随机风向的洗牌函数（测试可注入固定顺序） */
  shuffleInitialWindOrder?: (order: readonly SeatPlayerId[]) => SeatPlayerId[];
}

export interface StartResult {
  host: string;
  port: number;
}

export interface MahjongServer {
  readonly service: MahjongService;
  start(): Promise<StartResult>;
  stop(): Promise<void>;
}

export function createMahjongServer(config: MahjongServerConfig): MahjongServer {
  const logger = config.logger ?? createConsoleLogger(`[mahjong:${config.mode}]`);
  const clock = config.clock ?? createSystemClock();
  const snapshotStore =
    config.snapshotStore ?? new FileSnapshotStore(config.snapshotDir ?? './data/rooms');

  const disconnectGraceMs = config.disconnectGraceMs ?? 30_000;
  const service = new MahjongService({
    clock,
    snapshots: snapshotStore,
    logger,
    disconnectGraceMs,
    activeDisconnectGraceMs:
      config.activeDisconnectGraceMs ?? Math.max(disconnectGraceMs, DEFAULT_ACTIVE_DISCONNECT_GRACE_MS),
    ...(config.shuffleInitialWindOrder
      ? { shuffleInitialWindOrder: config.shuffleInitialWindOrder }
      : {}),
  });

  let actualPort = config.port;
  const snapshotDir = config.snapshotDir ?? './data/rooms';
  const clientLogDir =
    config.clientLogDir ?? path.join(path.dirname(path.resolve(snapshotDir)), 'client-logs');
  // 始终启用同端口 HTTP：有 staticDir 时托管 Web 静态文件，否则只提供 /api/*（日志上传/查看等）
  const requestListener = createStaticHttpHandler({
    ...(config.staticDir ? { staticDir: config.staticDir } : {}),
    getPort: () => actualPort,
    clientLogDir,
    logger,
  });

  const wsServer = new WsServer({
    host: config.host,
    port: config.port,
    handler: service,
    logger,
    heartbeatIntervalMs: config.heartbeatIntervalMs,
    requestListener,
  });

  let discovery: Discovery | null = null;
  let started = false;

  return {
    service,
    async start(): Promise<StartResult> {
      if (started) throw new Error('server already started');
      await service.start();
      let address: StartResult;
      try {
        address = await wsServer.start();
      } catch (err) {
        await service.shutdown();
        throw err;
      }
      started = true;
      actualPort = address.port;
      if (config.mode === ServerMode.Lan) {
        discovery =
          config.discovery ??
          new UdpDiscovery(logger, config.discoveryPort ?? 41234);
        try {
          await discovery.start({ port: address.port, name: '国标麻将服务器' });
        } catch (err) {
          logger.warn('UDP 发现启动失败，WebSocket 仍可手动输入地址连接', {
            err: err instanceof Error ? err.message : String(err),
          });
          discovery = null;
        }
      }
      return address;
    },
    async stop(): Promise<void> {
      if (!started) return;
      started = false;
      if (discovery) {
        await discovery.stop().catch(() => {});
        discovery = null;
      }
      await wsServer.stop();
      await service.shutdown();
    },
  };
}
