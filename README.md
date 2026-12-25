# dsh-notify-toast

DeepSeek Harness（DSH）的 Windows 提醒插件：当会话**提问**、**需要授权**、**/plan 计划等待审批**或**在后台完成**时，弹出一条 Windows 系统通知（Toast）并播放对应提示音；点击通知可直接跳回对应的聊天会话。

按 DSH **0.3.x** 插件接口编写（在 0.3.0-rc.5 上实测），仅支持 **Windows 10/11 桌面版**。

## 功能

| 情况 | 触发（`uiSession.sessionStatus`） | 通知正文第二行 | 提示音 |
| --- | --- | --- | --- |
| 提问 | `pendingInteraction.kind === 'question'` | `需要你回答问题` | `ask-default.wav` |
| 授权 | `pendingInteraction.kind === 'approval'` | `需要你授权` | `approve-default.wav` |
| 计划审批（/plan） | `pendingInteraction.kind === 'plan-review'` | `计划已完成，等待你审批` | `approve-default.wav` |
| 完成 | `completionUnread` 变为 `true` | `会话已完成` | `complete.wav` |

通知标题固定为 **`DSH 提醒`**，正文为两行：

```text
会话: <会话名>
<行为>
```

- **点击通知**：把 DSH 窗口带到前台，并切换到通知对应的会话。会话已不存在时不跳转，也不会新建空白会话。
- **/plan**：同一张计划只提醒一次（按 `pendingInteraction.key` 去重）；计划等待审批期间不会额外弹「会话已完成」。下一张计划（新的 key）会再次提醒。
- **完成**：沿用 DSH 自己的 `completionUnread` 语义——你正在看着的会话在跑完时不会被算作后台完成，因此不会打扰。
- 通知本身静音（`silent="true"`），声音完全由插件控制，不会和系统提示音叠在一起。

## 安装

1. 把整个目录放到任意位置（不能只拷 `index.js`：`assets/` 里的 PowerShell / VBS 脚本、音效和图标都要带上）。
2. 在 DSH 里通过 `plugin_manager` 的 `install_bundle` 安装本目录，`target` 传本目录的绝对路径（本地目录会被链接进 profile）。
3. **重启 DSH** 载入插件。之后升级插件版本或修改宿主半区 `index.js` 也需要重启；只改 `client.js` 刷新页面（Ctrl+R）即可。

安装后、每次加载时插件会做两件与系统集成有关的准备工作（幂等）：

- 写入当前用户注册表：`HKCU\Software\Classes\dshnotify`（`dshnotify:` 协议，用于接收 Toast 点击）与 `HKCU\Software\Classes\AppUserModelId\DSH.NotifyToast`（通知身份与图标），并在开始菜单创建快捷方式 `Deepseek Harness Toast.lnk`。
- 启动常驻的 Toast 工作进程（`assets/toastd.ps1`），空闲 900 秒后自行退出，下次提醒时按需再启动。

> 卸载插件不会自动清理上述注册表项与快捷方式，可手动删除。

## 设置

打开 DSH 侧边栏的 **插件** → `dsh-notify-toast`，详情页内嵌的「提醒设置」可以配置：

- **四种情况**（提问 / 授权 / 计划审批（/plan）/ 完成）各有「通知」「音效」两个**总开关**，每行还有「测试」按钮（忽略开关与焦点状态，强制播一次）；
- **焦点 / 焦点外**：在总开关之上再挡一层。两张状态卡各自可勾选是否弹通知、是否响音效。默认值：

  | 状态 | 判定 | 通知 | 音效 |
  | --- | --- | --- | --- |
  | 焦点 | `document.hasFocus()` 且页面可见（DSH 窗口在最前） | 关 | 开 |
  | 焦点外 | 窗口失焦或被最小化（`visibilityState === 'hidden'`） | 开 | 开 |

  最终是否通知 = 该类总开关 ∧ 当前焦点档位的通知勾选；音效同理。页面会实时显示当前处于焦点还是焦点外，以及上一次提醒的实际决策；
- **音效音量**：0–100%，默认 50%，四类音效共用。

配置由宿主半区保存在插件目录下的 `config.json`（设置页保存时立即生效，无需重启；该文件已加入 `.gitignore`，首次保存时才生成）。

## 工作原理

```text
DSH 页面 (client.js)                          DSH 宿主 (index.js)                  Windows
├─ 订阅 uiSession.sessionStatus               ├─ GET/POST /dsh-notify/config       ├─ toastd.ps1（常驻，WinRT Toast）
├─ 提问 / 授权 / plan-review / completionUnread├─ POST /dsh-notify/toast ──队列───▶ │
├─ 播放 /dsh-notify/audio/<file>  ─── 宿主提供 └─ GET  /dsh-notify/jump            ├─ 点击 Toast → dshnotify:open?id=…
├─ 每 1.5 s 轮询 /dsh-notify/jump               ├─ POST /dsh-notify/focus → focus.vbs │  └─ jump.vbs：写 jump.json + 唤起窗口
└─ ctx.uiWorkspace.openSession(id)              └─ /dsh-notify/audio/*               └─ wscript 无控制台窗口
```

- **宿主半区** `index.js` 注册了五个同源路由（只接受 loopback 的 Host，且拒绝 `Sec-Fetch-Site: cross-site`）：
  `/dsh-notify/config`（读写配置）、`/dsh-notify/toast`（弹出通知）、`/dsh-notify/jump`（取走被点击的会话 id）、`/dsh-notify/focus`（把窗口带到前台）、`/dsh-notify/audio/*`（只放行打包的三个 wav）。
- **Toast 主路径**：宿主把 `{body, id}` 写进 `%TEMP%\dsh-notify-toast-queue\` 的队列文件，常驻的 PowerShell 工作进程 `assets/toastd.ps1` 轮询并调用 WinRT `ToastNotificationManager`。工作进程加载一次 WinRT 后，每条通知只需约几十毫秒；如果工作进程不可用，会退回每次现起一个 `assets/toast.ps1`。
- **点击跳转不走 HTTP**：Toast 的 `launch` 是协议 `dshnotify:open?id=<sessionId>`；Windows 调用 `assets/jump.vbs`，它把 id 写到插件目录的 `jump.json` 并唤起 DSH 窗口；页面轮询 `/dsh-notify/jump` 取走 id，再用 `ctx.uiWorkspace.openSession(id)` 切会话。
- **页面内的 `Notification`** 只作最后兜底：这个 Electron 壳没有 AppUserModelID 时页面通知会被系统静默丢弃，所以主路径是上面的宿主 Toast。
- 页面第一次交互时会静默「预热」音频，避免 Chromium 的自动播放限制让首响延迟或失败。
- 若 DSH 版本缺少 `uiSession.sessionStatus` 服务，自动提醒会安静地关闭，设置页与点击跳转仍可用。

## 目录结构

```text
dsh-notify-toast/
├─ index.js                   宿主半区：路由、配置读写、Toast 队列与工作进程管理
├─ client.js                  客户端半区：状态监听、设置页、音频、跳转轮询
├─ cordis.patch.yml           DSH bundle patch（插入 notify-toast 行）
├─ package.json
├─ locale/{en,zh}.json        插件元数据（标题 / 描述 / 详情页）
├─ icon.svg                   插件列表图标
├─ docs/DETAIL.md             插件详情页里展示的说明
├─ assets/
│  ├─ toastd.ps1 / toast.ps1  常驻 Toast 工作进程 / 单次兜底
│  ├─ jump.vbs / focus.vbs    协议处理（跳转 + 唤起窗口）/ 仅唤起窗口
│  ├─ register-protocol.ps1 / register-shortcut.ps1
│  ├─ ask-default.wav / approve-default.wav / complete.wav
│  ├─ icon.png / icon.ico / icon-256.png
│  └─ （运行时生成：config.json、jump.json，均不提交）
├─ scripts/
│  ├─ make-sounds.mjs         合成三个提示音（无第三方依赖）
│  └─ make-icons.py           把铃铛设计渲染成 PNG/ICO（需要 Pillow）
├─ test-client.mjs            客户端桩测试
└─ test-host.mjs              宿主集成测试（Windows 真机）
```

## 开发与测试

```bash
node scripts/make-sounds.mjs   # 重新合成 assets/*.wav（48 kHz / 16-bit / 立体声）
node test-client.mjs           # 不需要 DSH：验证四类文案、plan 去重、焦点档位、跳转、设置页
node test-host.mjs             # Windows 真机集成测试：配置读写、音频白名单、真实弹一条 Toast、jump.vbs
```

`test-host.mjs` 会真的弹一条 Windows 通知、执行 `jump.vbs`、并启动 Toast 工作进程；它在开始前备份 `config.json`、结束时恢复，请不要在正在使用 `config.json` 保存设置的瞬间同时运行。

## 已知限制

- 仅 Windows：依赖 PowerShell 5.1、`wscript.exe` 与 WinRT Toast API。
- 系统开启了「勿扰 / 专注助手」或关闭了通知总开关时，Toast 会被 Windows 拦下（插件无法绕过）；音效不受影响。
- 插件使用了 DSH 0.3 的内部客户端服务（`uiSession.sessionStatus`、`uiWorkspace.openSession`）。DSH 升级后若不再兼容，需要跟随调整。
- 有意不读取、也不改写 DSH 的 profile 配置文件；持久化只写插件目录的 `config.json`。

## 许可

[MIT](LICENSE)。

打包的提示音由 [scripts/make-sounds.mjs](scripts/make-sounds.mjs) 用正弦分音合成，`icon.png` / `icon.ico` 由 [scripts/make-icons.py](scripts/make-icons.py) 按 [icon.svg](icon.svg) 的铃铛设计渲染，均为本仓库原创并随代码一同以 MIT 许可。想换声音时，覆盖 `assets/` 下同名 wav 即可（文件名由 `index.js` 的 `SOUNDS` 与 `client.js` 的 `FILES` 决定）。
