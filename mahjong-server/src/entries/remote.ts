import path from 'node:path';
import process from 'node:process';
import { DEFAULT_WS_PORT } from '../adapters/wsServer.js';
import { ServerMode } from '../core/enums.js';
import { createConsoleLogger } from '../ports/logger.js';
import { createMahjongServer } from '../runtime/createMahjongServer.js';

const logger = createConsoleLogger('[remote]');
const host = process.env.MAHJONG_HOST ?? '0.0.0.0';
const port = Number(process.env.MAHJONG_PORT ?? process.env.PORT ?? DEFAULT_WS_PORT);
const snapshotDir = path.resolve(process.env.MAHJONG_DATA_DIR ?? './data/rooms');

const server = createMahjongServer({
  mode: ServerMode.Remote,
  host,
  port,
  snapshotDir,
  logger,
});

const address = await server.start();
logger.info(`WebSocket 服务已启动 ws://${address.host}:${address.port}`);
logger.info('远程部署模式下不启用 UDP 发现；请通过域名/反向代理接入');
logger.info(`快照目录 ${snapshotDir}`);

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  logger.info('正在关闭服务端…');
  await server.stop();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
