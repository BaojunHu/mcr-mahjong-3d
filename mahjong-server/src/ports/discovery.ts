/** 局域网发现适配（UDP 或未来的 mDNS）。远程部署模式不挂载。 */
export interface Discovery {
  start(info: { port: number; name: string }): Promise<void>;
  stop(): Promise<void>;
}
