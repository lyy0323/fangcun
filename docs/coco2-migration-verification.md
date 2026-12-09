# coco2 迁移实现与验证

2026-09-27 完成部署与本地代理验证；2026-09-28 完成正式网页版切流，版本号未改变。

## 实现

- shiva 在 coco2 独立用户、单 worker Gunicorn 下运行；checker 仍使用现有 Vercel 服务。
- 八份词库构建为 65.3 MiB SQLite 快照，保存源数据校验和；逐条核对与源 JSON 一致。
- 词库按查询键读取，连接只读并及时关闭，不加载整份 JSON。多字同位相同分数改为字典序，消除原 set 遍历导致的随机并列顺序。
- 统计库显式独立路径，WAL/写等待，统计故障不阻断查询和埋点。每日在线备份已启用。
- 前端清除旧结果、显示查询错误、忽略过期响应；dashboard 的 HTTP 预览默认使用当前代理。

## 验证证据

链路：本机 Vite 127.0.0.1:3000 → 8.130.215.74:80 → Nginx → 127.0.0.1:5050。

| 功能 | 结果 |
|---|---|
| 典故“春” | HTTP 200，48 条；浏览器可打开“春冰”完整出处和例句 |
| 典故“春风”/“长安” | 4 / 13 条 |
| 对语“春” | HTTP 200，100 条，首项“夜 2725” |
| 同位“春” | HTTP 200，50 条，首项“风 91” |
| 对语/同位“春风” | 各 100 / 50 条 |
| 词首/词末“春” | 173 / 170 条 |
| 释义“樂” | 现代与上古释义正常 |
| checker 代理 | coco2 转发既有 checker，单字查询正常 |
| dashboard | HTTP 200，浏览器成功渲染调用、来源、趋势、事件和明细 |
| 失败处理 | 浏览器阻断对语/典故请求时显示“查询失败”，不保留词首结果；验证后已解除阻断 |
| 快速切 tab | 词首→对语→同位，最终显示同位结果 |

后端 42 项测试通过，覆盖词库一致性、排序与分页、繁简归一、只读连接、失败构建保留旧快照、readiness、并发统计与在线备份、checker 透传及统计口径。前端 production build 通过。通过本机代理运行 test_api.sh，14 项检查全部通过（包含 GET/POST checker 透传及无效参数 400）；脚本已支持 FANGCUN_API_BASE 并编码中文查询参数。

## 资源和现有服务

完成主要查询后，shiva worker RSS 约 40 MiB；systemd cgroup MemoryCurrent 约 38.6 MiB（共享页统计口径不同，不应直接相加）。整机可用内存约 926 MiB，swap 使用为零。诗库与 Nginx 仍 active，诗库本地文档请求 200（约 3 ms），无新 shiva 重启。

本次为功能验证及轻量请求样本，不是峰值负载测试。Neon 历史统计已于 2026-10-04 合并，见 [合并记录](neon-stats-merge.md)。

## 正式切流验证（2026-09-28）

生产地址：https://write.sjtuguoxue.space 。前端仍在 Vercel；`/api/*`、`/docs`、`/dashboard` 由 Vercel HTTPS rewrite 到 `https://shi.sjtuguoxue.space/__shiva/`，coco2 Nginx 转发至 shiva。该路径独立于现有 shi 路由，响应携带 `X-Shiva-Origin: coco2` 和 `Cache-Control: no-store`。

正式部署：`dpl_AeYnBMLRRWChsHzBHGTTe7WFK7Ks`（shiva-ovezzqrim-cocos-projects-623c678b.vercel.app）。线上匿名健康检查确认 SQLite schema 1；test_api.sh 14/14 通过。首页 JS/CSS、参考页、API 文档和 dashboard 均 200。典故、对语、同位按“春”查询内容与本地验证一致。checker 保持 Vercel；Android 下载仍由 Vercel function 签名跳转。临时预览测试凭据已撤销。

切流后 shiva MemoryCurrent 约 40.4 MiB，整机可用 RAM 947 MiB，swap 0，NRestarts 0；shiva、poems-api、nginx 均 active。版本文件无变更。

本轮本机锁屏，生产浏览器 DOM/交互读取超时，未完成切流后的浏览器交互复验；上表浏览器结果来自切流前本机代理到同一 coco2 服务的验证。生产接口与静态资源检查已完成。

回滚：明确团队执行 `vercel promote dpl_4M85DKTZDsPcwe5Z2QGgBBw6yyon --scope cocos-projects-623c678b --yes`，恢复旧 Vercel 路由；旧服务仍受 Neon 限额影响。Nginx 原 shi 配置备份为 `/etc/nginx/shi.conf.before-shiva-cutover`。不要删除新的 SQLite 统计库。
