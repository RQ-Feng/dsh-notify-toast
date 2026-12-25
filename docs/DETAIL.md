# 通知提醒（dsh-notify-toast）

在四种需要你注意的情况发生时，弹出 Windows 系统通知（Toast）并播放对应音效：

| 情况 | 通知正文第二行 | 音效 |
| --- | --- | --- |
| 会话需要你回答问题 | `需要你回答问题` | `ask-default.wav` |
| 会话需要你授权（命令、写入等） | `需要你授权` | `approve-default.wav` |
| /plan 模式的计划已写完，等你在计划审批卡上确认（`plan-review`） | `计划已完成，等待你审批` | `approve-default.wav`（复用授权音） |
| 后台会话已完成 | `会话已完成` | `complete.wav` |

通知标题固定为 `DSH 提醒`，正文第一行是 `会话: <会话名>`，第二行是上表的行为文案。通知本身静音，声音由插件控制。

**点击通知**：唤起 DSH 窗口并切换到主视图里的该会话。会话已经不存在时不会跳转，也不会新建空白会话。

## 设置

侧边栏 **插件** → `dsh-notify-toast` → 详情页内嵌的 **提醒设置**：

- 每种情况各有 **通知** 与 **音效** 两个总开关；
- **焦点 / 焦点外**：在总开关之上再挡一层，两个状态各自可勾选「通知」「音效」：
  - 焦点：DSH 窗口在最前 —— 默认不弹通知、只响音效；
  - 焦点外：窗口失焦或被最小化 —— 默认弹通知并响音效；
  - 最终是否提醒 = 该类总开关 ∧ 当前焦点档位。页面实时显示当前档位和上一次提醒的决策；
- 全局 **音效音量**（0–100%，默认 50%），四类音效共用；
- 每行右侧的 **测试** 按钮会忽略开关与焦点状态，强制播一次该音效并弹一条示例通知。

配置保存在插件目录的 `config.json`（宿主半区读写，保存即刻生效，无需重启）。

## 依赖的系统条件

- Windows 10 / 11 桌面版 DSH（0.3.x）。通知通过宿主的 PowerShell 脚本调用 WinRT Toast API 弹出，点击通过 `dshnotify:` 协议回到页面。
- 系统通知总开关关闭、或开启了「勿扰 / 专注助手」时，Toast 会被系统拦下（与插件无关）。
- 首次加载会把通知身份（`DSH.NotifyToast`）、开始菜单快捷方式与 `dshnotify:` 协议注册到当前用户；卸载插件不会自动清理。
- 音效由页面音频元素播放；在第一次点击/按键时静默预热，避免 Chromium 自动播放策略导致首响延迟。

## 实现要点

- Host 半区（`index.js`）：`/dsh-notify/config` 读写配置、`/dsh-notify/audio/*` 提供打包的 wav、`/dsh-notify/toast` 把通知交给常驻 Toast 工作进程（`assets/toastd.ps1`，失败时退回 `assets/toast.ps1`）、`/dsh-notify/jump` 交出被点击的会话 id、`/dsh-notify/focus` 唤起窗口。
- Client 半区（`client.js`）：订阅 `uiSession.sessionStatus`（DSH 0.3 里它是独立的 `@deepseek-ai/dsh-client-ui-session-status` 服务，通过作用域 inject 取得）。
  - `pendingInteraction.kind === 'question' | 'approval'` 首次出现时提醒；`/plan` 的计划审批在 `dsh-plan-mode` 里走 `userQuestions.ask()`，`PendingQuestion.kind` 为 `'plan-review'`，插件把它映射成独立的 `plan` 类；
  - 待审批请求按 `pendingInteraction.key` 去重：同一张计划只提醒一次，同一会话里下一张计划（新 key）会再提醒一次；计划审批挂起期间不弹「会话已完成」；
  - `completionUnread` 由假变真时提醒完成——这是 DSH 自身的语义：正在查看的会话不会被标记为未读完成，因此不会打扰；
  - 点击 Toast：`dshnotify:open?id=<会话id>` → `assets/jump.vbs` 写 `jump.json` 并唤起 DSH 窗口 → 页面每 1.5 秒轮询 `/dsh-notify/jump` → 校验会话仍存在 → `ctx.uiWorkspace.openSession(id)`。
- 页面内的 `Notification` API 仅作最后兜底（这个 Electron 壳没有 AppUserModelID 时页面通知会被静默丢弃）。

## 许可

MIT。提示音由 `scripts/make-sounds.mjs` 合成，图标由 `scripts/make-icons.py` 按 `icon.svg` 渲染，均为本仓库原创。
