# 交接摘要
更新日期：2026-12-30

## 项目
本地看板，监控 Claude Code、Cursor、Grok、Codex 的状态和用量。服务跑在 Mac 上，MacBook 和 iPad 用浏览器看。

## 已确认的决定
- Claude 和 Codex 不等 Lu 批准就继续跑，看板主要用来看状态，不是用来批准（Lu）。
- Grok Bot 在等输入时不进 "Needs your action"，只在 Live activity 显示（Lu，PR #13）。
- 服务要带 `MONITOR_HOST=0.0.0.0`，否则只有本机能打开看板（LaunchAgent `com.lu.agent-monitor`）。
- 旧的窗口观察（ChatObserver）默认停用；Claude Chat 和 Cowork 一律显示 Untracked（README）。
- 设计 PR 由 Lu 合并；代码 PR 可以直接合并。

## 最近做完
- Usage & limits 可手填套餐、月费、续费日及下期变更。按币种分别合计当前月费，变更仅提示，生效后需手动更新。本机 billing.json 不进 Git，配对设备可查看和修改，不会更改实际订阅。
- #9 已合入。Lu 选定 A 版并要求去掉声波。布局：桌面左侧实时任务和两个收件区，右侧依次为 Claude、Antigravity、Codex、Cursor、Grok Bot；1024px 以下保留标签切换，额度放在下方。运行状态只用呼吸圆点、Running 和耗时。
- 额度默认每家一条，优先周额度、Gemini 周额度及 Cursor models。子窗口达到 90% 且高于默认值时，摘要改为最高用量窗口并标红。常规进度条 80% 黄、95% 红。短暂断读后恢复展开状态。WebKit 验证 390、768、1024、1280、1440px，使用模拟数据，未做真机验收。
- #24 每区一张 12px 圆角白卡，标题在卡外，间距 12px。四区共用内边距，五家额度靠顶排列，桌面组间 28px，窄屏 16px。Antigravity 每 5 分钟读取 agy usage --json；失败、超过 15 分钟或窗口重置后隐藏比例。待阅项只显示完成时间，点 × 标为已阅。窄屏用标签显示分区名和数量，不重复标题。
- #24 实时任务按助手分组，同一助手的并行会话逐条显示标题、项目或上报进度及各自耗时。取消实时区翻页，桌面滚动实时列表，窄屏随页面滚动。两种布局均在刷新时保留位置，内容缩短时限制在新底部。未单独上报的子任务不可见。
- #24 批量审批栏出现时增加审批区高度，避免单条审批按钮被裁切。WebKit 在上述五种宽度逐页核对 2、3 条请求，按钮均完整显示 36px。
- 非视觉加固批次（PR #22）：
  - `index.html`：`poll()` 增加 5 秒超时中止和单并发保护；Dismiss / Approve / 刷新用量后会取消在途的旧请求并立刻重新拉取，慢网络下卡片不再晚消失。
  - `setup-claude.js`：补齐 `Interrupt`（上报 `done`）和 `PostToolUseFailure`（上报 `resume`）。
  - `claude-usage.js`：用量 >100% 截断为 100 而非丢弃。
  - `notify.js`：丢弃不完整/非法 stdin（避免幽灵任务），发送前截断超长 prompt/message；与 `approve.js`、`statusline.js`、`claude-watch.js` 共用 `monitor-url.js`。
  - `server.js`：启动时清理遗留 `.tmp` 临时文件；`/state` 只发当日 06:00 窗口内可见任务；`state.json` 写盘合并为最多每 5 秒一次（退出时立即落盘）。
  - 新增 `package.json`（devDependency `jsdom` + `npm test`）和三组回归测试。
- 断线和异常显示（PR #23，方案 C：顶部状态条）：
  - 断线时顶部显示 `Monitor offline`，旧数据变暗（"Needs your action" 也略微变暗）；只有成功拉到数据才恢复，点标签或翻页不会。密钥换过时显示 `Access key changed`。
  - Claude 因限额或报错停下时，由 `StopFailure` hook 上报，卡片显示原因，继续任务后自动消失；60 秒后的等待提醒和关闭会话不会盖掉它。
  - 服务写盘失败时显示 `Not saving`；Claude 登录过期时提示打开 Claude Code。
  - 10 分钟没动静的任务标 `Quiet`；用量 80% 变黄、95% 变红；额度报错文字在各尺寸都会换行。临时通知放在页头里（手机上短暂代替标题），不遮任何内容和按钮。
- 本机恢复已完成（改前均有 `.bak-1227` 备份）：Codex / Cursor / Claude hooks 已恢复，`token.txt` 已轮换，旧 `server.log` 已移至 `_to_delete/`，服务已重启，`doctor.js` 报 0 个故障。

## 待确认问题
- 未用文件清理（`claude-usage-renewal.js`、`claude-watch.js`、`apply-theme.js`）待 Lu 确认。

## 下一步
- PR #22、#23 已合入，待确认是否已更新 `~/agent-monitor` 并重启 `com.lu.agent-monitor`。
- 用新密钥在 Mac / iPad 重新打开看板；在 Codex 里用 `/hooks` 复核信任状态，并重开 Codex、Cursor、Claude Code 各跑一个小任务确认实时上报。
