# Neon 历史埋点合并记录

2026-10-04 已完成。线上统计仍以 coco2 SQLite 为唯一写入库；Neon 只用于只读导出，未恢复为运行时依赖。

## 合并范围与结果

Neon `api_route_stats`：2026-04-02 至 2026-09-27，16,694 行、243,953 次。切流前 coco2 SQLite：2026-09-27 至 2026-10-04，716 行、13,192 次。两库同一主键 `(date, source, route)` 有 7 个交界日重叠键，属于切流前后分段写入，因此计数相加、`last_called_at` 保留较晚值。Neon 当日最后记录于 11:25，coco2 当日各键最后记录于 23:40 以后；日汇总不具备逐请求去重或恢复超限期间漏点的能力。

导入后：17,403 行、257,145 次（导入瞬间）；9 月 27 日合计 1,174 次。线上 `/api/_stats/routes?date=2026-04-02` 返回 12 行、259 次；`/api/stats/summary?date=2026-04-02` 返回相同总数；全量路由接口返回约 3.1 MB、观察请求耗时约 1.56 秒。shiva、nginx、poems-api 均 active，shiva 未重启。

导入前的在线备份保存在 coco2 `/var/lib/shiva/backups/pre-neon-merge-20261004.sqlite3`，合并后在线备份在 `/var/lib/shiva/backups/latest.sqlite3`；两份备份均通过 SQLite `integrity_check`。Neon 原表未改动。临时 JSONL 导出已清理。

## 导入工具

[`merge_stats_history.py`](../merge_stats_history.py) 提供只读 Postgres `export` 和 SQLite `import`。导出文件只包含 `api_route_stats` 五个字段，不包含数据库凭据；导入默认演练，`--execute` 才写入。先在在线备份中确认 `integrity_check`，再执行合并。导入在单事务内更新计数并写入 `stats_import_batches` 来源摘要；相同来源与摘要重跑直接跳过，不同摘要复用同一来源会报错。线上工具位于 `/opt/shiva/tools/merge_stats_history.py`，不需重启服务。

若日后重做，先从 Neon 再次只读导出并核对行数、总数、SHA-256，运行演练，再使用相同 `source_id` 执行；绝不能删除批次标记后盲目重加。原始凭据只应通过临时环境变量传入导出进程，不得写入仓库或发送到 coco2。

看板继续通过 coco2 `/api/_stats/routes` 读取合并后的数据。随着历史行数增长，应观察全量接口大小与浏览器渲染；若明显变慢，可增设按日期聚合端点，避免每次传输所有原始聚合键。
