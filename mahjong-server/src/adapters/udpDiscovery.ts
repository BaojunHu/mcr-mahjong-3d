import dgram from 'node:dgram';
import os from 'node:os';
import type { Discovery } from '../ports/discovery.js';
import type { Logger } from '../ports/logger.js';
import { DiscoveryCommand } from '../core/enums.js';

export const DEFAULT_DISCOVERY_PORT = 41234;

/** 局域网 UDP 发现：只用于 LAN 模式，回答 MAHJONG_DISCOVER 查询。 */
export class UdpDiscovery implements Discovery {
  private socket: dgram.Socket | null = null;

  constructor(
    private readonly logger: Logger,
    private readonly discoveryPort = DEFAULT_DISCOVERY_PORT,
  ) {}

  start(info: { port: number; name: string }): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.socket = socket;
      socket.on('error', (err) => {
        this.logger.warn('UDP 发现异常', { err: err.message });
        reject(err);
      });
      socket.on('message', (msg, rinfo) => {
        if (msg.toString('utf8').trim() !== DiscoveryCommand.Discover) return;
        const reply = JSON.stringify({ wsPort: info.port, name: info.name });
        socket.send(reply, rinfo.port, rinfo.address);
      });
      socket.bind(this.discoveryPort, '0.0.0.0', () => {
        this.logger.info('UDP 发现已监听', { port: this.discoveryPort });
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    const socket = this.socket;
    if (!socket) return;
    this.socket = null;
    await new Promise<void>((resolve) => {
      socket.close(() => resolve());
    });
  }
}

export function listLanAddresses(): string[] {
  const interfaces = os.networkInterfaces();
  const addresses: string[] = [];
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      addresses.push(entry.address);
    }
  }
  return addresses;
}
