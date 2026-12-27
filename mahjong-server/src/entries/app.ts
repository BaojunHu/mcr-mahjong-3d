import path from 'node:path';
import process from 'node:process';
import { DEFAULT_DISCOVERY_PORT, listLanAddresses } from '../adapters/udpDiscovery.js';
import { DEFAULT_WS_PORT } from '../adapters/wsServer.js';
import { ServerMode } from '../core/enums.js';
import { createConsoleLogger } from '../ports/logger.js';
import { createMahjongServer } from '../runtime/createMahjongServer.js';

// 由 esbuild 打包为 CJS 后在插件内嵌 Node 运行时中执行，__dirname 指向 nodejs-project 目录
declare const require: NodeRequire;
declare const __dirname: string;

interface BridgePauseLock {
  release(): void;
}

interface NodeBridge {
  app: {
    datadir(): string;
    on(event: 'pause', listener: (pauseLock: BridgePauseLock) => void): void;
  };
  channel?: {
    post(eventName: string, ...args: unknown[]): void;
  };
}

/** 插件运行时内置 bridge 模块；在本机直接 node 运行时没有该模块，返回 null 走本地回退。 */
function loadBridge(): NodeBridge | null {
  try {
    return require('bridge') as NodeBridge;
  } catch {
    return null;
  }
}

const bridge = loadBridge();
const port = Number(process.env.MAHJONG_PORT ?? process.env.PORT ?? DEFAULT_WS_PORT);
const discoveryPort = Number(process.env.MAHJONG_DISCOVERY_PORT ?? DEFAULT_DISCOVERY_PORT);
const dataRoot = bridge ? bridge.app.datadir() : path.resolve(process.cwd(), 'data', 'app');
const snapshotDir = path.join(dataRoot, 'rooms');
const staticDir = path.resolve(__dirname, 'web');
const logger = createConsoleLogger('[app]');

// App 切后台时立即释放暂停锁，让 Node 线程尽量继续运行（锁屏后能否存活仍取决于系统）
bridge?.app.on('pause', (pauseLock) => {
  pauseLock.release();
});

const server = createMahjongServer({
  mode: ServerMode.Lan,
  host: '0.0.0.0',
  port,
  discoveryPort,
  snapshotDir,
  staticDir,
  logger,
});

async function main(): Promise<void> {
  try {
    const address = await server.start();
    const lanAddresses = listLanAddresses();
    logger.info(`局域网服务已启动 http://0.0.0.0:${address.port}`);
    for (const ip of lanAddresses) logger.info(`客机访问地址 http://${ip}:${address.port}`);
    bridge?.channel?.post('server-state', {
      running: true,
      port: address.port,
      lanIps: lanAddresses,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error('局域网服务启动失败', { err: message });
    bridge?.channel?.post('server-state', { running: false, error: message });
    process.exitCode = 1;
  }
}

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

void main();
