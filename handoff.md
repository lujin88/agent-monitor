# 交接摘要
更新日期：2026-12-31
## 项目
本地看板，监控 Claude Code、Cursor、Grok、Codex 的状态和用量。服务跑在 Mac 上，MacBook 和 iPad 用浏览器看。

## 已确认的决定
- Claude 和 Codex 不等 Lu 批准就继续跑，看板主要用来看状态，不是用来批准（Lu）。
- Grok Bot 在等输入时不进 "Needs your action"，只在 Live activity 显示（Lu，PR #13）。
- 服务要带 `MONITOR_HOST=0.0.0.0`，否则只有本机能打开看板（LaunchAgent `com.lu.agent-monitor`）。
- 旧的窗口观察（ChatObserver）默认停用；Claude Chat 和 Cowork 一律显示 Untracked（README）。
- 设计 PR 由 Lu 合并；代码 PR 可以直接合并。

## 最近做完（界面规范见 DESIGN.md）
- Orca 在 Usage & limits 第六行显示 Memory，分 Orca、Agents、Other 三段。页面可见时每 30 秒采集，失败显示横线。
- Usage & limits 已填月费时用 Edit costs 编辑，读屏将总额作为描述，窄屏每笔金额保持完整，仅币种间换行。可手填套餐、月费、续费日及下期变更。Grok Bot 随 Cursor 购买，只在 Cursor 填写费用。按币种分别合计当前月费，变更仅提示，生效后需手动更新。本机 billing.json 不进 Git，配对设备可查看和修改，不会更改实际订阅。
- D2 版（Lu 选定，PR #30，未合并）：左侧用量和本周占比，右侧依次为待批准、待合并 PR、运行中、Today（手机上用量在运行中之后，本周占比排最后）。Lu 要求最重要的放最上面。没有内容的待批准、待合并 PR、运行中会收起。全页 15/13/12 三档字号，去掉完成柱状图和升级提示，只保留续费前低用量的降级提示。重置时间到 80% 才显示。iPad 和手机按钮至少 44px，多条审批全部直接显示、不分页。
- `PRs to merge` 由本机 `gh` 按需读取，缓存 5 分钟，断网保留旧列表，密钥不经过看板。目前只含 PR，不含 Orca 的 Needs-you 事项（没有稳定的本地读取方式）。
- `This week by agent` 按来源统计完成任务数，从这版开始记录，旧日期没有来源数据，会注明从哪天算起。它不代表 token 或费用。
- 审批弹窗同步更新标题和说明，命令变化需重新打开。401 显示 Not signed in，断线显示 Monitor offline，恢复时状态与新数据同时出现。
- Claude、Antigravity、Codex、Cursor、Grok Bot 直接显示各窗口的进度条与百分比，90% 起标红，不再折叠。Antigravity 使用单色黑标志，每 5 分钟读取 agy usage --json，失败或过期隐藏。
- history.json 在本机按 Mac 日历保留 14 天计数和每日最近有效额度快照。降级提示仅依据已填费用与新鲜额度。
- 今日完成统计收到的完成事件，与早上 6 点清理的待阅列表独立；点计数查看待阅，活动按来源展示最近更新的任务和可用进度，停更超 10 分钟不计入工作数，点开查看并行任务，点在线状态查看连接、配对和声音开关。样例截图不代表真实账单。WebKit 和 Chromium 已测 390、768、1024、1280、1440px，未真机验证。
- 审批卡按内容增高，标题最多显示两行，弹窗保留全文。
- PR #22 加固：`/state` 请求 5 秒超时且不并发，操作后立即重拉；补齐 Claude 的 `Interrupt` 和 `PostToolUseFailure` hooks；丢弃非法上报；`state.json` 最多每 5 秒写一次，退出时立即落盘；`npm test` 跑全部单元测试。
- PR #23 断线和异常：顶部状态条显示 `Monitor offline`、`Access key changed` 或 `Not saving`，旧数据变暗，拉到新数据才恢复。Claude 因限额或报错停下时显示原因。超过 10 分钟没动静的任务标 `Quiet`。临时通知在页面顶部，不遮内容。
- 本机恢复已完成（改前均有 `.bak-1227` 备份）：Codex / Cursor / Claude hooks 已恢复，`token.txt` 已轮换，旧 `server.log` 已移至 `_to_delete/`，服务已重启，`doctor.js` 报 0 个故障。

## 待确认问题
- 未用文件清理（`claude-usage-renewal.js`、`claude-watch.js`、`apply-theme.js`）待 Lu 确认。

## 下一步
- Lu 看 D2 验收图（`/Users/lu/orca-artifacts/agent-monitor/d2-pr-1230/`）并决定是否合并。PR #29 是被 D2 取代的旧方案，是否关闭待 Lu 确认。未在真 iPad 上看过。
- PR #22、#23 已合入，待确认是否已更新 `~/agent-monitor` 并重启 `com.lu.agent-monitor`。
- 用新密钥在 Mac / iPad 重新打开看板；在 Codex 里用 `/hooks` 复核信任状态，并重开 Codex、Cursor、Claude Code 各跑一个小任务确认实时上报。
