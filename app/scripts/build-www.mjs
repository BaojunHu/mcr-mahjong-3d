#!/usr/bin/env node
// 组装 Capacitor webDir：构建 Web 客户端 + 打包内嵌 Node 服务端 + 复制客机浏览器页面
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(scriptDir, '..');
const rootDir = path.resolve(appDir, '..');
const webDir = path.join(rootDir, 'mahjong-3d-web');
const serverDir = path.join(rootDir, 'mahjong-server');
const wwwDir = path.join(appDir, 'www');
const nodeDir = path.join(wwwDir, 'nodejs');

const isWindows = process.platform === 'win32';
const npmCmd = isWindows ? 'npm.cmd' : 'npm';

function runNpm(args, cwd) {
  const result = spawnSync(npmCmd, args, { cwd, stdio: 'inherit', shell: isWindows });
  if (result.status !== 0) {
    console.error(`[build-www] 命令失败: npm ${args.join(' ')} (cwd=${cwd})`);
    process.exit(result.status ?? 1);
  }
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(src, dest, { recursive: true });
}

async function main() {
  console.log('[build-www] 1/4 构建 Web 客户端');
  runNpm(['run', 'build'], webDir);

  console.log('[build-www] 2/4 组装 www 目录');
  fs.rmSync(wwwDir, { recursive: true, force: true });
  const webDist = path.join(webDir, 'dist');
  copyDir(webDist, wwwDir);
  // 同端口静态托管给客机浏览器的页面放在 nodejs/web（运行时位于 nodejs-project/web）
  copyDir(webDist, path.join(nodeDir, 'web'));
  fs.writeFileSync(
    path.join(nodeDir, 'package.json'),
    `${JSON.stringify({ name: 'mahjong-app-server', version: '0.1.0', private: true, main: 'index.js' }, null, 2)}\n`,
  );

  console.log('[build-www] 3/4 打包内嵌服务端');
  await build({
    entryPoints: [path.join(serverDir, 'src', 'entries', 'app.ts')],
    outfile: path.join(nodeDir, 'index.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['bridge', 'bufferutil', 'utf-8-validate'],
    logLevel: 'info',
  });

  console.log('[build-www] 4/4 完成：www + www/nodejs/web');
}

await main();
