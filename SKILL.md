---
name: codex-monitor
version: 1.1.0
description: "监控并驱动本机 Codex 桌面版（ChatGPT.app 内置的 Codex）：查看每个会话是否正在跑、卡在哪一步、是否在等你拍板，并可以代替用户给指定会话派活或开新会话。当用户问『Codex 在干什么 / 进度如何 / 帮我看看它卡住没』，或要『让 Codex 去做某事 / 给它发消息 / 接管它的任务』时使用。不负责：Codex Cloud 远程任务、ChatGPT 网页版对话。"
metadata:
  requires:
    bins: ["codex", "python3"]
  cliHelp: "python3 codex_ctl.py --help"
---

# codex-monitor

用 `codex_ctl.py` 读写本机 Codex 的真实状态。用户也可以在 DSH 左侧栏的「Codex 监控」里直接看和派活：左侧是会话列表（按项目分组、置顶在最上面、等你回答的排最前），右侧是这个会话的完整对话（排版与 DSH 对话一致：用户消息靠右带气泡，Codex 是流式正文，底部输入框 + 状态栏），两条入口共用同一份实现。

它走三条通道：

- **列表**：`~/.codex/state_5.sqlite`（只读）——会话、标题、项目、置顶、模型、是否归档
- **明细**：`~/.codex/thread_history_1.sqlite`（只读）——正在执行的命令、改的文件、子 agent 活动、待回答的问题
- **派活**：桌面端持有该会话时用 `codex queue` 交给它；没人持有时才自己起 `codex app-server`

三者共用桌面版同一份 `~/.codex`，所以看到的就是用户在 Codex 窗口里看到的。`~/.codex` 全程以 `mode=ro` 打开，唯一会写的地方是 `~/.codex-monitor/`（派活回执）。

## 命令

脚本路径：`~/.agents/skills/codex-monitor/codex_ctl.py`

```bash
# 所有会话 + 是否在跑 + 谁在等你回复
python3 ~/.agents/skills/codex-monitor/codex_ctl.py list [--limit N]

# 某个会话卡在哪、最近动作、待回答的问题
python3 ~/.agents/skills/codex-monitor/codex_ctl.py status [--thread ID] [--items N] [--json]

# 持续监控（有变化才打印）；--once 输出一次快照
python3 ~/.agents/skills/codex-monitor/codex_ctl.py watch [--interval 5] [--once]

# 给已有会话派活；--wait N 会等它跑完并打印回复
python3 ~/.agents/skills/codex-monitor/codex_ctl.py send --thread ID --message "..." [--wait 120]

# 在指定目录开新会话派活
python3 ~/.agents/skills/codex-monitor/codex_ctl.py new --cwd DIR --message "..." [--wait 120]

# 长驻 JSON 服务（DSH 插件用它）
python3 ~/.agents/skills/codex-monitor/codex_ctl.py serve [--port N]

# 机器可读输出：list / status / send 都支持 --json
python3 ~/.agents/skills/codex-monitor/codex_ctl.py send --thread ID --message "..." --json
```

`send --json` 失败时输出 `{"ok": false, "error": "..."}` 并以非零退出，便于判断是否真的送达。

## 使用要点

- **先 `list` 再动手**：拿到 `id=` 才能 `send`；不要凭标题猜 ID。
- **`list` 里的 `❓ 等你答`** 是 Codex 停下来等人拍板的会话，优先汇报给用户，附上选项。
- **`send` 默认只投递**（`--wait 0`）。用户要结果时才加 `--wait`，避免长时间阻塞。
- **`send` 会续接原会话上下文**，相当于用户自己在那个窗口里接着说话；它是**追加一轮**，不会打断正在跑的那一轮。
- **派活前确认目标会话**：写错 `--thread` 会把任务塞进无关项目。若用户没说清楚是哪个会话，先用 `list` 展示候选让用户选。
- **状态判断有明确优先级**：有待回答问题 → `waiting`；`turn.status` 是终态（`completed`/`failed`）→ 直接采信；`inProgress` → `running`；只有 `interrupted`/未知才回落到活动心跳（窗口 300s）。`thread_history_1.sqlite` 的 `inProgress` 会滞后几分钟，别单独拿它判断“是否在跑”。
- **会话被谁占着决定怎么派**：
  - 桌面版开着这个会话（写锁在 `ChatGPT.app`/`Codex.app` 手里）→ 走 `codex queue --thread ID --message TEXT`，由桌面端自己收下并执行，等同于用户在那个窗口里打字。
  - 没人占 → 起一个脱离父进程的 `codex_ctl.py` 把这一轮推完；进程必须活到轮次结束，中途退出 Codex 会把在飞的轮次记成 `interrupted`（表现就是“派完活，任务自己停了”）。
  - 被别的进程占着 → 直接拒绝（HTTP 409，`这个会话正被别的进程占着，现在发不进去。等它那一轮结束再发。`）。**没有内部排队**，别自己写轮询等锁。
- **`codex queue` 退出码 0 不代表成功**：只有输出里出现 `Error:` 才是失败，成功时是 `Queued message <mid> for thread <tid>.`。回执里的 thread 与目标不符、或超时，都算「结果未知」——**不要重发**，让用户去原会话确认。
- **派活结果会自己对账**：入队前先在 `~/.codex-monitor/dispatches/<thread>.json` 记一笔，后台再按消息正文在会话里找到对应轮次，把状态从 `queued` 推到 `running` → `completed`/`failed`。**不要在消息里加任何标记**（比如 `[cxm:…]`），那会出现在用户自己的 Codex 窗口里，像乱码。
- **`watch` 是长任务**，要后台跑（`run_in_background`），别在前台阻塞；用户想“盯着它”时才用。

## 面板现状（用户问到界面时照这个答）

- 会话列表按项目分组，Codex 的置顶分组在最上面；可切「按项目 / 按最近」；归档会话不显示（和 Codex 侧栏一致）；滚到底自动加载更多；打开时回到上次看过的会话。
- 每行一个状态点：正在跑 / 等你回答 / 已完成 / 失败；等你回答的行把问题原文内联显示。
- 对话区：Markdown（表格、代码、本地图片）、可折叠的「用时」思考块、改动文件卡片（逐文件 +/− 行数）、模型与推理强度、底部状态栏（N 轮 M 步 · X tok · 缓存命中 · 上下文占用）。首屏只取最近一页（12 条），往上滚自动取更早的一页，视口不会跳。
- 输入框：Enter 发送、Shift+Enter 换行；Codex 给出的选项是按钮，**点了只填进输入框**，不会自己发出去；消息发出后先乐观显示 + 转圈，失败变红 `!` 且草稿留在框里。
- **回执只在底部状态栏**，不会在对话里插提示气泡。
- 手机宽度（<768px）会话列表变抽屉，输入框和状态栏固定在底部。

## 汇报格式建议

给用户总结时按这个结构，别贴原始输出：

1. 现在有几个会话在跑、几个在等他回复
2. 每个活跃会话：项目名 + 正在做什么（最近一条动作）+ 已跑多久
3. 需要他决策的：问题原文 + 可选项
4. 失败/停下的：一句话原因

## 边界

- 只读 + 派活，**不删会话、不归档、不改 Codex 配置**；`archive`/`delete` 一律不做，除非用户明确要求。
- 不要擅自替用户回答 Codex 的提问——把选项呈给用户，由他决定。
- `codex app-server proxy` 在本机因 CLI 与桌面版版本不一致而不通，不要走那条路。
