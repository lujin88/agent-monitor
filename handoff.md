# 交接摘要
更新日期：2026-12-16

## 坐下动效（行 9）
- #32441 已撤回浣熊和熊的通过结论，保留海狸。此前只查局部，之后每次导出均从第 0 帧逐张放大查全片，再按原速复看。选定前不出第四版。
- 两组源素材通过（#32426）。恢复合成时按 #32428–32430 将海狸每轮 16 帧改为 12 帧、乌龟 32 帧改为 24 帧。用 20 fps 完整走近段原速片复验承重脚滑动及 06→01 停顿、跳位。
- 整版停在 v5。已在 #dm-pm #32489 第 2 项附原片和三组连续帧。熊第 31 帧已见椅背和轮子，32 帧直接坐实（#32444）。A 保留完整落座（推荐），B 两只均从坐稳开始，只保留靠桌。浣熊和熊等 Lu 另定。
- Lu #32452 乌龟 A。#32480、#32482 三验未过，79→80 切回背面原画时绑带、后脑及颈根跳线。停在 A3，不出 A4。#32484 播放零掉帧，原速是否可察觉未确认。已在 #dm-pm #32489 第 1 项附原片和对照图，等 Lu 选画法。

## 项目
本地看板，监控 Claude Code、Cursor、Grok、Codex 的状态和用量。服务跑在 Mac mini 上，MacBook 和 iPad 用浏览器看。

## 已确认的决定
- Claude 和 Codex 不等 Lu 批准就继续跑，看板主要用来看状态，不是用来批准：因为 Lu 说反正都会批准（Lu）。
- Grok Bot 在等输入时不进 "Needs your action"，只在 Live activity 显示（Lu，PR #13）。
- 服务要带 `MONITOR_HOST=0.0.0.0`，否则只有本机能打开看板（LaunchAgent `com.lu.agent-monitor`）。
- 旧的窗口观察（ChatObserver）默认停用；Claude Chat 和 Cowork 一律显示 Untracked（README）。
- 设计 PR 由 Lu 合并；代码 PR 可以直接合并。

## 最近做完
- Cursor 3.x 把登录凭证加密存储（`cursor-safe-storage:v1:`），已改为用钥匙串 "Cursor Safe Storage" 解密后再用（PR #14，已合并、已部署到 Mac mini）。

## 待确认问题
- PR #11、#12、#13 等 Lu 合并（标题对齐、design system 重写、Grok 等待卡片）。
- PR #5–#9（agent 开的）和 #12 会冲突：#12 合并后要基于新 main 重做，不要直接合。

## 下一步
- Mac mini 上重启服务后，确认 Cursor 和 Grok 用量恢复、MacBook/iPad 能打开看板。
