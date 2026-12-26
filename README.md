# dsh-notify-toast

DeepSeek Harness（DSH）的 Windows 提醒插件。会话向你**提问**、**请求授权**、交出 **/plan 计划等你确认**，或在**后台完成**时，弹出一条 Windows Toast 并播放对应提示音；点击通知即可回到对应的聊天会话。

按 DSH **0.3.x** 插件接口编写（在 0.3.0-rc.5 上实测），仅支持 **Windows 10 / 11 桌面版**。

## 提醒什么

| 时机 | 通知第二行 | 提示音 |
| --- | --- | --- |
| 会话向你提问 | `需要你回答问题` | `ask-default.wav` |
| 会话请求授权 | `需要你授权` | `approve-default.wav` |
| /plan 计划写好了，等你确认 | `计划已完成，等待你审批` | `approve-default.wav` |
| 后台会话完成 | `会话已完成` | `complete.wav` |

通知在 Windows 上以 **Deepseek Harness** 应用的名义出现，正文两行：

```text
会话: <会话名>
<行为>
```

- **完成**沿用 DSH 的 `completionUnread` 语义：正在查看的会话跑完不提醒，只有不在当前主视图的会话完成后才提醒。
- **/plan** 每张计划只提醒一次（按 `pendingInteraction.key` 去重）。计划等你确认期间只会收到计划提醒，不会同时再弹「会话已完成」；下一张计划会重新提醒。
- **点击通知**会把 DSH 带到前台并切到该会话；会话已经不存在时忽略，不会新建空白会话。
- 通知本身静音，提示音完全由插件播放，不会叠加系统提示音。

## 安装

1. 在 DSH 侧边栏打开 **插件 → 添加插件**，输入本仓库的 GitHub 地址（或克隆后的本地目录路径），按提示安装。
2. **重启 DSH** 让插件生效。

本地目录安装是链接，装好后不要移动或删除该目录。也可以让 DSH 里的 agent 用 `plugin_manager`（`action: install_bundle`，`target` 为绝对路径）安装。

安装或加载时，插件会为当前用户完成以下 Windows 集成（可重复执行）：

- 注册 `dshnotify:` 协议（`HKCU\Software\Classes\dshnotify`），用于接收 Toast 点击；
- 写入通知身份 `DSH.NotifyToast`（显示名 Deepseek Harness）与图标，并在开始菜单创建 `Deepseek Harness Toast.lnk`；
- 启动常驻的 Toast 工作进程（`assets/toastd.ps1`）：空闲 900 秒后自动退出，下次提醒时再按需启动。

> 卸载插件不会自动移除上述注册表项和快捷方式，需要时手动删除。

## 设置

在 DSH 侧边栏打开 **插件 → `dsh-notify-toast`**，详情页的「提醒设置」即点即存、立即生效，无需重启。

- **提醒开关**：提问 / 授权 / 计划审批（/plan）/ 完成 各有「通知」「音效」两个开关。每行末尾的「测试」无视总开关与焦点档位，立刻发一条示例通知；若该行「音效」开着，也会同时尝试播放提示音。
- **焦点 / 焦点外**：在总开关之上再按窗口状态过滤一次，两者可以分别勾选「通知」「音效」：

  | 状态 | 判定 | 通知 | 音效 |
  | --- | --- | --- | --- |
  | 焦点 | DSH 窗口在最前 | 关 | 开 |
  | 焦点外 | 窗口不在最前或被最小化 | 开 | 开 |

  是否提醒 = 对应总开关 ∧ 当前焦点档位。默认只在 DSH 不在前台时弹通知，但两种情况都会响音效。设置页会实时显示当前焦点状态与上一次提醒的实际决策。
- **音效音量**：0–100%，默认 50%，四类提示音共用。

配置保存在插件目录的 `config.json`（已加入 `.gitignore`，首次保存设置时生成）。

## 实现说明

- `client.js` 订阅 `uiSession.sessionStatus`：出现新的待处理交互（提问 / 授权 / 计划审批）或 `completionUnread` 变为 `true` 时，按配置决定是否弹通知、是否播声音。当前 DSH 若没有这个服务，自动提醒会关闭，设置页和点击跳转仍可用。
- `index.js` 在宿主 web server 上提供 `/dsh-notify/*` 路由：配置读写、内置提示音、发送通知、窗口聚焦和收取点击。通知交给 `assets/toastd.ps1`（WinRT Toast API）发送，工作进程不可用时退回一次性的 `assets/toast.ps1`；页面 `Notification` 只作最后兜底。
- 点击 Toast 走 `dshnotify:open?id=<会话 id>`：`assets/jump.vbs` 把 id 写进插件目录的 `jump.json` 并唤起 DSH，页面每 1.5 秒轮询 `/dsh-notify/jump`，确认会话仍存在后调用 `uiWorkspace.openSession(id)` 跳转。
- 首次点击或按键时会静默预热音频，避开 Chromium 自动播放限制带来的首响延迟或无声。

更细的路由、白名单与状态语义见 [docs/DETAIL.md](docs/DETAIL.md)。

## 目录

| 路径 | 作用 |
| --- | --- |
| `index.js` / `client.js` | 宿主半区（路由、配置、Toast）/ 客户端半区（状态监听、设置页、音频、跳转） |
| `package.json`、`cordis.patch.yml` | 包元数据与 DSH bundle 声明 |
| `locale/`、`icon.svg`、`docs/DETAIL.md` | 插件标题、描述、图标和详情页说明 |
| `assets/` | Toast、协议、窗口聚焦脚本，提示音和图标 |
| `scripts/` | `make-sounds.mjs` 合成提示音；`make-icons.py` 渲染图标（需 Pillow） |
| `test-client.mjs` / `test-host.mjs` | 客户端桩测试 / Windows 真机集成测试 |

插件运行时还会在根目录生成 `config.json` 和 `jump.json`，均不提交。

## 开发与测试

需要 Node.js（无第三方依赖）。

```bash
node test-client.mjs            # 不需要 DSH：文案、/plan 去重、焦点档位、跳转、设置页
node test-host.mjs              # Windows 真机：配置读写、音频、真实 Toast、jump.vbs
node scripts/make-sounds.mjs    # 重新合成 assets/*.wav（48 kHz / 16-bit / 立体声）
```

`test-host.mjs` 会真的弹通知、执行 `jump.vbs` 并启动 Toast 工作进程；它会先备份你的 `config.json`，结束时恢复。改 `client.js` 后刷新页面（Ctrl+R）即可；改 `index.js` 或升级插件后需要重启 DSH。

## 已知限制

- **仅 Windows 10 / 11**：依赖 PowerShell 5.1、`wscript.exe` 和 WinRT Toast API。
- 开启 Windows 的「勿扰 / 专注助手」或关闭通知总开关时，Toast 会被系统拦下；提示音不受影响。
- 依赖 DSH 0.3 的内部客户端服务（`uiSession.sessionStatus`、`uiWorkspace.openSession`），DSH 升级后接口变动时需要跟随适配。
- 插件只写自己的 `config.json`，不改写 DSH profile 配置。

## 许可

[MIT License](LICENSE)

提示音由 [scripts/make-sounds.mjs](scripts/make-sounds.mjs) 合成，图标由 [scripts/make-icons.py](scripts/make-icons.py) 按 [icon.svg](icon.svg) 渲染，与代码一同以 MIT 发布。要替换提示音，覆盖 `assets/` 下的同名 WAV 即可（`index.js` 的 `SOUNDS` 与 `client.js` 的 `FILES` 决定对应关系）。
