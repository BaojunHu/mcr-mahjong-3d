#!/usr/bin/env node
// 根目录一键开发脚本：同时启动 mahjong-3d-web (vite) 与 mahjong-server (tsx watch)
// 用法：
//   node scripts/dev.mjs            # 默认局域网模式 (dev:lan)
//   node scripts/dev.mjs --lan      # 局域网模式
//   node scripts/dev.mjs --remote   # 远程部署模式 (dev:remote)
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWindows = process.platform === 'win32';
const npmCmd = isWindows ? 'npm.cmd' : 'npm';

const args = new Set(process.argv.slice(2));
const serverMode = args.has('--remote') || args.has('--remote=true') ? 'remote' : 'lan';

const targets = [
  {
    name: 'web',
    cwd: path.join(rootDir, 'mahjong-3d-web'),
    script: 'dev',
  },
  {
    name: 'server',
    cwd: path.join(rootDir, 'mahjong-server'),
    script: serverMode === 'remote' ? 'dev:remote' : 'dev:lan',
  },
];

for (const target of targets) {
  if (!fs.existsSync(path.join(target.cwd, 'node_modules'))) {
    console.error(`[dev] 缺少依赖：${target.cwd}`);
    console.error('[dev] 请先在根目录执行 npm run install:all');
    process.exit(1);
  }
}

const children = [];
let stopping = false;

function terminateAll() {
  for (const { child } of children) {
    if (!child.pid || child.exitCode !== null) continue;
    if (isWindows) {
      // 连同 npm -> node 子进程树一起结束
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
  }
}

function shutdown(code) {
  if (stopping) return;
  stopping = true;
  terminateAll();
  if (isWindows) {
    process.exit(code);
  } else {
    setTimeout(() => process.exit(code), 300);
  }
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

console.log(`[dev] 启动 web (vite) + server (${serverMode})，按 Ctrl+C 同时停止`);

for (const target of targets) {
  const child = spawn(npmCmd, ['run', target.script], {
    cwd: target.cwd,
    stdio: 'inherit',
    // Windows 下必须通过 shell 才能执行 npm.cmd
    shell: isWindows,
    env: process.env,
  });

  children.push({ name: target.name, child });

  child.on('error', (error) => {
    console.error(`[dev] ${target.name} 启动失败：${error.message}`);
    shutdown(1);
  });

  child.on('exit', (code, signal) => {
    if (stopping) return;
    console.error(`[dev] ${target.name} 已退出 (code=${code}, signal=${signal})，正在停止其余进程`);
    shutdown(code ?? 0);
  });
}
