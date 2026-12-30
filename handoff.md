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

## 最近做完（界面规范见 DESIGN.md）
- Orca 在 Usage & limits 第六行显示原生图标和 Memory，分段共用圆角外框，手机图例在条下。页面可见时每 30 秒采集，失败显示横线。Chrome 样例含双排 Antigravity、提示和三条活跃任务，1440×900、1440×820、1280×800 均无滚动且两侧底边对齐，另测 768、390px，未真机验证。
- Usage & limits 已填月费时用 Edit costs 编辑，读屏将总额作为描述，窄屏每笔金额含 /mo 保持完整，仅币种间换行。可手填套餐、月费、续费日及下期变更。Grok Bot 随 Cursor 购买，只在 Cursor 填写费用。按币种分别合计当前月费，变更仅提示，生效后需手动更新。本机 billing.json 不进 Git，配对设备可查看和修改，不会更改实际订阅。
- B 版顶部摘要显示任务状态、今日完成与月费，桌面三栏标题和值对齐，完成箭头紧随数字。手机忙碌时依次显示审批、活动、额度。空闲时额度区通栏；有任务时显示相应审批或活动区。任务超过 10 分钟未更新归为 quiet；401 恢复时摘要直接显示新快照。加载、断线和陈旧状态有独立提示。窄屏纵向排列，审批刷新保留页面滚动位置，1023px 及以下有未过期限时审批时优先显示在摘要下方。无审批时收起审批区，标题和审批说明保留原语言。审批弹窗同步更新标题和说明，命令变化需重新打开。401 显示 Not signed in，断线显示 Monitor offline。套餐建议与额度主卡片等宽，均使用 20px 内边距，卡片左边与标题齐平，建议卡使用纸白底色。Chromium 和 WebKit 在 320、390、1440px 测得外框和文字左边线偏差 0px，并验证 CHF、EUR、USD 可从弹窗编辑保存到独立测试账单。含完成图表在内，卡片内边距 20px，间距 16px，圆角 12px。
- Claude、Antigravity、Codex、Cursor、Grok Bot 直接显示各窗口的进度条、百分比与已知重置时间，90% 起标红，不再折叠。Antigravity 使用单色黑标志，每 5 分钟读取 agy usage --json，失败或过期隐藏。
- history.json 在本机按 Mac 日历保留 14 天计数和每日最近有效额度快照。单额度条占半宽，重置时间放右侧，手机只显示倒计时。建议仅依据已填费用与新鲜额度，未配置时只提醒填月费。
- 今日完成统计收到的完成事件，与早上 6 点清理的待阅列表独立；点计数查看待阅，活动按来源展示最近更新的任务和可用进度，停更超 10 分钟不计入工作数，点开查看并行任务，点在线状态查看连接、配对和声音开关。样例截图不代表真实账单。WebKit 和 Chromium 已测 390、768、1024、1280、1440px，未真机验证。
- 审批卡按内容增高，标题最多显示两行，弹窗保留全文。WebKit 在 390、768、1024、1180、1280、1440px 核对 1 至 3 条长标题请求，审批按钮均完整显示 36px。
- 非视觉加固批次（PR #22）：
  - `index.html`：`poll()` 增加 5 秒超时中止和单并发保护；Dismiss / Approve / 刷新用量后会取消在途的旧请求并立刻重新拉取，慢网络下卡片不再晚消失。
  - `setup-claude.js`：补齐 `Interrupt`（上报 `done`）和 `PostToolUseFailure`（上报 `resume`）。
  - `claude-usage.js`：用量 >100% 截断为 100 而非丢弃。
  - `notify.js`：丢弃不完整/非法 stdin（避免幽灵任务），发送前截断超长 prompt/message；与 `approve.js`、`statusline.js`、`claude-watch.js` 共用 `monitor-url.js`。
  - `server.js`：启动时清理遗留 `.tmp` 临时文件；`/state` 只发当日 06:00 窗口内可见任务；`state.json` 写盘合并为最多每 5 秒一次（退出时立即落盘）。
  - 新增 `package.json`（devDependency `jsdom` + `npm test`）和三组回归测试。
- 断线和异常显示（PR #23，方案 C：顶部状态条）：
  - 断线时顶部显示 `Monitor offline`，旧数据变暗（"Needs your action" 也略微变暗）；只有成功拉到数据才恢复，查看活动或翻页不会。密钥换过时显示 `Access key changed`。
  - Claude 因限额或报错停下时，由 `StopFailure` hook 上报，卡片显示原因，继续任务后自动消失；60 秒后的等待提醒和关闭会话不会盖掉它。
  - 服务写盘失败时显示 `Not saving`；Claude 登录过期时提示打开 Claude Code。
  - 10 分钟没动静的任务标 `Quiet`；用量 80% 变黄、90% 变红；额度报错文字在各尺寸都会换行。临时通知放在页面顶部，不遮任何内容和按钮。
- 本机恢复已完成（改前均有 `.bak-1227` 备份）：Codex / Cursor / Claude hooks 已恢复，`token.txt` 已轮换，旧 `server.log` 已移至 `_to_delete/`，服务已重启，`doctor.js` 报 0 个故障。

## 待确认问题
- 未用文件清理（`claude-usage-renewal.js`、`claude-watch.js`、`apply-theme.js`）待 Lu 确认。

## 下一步
- PR #22、#23 已合入，待确认是否已更新 `~/agent-monitor` 并重启 `com.lu.agent-monitor`。
- 用新密钥在 Mac / iPad 重新打开看板；在 Codex 里用 `/hooks` 复核信任状态，并重开 Codex、Cursor、Claude Code 各跑一个小任务确认实时上报。
