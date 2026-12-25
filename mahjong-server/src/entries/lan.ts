import path from 'node:path';
import process from 'node:process';
import { DEFAULT_DISCOVERY_PORT, listLanAddresses } from '../adapters/udpDiscovery.js';
import { DEFAULT_WS_PORT } from '../adapters/wsServer.js';
import { ServerMode } from '../core/enums.js';
import { createConsoleLogger } from '../ports/logger.js';
import { createMahjongServer } from '../runtime/createMahjongServer.js';

const logger = createConsoleLogger('[lan]');
const port = Number(process.env.MAHJONG_PORT ?? process.env.PORT ?? DEFAULT_WS_PORT);
const discoveryPort = Number(process.env.MAHJONG_DISCOVERY_PORT ?? DEFAULT_DISCOVERY_PORT);
const snapshotDir = path.resolve(process.env.MAHJONG_DATA_DIR ?? './data/rooms');

const server = createMahjongServer({
  mode: ServerMode.Lan,
  host: '0.0.0.0',
  port,
  discoveryPort,
  snapshotDir,
  logger,
});

const address = await server.start();
logger.info(`WebSocket 服务已启动 ws://0.0.0.0:${address.port}`);
const lanAddresses = listLanAddresses();
if (lanAddresses.length === 0) {
  logger.warn('未发现局域网 IPv4 地址，请检查网络连接');
} else {
  for (const ip of lanAddresses) logger.info(`局域网访问 ws://${ip}:${address.port}`);
}
logger.info(`快照目录 ${snapshotDir}，UDP 发现端口 ${discoveryPort}`);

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
