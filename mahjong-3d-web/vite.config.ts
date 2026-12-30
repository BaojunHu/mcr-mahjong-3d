import { defineConfig } from 'vite';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig({
  base: './',
  optimizeDeps: {
    // 规则库通过 patches/ 做了本地补丁，必须直接读取源码，避免 Vite 预构建缓存停留在旧版本
    exclude: ['miaoda-game-mcr-mahjong-rules', 'miaoda-game-mcr-mahjong-analysis-core'],
  },
  build: {
    target: 'es2020',
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        voiceLibraryDemo: fileURLToPath(new URL('./voice-library-demo.html', import.meta.url)),
      },
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three')) return 'vendor-three';
          if (id.includes('miaoda-game-mcr-mahjong')) return 'vendor-rules';
          return undefined;
        },
      },
    },
  },
});
