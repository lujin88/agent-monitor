# 交接摘要
更新日期：2026-12-27

## 项目
本地看板，监控 Claude Code、Cursor、Grok、Codex 的状态和用量。服务跑在 Mac 上，MacBook 和 iPad 用浏览器看。

## 已确认的决定
- Claude 和 Codex 不等 Lu 批准就继续跑，看板主要用来看状态，不是用来批准（Lu）。
- Grok Bot 在等输入时不进 "Needs your action"，只在 Live activity 显示（Lu，PR #13）。
- 服务要带 `MONITOR_HOST=0.0.0.0`，否则只有本机能打开看板（LaunchAgent `com.lu.agent-monitor`）。
- 旧的窗口观察（ChatObserver）默认停用；Claude Chat 和 Cowork 一律显示 Untracked（README）。
- 设计 PR 由 Lu 合并；代码 PR 可以直接合并。

## 最近做完
- 非视觉加固批次（PR #22）：
  - `index.html`：`poll()` 增加 5 秒超时中止和单并发保护；Dismiss / Approve / 刷新用量后会取消在途的旧请求并立刻重新拉取，慢网络下卡片不再晚消失。
  - `setup-claude.js`：补齐 `Interrupt`（上报 `done`）和 `PostToolUseFailure`（上报 `resume`）；`StopFailure` 留待视觉 PR。
  - `claude-usage.js`：用量 >100% 截断为 100 而非丢弃。
  - `notify.js`：丢弃不完整/非法 stdin（避免幽灵任务），发送前截断超长 prompt/message；与 `approve.js`、`statusline.js`、`claude-watch.js` 共用 `monitor-url.js`。
  - `server.js`：启动时清理遗留 `.tmp` 临时文件；`/state` 只发当日 06:00 窗口内可见任务；`state.json` 写盘合并为最多每 5 秒一次（退出时立即落盘）。
  - 新增 `package.json`（devDependency `jsdom` + `npm test`）和三组回归测试（全部 36 项测试通过）。
- 本机恢复已完成（改前均有 `.bak-1227` 备份）：Codex / Cursor / Claude hooks 已恢复，`token.txt` 已轮换，旧 `server.log` 已移至 `_to_delete/`，服务已重启，`doctor.js` 报 0 个故障。

## 待确认问题
- 视觉改动 PR 待 Lu 选定方案（断线提示在竖屏/手机可见、缺失 hooks 提示、`StopFailure` 卡片文案、卡住标记、额度变色等）。
- 未用文件清理（`claude-usage-renewal.js`、`claude-watch.js`、`apply-theme.js`）待 Lu 确认。

## 下一步
- 合并 PR #22 后更新 `~/agent-monitor` 并重启 `com.lu.agent-monitor`。
- 用新密钥在 Mac / iPad 重新打开看板；在 Codex 里用 `/hooks` 复核信任状态，并重开 Codex、Cursor、Claude Code 各跑一个小任务确认实时上报。
