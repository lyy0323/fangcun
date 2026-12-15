# coco2 Shiva 部署

2026-09-28 已完成生产 write 域名切流。前端与 checker 保持 Vercel，shiva API、docs 和 dashboard 使用 coco2 SQLite。版本号未改变。

## 构建与本地验证

```sh
python3 build_dictionary_sqlite.py --output data/dictionary.sqlite3
STATS_SQLITE_PATH=/tmp/shiva-test-stats.sqlite3 python3 -m pytest tests/test_dictionary_sqlite.py tests/test_sqlite_stats.py tests/test_checker_proxy.py tests/test_stats_source_merge.py tests/test_onboarding_events.py tests/test_sg_definitions.py -q
cd frontend
npm run build
SHIVA_API_TARGET=http://8.130.215.74 SHIVA_API_HOST=shiva-coco2.internal npm run dev -- --host 127.0.0.1 --strictPort
```

访问 `http://127.0.0.1:3000/` 与 `/dashboard`。设置 SHIVA_API_TARGET 时，所有 API 都经过 coco2，包括 checker 代理；不设置则保留普通本地联调方式。

## 服务器布局

- 独立低权限用户：shiva。
- 应用：`/opt/shiva/current` → `/opt/shiva/releases/20260927-sqlite`。
- Python 环境：`/opt/shiva/venv`，依赖 Flask、flask-cors、flask-limiter、Gunicorn；SQLite 部署不需要 psycopg。
- 配置：`/etc/shiva/shiva.env`，参考本目录 shiva.env.example。
- 只读词库：`/opt/shiva/current/static/config/dictionary.sqlite3`（65.3 MiB）。
- 可写统计：`/var/lib/shiva/stats.sqlite3`，WAL 模式，与应用发布目录分离。
- 服务：shiva.service，127.0.0.1:5050，单 worker / 4 threads，MemoryHigh=200M、MemoryMax=300M、CPUQuota=100%。
- Nginx：`/etc/nginx/conf.d/shiva-test.conf`，HTTP 80，Host `shiva-coco2.internal` 或 `8.130.215.74`。生产 HTTPS 在 shi 虚拟站点加入 `/etc/nginx/snippets/shiva-origin.conf`（本目录 shiva-origin.conf），独立 `/__shiva/` 路径代理；原 shi 路由保持。
- 备份：shiva-backup.timer 每日 04:10，在线 backup API 写入 `/var/lib/shiva/backups/latest.sqlite3`；当前为同机备份，异机留存尚未配置。

### 本机 checker（2026-11-28 起）

- 用途：coco2 → Vercel 的跨境链路丢包严重（单次请求 0.4–20s，并发握手更差，曾出现 45s 建连失败），`validate_meter` 曾达 17.8% 的 502。同机跑一份 checker 后，回环请求 2–10ms。
- 应用：`/opt/checker/current` → `/opt/checker/releases/20261128`，代码与 `static/config` 下的 char_dict/rhyme_books/shi_rules/ci_rules/t2s_map 来自 checker 仓库。
- 服务：checker.service（本目录），127.0.0.1:5051，复用 `/opt/shiva/venv`（依赖相同），单 worker / 4 threads，MemoryHigh=280M、MemoryMax=420M、CPUQuota=80%；实测常驻约 190–215 MiB，峰值约 260 MiB。
- shiva 配置：`CHECKER_URL=http://127.0.0.1:5051`（主用）+ `CHECKER_FALLBACK_URL=https://checker.sjtuguoxue.space`（本机 checker 不可用时回退，仍计入统计）。`CHECKER_KEEPALIVE_SECONDS=25` 维持长连接保活。
- 域名：`checker.sjtuguoxue.space` 于 2026-12-05 从 Vercel CNAME 改为 A → 8.130.215.74，本目录 `checker.sjtuguoxue.space.conf` 反代 5051；证书 Let's Encrypt（webroot `/var/www/certbot`，`/etc/cron.d/certbot-dotdot` 每日 03:17 续期并 reload nginx）。这个域名留给旧页面/旧 APK 与前端回退，主路径是下面的国内入口。
- 国内入口：`https://shi.sjtuguoxue.space/__checker/api/*`（Nginx `snippets/checker-origin.conf` → 127.0.0.1:5051，gzip）。前端词牌列表与参考站查字直连这里（basic 词牌列表 190 KB → 18 KB、约 0.15s）；Vercel 上的 checker 降为前端备用端点。
- 更新数据/代码：把 checker 仓库的新版本铺到新 release 目录 `chown -R root:shiva`、目录 0750、文件 0640，切 `current` 软链后 `systemctl restart checker`。**checker 数据变化要两边同步**（Vercel 上的 checker 与 coco2 镜像），否则线上与本地结果不一致。
- 回滚：`systemctl stop checker` + 把 `CHECKER_URL` 改回远端并重启 shiva。

### 联句协同服务（collab.service）

- 用途：承载方寸「联句」共享画布的 REST 与 WebSocket 协同通道，独立单进程 asyncio，不占用 `shiva` 同步 Gunicorn 线程池。
- 依赖：直接安装进现有 `/opt/shiva/venv`：
  ```sh
  /opt/shiva/venv/bin/pip install -r /opt/shiva/current/requirements-collab.txt
  ```
- 服务：`deploy/coco2/collab.service`，监听 `127.0.0.1:5052`，复用 `shiva` 用户与 `/opt/shiva/current` 代码目录（需一并打包 `collab/` 与 `requirements-collab.txt`），数据落盘 `/var/lib/shiva/collab.sqlite3`（WAL 模式，30 天自动清理）；资源保护 `MemoryHigh=90M`、`MemoryMax=140M`、`CPUQuota=60%`。
- Nginx：将 `deploy/coco2/collab-origin.conf` 安装至 `/etc/nginx/snippets/collab-origin.conf` 并在 `shi` HTTPS server 中 `include`，暴露 `https://shi.sjtuguoxue.space/__collab/` 与 `wss://shi.sjtuguoxue.space/__collab/ws/<roomId>`，`nginx -t && systemctl reload nginx`。
- 校验：`curl -f https://shi.sjtuguoxue.space/__collab/api/_health`。

部署包只包含 app.py、dict_db.py、api_keys.py、collab/、requirements-collab.txt、static/docs.html、static/dashboard.html、static/config/t2s_map.json、生成词库与备份脚本。不得上传本机 .env、Neon 连接凭据或本机统计库。

首次发布：上传至新 release 目录，代码 root:shiva、文件 0640；词库构建默认 0600，需要调整组可读。安装本目录 systemd 和 Nginx 文件，通过 nginx -t 后 reload。切换 current 软链并启动 shiva；后续发布使用新 release 名称，保留旧目录以便回滚。健康检查应在进程启动后等待就绪，而非仅凭 systemctl active 判断。

## 运维验证

```sh
ssh coco2 'systemctl status shiva --no-pager'
curl -f http://8.130.215.74/api/_health
ssh coco2 'systemctl show shiva -p MemoryCurrent -p MemoryPeak -p NRestarts'
ssh coco2 'journalctl -u shiva --since "10 minutes ago" --no-pager'
ssh coco2 'systemctl start shiva-backup.service'
```

数据库 schema/version 与源文件 SHA-256 存在词库内部 manifest 表。词首、词末、对语、同位和释义按键保存 JSON 小块，运行时只解析命中词项，不缓存整库；典故正文按条目保存，字符索引按需查询。

## 生产链路与后续事项

Vercel vercel.json 将 `/api/*`、`/dashboard`、`/docs` rewrite 到 `https://shi.sjtuguoxue.space/__shiva/`。`/download/android` 继续由 Vercel function 使用原 CDN 签名配置处理。正式验证与回滚步骤见 [验证记录](../../docs/coco2-migration-verification.md)。

2026-10-04 已将 Neon 历史统计合并至 SQLite；操作和备份详情见 [合并记录](../../docs/neon-stats-merge.md)。Neon 原表未删除。继续观察真实流量和 shi 查询延迟，异机统计备份尚未配置。
