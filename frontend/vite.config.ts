import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const shivaProxy = {
  target: process.env.SHIVA_API_TARGET ?? 'http://localhost:5050',
  changeOrigin: false,
  ...(process.env.SHIVA_API_HOST ? { headers: { host: process.env.SHIVA_API_HOST } } : {}),
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 3000,
    proxy: {
      // 配置 SHIVA_API_TARGET 时，所有 API 经 shiva，便于验证代理链及统计。
      // 常规联调可用 CHECKER_PROXY=http://localhost:5051 指向本地 checker 服务。
      ...(process.env.SHIVA_API_TARGET ? {} : (() => {
        const checkerProxy = {
          target: process.env.CHECKER_PROXY ?? 'https://shi.sjtuguoxue.space/__checker',
          changeOrigin: true,
        };
        return {
          '/api/validate_meter': checkerProxy,
          '/api/free_rhyme': checkerProxy,
          '/api/rules': checkerProxy,
          '/api/rhyme': checkerProxy,
          '/api/char/lookup': checkerProxy,
        };
      })()),
      '/api': shivaProxy,
      '/__collab': {
        target: process.env.COLLAB_API_TARGET ?? 'http://127.0.0.1:5052',
        changeOrigin: true,
        ws: true,
        rewrite: (path: string) => path.replace(/^\/__collab/, ''),
      },
      '/dashboard': shivaProxy,
      '/docs': shivaProxy,
      '/download/android': shivaProxy,
    },
  },
})
