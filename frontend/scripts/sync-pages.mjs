/**
 * 把 shiva 的服务端静态页同步进前端构建产物。
 *
 *   static/docs.html      → public/docs.html      （/docs）
 *   static/dashboard.html → public/dashboard.html （/dashboard）
 *
 * 这两页原先由 Vercel 上的 Python 函数 send_static_file 提供：函数在跨区实例里冷启动
 * 要 2–5s（实测 /dashboard 4.6s），用户会看到「有时超时」。改成静态文件后由 CDN 直出，
 * 数据请求由页面自己直连 coco2（见 dashboard.html 里的 SHIVA_ORIGIN）。
 *
 * 源头保持 shiva 的 static/，构建时复制，避免两份手写页面漂移。
 */
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(here, '..');
const repoRoot = resolve(frontendRoot, '..');
const publicDir = resolve(frontendRoot, 'public');

const pages = [
  { from: resolve(repoRoot, 'static/docs.html'), to: resolve(publicDir, 'docs.html') },
  { from: resolve(repoRoot, 'static/dashboard.html'), to: resolve(publicDir, 'dashboard.html') },
];

mkdirSync(publicDir, { recursive: true });
for (const { from, to } of pages) {
  if (!existsSync(from)) {
    console.error(`[sync-pages] 缺少源文件: ${from}`);
    process.exit(1);
  }
  copyFileSync(from, to);
  console.log(`[sync-pages] ${from.replace(`${repoRoot}/`, '')} → public/${to.split('/').pop()}`);
}
