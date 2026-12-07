import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  // The API compares the browser Origin with the Host header, so the proxy must forward the original Host (changeOrigin: false).
  server: { host: 'localhost', port: 3000, proxy: { '/api': { target: 'http://127.0.0.1:3001', changeOrigin: false } } },
});
