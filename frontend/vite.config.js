import { defineConfig } from 'vite';

const apiPort = Number(process.env.GAMEHOST_API_PORT || 8000);
const webPort = Number(process.env.GAMEHOST_PORT || 5174);

export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: webPort,
    strictPort: true,
    proxy: { '/api': `http://127.0.0.1:${apiPort}` },
  },
});
