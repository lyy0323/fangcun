# 方寸迁移至 coco2 方案

日期：2026-09-27。本文保留原实施方案；2026-09-28 已完成部署和正式切流，实际结果见 [迁移验证](coco2-migration-verification.md)。

## 目标与推荐路径

前端和 checker 继续由 Vercel 托管，仅将 shiva 后端及词库、统计迁至 coco2。先优化数据加载，使用本地只读 SQLite 词库和独立可写 SQLite 统计库，不在现有小内存实例上新增 PostgreSQL。

本轮不迁移 shi 诗库，不删除 Neon，不改 Android 离线词库。用户已授权停止的 EconClaw 网关和两个定时任务已停用，项目文件保留。

## 已核实的资源与限制

- coco2：8.130.215.74，乌兰察布，2 vCPU，系统可见 RAM 1674 MiB；停用 EconClaw 后可用约 1014 MiB，4 GiB swap 未使用。
- 根盘剩余约 53 GB。短时 CPU 采样 98%–100% 空闲；这不代表高峰并发容量。
- shi：Nginx → 127.0.0.1:8000，poems-api.service，单 worker，RSS 约 607–624 MiB；包含 ONNX 和 Faiss。
- shiva 本机测量：启动 RSS 38 MiB，全部 JSON 缓存后约 478–493 MiB；checker 启动 RSS 333 MiB。这些是 macOS 测量，不作为 Linux 容量承诺。
- Neon 当前超限无法连接。六张词库表可以从本地 JSON 重建；线上历史统计暂时不能导出，保留原资源待恢复后补迁。
- 本地 fangcun-checker 不访问 PostgreSQL；实施前核对它与线上 checker/check-rhyme 的仓库、部署版本、域名、数据库绑定，避免迁错服务。

## 目标拓扑

```text
浏览器 / Android 线上调用
  → write.sjtuguoxue.space（Vercel，保留前端及现有 URL）
  → /api/* 转发 coco2 HTTPS API 入口
  → Nginx → shiva（127.0.0.1:5050）
                ├─只读词库 SQLite
                ├─独立统计 SQLite
                └─CHECKER_URL → 现有 checker HTTPS 服务（保留 Vercel）

shi.sjtuguoxue.space → 现有 127.0.0.1:8000，保持独立
```

coco2 API 入口建议使用新增子域名（例如 api.write.sjtuguoxue.space，实施前确认 DNS）。保留外部 /api 路径；/docs、/dashboard、/download/android 也需要明确转发，不能只迁词典接口。Nginx 需验证并使用平滑 reload，避免重启 shi。

Vercel 的跨站转发路径先在预览部署验证：查询参数、POST body、响应状态、重定向、缓存行为和超时。若相关路径不能直接 rewrite，则保留一个薄 Flask 转发层；不能让同一请求在转发层和 coco2 重复记录统计。动态 API 不缓存。前端相对 /api 路径保持，因此通常不需要修改 Android。

## 第一阶段：修复与降低 shiva 内存

1. Dictionary.tsx：查询失败清理旧结果，显示错误；区分无结果与请求失败。增加请求序号或取消机制，防止较慢旧请求覆盖新 tab。
2. 新增离线 JSON→SQLite 构建脚本。词库数据库作为版本化构建产物，运行时只读；保留原 JSON 供 Android 和兼容回退使用。
3. 建表覆盖全部词库，包括占内存最多的词首、词末：
   - phrases：anchor、position、length、tone、word、freq、顺序信息。
   - pairs、tongwei：对语及同位分数。
   - allusions、allusion_idx：完整正文 JSON 文本及字符倒排索引。
   - char_defs、sg_char_defs：释义 JSON 文本。
4. dict_db.py 新增显式 SQLite 配置入口；部署时明确指定，只读模式打开。按查询过滤，禁止启动时全表读取。限制连接缓存和结果缓存，防止重新形成整库常驻。
5. 保持现有 API 输出语义：词首/末 length=all 的嵌套格式，平仄过滤与合并去重，排序及相同频次顺序，对语/同位阈值和数量，典故繁简归一与排序，limit/offset。不要套用 PG 的截断规则改变 JSON 现有返回。
6. api_keys.py 为统计库增加可配置绝对路径、WAL、busy_timeout；建表放到初始化阶段，避免每次请求重复建表。词库与统计分库。第一版保留同步汇总写入，测量延迟后再决定是否批量写入；统计故障不能使创作查询失败。
7. 增加轻量存活检查与就绪检查。就绪检查校验词库版本和简单读取，不触发 Neon。

验证：用当前 JSON 实现作为基准，按所有入口键比较 SQLite 结果；典故同时测试单字、多字、繁简与无结果。接口验证覆盖模式/过滤/分页、典故详情、释义、错误与快速切 tab。前端运行 build 和相关检查。

## 第二阶段：部署 shiva 并验证

- 使用独立低权限系统用户、独立 venv、目录和 systemd 单元。代码与词库只读，统计库目录可写；敏感配置放服务器独立配置文件，不提交仓库。
- 使用 Gunicorn，一个 worker，先采用少量线程；不使用 Flask 开发服务器。仅监听回环地址 5050。
- systemd 设置资源保护，初始可试 MemoryHigh=200M、MemoryMax=300M、CPUQuota=100%；这些是待测的保护值，不是内存预测。若触限，先查原因，不直接无限上调。
- Nginx 新增独立虚拟站点、证书、访问日志和合适的请求体/超时配置；后端端口不开放公网。新入口按现有公开 API 定位配置限流，监测扫描流量。
- 跑功能验证、词库全部查询预热，再测稳定 RSS/PSS、启动峰值、SQLite 写锁与错误率。以少量并发逐步验证，不在生产诗库同机直接进行大规模压测。
- 保存迁移前 shi 延迟基线；固定语料测试全文及语义查询。shiva 建议预热后 RSS 目标 ≤150 MiB，可用 RAM 保持 ≥300 MiB，无持续 swap 进出；这些是验收目标，未通过则继续优化或扩容，不切生产流量。
- 保留现有 APK CDN 下载参数、文档、统计看板接口。review static/docs.html、CHANGELOG.md、TopBar 用户更新日志；用户日志只记录可感知变化。
- Vercel 预览通过后切生产路由，再运行 test_api.sh 和原 bug 场景验证，观察至少 24 小时。

## checker 保留 Vercel

checker 无数据库依赖，音韵 JSON 和函数计算继续部署在 Vercel。shiva 保持 CHECKER_URL 的现有 HTTPS 地址，部署前核对该地址对应的线上项目即可。无需新增 5051 服务，无需改 checker 域名或部署代码。

本轮新增 RAM 预算只针对 shiva。原先 shiva + checker 约 826 MiB 的估算不再适用于本轮部署。SQLite 版本仍需在 Linux 验证，不能把估算替代实测。

checker 的重复 JSON 加载可作为独立优化，非此次迁移前置条件。Vercel 到 coco2、coco2 到 checker 的跨区域请求延迟是本方案的主要新增链路成本，切流前用真实创作请求测量。若延迟不可接受，可进一步评估 Vercel 直接将 checker 路径转发至 checker 源站，并单独验证统计口径。

## 数据、备份与回滚

- 词库可从版本化 JSON 再生，构建时记录版本、校验和、行数；原子替换数据库，不在运行库上原地批量更新。
- 统计数据库每日使用 SQLite backup API 生成一致备份，异机保存；不能仅复制正在使用的 WAL 数据库主文件。
- 历史 Neon 统计待恢复后只读导出，单独补迁；明确迁移边界，避免日期/来源/路由计数重复累加。
- 保留部署版本与上一版路由配置。新部署异常时，先回滚 coco2 到上一可用版本；不把当前失效的 Neon 路径视作可靠回滚目标。
- 在切流前准备不依赖 Neon 的应急 JSON 后端，核实 Vercel 构建产物包含词库并验证可用；它仅用于临时回退，需评估平台内存限制。未验证则不得声称可立即退回 Vercel。
- Neon 在数据保全、连续稳定运行及账单解绑范围确认前不删除、不卸载集成。删除资源不属于本方案的自动执行步骤。

## 预计改动范围和实施顺序

shiva：Dictionary.tsx、dict_db.py、api_keys.py、app.py 健康检查、新建词库构建脚本、查询一致性验证、部署配置、vercel.json 路由。

checker：本轮无需改动，只验证现有接口与 shiva 代理连通性。

coco2：新增一个 shiva 服务、Nginx 新站点与证书、统计备份和监测。现有 shi 应用与数据库不改动；现有 poems-api systemd 文件存在未 reload 的改动，实施前核对差异，不盲目 daemon-reload/restart。

执行顺序：前端错误修复与 SQLite 重构 → 本地一致性验证 → coco2 部署 shiva → Vercel 预览 → 生产 API 切流 → 观察 → 历史统计补迁 → 最后决定 Neon 去留。

前端全站迁出 Vercel作为后续独立决策；本轮仅迁后端即可解除 Neon 依赖，减少同时改变的部署环节。
