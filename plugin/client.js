/**
 * Client half of codex-monitor.
 *
 * One sidebar entry (`sidebar.panellist`) plus one full page (`main`). The page is a
 * two-pane layout: sessions on the left, the selected session's conversation on the
 * right, with a composer that appends a turn to it.
 *
 * Both the sidebar badge and the page read one shared snapshot, so they cannot disagree.
 */
window.__ModuleLoader__.load({
  id: '@local/codex-monitor',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, useCallback } = React

    const NS = 'codex-monitor'
    // 记住上次打开的会话：关掉面板再打开应该回到原处，而不是跳回列表第一个。
    // 存 id 而不是下标——列表顺序会随活跃度变，下标第二天就指向别的会话了。
    const LAST_KEY = NS + '.lastSession'

    function readLastSession() {
      try {
        const raw = localStorage.getItem(LAST_KEY)
        return raw && raw.trim() ? raw : null
      } catch {
        // 隐私模式或存储被禁用时读不到，按没有处理。
        return null
      }
    }

    function writeLastSession(id) {
      try {
        if (id) localStorage.setItem(LAST_KEY, id)
        else localStorage.removeItem(LAST_KEY)
      } catch {
        // 存不下就算了，只是少个记忆功能，不该影响使用。
      }
    }
    // 每次请求带多少条对话。首屏和「向上滚加载更多」用同一个值：
    // 太小要滚好几次，太大就失去分页的意义（200 条约 500KB）。
    const TRANSCRIPT_PAGE = 12
    const PANEL_ID = 'codex-monitor'

    // ── copy ────────────────────────────────────────────────────────────────
    const zh = {
      'panel.label': 'Codex 监控',
      'panel.labelWaiting': 'Codex 监控（{n} 个等你回答）',
      'page.title': 'Codex 监控',
      'page.refresh': '刷新',
      'page.empty': '没读到 Codex 会话。请确认 ~/.codex 存在，且桌面版至少跑过一次。',
      'page.errorTitle': '读取 Codex 状态失败',
      'page.crashTitle': '这个面板出错了',
      'page.crashHint': '只是面板没画出来，会话还在 Codex 里，没有丢。点「重试」重画一遍。',
      'page.retry': '重试',
      'page.pythonMissing': '这台机器上找不到 python3。请把路径设到 CODEX_MONITOR_PYTHON 后重新加载插件。',
      'page.counts': '{total} 个会话 · {running} 正在跑 · {waiting} 等你回复',
      'page.updated': '更新于 {time}',
      'list.title': '会话',
      'list.pinned': '置顶',
      'list.groupBy': '分组方式',
      'list.byProject': '按项目',
      'list.byRecent': '按最近',
      'list.empty': '还没有会话',
      'list.show': '展开会话列表',
      'list.hide': '收起会话列表',
      'list.groupWaiting': '{n} 个等你回答',
      'list.groupRunning': '{n} 个正在跑',
      'list.showMore': '展开显示 {n} 个',
      'state.running': '正在跑',
      'state.waiting': '等你回答',
      'state.done': '已完成',
      'state.failed': '失败',
      'state.stopped': '已停下',
      'state.idle': '空闲',
      'row.model': '模型',
      'row.directory': '目录',
      'row.id': '会话',
      'row.started': '开始 {time}',
      'row.duration': '用时 {seconds}s',
      'row.timing': '计时中',
      'chat.placeholderPick': '从左边选一个会话，看它做到哪一步。',
      'chat.placeholderPickHint': '也可以直接在这里给它派活。',
      'chat.loading': '正在读取对话…',
      'chat.empty': '这个会话还没有内容。',
      'chat.error': '读不到这个会话：{error}',
      'chat.retry': '重试',
      'chat.you': '你',
      'chat.agent': 'Codex',
      'chat.askingYou': 'Codex 在等你回答',
      'chat.transcriptTruncated': '只显示最近 {n} 条。',
      'chat.actionRun': '共 {n} 步',
      'work.elapsed': '用时 {time}',
      'work.elapsedShort': '用时 {n} 秒',
      'work.steps': '{n} 步过程',
      'work.expand': '展开过程',
      'work.collapse': '收起过程',
      'reply.placeholder': '给这个 Codex 会话发消息…',
      'reply.send': '发送',
      'reply.sending': '发送中…',
      'reply.cancel': '取消',
      'reply.sent': '这条消息排队中，将在下一轮发出。',
      'reply.deliveryFailed': '这条没发出去：{error}。内容还在，可以再发一次。',
      'reply.deliveryFailedNoReason': '这条没发出去，原因未知。内容还在，可以再发一次。',
      'reply.failed': '投递失败：{error}',
      'reply.busy': '这个会话正被别的进程占着，这会儿发不进去。等它那一轮结束再发。',
      // 交给桌面端自己的队列：执行发生在原会话，节奏由桌面端决定。
      'reply.handedOver': '这条消息已交给 Codex 桌面端，排队中，将在下一轮发出。'
        + '回到原会话就能看到进度。',
      'reply.handedOverUncertain': '这条消息可能已经在排队，但未能确认。'
        + '请到原会话确认，不要重复发送。',
      // 附件：图会先传到插件自己的目录，再交给 Codex。两条投递路径不一样——
      // 自己投递能直接送图，交给桌面端排队只能送路径，所以回执分开写。
      'attach.add': '添加图片',
      'attach.remove': '移除这张图',
      'attach.uploading': '正在上传…',
      'attach.failed': '图片没传上去：{error}',
      'attach.handedOver': '图片已随消息交给桌面端（给的是本机路径，它会自己打开）。',
      'attach.defaultAsk': '请看这些图。',
      // 模型选择：模型和推理档位都由 Codex 自己记在会话上，插件只是替它下一道指令。
      'model.pick': '模型与推理档位',
      'model.choose': '选模型',
      'model.models': '模型',
      'model.effort': '推理档位',
      'model.failed': '拿不到模型列表：{error}',
      'model.loading': '正在读取模型列表…',
      'model.locked': '这个会话正开在 Codex 桌面端里，模型由它决定。'
        + '把那个会话关掉，就能在这里切模型。',
      'model.notApplied': '模型由 Codex 桌面端决定，这次选的没有生效。',
      'effort.low': '低',
      'effort.medium': '中',
      'effort.high': '高',
      'effort.xhigh': '很高',
      'effort.max': '最高',
      'effort.ultra': '极致',
      'chat.imageAlt': '用户附的图 {n}',
      // 对话里指向本机文件的链接：点开在面板里预览（截图、源码、目录）。
      'file.loading': '正在读取…',
      'file.error': '读不出来：{error}',
      'file.missing': '这个文件已经不在了（临时目录会被清掉）。',
      'file.denied': '这个路径不允许在这里预览。',
      'file.binary': '这个文件不能直接预览，大小 {size}。',
      'file.truncated': '文件很长，只显示了前面一部分。',
      'file.emptyDir': '空目录',
      'file.close': '关闭预览',
      'file.back': '上一级',
      'file.copyPath': '复制路径',
      'file.imageAlt': '图片预览',
      'file.zoomIn': '点一下看原尺寸',
      'file.zoomOut': '点一下看全图',
      'file.pdfLoading': '正在画第 {n} 页…',
      'file.pdfPage': '第 {n} / {total} 页',
      'file.pdfFailed': '这一页没画出来。',
      'file.preview': '文件预览',
      'file.htmlNote': '在只读沙箱里渲染，碰不到 DSH 页面。',
      'file.htmlDropped': '有 {n} 个外部文件没能内联，样式可能不全。',
      'reply.note': 'Enter 发送，Shift+Enter 换行。追加为新的一轮，不打断正在跑的任务。',
      'reply.options': 'Codex 给出的选项（点击填入，需你自己发送）：',
      'chat.copy': '复制',
      'chat.copied': '已复制',
      'changes.title': '已编辑 {count} 个文件',
      'changes.singleTitle': '已编辑 {name}',
      'changes.viewDiff': '查看 {name} 的改动',
      'changes.all': '全部 {count} 个文件',
      'changes.expandAria': '展开全部 {count} 个改动文件',
      'changes.collapseAria': '收起改动文件列表',
      'changes.collapse': '收起',
      'stats.counts': '{turns} 轮 {steps} 步',
      'stats.cacheHit': '缓存命中 {percent}%',
      'stats.context': '上下文占用 {percent}%',
      // DSH 的 formatMessageClock：当天只说时分，跨天补月日，跨年再补年份。
      'clock.md': '{m}月{d}日',
      'clock.ymd': '{y}年{m}月{d}日',
    }
    const en = {
      'panel.label': 'Codex monitor',
      'panel.labelWaiting': 'Codex monitor ({n} waiting)',
      'page.title': 'Codex monitor',
      'page.refresh': 'Refresh',
      'page.empty': 'No Codex sessions found. Check that ~/.codex exists and the desktop app has run at least once.',
      'page.errorTitle': 'Could not read Codex state',
      'page.crashTitle': 'This panel hit an error',
      'page.crashHint': 'Only the panel failed to render — your sessions are still in Codex. Tap Retry to redraw it.',
      'page.retry': 'Retry',
      'page.pythonMissing': 'python3 was not found. Set CODEX_MONITOR_PYTHON to its path and reload the plugin.',
      'page.counts': '{total} sessions · {running} running · {waiting} waiting',
      'page.updated': 'Updated {time}',
      'list.title': 'Sessions',
      'list.pinned': 'Pinned',
      'list.groupBy': 'Group by',
      'list.byProject': 'Project',
      'list.byRecent': 'Recent',
      'list.empty': 'No sessions yet',
      'list.show': 'Show session list',
      'list.hide': 'Hide session list',
      'list.groupWaiting': '{n} waiting',
      'list.groupRunning': '{n} running',
      'list.showMore': 'Show {n} more',
      'state.running': 'Running',
      'state.waiting': 'Waiting for you',
      'state.done': 'Done',
      'state.failed': 'Failed',
      'state.stopped': 'Stopped',
      'state.idle': 'Idle',
      'row.model': 'Model',
      'row.directory': 'Directory',
      'row.id': 'Session',
      'row.started': 'Started {time}',
      'row.duration': 'Took {seconds}s',
      'row.timing': 'Timing',
      'chat.placeholderPick': 'Pick a session on the left to see where it got to.',
      'chat.placeholderPickHint': 'You can also dispatch work to it from here.',
      'chat.loading': 'Reading the conversation…',
      'chat.empty': 'This session has no messages yet.',
      'chat.error': 'Could not read this session: {error}',
      'chat.retry': 'Retry',
      'chat.you': 'You',
      'chat.agent': 'Codex',
      'chat.askingYou': 'Codex is waiting for your answer',
      'chat.transcriptTruncated': 'Showing the latest {n} entries only.',
      'chat.actionRun': '{n} steps',
      'work.elapsed': 'Took {time}',
      'work.elapsedShort': 'Took {n}s',
      'work.steps': '{n} steps',
      'work.expand': 'Show work',
      'work.collapse': 'Hide work',
      'reply.placeholder': 'Message this Codex session…',
      'reply.send': 'Send',
      'reply.sending': 'Sending…',
      'reply.cancel': 'Cancel',
      'reply.sent': 'Queued; this message goes out on the next turn.',
      'reply.deliveryFailed': 'This did not go through: {error}. Your text is still here; send it again.',
      'reply.deliveryFailedNoReason': 'This did not go through, reason unknown. Your text is still here; send it again.',
      'reply.failed': 'Could not deliver: {error}',
      'reply.busy': 'Another process holds this session, so it cannot take the message now. Send again once that turn ends.',
      'reply.handedOver': 'Queued for Codex desktop; it goes out on the next turn.'
        + ' It will pick it up and run it in the original session, at its own pace.',
      'reply.handedOverUncertain': 'This message may already be queued, but that could not be confirmed.'
        + ' Check the original session before sending again.',
      'attach.add': 'Add images',
      'attach.remove': 'Remove this image',
      'attach.uploading': 'Uploading…',
      'attach.failed': 'Could not upload the image: {error}',
      'attach.handedOver': 'The image went with the message as a local path; Codex will open it itself.',
      'attach.defaultAsk': 'Take a look at these images.',
      'model.pick': 'Model and reasoning effort',
      'model.choose': 'Choose model',
      'model.models': 'Model',
      'model.effort': 'Reasoning effort',
      'model.failed': 'Could not load the model list: {error}',
      'model.loading': 'Loading the model list…',
      'model.locked': 'This session is open in Codex desktop, which owns the model. '
        + 'Close it there to switch models here.',
      'model.notApplied': 'Codex desktop owns the model, so this choice did not take effect.',
      'effort.low': 'Low',
      'effort.medium': 'Medium',
      'effort.high': 'High',
      'effort.xhigh': 'X-High',
      'effort.max': 'Max',
      'effort.ultra': 'Ultra',
      'chat.imageAlt': 'Attached image {n}',
      'file.loading': 'Loading…',
      'file.error': 'Could not read it: {error}',
      'file.missing': 'This file is gone (temp directories get cleaned up).',
      'file.denied': 'This path is not allowed in the preview.',
      'file.binary': 'This file cannot be previewed here ({size}).',
      'file.truncated': 'The file is long — only the beginning is shown.',
      'file.emptyDir': 'Empty directory',
      'file.close': 'Close preview',
      'file.back': 'Up',
      'file.copyPath': 'Copy path',
      'file.imageAlt': 'Image preview',
      'file.zoomIn': 'Tap for full size',
      'file.zoomOut': 'Tap to fit',
      'file.pdfLoading': 'Rendering page {n}…',
      'file.pdfPage': 'Page {n} / {total}',
      'file.pdfFailed': 'This page could not be rendered.',
      'file.preview': 'File preview',
      'file.htmlNote': 'Rendered in a read-only sandbox — it cannot touch the DSH page.',
      'file.htmlDropped': '{n} external file(s) could not be inlined, so styling may be incomplete.',
      'reply.note': 'Enter sends, Shift+Enter for a new line. Appends a new turn without interrupting running work.',
      'reply.options': 'Options Codex offered (click to fill in, you still send):',
      'chat.copy': 'Copy',
      'chat.copied': 'Copied',
      'changes.title': 'Edited {count} files',
      'changes.singleTitle': 'Edited {name}',
      'changes.viewDiff': 'View changes to {name}',
      'changes.all': 'All {count} files',
      'changes.expandAria': 'Show all {count} changed files',
      'changes.collapseAria': 'Collapse changed files',
      'changes.collapse': 'Collapse',
      'stats.counts': '{turns} turns · {steps} steps',
      'stats.cacheHit': 'Cache hit {percent}%',
      'stats.context': 'Context used {percent}%',
      'clock.md': '{m}/{d}',
      'clock.ymd': '{y}-{m}-{d}',
    }

    // ── transport ───────────────────────────────────────────────────────────
    // The shell may own a request carrier (desktop IPC); fall back to page fetch.
    const carrier = () => globalThis.__DSH_TRANSPORT__?.fetch ?? globalThis.fetch.bind(globalThis)

    async function call(method, path, body, signal) {
      const init = { method, signal, headers: { accept: 'application/json' } }
      if (body !== undefined) {
        init.headers['content-type'] = 'application/json'
        init.body = JSON.stringify(body)
      }
      const response = await carrier()(path, init)
      let payload = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      if (!response.ok || payload?.ok === false) {
        const error = payload?.error ?? `HTTP ${response.status}`
        const failure = new Error(error)
        failure.missingPython = response.status === 503
        // 会话被别的进程占着（通常是在 Codex 桌面端里开着），不是错误而是状态。
        failure.threadBusy = payload?.busy === true || response.status === 409
        throw failure
      }
      return payload
    }

    // ── shared snapshot ─────────────────────────────────────────────────────
    function createMonitor() {
      let snapshot = { phase: 'loading', data: null, error: null, missingPython: false }
      const listeners = new Set()
      let pageMounted = 0
      return {
        get: () => snapshot,
        set(next) {
          snapshot = next
          listeners.forEach((listener) => listener())
        },
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        mountPage() {
          pageMounted += 1
          return () => {
            pageMounted -= 1
          }
        },
        busy: () => pageMounted > 0,
      }
    }

    const monitor = createMonitor()

    function useSnapshot() {
      return useSyncExternalStore(monitor.subscribe, monitor.get, monitor.get)
    }

    // ── formatting ──────────────────────────────────────────────────────────
    const pad = (n) => String(n).padStart(2, '0')
    const clock = (seconds) => {
      if (!seconds) return '--:--'
      const d = new Date(seconds * 1000)
      return `${pad(d.getHours())}:${pad(d.getMinutes())}`
    }
    /** DSH 的 formatMessageClock：当天只写时分；跨天补「M月D日」；跨年再补年份。
        会话里的消息动辄隔天，只写 16:40 会看不出是哪天。 */
    const messageClock = (seconds, t, now = Date.now()) => {
      if (!seconds) return '--:--'
      const d = new Date(seconds * 1000)
      const n = new Date(now)
      const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
      if (d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()) {
        return hm
      }
      const params = { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() }
      return `${d.getFullYear() === n.getFullYear() ? t('clock.md', params) : t('clock.ymd', params)} ${hm}`
    }
    /** 时长照 Codex 的写法：「6分钟29秒」。不足一分钟只说秒。 */
    const elapsed = (ms) => {
      if (!ms || ms < 0) return null
      const total = Math.round(ms / 1000)
      if (total < 60) return `${total} 秒`
      const m = Math.floor(total / 60)
      const s = total % 60
      return s === 0 ? `${m} 分钟` : `${m} 分钟 ${s} 秒`
    }
    /** 文件大小：预览层的目录列表和「不能预览」的提示里用。 */
    const humanSize = (bytes) => {
      const n = Number(bytes) || 0
      if (n < 1024) return `${n} B`
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`
      return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`
    }
    /** 文件名的最后一段，用于「已编辑 xxx」和「查看 xxx 的改动」。 */
    const baseName = (path) => {
      const clean = String(path || '')
      const cut = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
      return cut >= 0 ? clean.slice(cut + 1) : clean
    }
    /**
     * 逐文件那一行显示的是「相对路径」：Codex 记的是绝对路径，整条太长，
     * 前面一截被省略号吃掉就看不到文件名了。这里砍掉公共前缀之外的部分，
     * 保留最后三段（包名/目录/文件），够定位又不至于溢出。
     */
    const shortPath = (path) => {
      const parts = String(path || '').split(/[\\/]+/).filter(Boolean)
      if (parts.length <= 3) return parts.join('/')
      return '…/' + parts.slice(-3).join('/')
    }
    // DSH 显示的是相对工作区的完整路径（resolveWorkspacePath 的结果），靠 CSS 末尾省略。
    // Codex 的 fileChange 给的是绝对路径，所以能落到 cwd 下面就先去掉前缀；
    // 落到外面的（跨仓库改动）保留末尾几段，免得被截掉文件名。
    const displayPath = (cwd, path) => {
      const p = String(path || '')
      const root = String(cwd || '').replace(/[\\/]+$/, '')
      if (root && (p === root || p.startsWith(root + '/'))) {
        return p === root ? '' : p.slice(root.length + 1)
      }
      return p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) ? shortPath(p) : p
    }
    const STATE_TOKEN = {
      running: 'business',
      waiting: 'warn',
      done: 'success',
      failed: 'error',
      stopped: 'idle',
    }
    /**
     * Token 数照 DSH 的 formatTokens 写：不到 1000 给原数，不到一百万给 K，
     * 再往上给 M。K/M 那一档小于 100 保留一位小数（33.2M），否则取整。
     */
    const formatTokens = (value) => {
      const n = Number(value) || 0
      const scaled = (c) => (c >= 100 ? String(Math.round(c)) : String(Math.round(c * 10) / 10))
      if (n < 1000) return String(n)
      if (n < 1e6) return `${scaled(n / 1000)}K`
      return `${scaled(n / 1e6)}M`
    }

    /**
     * 渲染层不假设任何字段的类型。后端是我们自己写的，但 Codex 的 JSONL 格式会变、
     * 请求也可能只回来一半；以前只要有一个字段形状不对，宿主那棵树就会整棵被拆掉，
     * 表现是整页白屏，只能重新连接。所有从网络来的数据都先过这一层。
     */
    const asArray = (value) => (Array.isArray(value) ? value : [])
    const asObjects = (value) => asArray(value).filter((item) => item !== null && typeof item === 'object')
    const asText = (value) => {
      if (typeof value === 'string') return value
      if (value === null || value === undefined) return ''
      return String(value)
    }
    const asNumber = (value) => {
      const n = Number(value)
      return Number.isFinite(n) ? n : 0
    }

    // ── styles ──────────────────────────────────────────────────────────────
    const CSS = `
.cxm-page{height:100%;display:flex;overflow:hidden;box-sizing:border-box;
  background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);
  font-size:var(--dsh-content-font-size,14px)}

/* 会话列表放在右边，对话在左：DSH 自己的侧栏和它的开关都在左边，列表再挤左边，
   两个「开合侧栏」的按钮就挨在一起，点哪个都容易点错。 */
.cxm-page > .cxm-chat-pane{order:1}
.cxm-page > .cxm-list-pane{order:2}
/* right: session list
   Row metrics are taken from DSH's own workspace tree
   (dsh-client-ui-workspace: .sessionRow / .projectRow) rather than invented, so the
   list reads as part of the host UI: 32px session rows, 34px project rows, a 16x20
   icon slot, 12px row padding, 6px icon-to-label gap, and 12px per nesting level. */
.cxm-list-pane{flex:none;width:clamp(240px,30%,360px);display:flex;flex-direction:column;
  min-height:0;border-left:1px solid var(--dsw-alias-border-l3);
  transition:width .18s var(--ds-ease-in-out)}
/* 收起时列表整个让位给对话：不是折叠成窄条，因为窄条在手机上仍然占地方，
   而且没有能表达会话内容的宽度。 */
.cxm-list-pane[data-open='false']{display:none}

/* 列表开合开关：在对话区标题栏右侧，挨着列表那一侧，收起后仍然能看见它，
   否则就找不回来了。 */
.cxm-list-toggle{flex:none;display:inline-flex;align-items:center;justify-content:center;
  width:28px;height:28px;padding:0;border:0;border-radius:var(--dsw-radius-sm);
  background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer}
.cxm-list-toggle:hover{background:var(--dsw-alias-interactive-bg-hover);
  color:var(--dsw-alias-label-primary)}
.cxm-list-toggle:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset:-2px}
/* 空态也要能开列表，所以标题栏独立于是否选中会话存在。 */
.cxm-chat-top{flex:none;display:flex;align-items:center;justify-content:flex-end;gap:8px;
  padding:calc(14px + var(--dsh-frame-top-clearance,0px)) 24px 0}
.cxm-list-head{padding:calc(20px + var(--dsh-frame-top-clearance,0px)) 14px 10px}
/* DSH 的侧栏标题行是 flex-start + gap，动作紧跟在标题后面，
   不是撑到最右边（space-between）。标题短的时候那样会空出一大片。 */
.cxm-list-title{margin:0;font-size:14px;font-weight:500;display:flex;align-items:center;
  gap:6px;justify-content:flex-start}
/* 分组切换：两个小段，选中的那个用浅底强调。 */
.cxm-seg{display:inline-flex;align-items:center;gap:2px;margin-left:auto;flex:none;
  padding:2px;border-radius:var(--dsw-radius-sm);
  background:var(--dsw-alias-interactive-bg-hover)}
.cxm-seg-btn{border:0;background:none;cursor:pointer;font-family:inherit;
  font-size:11px;line-height:16px;padding:2px 6px;border-radius:var(--dsw-radius-xs);
  color:var(--dsw-alias-label-tertiary);transition:background-color .1s,color .1s}
.cxm-seg-btn[data-active='true']{background:var(--dsw-alias-bg-base);
  color:var(--dsw-alias-label-primary)}
.cxm-seg-btn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset:1px}
.cxm-list-counts{color:var(--dsw-alias-label-tertiary);font-size:12px;margin-top:4px;
  line-height:20px}
.cxm-list-body{flex:1;min-height:0;overflow:auto;padding:0 8px 16px;display:flex;
  flex-direction:column}

/* Shared row geometry: one line, icon slot, ellipsised title. */
.cxm-row,.cxm-group-head,.cxm-group-more{display:flex;align-items:center;
  box-sizing:border-box;width:100%;text-align:left;border:0;font-family:inherit;
  background:transparent;cursor:pointer;color:var(--dsw-alias-label-primary);
  border-radius:var(--dsw-radius-md);padding:0 8px;gap:var(--dsh-sidebar-label-gap,6px)}
.cxm-row:hover,.cxm-group-head:hover,.cxm-group-more:hover{
  background:var(--dsw-alias-interactive-bg-hover)}
.cxm-row[data-selected='true']{background:var(--dsw-alias-interactive-bg-hover)}
.cxm-row:focus-visible,.cxm-group-head:focus-visible,.cxm-group-more:focus-visible{
  outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);outline-offset:-2px}

/* session row: 32px, indented one level under its project */
.cxm-row{height:32px;padding-inline-start:calc(12px + 12px)}
.cxm-slot{width:16px;height:20px;flex:none;display:inline-flex;align-items:center;
  justify-content:center;color:var(--dsw-alias-label-tertiary)}
.cxm-dot{width:6px;height:6px;border-radius:50%;flex:none}
.cxm-row-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;
  white-space:nowrap;font-size:14px;line-height:20px}
.cxm-row-time{flex:none;font-variant-numeric:tabular-nums;
  color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:20px}
/* A session that waits on the user is the one thing worth breaking the one-line
   rhythm for, so it carries the question as a second line. */
.cxm-row[data-waiting='true']{height:auto;min-height:32px;padding-block:6px;
  flex-wrap:wrap;align-items:flex-start}
.cxm-row[data-waiting='true'] .cxm-slot{margin-top:6px}
.cxm-row[data-waiting='true'] .cxm-row-name{white-space:normal;overflow:visible}
.cxm-row-ask{flex:1 0 100%;color:var(--dsw-alias-state-warn-label);font-size:12px;
  line-height:18px;padding-left:calc(16px + var(--dsh-sidebar-label-gap,6px));
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}

/* project row: 34px, folder glyph that turns into a chevron on hover, as in DSH */
.cxm-group-head{height:34px;color:var(--dsw-alias-label-secondary);margin-top:6px}
.cxm-group-slot{width:16px;height:20px;flex:none;display:inline-flex;align-items:center;
  justify-content:center;color:var(--dsw-alias-label-tertiary)}
/* 箭头画的是「指向右」的形状；DSH 用旋转来表达开合：
   收起时指右，展开时转 90° 指下。旋转放在内层 svg 上，避免影响布局。 */
.cxm-group-chevron{display:none;align-items:center;justify-content:center}
.cxm-group-chevron svg{transition:transform .15s var(--ds-ease-in-out)}
.cxm-group-head[data-collapsed='true'] .cxm-group-chevron svg{transform:rotate(0deg)}
.cxm-group-head[data-collapsed='false'] .cxm-group-chevron svg{transform:rotate(90deg)}
.cxm-group-head:hover .cxm-group-folder{display:none}
.cxm-group-head:hover .cxm-group-chevron{display:inline-flex}
.cxm-group-head[data-collapsed='true'] .cxm-group-folder{display:none}
.cxm-group-head[data-collapsed='true'] .cxm-group-chevron{display:inline-flex}
.cxm-group-name{min-width:0;flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;
  white-space:nowrap;font-size:14px;line-height:20px;font-weight:400}
/* The name outranks the badge: a truncated project name defeats the grouping, so
   the badge shrinks to nothing when space runs out. */
.cxm-group-head .cxm-chip{flex:0 1 auto;min-width:0;overflow:hidden}
.cxm-group-count{flex:none;font-variant-numeric:tabular-nums;
  color:var(--dsw-alias-label-caption);font-size:12px;line-height:20px}
.cxm-group-more{height:28px;padding-inline-start:calc(12px + 12px + 16px + 6px);
  color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:20px}

.cxm-chip{font-size:10px;padding:1px 6px;border-radius:999px;white-space:nowrap;flex:none;
  line-height:1.7;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.cxm-chip[data-tone='warn']{background:var(--dsw-alias-state-warn-tertiary);
  color:var(--dsw-alias-state-warn-label)}
.cxm-chip[data-tone='business']{background:var(--dsw-alias-state-business-tertiary);
  color:var(--dsw-alias-state-business-primary)}

/* right: conversation */
.cxm-chat-pane{flex:1;min-width:0;display:flex;flex-direction:column;min-height:0;
  background:var(--dsw-alias-bg-base)}
/* 标题行只有一行标题，水平居中；状态药丸和开合按钮绝对定位靠右，不参与居中，
   标题再长也不会把它们挤走。上下留白对称，绝对定位的那一列才和标题同一水平线。 */
.cxm-chat-head{flex:none;position:relative;display:flex;align-items:center;justify-content:center;
  padding:calc(14px + var(--dsh-frame-top-clearance,0px)) 24px}
.cxm-chat-titles{min-width:0;flex:1;text-align:center;padding:0 84px}
.cxm-chat-name{margin:0;font-size:15px;font-weight:500;line-height:22px;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cxm-chat-side{position:absolute;right:24px;top:0;bottom:0;display:flex;
  align-items:center;gap:8px}

/* Transcript follows the native conversation rhythm: one centred column, a 16px
   flow gap, and no bubble around assistant text. */
/* 容器本身不设 smooth。DSH 也是 scroll-behavior:auto，平滑只在需要时由 JS
   显式指定。全局开 smooth 会让「切会话时贴到底部」这个赋值也变成动画，
   看起来就是打开会话先滚一遍。 */
.cxm-transcript{flex:1;min-height:0;overflow:auto;box-sizing:border-box;
  padding:16px 24px 8px;display:flex;flex-direction:column;
  /* 顶到边上再往下拉时，别让浏览器把它当成「下拉刷新整页」——那一下的
     手势我们自己用来取更早的一页。 */
  overscroll-behavior:contain}
.cxm-flow{width:100%;max-width:min(100%,920px);margin:0 auto;display:flex;
  flex-direction:column;gap:12px;min-width:0}

/* user: right-aligned bubble, deepseek-tinted */
.cxm-msg[data-role='user']{display:flex;flex-direction:column;align-items:flex-end;gap:6px;
  min-width:0}
.cxm-msg[data-role='user'] .cxm-bubble{
  max-width:min(calc(min(100%,920px) * .702),82%);border-radius:var(--dsw-radius-xl);
  background:var(--dsw-specific-bubble);color:var(--dsw-alias-label-primary);
  padding:10px 16px;font-size:var(--dsh-content-font-size,14px);
  line-height:calc(22px + var(--dsh-content-font-delta,0px));white-space:pre-wrap;
  overflow-wrap:anywhere}

/* assistant: plain flowing text, no chrome。12px 是 DSH 聊天流里相邻两行的
   间距（ChatView 的 --dsh-chat-flow-gap，实测 12px）；答复尾巴那排操作再自带
   4px（见 .cxm-actions），合起来 16px，和 DSH turn-tail 的实测偏移一致。 */
.cxm-msg[data-role='agent']{display:flex;flex-direction:column;gap:12px;min-width:0}
.cxm-msg[data-role='agent']+.cxm-action,.cxm-action+.cxm-action{margin-top:-4px}
.cxm-msg[data-role='agent'] .cxm-bubble{
  max-width:100%;color:var(--dsw-alias-label-primary);
  font-size:var(--dsh-content-font-size,14px);
  line-height:calc(24px + var(--dsh-content-font-delta,0px));
  white-space:pre-wrap;overflow-wrap:anywhere;padding:0;background:none;border:0}

/* Markdown inside a reply. Every metric here is copied from DSH's own
   AssistantMarkdown.module.css (._markdown_13jw0_5 / ._tableScroll_13jw0_199) so a
   Codex reply and a DSH reply read identically: same heading ladder, same 16px
   paragraph rhythm, same inline-code chip, same table paddings. */
.cxm-md{min-width:0;overflow-wrap:anywhere;font:var(--dsw-font-markdown-base);
  color:var(--dsw-alias-label-primary)}
.cxm-md-p{margin:16px 0}
/* DSH collapses the first and last margin inside a message, so a reply never
   starts with a gap above its first line. */
.cxm-md>*:first-child,.cxm-md>p:first-child{margin-top:0 !important}
.cxm-md>*:last-child,.cxm-md>p:last-child{margin-bottom:0 !important}

.cxm-md-h{color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family)}
.cxm-md-h1{margin:32px 0 16px;font:var(--dsw-font-markdown-h1)}
.cxm-md-h2{margin:32px 0 16px;font:var(--dsw-font-markdown-h2)}
.cxm-md-h3{margin:32px 0 16px;font:var(--dsw-font-markdown-h3)}
.cxm-md-h4{margin:16px 0;font:var(--dsw-font-markdown-h4)}
.cxm-md-h5,.cxm-md-h6{margin:16px 0;font:var(--dsw-font-markdown-base-strong)}
.cxm-md-h strong{font-weight:inherit}
/* A heading that introduces a list sits closer to it, as in DSH. */
.cxm-md-h4:has(+.cxm-md-list),.cxm-md-h5:has(+.cxm-md-list),
.cxm-md-h6:has(+.cxm-md-list){margin-bottom:8px}
.cxm-md-h4+.cxm-md-list,.cxm-md-h5+.cxm-md-list,.cxm-md-h6+.cxm-md-list{margin-top:8px}

.cxm-md-code{display:inline-flex;align-items:center;box-sizing:border-box;
  font:var(--dsw-font-markdown-code);font-family:var(--ds-font-family-code);
  font-size:.875em !important;background-color:var(--dsw-alias-markdown-inline-code);
  border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);
  padding:0 5px;overflow-wrap:anywhere}
.cxm-md-pre{box-sizing:border-box;margin:16px 0;padding:10px 12px;overflow:auto;
  font-family:var(--ds-font-family-code);background:var(--dsw-alias-markdown-code-block);
  border-radius:var(--dsw-radius-md);border:.5px solid var(--dsw-alias-border-l1);
  max-width:100%}
.cxm-md-pre code{font:var(--dsw-font-markdown-code-block);white-space:pre;
  color:var(--dsw-alias-label-primary)}

.cxm-md-link{color:var(--dsw-alias-link);font-weight:500;text-decoration:none}
@media (hover:hover){
  .cxm-md-link:hover{text-decoration:underline dotted var(--dsw-alias-link);
    text-underline-offset:3px}
}
/* 指向本机文件的链接是 <button>（点了开预览层，不能是 <a>——浏览器打不开
   file:// 路径），所以要把按钮自带的外观全清掉，只留下正文里一段链接的样子。 */
button.cxm-md-file{display:inline;border:0;background:none;padding:0;margin:0;
  font:inherit;font-weight:500;color:var(--dsw-alias-link);cursor:pointer;
  text-align:inherit;text-decoration:none;border-radius:2px}
@media (hover:hover){
  button.cxm-md-file:hover{text-decoration:underline dotted var(--dsw-alias-link);
    text-underline-offset:3px}
}
button.cxm-md-file:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset:2px}

.cxm-md-list{margin:16px 0;padding-left:18px}
.cxm-md-list li{min-width:0}
.cxm-md-list li:not(:first-child){margin-top:6px}
.cxm-md-list li>:where(.cxm-md-list){margin-top:4px}
.cxm-md-list li::marker{line-height:24px;color:var(--dsw-alias-label-secondary)}
.cxm-md-list .cxm-md-list{margin:4px 0 0}
/* Nested ordered lists use inside markers in DSH so the numbers line up under
   the parent bullet instead of hanging off the edge. */
.cxm-md-list ol.cxm-md-list{list-style-position:inside;padding-left:0}
.cxm-md-list li>.cxm-md-p{margin:8px 0}
.cxm-md-list li>*:first-child{margin-top:0}

.cxm-md-quote{margin:16px 0 0;padding-left:14px;
  border-left:2px solid var(--dsw-alias-label-caption)}
.cxm-md-hr{display:block;border:none;height:.5px;margin:32px 0;
  background:var(--dsw-alias-border-l2)}

/* Tables scroll horizontally and size to content, exactly like DSH: no outer
   card, no zebra fill, just hairline row separators and trimmed edge cells. */
.cxm-md-table-wrap{margin:16px 0;max-width:100%;overflow-x:auto;
  overscroll-behavior-x:contain}
.cxm-md-table{border-collapse:collapse;width:max-content;max-width:max-content}
.cxm-md-table th{text-align:start;padding:10px 16px;border-top:none;
  border-bottom:.5px solid var(--dsw-alias-border-l3);
  font:var(--dsw-font-markdown-table-head);max-width:min(30vw,320px);min-width:100px}
.cxm-md-table td{padding:10px 16px;
  border-bottom:.5px solid var(--dsw-alias-border-l2);
  font:var(--dsw-font-markdown-table);max-width:min(30vw,320px);min-width:100px}
.cxm-md-table th:first-child,.cxm-md-table td:first-child{padding-left:0}
.cxm-md-table td:last-child{padding-right:0}
.cxm-md-table code{font-size:11px}

/* 用户消息下面那行时间：DSH 用 MessageIconActions 的 .timeStart，
   次要字号 + 三级灰，不是更小号的 caption。 */
.cxm-stamp{color:var(--dsw-alias-label-tertiary);
  font-size:var(--dsh-content-font-size-secondary,13px);
  line-height:calc(24px + var(--dsh-content-font-delta,0px));
  white-space:nowrap;font-variant-numeric:tabular-nums}

/* 答复末尾那排操作：DSH 的 MessageIconActions。28px 的方形点击区、无边框、
   平时透明，hover 才出浅底；图标 17px（data-clock=end 那一档），行高按字号
   增量走。右边跟着这条消息的结束时间，比正文小一号。上边距只补 4px（父级
   12px 流间距 + 4px = DSH turn-tail 的 16px 偏移）；左移 6px 让复制图标和
   正文左边缘对齐，同样是 DSH .actions 自带的偏移。 */
.cxm-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;
  height:calc(28px + var(--dsh-content-font-delta,0px));
  margin-top:4px;margin-left:-6px}
.cxm-actions-end{display:inline-flex;align-items:center;gap:8px;min-width:0;
  margin-left:8px;color:var(--dsw-alias-label-tertiary)}
.cxm-action-btn{display:inline-flex;align-items:center;justify-content:center;
  width:calc(28px + var(--dsh-content-font-delta,0px));
  height:calc(28px + var(--dsh-content-font-delta,0px));
  padding:6px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;
  color:var(--dsw-alias-label-tertiary);cursor:pointer;font-family:inherit}
.cxm-action-btn svg{width:calc(17px + var(--dsh-content-font-delta,0px));
  height:calc(17px + var(--dsh-content-font-delta,0px));display:block}
@media (hover:hover){
  .cxm-action-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);
    color:var(--dsw-alias-label-secondary)}
}
.cxm-action-btn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset:-2px}
.cxm-action-btn:disabled{cursor:default;opacity:.4}
.cxm-action-clock{font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);
  line-height:calc(24px + var(--dsh-content-font-delta,0px));
  color:inherit;white-space:nowrap;font-variant-numeric:tabular-nums}

/* 已编辑文件卡片：DSH 的 ChangedFiles。圆角 lg、0.5px 描边、layer-1 底色；
   头部 60px 高，40px 图标方块 + 标题 + 增删统计；展开后逐文件一行。 */
.cxm-files{--cxm-changes-fill:var(--dsw-alias-card-fill);
  --cxm-changes-hover:var(--dsw-alias-card-fill-hover);
  display:flex;flex-direction:column;min-width:0;margin-top:4px;overflow:hidden;
  border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);
  background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
.cxm-files[data-single='true']{border-color:var(--dsw-alias-border-l1)}
.cxm-files-head{display:flex;align-items:center;gap:10px;box-sizing:border-box;
  width:100%;min-width:0;height:60px;margin:0;padding:8px 10px;border:0;
  background:var(--cxm-changes-fill);color:inherit;font:inherit;text-align:left}
button.cxm-files-head{cursor:pointer;transition:background-color .12s ease}
@media (hover:hover){
  button.cxm-files-head:hover:not(:disabled){background:var(--cxm-changes-hover)}
}
button.cxm-files-head:focus-visible{outline:none;
  box-shadow:inset 0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}
.cxm-files-tile{display:grid;flex:none;place-items:center;box-sizing:border-box;
  width:40px;height:40px;border:.5px solid var(--dsw-alias-border-l1);
  border-radius:10px;background:var(--dsw-alias-card-tile-fill);
  /* DSH 的 FileTypeIcon(kind="code") 恒用 deepseek-500，不随主题换成 400。 */
  color:var(--dsw-static-deepseek-500)}
.cxm-files-titles{display:flex;flex:1;flex-direction:column;min-width:0}
.cxm-files-title{overflow:hidden;font-size:13px;font-weight:500;line-height:20px;
  text-overflow:ellipsis;white-space:nowrap}
.cxm-files-stat{display:inline-flex;font-size:10px;line-height:16px;
  color:var(--dsw-alias-label-tertiary)}
.cxm-files-counts{display:inline-flex;gap:6px;font-family:var(--ds-font-family-code)}
.cxm-files-added{color:var(--dsw-alias-state-success-primary)}
.cxm-files-deleted{color:var(--dsw-alias-state-error-primary)}
.cxm-files-list{margin:0;padding:0;list-style:none;
  border-top:.5px solid var(--dsw-alias-border-l2)}
.cxm-files-row{display:flex;align-items:center;justify-content:space-between;gap:10px;
  box-sizing:border-box;width:100%;min-width:0;min-height:24px;margin:0;
  padding:7px 18px 7px 14px;border:0;background:transparent;
  color:var(--dsw-alias-label-tertiary);cursor:default;
  font-family:var(--ds-font-family-code);font-size:11px;line-height:18px;text-align:left}
@media (hover:hover){
  .cxm-files-row:hover{background:var(--cxm-changes-hover)}
}
.cxm-files-path{min-width:0;overflow:hidden;font-family:var(--dsw-font-family);
  font-size:12px;text-overflow:ellipsis;white-space:nowrap}
.cxm-files-rowcounts{display:inline-flex;flex:none;gap:6px;white-space:nowrap;
  color:var(--dsw-alias-label-tertiary)}
.cxm-files-toggle{display:inline-flex;align-items:center;justify-content:flex-start;
  gap:4px;box-sizing:border-box;width:100%;margin:0;padding:10px 18px 10px 14px;
  border:0;background:transparent;color:var(--dsw-alias-label-tertiary);
  cursor:pointer;font:inherit;font-size:12px;line-height:18px;text-align:left}
.cxm-files-toggle svg{flex:none;width:14px;height:14px}
@media (hover:hover){
  .cxm-files-toggle:hover{color:var(--dsw-alias-label-secondary)}
}
@media (pointer:coarse){
  .cxm-files-row,.cxm-files-toggle{min-height:44px}
}

/* 自己刚发出去的消息：先上屏，旁边挂一个状态。转圈 = 还没等到 Codex 的回应，
   红色叹号 = 这条根本没发出去。和 DSH 的 pending echo 一样是普通用户气泡，
   只是多一个角标，不额外加框、不加底色。 */
.cxm-msg[data-echo='true'] .cxm-bubble{opacity:.72}
.cxm-msg[data-echo='failed'] .cxm-bubble{opacity:.72}
.cxm-echo-mark{display:inline-flex;align-items:center;justify-content:center;
  width:16px;height:16px;flex:none;color:var(--dsw-alias-label-caption)}
.cxm-msg[data-echo='failed'] .cxm-echo-mark{color:var(--dsw-alias-state-error-primary)}
.cxm-echo-row{display:flex;align-items:center;gap:6px;min-width:0}

/* action: a quiet disclosure-style row, like a tool line in the native flow */
/* 中间过程折叠块 = DSH 的 ReasoningRow：折叠时只有一行，标题 + 圆点分隔符 +
   摘要，展开后正文缩进在标题下面。标题走次要字号，不是更小的 caption。 */
.cxm-work{display:flex;flex-direction:column;min-width:0}
.cxm-work:not([data-open='true']){height:calc(24px + var(--dsh-content-font-delta,0px))}
.cxm-work-head{display:flex;align-items:center;align-self:stretch;min-width:0;
  border:0;background:none;padding:0;cursor:pointer;text-align:start;
  color:var(--dsw-alias-label-tertiary);font-family:inherit;
  font-size:var(--dsh-content-font-size-secondary,13px);
  line-height:calc(24px + var(--dsh-content-font-delta,0px));
  border-radius:var(--dsw-radius-sm)}
.cxm-work-head:hover{color:var(--dsw-alias-label-secondary)}
.cxm-work-head:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset:2px}
.cxm-work-time{flex:none;font-weight:400;white-space:nowrap}
.cxm-work-chevron{display:inline-flex;flex:none;margin-left:2px;
  transition:transform .15s var(--ds-ease-in-out)}
.cxm-work[data-open='true'] .cxm-work-chevron{transform:rotate(90deg)}
.cxm-work-body{display:flex;flex-direction:column;gap:6px;
  padding:4px 0 4px calc(22px + var(--dsh-content-font-delta,0px));min-width:0}
/* 展开后里面的阶段性说明用次要色，和最终答复区分开。 */
.cxm-work-say{color:var(--dsw-alias-label-secondary);
  font-size:var(--dsh-content-font-size,14px);
  line-height:calc(22px + var(--dsh-content-font-delta,0px));
  overflow-wrap:anywhere;min-width:0}
.cxm-action{display:flex;gap:8px;align-items:baseline;min-width:0;
  color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.cxm-action b{font-weight:400;color:var(--dsw-alias-label-tertiary);flex:none}
.cxm-action .cxm-cmd{font:var(--dsw-font-markdown-code-block-small);
  color:var(--dsw-alias-label-secondary);min-width:0;overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap;background:var(--dsw-alias-markdown-code-block);
  border-radius:var(--dsw-radius-sm);padding:1px 6px}
.cxm-run{flex:none;padding:0 6px;border-radius:999px;font-size:11px;line-height:18px;
  background:var(--dsw-alias-markdown-code-block);color:var(--dsw-alias-label-tertiary)}

/* question card: native warning surface, not a chat bubble */
.cxm-ask-block{border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);
  padding:12px 16px;background:var(--dsw-alias-markdown-code-block);
  min-width:0;max-width:min(calc(min(100%,920px) * .78),92%);align-self:flex-start}
.cxm-ask-title{color:var(--dsw-alias-state-warn-label);font-size:12px;line-height:18px;
  font-weight:500;margin-bottom:6px}
.cxm-ask-q{font-size:var(--dsh-content-font-size,14px);
  line-height:calc(22px + var(--dsh-content-font-delta,0px));
  color:var(--dsw-alias-label-primary)}
.cxm-ask-opts{display:flex;flex-direction:column;gap:6px;margin-top:10px}
.cxm-opt{text-align:left;border:.5px solid var(--dsw-alias-border-l2);background:none;
  color:var(--dsw-alias-label-secondary);border-radius:var(--dsw-radius-sm);
  padding:6px 12px;font-size:13px;line-height:20px;cursor:pointer;font-family:inherit}
.cxm-opt[data-picked='true']{border-color:var(--dsw-alias-brand-primary);
  color:var(--dsw-alias-label-primary)}

/* composer: same centred column as the transcript, no full-width bar */
/* box-sizing 必须写：width:100% 再叠左右 padding，不加 border-box 总宽会超出容器，
   右侧被裁掉一截（发送键和卡片右边框都会缺）。 */
.cxm-composer{flex:none;display:flex;flex-direction:column;gap:6px;box-sizing:border-box;
  width:100%;max-width:min(100%,920px);margin:0 auto;padding:8px 24px 20px}
.cxm-opts{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.cxm-opts-label{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;flex:none}
/* 输入卡片照抄 DSH 的 .uV2eYG_card：28px 圆角、input-major 底色、soft elevation，
   内部纵向排「文本区 + 底部按钮行」。之前把按钮和 textarea 并排放在描边盒子里，
   和 DSH 的结构不一样。 */
.cxm-opt:disabled{opacity:.5;cursor:not-allowed}
/* 用户附的图：和 DSH 的附件缩略图同尺寸（64×64，radius-xl），点开看大图。
   一张 2MB 的截图直接铺满气泡会把整段对话压垮，缩略图更接近桌面端的做法。 */
/* 对话里的图要看得清内容，所以给一个高度上限、宽度自适应，而不是裁成方块：
   object-fit:cover 会把截图上下切掉，用户贴图正是为了看全貌。 */
.cxm-shot{max-width:100%;max-height:220px;width:auto;height:auto;display:block;
  border-radius:var(--dsw-radius-lg);cursor:zoom-in;
  border:.5px solid var(--dsw-alias-border-l2-darkmode-thin);
  background:var(--dsw-alias-interactive-bg-hover)}
.cxm-shots{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;max-width:100%}
.cxm-shot:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset:1px}
/* 全屏看图：铺满视口，点任意处或 Esc 关掉。 */
.cxm-md-img{display:block;max-width:100%;height:auto;margin:8px 0;
  border-radius:var(--dsw-radius-lg,16px);cursor:zoom-in;
  border:1px solid var(--dsw-alias-border-l2-darkmode-thin)}
.cxm-md-img-missing{color:var(--dsw-alias-label-tertiary);font-size:13px}
.cxm-zoom{position:fixed;inset:0;z-index:2147483000;display:flex;
  align-items:center;justify-content:center;padding:32px;cursor:zoom-out;
  background:rgba(0,0,0,.72);backdrop-filter:blur(2px)}
.cxm-zoom-img{max-width:100%;max-height:100%;object-fit:contain;display:block;
  border-radius:var(--dsw-radius-md);box-shadow:var(--dsw-elevation-soft)}
.cxm-zoom:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset:-4px}
/* 本机文件的预览层：铺满面板，顶上一条「文件名 + 路径 + 关闭」，下面滚内容。
   手机上它就是全屏页——截图的细节只有铺满才看得清。z-index 压过看图层。 */
.cxm-preview{position:fixed;inset:0;z-index:2147483001;display:flex;flex-direction:column;
  background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
/* 宿主在窄屏上有一条兜底规则：没有「标题栏 + 关闭按钮」结构的 aria-modal 会被收窄
   32px（max-width:calc(100vw - 32px) !important，见 dsh 的 modal css）。这个预览
   是全屏层、不是浮起来的卡片，必须顶掉它——否则右边会漏出一条底下的对话。 */
.cxm-page .cxm-preview[role='dialog'][aria-modal='true']{max-width:none !important}
.cxm-preview:focus-visible{outline:none}
.cxm-preview-head{flex:none;display:flex;align-items:center;gap:8px;
  padding:10px 14px;border-bottom:1px solid var(--dsw-alias-border-l2-darkmode-thin)}
.cxm-preview-titles{display:flex;flex-direction:column;gap:2px;min-width:0}
.cxm-preview-name{font-size:14px;line-height:20px;font-weight:600;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 路径一行放不下：让它折成两行，比砍掉尾巴有用——砍掉的正好是目录和文件名。 */
.cxm-preview-path{font-size:12px;line-height:16px;color:var(--dsw-alias-label-secondary);
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;
  overflow:hidden;word-break:break-all}
.cxm-preview-back,.cxm-preview-close{flex:none;display:grid;place-items:center;width:28px;height:28px;
  border:0;border-radius:var(--dsw-radius-sm);background:none;padding:0;
  color:var(--dsw-alias-label-secondary);cursor:pointer}
.cxm-preview-back{margin-right:2px}
.cxm-preview-back svg{transform:rotate(180deg)}
.cxm-preview-close{margin-left:auto}
.cxm-preview-back:hover,.cxm-preview-close:hover{background:var(--dsw-alias-interactive-bg-hover-solid)}
.cxm-preview-back:focus-visible,.cxm-preview-close:focus-visible{
  outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);outline-offset:1px}
.cxm-preview-body{flex:1;min-height:0;overflow:auto;padding:14px 16px 28px;
  -webkit-overflow-scrolling:touch}
.cxm-preview-figure{display:flex;align-items:center;justify-content:center;width:100%;
  min-height:100%;border:0;background:none;padding:0;cursor:default}
.cxm-preview-figure[data-zoomable='true']{cursor:zoom-in}
.cxm-preview-figure[data-zoomable='true']:focus-visible{
  outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);outline-offset:2px}
/* 1:1 看细节：图比屏幕宽，横向纵向都靠 .cxm-preview-body 滚。 */
.cxm-preview-figure[data-zoom='true']{display:block;min-height:0;cursor:zoom-out;text-align:left}
.cxm-preview-figure[data-zoom='true'] .cxm-preview-img{max-width:none;max-height:none;margin:0}
.cxm-preview-img{display:block;max-width:100%;height:auto;margin:0 auto;
  border-radius:var(--dsw-radius-md);background:var(--dsw-alias-interactive-bg-hover)}
.cxm-preview-foot{flex:none;text-align:center;font-size:12px;line-height:16px;
  color:var(--dsw-alias-label-secondary);
  padding:8px 16px max(10px, env(safe-area-inset-bottom))}
.cxm-preview-note{color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;
  padding:6px 0}
.cxm-preview-code{font-family:var(--ds-font-family-code);font-size:12px;line-height:18px}
.cxm-preview-line{display:flex;gap:12px}
.cxm-preview-line[data-hit='true']{background:var(--dsw-alias-interactive-bg-hover-solid);
  border-radius:2px}
.cxm-preview-ln{flex:none;width:3.5em;text-align:right;
  color:var(--dsw-alias-label-tertiary);user-select:none}
/* 手机上不横向滚代码：一行折下来，点了「:行号」就能直接读到那一行。 */
.cxm-preview-src{white-space:pre-wrap;overflow-wrap:anywhere}
.cxm-preview-entry{display:flex;align-items:center;gap:8px;width:100%;border:0;
  background:none;padding:7px 6px;font:inherit;font-size:13px;
  color:var(--dsw-alias-label-primary);text-align:left;
  border-radius:var(--dsw-radius-sm);cursor:pointer}
.cxm-preview-entry:hover{background:var(--dsw-alias-interactive-bg-hover-solid)}
.cxm-preview-entry:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset:-2px}
.cxm-preview-entry[data-dir='true'] .cxm-preview-entry-name{font-weight:500}
.cxm-preview-entry-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* PDF：一页一张图，纵向排下来；点一下切到原尺寸看细节。 */
.cxm-preview-pages{display:flex;flex-direction:column;gap:14px}
.cxm-preview-page{display:flex;flex-direction:column;gap:6px;align-items:center}
.cxm-preview-page[data-zoomable='true']{cursor:zoom-in}
.cxm-preview-page[data-zoom='true']{cursor:zoom-out;align-items:flex-start}
.cxm-preview-page img{display:block;width:100%;height:auto;border-radius:4px;
  background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.28)}
.cxm-preview-page[data-zoom='true'] img{width:auto;max-width:none}
.cxm-preview-page-no{font-size:12px;line-height:16px;color:var(--dsw-alias-label-secondary)}
/* HTML：整个正文区交给 iframe，别再留内边距。 */
.cxm-preview-body[data-frame='true']{padding:0;overflow:hidden}
.cxm-preview-frame{display:block;width:100%;height:100%;border:0;background:#fff}
.cxm-preview-entry-size{margin-left:auto;flex:none;font-size:12px;
  color:var(--dsw-alias-label-tertiary)}
/* DSH 的 .card 只有 padding-top:8px —— 左右和下边距是里面 .input 的
   4px 8px 0 14px 和 .row 的 2px 8px 6px 自己带的。这里以前多给了 8px，
   结果控件离卡片边 16px、文字离边 22px，比 DSH 往里缩了一圈，窄屏上更挤。 */
.cxm-card{box-sizing:border-box;display:flex;flex-direction:column;gap:12px;
  width:100%;max-width:var(--dsh-composer-card-max-width,920px);
  border:0;border-radius:var(--dsw-radius-panel,28px);padding:8px 0 0;
  background:var(--dsw-specific-input-major);
  box-shadow:var(--dsw-elevation-soft);
  transition:box-shadow .1s}
.cxm-card:focus-within{box-shadow:var(--dsw-elevation-soft), 0 0 0 1px var(--dsw-alias-border-l3)}
/* width 必须显式写满：textarea 不给宽度就按 cols=20 排（实测 185px，卡片有 365px），
   中文每行十来个字就折行，看起来像「换行样式坏了」；自动长高也会按错的宽度算高。 */
.cxm-textarea{box-sizing:border-box;display:block;width:100%;min-height:36px;max-height:336px;resize:none;
  border:0;background:none;padding:4px 8px 0 14px;
  color:var(--dsw-alias-label-primary);
  caret-color:var(--dsw-alias-state-business-primary);
  font-family:inherit;font-size:var(--dsh-content-font-size,14px);
  line-height:calc(24px + var(--dsh-content-font-delta,0px));outline:none}
/* 卡片里那一行控件：DSH 的 .uV2eYG_row —— padding 2px 8px 6px 是它自己的内边距，
   不要再往 dock 上加。左边是附件「+」，右边是模型选择器 + 发送键，两端对齐。
   「+」真的能传图：浏览器把图传给插件（存到 ~/.codex-monitor/uploads），
   自己投递时作为 localImage 送给 Codex；会话被桌面端占着时退化成正文里的
   绝对路径（Codex 会自己 view_image 打开）。 */
.cxm-card-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;
  gap:12px;padding:2px 8px 6px;min-width:0;container-type:inline-size}
.cxm-trailing{flex:none;margin-left:auto;display:flex;align-items:center;gap:12px;
  min-width:0}
@container (max-width:560px){.cxm-card-row{gap:8px}}
/* 模型与推理档位：真的能选。Codex 的 turn/start 接受 model/effort 覆盖，而且会把
   新值记回会话，所以选一次之后桌面端打开看到的也是新模型。
   会话被桌面端占着时（dispatch=queue）选择器变成只读：点它只会说明原因，
   不画一个点了没反应的箭头。 */
.cxm-model-wrap{position:relative;display:flex;min-width:0}
.cxm-model{display:inline-flex;align-items:center;gap:4px;max-width:220px;height:28px;
  padding:0 8px;border:0;background:none;
  border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-secondary);
  font-family:inherit;font-size:13px;font-weight:500;line-height:28px;
  white-space:nowrap;overflow:hidden;cursor:pointer}
.cxm-model-label{overflow:hidden;text-overflow:ellipsis;min-width:0}
.cxm-model svg{flex:none;opacity:.7}
@media (hover:hover){.cxm-model:hover:not([data-locked='true']){
  background:var(--dsw-alias-interactive-bg-hover);
  color:var(--dsw-alias-label-primary)}}
.cxm-model[data-locked='true']{cursor:default;opacity:.75}
.cxm-model:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset:-2px}
/* 选择器弹出层：贴着输入卡片上沿往上开，不让面板被视口底边裁掉。 */
.cxm-picker{position:absolute;right:0;bottom:calc(100% + 8px);z-index:6;
  display:flex;flex-direction:column;gap:2px;box-sizing:border-box;
  min-width:220px;max-width:min(320px,80vw);max-height:min(56vh,420px);overflow:auto;
  padding:6px;border:.5px solid var(--dsw-alias-border-l2);
  border-radius:var(--dsw-radius-lg);background:var(--dsw-specific-input-major);
  box-shadow:var(--dsw-elevation-soft)}
.cxm-picker-head{padding:4px 8px 2px;color:var(--dsw-alias-label-tertiary);
  font-size:11px;line-height:16px}
.cxm-picker-item{display:flex;flex-direction:column;gap:1px;text-align:left;
  border:0;background:none;border-radius:var(--dsw-radius-sm);padding:6px 8px;
  cursor:pointer;font-family:inherit;color:var(--dsw-alias-label-primary)}
.cxm-picker-item[data-active='true']{background:var(--dsw-alias-interactive-bg-hover)}
@media (hover:hover){.cxm-picker-item:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.cxm-picker-name{font-size:13px;line-height:18px;font-weight:500}
.cxm-picker-desc{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.cxm-efforts{display:flex;flex-wrap:wrap;gap:4px;padding:2px 8px 6px}
.cxm-effort{border:.5px solid var(--dsw-alias-border-l2);background:none;
  border-radius:999px;padding:2px 10px;font-family:inherit;font-size:12px;line-height:18px;
  color:var(--dsw-alias-label-secondary);cursor:pointer}
.cxm-effort[data-active='true']{border-color:var(--dsw-alias-brand-primary);
  color:var(--dsw-alias-label-primary)}
@media (hover:hover){.cxm-effort:hover{color:var(--dsw-alias-label-primary)}}
.cxm-picker-note{padding:6px 8px;color:var(--dsw-alias-label-caption);
  font-size:11px;line-height:16px;white-space:normal}
/* 附件缩略图：64×64 方块（DSH 的附件同尺寸），右上角一个移除键。 */
.cxm-file{display:none}
.cxm-attach{display:flex;flex-wrap:wrap;gap:8px;padding:6px 14px 0}
.cxm-thumb{position:relative;width:64px;height:64px;flex:none;overflow:hidden;
  border-radius:var(--dsw-radius-lg);border:.5px solid var(--dsw-alias-border-l2);
  background:var(--dsw-alias-interactive-bg-hover)}
.cxm-thumb img{display:block;width:100%;height:100%;object-fit:cover}
.cxm-thumb-x{position:absolute;top:2px;right:2px;display:grid;place-items:center;
  width:18px;height:18px;padding:0;border:0;border-radius:50%;cursor:pointer;
  background:rgba(0,0,0,.55);color:#fff;font-family:inherit;font-size:12px;line-height:1}
.cxm-thumb-busy{display:grid;place-items:center;color:var(--dsw-alias-label-tertiary);
  font-size:11px;line-height:14px;text-align:center;padding:6px}
/* 附件「+」：和模型选择器同高（28px），图标按钮的样式。 */
.cxm-attach-btn{display:grid;place-items:center;width:28px;height:28px;padding:0;
  flex:none;border:0;background:none;border-radius:var(--dsw-radius-sm);
  color:var(--dsw-alias-label-secondary);cursor:pointer}
@media (hover:hover){.cxm-attach-btn:hover:not(:disabled){
  background:var(--dsw-alias-interactive-bg-hover);
  color:var(--dsw-alias-label-primary)}}
.cxm-attach-btn:disabled{opacity:.4;cursor:default}
.cxm-attach-btn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset:-2px}
/* 底部按钮行：DSH 的 .uV2eYG_dock，左右两端对齐由 .cxm-card-row 负责，
   dock 只剩上边距，这里保留给「选项按钮」那一行用。 */
.cxm-dock{display:flex;align-items:center;justify-content:center;gap:12px;
  max-width:100%;padding-top:4px}
.cxm-dock-spacer{flex:1}
/* 空输入时的占位提示：照 DSH 的 .placeholder —— 绝对定位、一行、放不下出省略号、
   caption 灰（浅色 #ADB2B8 / 深色 #81858C）。
   不能用 textarea 自带的 placeholder：--dsw-alias-markdown-placeholder 在深色下
   正好等于输入卡片的底色（都是 bluish-850 rgb(44,44,46)），字直接看不见；而且原生
   placeholder 会跟着换行，把 36px 的输入区撑出滚动条。 */
.cxm-input-wrap{position:relative}
.cxm-placeholder{position:absolute;inset:4px 8px auto 14px;
  color:var(--dsw-alias-label-caption);
  font-size:var(--dsh-content-font-size,14px);
  line-height:calc(24px + var(--dsh-content-font-delta,0px));
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
  pointer-events:none;user-select:none}
.cxm-btn{border:.5px solid var(--dsw-alias-border-l2);background:transparent;
  color:var(--dsw-alias-label-secondary);border-radius:var(--dsw-radius-sm);
  padding:5px 12px;font-size:13px;line-height:20px;cursor:pointer;font-family:inherit;flex:none}
.cxm-btn[data-primary='true']{background:var(--dsw-alias-button-primary-fill);
  color:var(--dsw-alias-label-primary-foreground);border-color:transparent}
.cxm-btn:disabled{opacity:.4;cursor:default}
/* 图标按钮：照 DSH 的 iconButton。默认 28px（列表头那种），data-size=sm 是 24px
   （列表标题栏那种）。都是无边框、透明底、hover 才出浅底。 */
.cxm-icon-btn{display:inline-flex;align-items:center;justify-content:center;
  width:28px;height:28px;padding:0;flex:none;
  border:0;background:none;border-radius:var(--dsw-radius-sm);
  color:var(--dsw-alias-label-secondary);cursor:pointer;
  transition:background-color .1s,color .1s}
.cxm-icon-btn[data-size='sm']{width:24px;height:24px;
  border-radius:var(--dsw-radius-xs);color:var(--dsw-alias-label-tertiary)}
.cxm-icon-btn:disabled{opacity:.4;cursor:default}
.cxm-icon-btn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset:-2px}
@media (hover:hover){
  .cxm-icon-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
  .cxm-icon-btn[data-size='sm']:hover:not(:disabled){
    background:none;color:var(--dsw-alias-label-primary)}
}
/* 发送键：照抄 DSH 的 InputBar 主按钮（.uV2eYG_primary），不是带文字的胶囊。
   它是一个 34x34 的正圆图标按钮，DeepSeek 蓝底、白色上箭头，靠 translateY(-2px)
   和输入区基线对齐。禁用只降透明度，形状不变，避免点击时按钮跳动。 */
.cxm-send{flex:none;display:grid;place-items:center;
  width:34px;height:34px;padding:0;border:0;border-radius:999px;
  corner-shape:round;transform:translateY(-2px);
  background:var(--dsw-alias-button-info-fill);color:#fff;
  cursor:pointer;transition:background-color .1s}
@media (hover:hover){.cxm-send:hover:not(:disabled){background:var(--dsw-alias-button-info-hover)}}
.cxm-send:disabled{opacity:.4;cursor:default}
.cxm-send:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset:2px}
.cxm-send svg{display:block}
@keyframes cxm-send-spin{to{transform:rotate(360deg)}}
.cxm-send-spin{animation:.8s linear infinite cxm-send-spin}
@media (prefers-reduced-motion:reduce){.cxm-send-spin{animation-duration:2.4s}}
/* 已上屏但还没等到回应的那条消息旁边的转圈，和发送键共用一套动画。 */
.cxm-echo-spin{animation:.8s linear infinite cxm-send-spin}
@media (prefers-reduced-motion:reduce){.cxm-echo-spin{animation-duration:2.4s}}
/* 滚到顶就自动取上一页，界面上没有「加载更早的消息」这个按钮了，取的时候也
   什么都不显示：本地服务通常一两百毫秒就回来了，为它闪一个圈反而像页面在抖。 */
.cxm-note{color:var(--dsw-alias-label-caption);font-size:11px;line-height:16px}
/* 底部状态栏：发送结果和「这一轮在干什么」都只在这一行里说，不再挤进输入框。
   左边是 DSH 的 composer 统计药丸（N 轮 M 步 · X tok · 缓存命中 …%），
   右边是上下文占用环；没有话要说的时候整行就只有统计。 */
.cxm-statusbar{flex:none;display:flex;align-items:center;gap:6px;box-sizing:border-box;
  padding:0 24px 10px;color:var(--dsw-alias-label-tertiary);
  font-size:11px;line-height:16px;min-height:16px}
.cxm-statusbar-dot{width:5px;height:5px;border-radius:50%;flex:none;
  background:var(--dsw-alias-label-quaternary,var(--dsw-alias-label-tertiary))}
.cxm-statusbar-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.cxm-statusbar[data-tone='ok'] .cxm-statusbar-dot{background:var(--dsw-alias-state-success-primary)}
.cxm-statusbar[data-tone='bad']{color:var(--dsw-alias-state-error-primary)}
.cxm-statusbar[data-tone='bad'] .cxm-statusbar-dot{background:var(--dsw-alias-state-error-primary)}
/* 统计药丸：StatsPills 的 .anchor/.pill —— 次要字号减 1，14px 图标，6px 间距，
   tabular 数字；各段之间用一个圆点分隔。 */
/* 统计按自然宽度排，挤的时候先让左边的提示去省略，统计别被截；
   窄屏提示收掉了，那时才让统计自己压缩（见下面的媒体查询）。 */
.cxm-stats{display:inline-flex;align-items:center;gap:2px;flex:none;min-width:0;
  font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);
  line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px))}
.cxm-stat-pill{display:inline-flex;align-items:center;gap:6px;box-sizing:border-box;
  max-width:100%;min-width:0;padding:1px 8px;border:none;border-radius:var(--dsw-radius-sm);
  background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;
  font-variant-numeric:tabular-nums;line-height:inherit;white-space:nowrap}
.cxm-stat-pill svg{width:14px;height:14px;flex:none}
.cxm-stat-label{min-width:0;overflow:hidden;text-overflow:ellipsis}
.cxm-stat-sep{color:var(--dsw-alias-label-caption);margin:0 6px}
/* 上下文占用环：ContextMeter，14×14 的 SVG，轨道用 border-l3、填充用三级灰，
   从 12 点方向顺时针画。 */
.cxm-meter{display:inline-flex;align-items:center;gap:6px;flex:0 1 auto;min-width:0;
  padding:1px 8px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;
  color:var(--dsw-alias-label-tertiary);font-family:inherit;
  font-size:var(--dsh-content-font-size-secondary,13px);
  font-variant-numeric:tabular-nums;
  line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px));
  white-space:nowrap;cursor:pointer}
.cxm-meter svg{flex:none;display:block}
.cxm-meter-track{fill:none;stroke:var(--dsw-alias-border-l3);stroke-width:2px}
.cxm-meter-fill{fill:none;stroke:var(--dsw-alias-label-tertiary);stroke-width:2px;
  stroke-linecap:round}
/* 窄屏（抽屉模式那一段）一行放不下「提示 + 三段统计」。提示是给键盘用的，收掉；
   投递结果（排队中/已发送/失败）必须留着，所以只收没有提示的那种。
   这几条必须排在 .cxm-stats / .cxm-meter 的基础规则后面，否则被后面的
   flex:none 盖掉，统计照样按自然宽度顶出屏幕右边。 */
@media (max-width: 768px){
  /* 状态栏和输入卡片左右对齐：卡片在窄屏下是 14px 边距，状态栏原来自己又加了
     24px，统计就比卡片窄一圈。 */
  .cxm-statusbar{padding:0 14px calc(10px + env(safe-area-inset-bottom, 0px))}
  .cxm-statusbar[data-tone='plain'] .cxm-statusbar-dot,
  .cxm-statusbar[data-tone='plain'] .cxm-statusbar-text{display:none}
  /* 提示收掉以后统计独占一行。DSH 的 .dock 是居中排的，这里也居中；
     真放不下时再让它自己压缩，标签出省略号，别顶出屏幕。 */
  .cxm-statusbar[data-tone='plain'] .cxm-stats{flex:0 1 auto;margin-inline:auto}
  /* 有投递结果的时候整行让给那句话（排队中/已发送/失败），统计先不显示：
     手机上一行放不下「一句话 + 三段统计」，回执是一次性的，统计下一轮还在。 */
  .cxm-statusbar:not([data-tone='plain']) .cxm-stats{display:none}
}
/* 手机竖屏（≈393px）：三段统计 + 上下文环加起来放不下。轮/步和 tok 是主体，
   上下文环是状态，「缓存命中」是锦上添花 —— 先收它，剩下的才能居中排一行
   且不出省略号。 */
@media (max-width: 480px){
  .cxm-stat-cache{display:none}
}
.cxm-ok{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;
  display:flex;gap:6px;align-items:center}
.cxm-ok::before{content:'';width:5px;height:5px;border-radius:50%;flex:none;
  background:var(--dsw-alias-state-success-primary)}
.cxm-bad{color:var(--dsw-alias-state-error-primary);font-size:11px;line-height:16px;
  overflow-wrap:anywhere}
/* 投递失败的提示要贴在输入框上方，和它说明的那次发送挨在一起。 */
.cxm-delivery-failed{padding:6px 12px 0;flex:none}

/* 窄屏适配照抄 DSH 左侧栏（dsh-client-ui-layout）的做法，不自己定断点：
   - 视口 < 1024 自动收起侧栏（SIDEBAR_AUTO_COLLAPSE = 1024）
   - 视口 < 768 改成抽屉覆盖（drawer = viewport < 768）
   - 抽屉用 translate(-100%) 滑出，不用 display:none，才能有过渡
   - 宽度 min(280, viewport - 48)，和 DSH 的 sidebarWidth 一致
   - 遮罩用 --dsw-alias-bg-mask-1 + --dsw-mask-blur，不用自造的 rgba
   抽屉态由 JS 打上 data-drawer，跟 DSH 用 data-sidebar-drawer 一样。 */

/* 抽屉态：列表浮在对话之上，从右边滑出，收起时整块平移出屏外。 */
.cxm-page[data-drawer='true']{position:relative}
.cxm-page[data-drawer='true'] .cxm-list-pane{position:absolute;inset:0 0 0 auto;z-index:71;
  width:min(280px, calc(100% - 48px));box-sizing:border-box;
  /* DSH 在抽屉态把侧栏底色做成半透明玻璃，但那是「容器」层：它底下还有一层
     不透明的 sidebar-fill 托着，文字不会透出后面的对话。这里列表本身就是容器，
     所以用不透明底色，只把阴影和圆角交给 DSH 的观感。 */
  background:var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-base));
  border-left:none;
  box-shadow:0 0 0 .5px var(--dsw-alias-border-l3), -8px 8px 32px rgba(0,0,0,.16);
  transition:transform var(--ds-transition-duration-slow) var(--ds-ease-in-out),
    visibility 0s linear var(--ds-transition-duration-slow);
  transform:translate(0);visibility:visible}
.cxm-page[data-drawer='true'] .cxm-list-pane[data-open='false']{
  transform:translate(100%);visibility:hidden}
/* 列表已经滑出屏幕，display:none 会让过渡失效，所以抽屉态下不再隐藏它。 */
.cxm-page[data-drawer='true'] .cxm-list-pane[data-open='false']{display:flex}

/* 遮罩：盖住对话，点它关闭列表。 */
.cxm-drawer-mask{position:absolute;inset:var(--dsh-frame-chrome-top,0px) 0 0;z-index:70;
  border:0;padding:0;background:var(--dsw-alias-bg-mask-1);
  -webkit-backdrop-filter:var(--dsw-mask-blur);backdrop-filter:var(--dsw-mask-blur);
  opacity:0;pointer-events:none;
  transition:opacity var(--ds-transition-duration-slow) var(--ds-ease-in-out)}
.cxm-page[data-drawer='true'] .cxm-list-pane[data-open='true'] ~ .cxm-drawer-mask{opacity:1;pointer-events:auto}
/* 遮罩在 DOM 里必须紧跟列表，用兄弟选择器判断开合，省一份状态。 */

/* 抽屉态（手机上）：宿主把全局面板整体下移 48px，给浮在左上角的侧栏按钮让位，
   规则是 padding-top: max(0px, calc(48px - var(--dsh-frame-top-clearance, 0px)))。
   那条带子里只有宿主那一个按钮，页面顶上就空出一条。这里把标题行提进带子里自己
   占住：负 margin 吃掉宿主的 48px，高度再补回来，内容整体上移。
   条件用宿主自己的 data 属性（data-sidebar-drawer 只在抽屉态出现），不按视口宽度
   猜：宿主改断点我们跟着变，属性没了就退回宿主让位的布局。
   再跳过「窗口自己已经把带子让出来」的两种桌面外壳：macOS 的 html[data-platform='darwin']
   和 Windows 的 html[data-windows-titlebar] 都会把 --dsh-frame-top-clearance 设成窗口
   chrome 的高度，宿主的 padding 算下来是 0——那 48px 已经由窗口让出来了，再上提就钻到
   标题栏底下。手机 App 上是 html[data-platform='android']（同样没有那个变量）、普通 Web
   文档则什么标记都没有，这两种带子都是真的 48px，照提不误。
   标题居中，左右各留出 84px 给两边的按钮：左边是宿主那个浮动按钮（left:12px +
   28px 宽），右边是状态药丸和我们的列表开关，谁也不会压在标题上。 */
html:not([data-platform='darwin']):not([data-windows-titlebar]) [data-sidebar-drawer] [data-global-panel] .cxm-page{
  margin-top:-48px;height:calc(100% + 48px)}
html:not([data-platform='darwin']):not([data-windows-titlebar]) [data-sidebar-drawer] [data-global-panel] .cxm-page .cxm-chat-head{
  height:48px;padding:0 14px}
html:not([data-platform='darwin']):not([data-windows-titlebar]) [data-sidebar-drawer] [data-global-panel] .cxm-page .cxm-chat-side{
  right:14px}
html:not([data-platform='darwin']):not([data-windows-titlebar]) [data-sidebar-drawer] [data-global-panel] .cxm-page .cxm-chat-top{
  height:48px;padding:0 14px}
/* 列表抽屉浮在页面之上，提到顶上以后列表头也落进带子里，收紧一点和标题行齐平。 */
html:not([data-platform='darwin']):not([data-windows-titlebar]) [data-sidebar-drawer] [data-global-panel] .cxm-page .cxm-list-head{
  padding-top:12px}

/* 触屏上 DSH 只做一件事：把输入框字号提到 16px，避免 iOS 聚焦时页面被放大。
   行高它没有改，所以这里也不改。 */
@media (pointer:coarse) {
  .cxm-textarea{font-size:16px}
}

@media (max-width: 767px) {
  .cxm-chat-pane{overflow-x:hidden}
  .cxm-transcript{padding-inline:14px}
  .cxm-composer{padding-inline:14px}
  .cxm-chat-head{padding-inline:14px}
  .cxm-chat-top{padding-inline:14px}
  /* 长代码行和表格在窄屏必须自己滚动，不能把整页撑宽。 */
  .cxm-md-pre{max-width:100%}
}

/* shared states */
.cxm-blank{flex:1;display:flex;flex-direction:column;align-items:center;
  justify-content:center;gap:6px;color:var(--dsw-alias-label-tertiary);font-size:13px;
  text-align:center;line-height:1.7;padding:24px}
.cxm-skel{height:44px;border-radius:var(--dsw-radius-md);margin:6px 2px;
  background:var(--dsw-alias-bg-skeleton)}
/* 渲染出错时的兜底卡片：把整页白屏换成这一块，还能原地重试。 */
.cxm-crash-title{color:var(--dsw-alias-label-primary);font-size:14px;font-weight:600}
.cxm-crash-msg{max-width:min(100%,520px);color:var(--dsw-alias-label-secondary);
  font-family:var(--ds-font-family-code);font-size:12px;line-height:1.6;
  word-break:break-word;margin-top:2px}
.cxm-crash-hint{max-width:min(100%,520px);margin-top:2px}
.cxm-badge{position:absolute;top:-2px;right:-3px;width:8px;height:8px;border-radius:50%;
  background:var(--dsw-alias-state-warn-primary);
  box-shadow:0 0 0 1.5px var(--dsw-alias-bg-base)}

.cxm-row:focus-visible,.cxm-btn:focus-visible,.cxm-opt:focus-visible{
  outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);outline-offset:-2px}
.cxm-textarea:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset:1px}
@media (hover: hover){
  .cxm-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
  .cxm-btn:hover:not(:disabled){border-color:var(--dsw-alias-border-l2);
    color:var(--dsw-alias-label-primary)}
  .cxm-btn[data-primary='true']:hover:not(:disabled){
    background:var(--dsw-alias-button-primary-hover)}
  .cxm-opt:hover{border-style:solid;border-color:var(--dsw-alias-brand-primary);
    color:var(--dsw-alias-label-primary)}
}
`

    // ── pieces ──────────────────────────────────────────────────────────────
    function CodexGlyph({ size = 16, active = false, waiting = false }) {
      return h(
        'span',
        {
          style: {
            position: 'relative',
            display: 'inline-flex',
            width: size,
            height: size,
            alignItems: 'center',
            justifyContent: 'center',
            flex: 'none',
            color: active ? 'var(--dsw-alias-brand-primary)' : 'currentColor',
          },
        },
        h(
          'svg',
          {
            width: size,
            height: size,
            viewBox: '0 0 16 16',
            fill: 'none',
            'aria-hidden': 'true',
            focusable: 'false',
          },
          h('path', {
            d: 'M3 4.2 6.6 8 3 11.8',
            stroke: 'currentColor',
            'stroke-width': 1.8,
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
          }),
          h('path', {
            d: 'M8.4 11.8h4.2',
            stroke: 'currentColor',
            'stroke-width': 1.8,
            'stroke-linecap': 'round',
          }),
        ),
        waiting ? h('span', { className: 'cxm-badge' }) : null,
      )
    }

    function StateChip({ t, state }) {
      const token = STATE_TOKEN[state] ?? 'idle'
      const tone = token === 'warn' ? 'warn' : token === 'business' ? 'business' : 'plain'
      return h('span', { className: 'cxm-chip', 'data-tone': tone }, t(`state.${state}`))
    }

    /**
     * Group sessions by project the way Codex's own sidebar does, but never lose the
     * urgency order: a project holding a session that waits on the user comes first,
     * then one that is running, and only then the rest. Within a project the most
     * recent activity still leads, so the row you most likely want stays on top.
     */
    const STATE_RANK = { waiting: 0, running: 1, failed: 2, stopped: 3, done: 4 }
    // Sessions shown per project before folding the remainder behind a button.
    const GROUP_PREVIEW = 5

    function groupSessions(sessions) {
      const byProject = new Map()
      // 置顶会话由 pinnedSessions 单独成组，这里必须排除，
      // 否则它会在置顶区和自己的项目里各出现一次。
      for (const session of sessions) {
        if (session.pinned) continue
        const key = session.project || session.cwd || '-'
        if (!byProject.has(key)) byProject.set(key, { project: key, cwd: session.cwd, sessions: [] })
        byProject.get(key).sessions.push(session)
      }
      const groups = [...byProject.values()]
      for (const group of groups) {
        group.sessions.sort(
          (a, b) =>
            (STATE_RANK[a.state] ?? 9) - (STATE_RANK[b.state] ?? 9) ||
            (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
        )
        const states = group.sessions.map((s) => s.state)
        group.waiting = states.filter((x) => x === 'waiting').length
        group.running = states.filter((x) => x === 'running').length
        group.rank = Math.min(...states.map((x) => STATE_RANK[x] ?? 9))
        group.updatedAt = Math.max(...group.sessions.map((s) => s.updatedAt ?? 0))
        // Codex 自己给项目排了序（projects.position），沿用它能保持两边顺序一致。
        group.position = Math.min(
          ...group.sessions.map((s) => (typeof s.projectPosition === 'number' ? s.projectPosition : 1 << 30)),
        )
      }
      // 需要你注意的项目永远优先；同一优先级内跟 Codex 的项目顺序走。
      groups.sort((a, b) => a.rank - b.rank || a.position - b.position || b.updatedAt - a.updatedAt)
      return groups
    }

    /** 置顶会话单独成一组，放在所有项目之上。组内按 Codex 的置顶顺序。 */
    function pinnedSessions(sessions) {
      return sessions
        .filter((s) => s.pinned)
        .sort((a, b) => (a.pinnedPosition ?? 0) - (b.pinnedPosition ?? 0))
    }

    /** 不分项目，只按最近使用排。置顶的仍然单独成组，所以这里只取其余的。 */
    function recentSessions(sessions) {
      return sessions
        .filter((s) => !s.pinned)
        .sort(
          (a, b) =>
            (b.recencyAt ?? (b.updatedAt ?? 0) * 1000) -
            (a.recencyAt ?? (a.updatedAt ?? 0) * 1000),
        )
    }

    /** 图钉：和 DSH 其他图标一样 16×16 描边。斜着放，像真的按在板上。 */
    function PinGlyph() {
      return h(
        'svg',
        { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
        h('path', {
          d: 'M5.6 1.9h4.8l-.9 3.4 2.2 2.2v1.2H4.3V7.5l2.2-2.2-.9-3.4Z',
          stroke: 'currentColor',
          'stroke-width': 1.3,
          'stroke-linejoin': 'round',
        }),
        h('path', {
          d: 'M8 8.7v5',
          stroke: 'currentColor',
          'stroke-width': 1.3,
          'stroke-linecap': 'round',
        }),
      )
    }

    /** Folder and chevron glyphs, sized to the 16x20 slot DSH uses in its tree. */
    function FolderGlyph({ open = false }) {
      return h(
        'svg',
        { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
        h('path', {
          d: open
            ? 'M2 5.5A1.5 1.5 0 0 1 3.5 4h2.6l1.2 1.4h4.2A1.5 1.5 0 0 1 13 6.9v3.6a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 2 10.5z'
            : 'M2 5A1.5 1.5 0 0 1 3.5 3.5h2.4l1.3 1.5h4.3A1.5 1.5 0 0 1 13 6.5V11a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 2 11z',
          stroke: 'currentColor',
          'stroke-width': 1.3,
          'stroke-linejoin': 'round',
        }),
      )
    }

    function ChevronGlyph() {
      return h(
        'svg',
        { width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
        h('path', {
          d: 'M4.5 2.5 8 6l-3.5 3.5',
          stroke: 'currentColor',
          'stroke-width': 1.4,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        }),
      )
    }

    /**
     * 刷新图标：一个环形箭头。DSH 的图标都是 16×16、strokeWidth 1 的描边风格，
     * 这里保持一致，不要用实心填充。
     */
    function RefreshGlyph() {
      return h(
        'svg',
        {
          width: 16,
          height: 16,
          viewBox: '0 0 16 16',
          fill: 'none',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        // Feather 的 refresh-cw：两段弧加两个箭头，方向感最清楚。
        h('path', {
          d: 'M14 8a6 6 0 0 1-10.2 4.3L2 10.5',
          stroke: 'currentColor',
          'stroke-width': 1.3,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        }),
        h('path', {
          d: 'M2 14v-3.5h3.5',
          stroke: 'currentColor',
          'stroke-width': 1.3,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        }),
        h('path', {
          d: 'M2 8a6 6 0 0 1 10.2-4.3L14 5.5',
          stroke: 'currentColor',
          'stroke-width': 1.3,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        }),
        h('path', {
          d: 'M14 2v3.5h-3.5',
          stroke: 'currentColor',
          'stroke-width': 1.3,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        }),
      )
    }

    /** 已上屏那条消息的角标：转圈 = 等回应，红色叹号 = 没发出去。 */
    function EchoMark({ status }) {
      if (status === 'failed') {
        return h(
          'span',
          { className: 'cxm-echo-mark', role: 'img', 'aria-label': '发送失败' },
          h(
            'svg',
            { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true', focusable: 'false' },
            h('circle', {
              cx: 8, cy: 8, r: 7, fill: 'none',
              stroke: 'currentColor', strokeWidth: 1.4,
            }),
            h('path', {
              d: 'M8 4.2v4.4', fill: 'none', stroke: 'currentColor',
              strokeWidth: 1.4, strokeLinecap: 'round',
            }),
            h('circle', { cx: 8, cy: 11.4, r: 0.85, fill: 'currentColor' }),
          ),
        )
      }
      return h(
        'span',
        { className: 'cxm-echo-mark', role: 'img', 'aria-label': '发送中' },
        h(
          'svg',
          {
            className: 'cxm-echo-spin',
            viewBox: '0 0 16 16',
            width: 13,
            height: 13,
            'aria-hidden': 'true',
            focusable: 'false',
          },
          h('circle', {
            cx: 8, cy: 8, r: 6, fill: 'none',
            stroke: 'currentColor', strokeOpacity: 0.3, strokeWidth: 1.8,
          }),
          h('path', {
            d: 'M8 2a6 6 0 0 1 6 6', fill: 'none',
            stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round',
          }),
        ),
      )
    }

    // ── 图标：照 DSH primitives 的 16×16 / stroke 1.3 描边风格 ───────────────
    // DSH 的图标来自 @deepseek-ai/dsh-client-ui-primitives，插件里拿不到，只能
    // 按同一套网格自己画。统一 16×16 viewBox、currentColor 描边，尺寸交给 CSS。

    /** 一组共享的 svg 包装，省得每个图标重复写属性。 */
    function Glyph({ children, size = 16, ...rest }) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          fill: 'none',
          'aria-hidden': 'true',
          focusable: 'false',
          ...rest,
        },
        children,
      )
    }

    /** 复制：两张叠起来的纸。 */
    function CopyGlyph() {
      return h(
        Glyph,
        null,
        h('rect', {
          x: 2.5, y: 5.5, width: 8, height: 8, rx: 1.6,
          stroke: 'currentColor', strokeWidth: 1.3,
        }),
        // 后面那张纸露在右上角：DSH 的图标是「前左下、后右上」，和 lucide 的
        // copy 正好左右相反，照 DSH 的样子镜像过来。
        h('path', {
          d: 'M5.5 5.5v-1a1.6 1.6 0 0 1 1.6-1.6H12a1.6 1.6 0 0 1 1.6 1.6v5.4A1.6 1.6 0 0 1 12 11.5h-1',
          stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round',
        }),
      )
    }

    /** 复制成功的勾。 */
    function CheckGlyph() {
      return h(
        Glyph,
        null,
        h('path', {
          d: 'M3.2 8.4 6.4 11.6 12.8 4.6',
          stroke: 'currentColor', strokeWidth: 1.5,
          strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    /** 关闭：两条对角线。预览层的右上角用。 */
    function CloseGlyph() {
      return h(
        Glyph,
        null,
        h('path', {
          d: 'M4.4 4.4 11.6 11.6M11.6 4.4 4.4 11.6',
          stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round',
        }),
      )
    }

    /** 点赞 / 点踩：一个拇指，data-flip 时上下翻转。 */
    function ThumbGlyph({ down = false }) {
      return h(
        Glyph,
        down ? { style: { transform: 'rotate(180deg)' } } : null,
        h('path', {
          d: 'M5.5 7.2 8.1 2.4c.5-.9 1.9-.6 1.9.5v3h2.6c1 0 1.7.9 1.5 1.8l-1 4.2c-.2.7-.8 1.2-1.5 1.2H5.5',
          stroke: 'currentColor', strokeWidth: 1.3,
          strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M5.5 7.2H3.1c-.6 0-1.1.5-1.1 1.1v3.7c0 .6.5 1.1 1.1 1.1h2.4z',
          stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round',
        }),
      )
    }

    /** 列表：三条左对齐的横线，第一条带一个点，像一份清单。 */
    function ListGlyph() {
      return h(
        Glyph,
        null,
        h('path', { d: 'M2.5 4.5h2M6.5 4.5h7', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
        h('path', { d: 'M2.5 8h2M6.5 8h7', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
        h('path', { d: 'M2.5 11.5h2M6.5 11.5h7', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
      )
    }

    /** 分享：三个点连成的分叉。 */
    function ShareGlyph() {
      return h(
        Glyph,
        null,
        h('circle', { cx: 12, cy: 3.5, r: 1.7, stroke: 'currentColor', strokeWidth: 1.3 }),
        h('circle', { cx: 4, cy: 8, r: 1.7, stroke: 'currentColor', strokeWidth: 1.3 }),
        h('circle', { cx: 12, cy: 12.5, r: 1.7, stroke: 'currentColor', strokeWidth: 1.3 }),
        h('path', {
          d: 'M5.5 7.2 10.5 4.4M5.5 8.8l5 2.8',
          stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round',
        }),
      )
    }

    /** 数据库：三层椭圆叠起来的圆柱。 */
    function DatabaseGlyph() {
      return h(
        Glyph,
        null,
        h('ellipse', { cx: 8, cy: 4, rx: 5, ry: 2, stroke: 'currentColor', strokeWidth: 1.3 }),
        h('path', {
          d: 'M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4',
          stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M3 8c0 1.1 2.2 2 5 2s5-.9 5-2',
          stroke: 'currentColor', strokeWidth: 1.3,
        }),
      )
    }

    /** 计时：一个秒表，和 DSH 的 gauge 图标同义（这一轮花了多少时间）。 */
    function GaugeGlyph() {
      return h(
        Glyph,
        null,
        h('circle', { cx: 8, cy: 8.5, r: 5.3, stroke: 'currentColor', strokeWidth: 1.3 }),
        h('path', {
          d: 'M8 5.5v3.2l2 1.3',
          stroke: 'currentColor', strokeWidth: 1.3,
          strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
        h('path', { d: 'M6.4 1.6h3.2', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
      )
    }

    /** 上下文占用环：DSH 的 ContextMeter。半径 5.5 的圆，从 12 点顺时针填充。 */
    const METER_RADIUS = 5.5
    const METER_CIRCUMFERENCE = 2 * Math.PI * METER_RADIUS
    function ContextMeter({ percent, label }) {
      const pct = Math.max(0, Math.min(100, Number(percent) || 0))
      return h(
        'span',
        { className: 'cxm-meter', title: label },
        h(
          'svg',
          { viewBox: '0 0 14 14', width: 14, height: 14, 'aria-hidden': 'true', focusable: 'false' },
          h('circle', { className: 'cxm-meter-track', cx: 7, cy: 7, r: METER_RADIUS }),
          h('circle', {
            className: 'cxm-meter-fill',
            cx: 7,
            cy: 7,
            r: METER_RADIUS,
            strokeDasharray: `${(METER_CIRCUMFERENCE * pct) / 100} ${METER_CIRCUMFERENCE}`,
            transform: 'rotate(-90 7 7)',
          }),
        ),
        h('span', null, `${pct}%`),
      )
    }

    /**
     * 一轮里改过的文件：DSH 的 ChangedFiles 卡片。
     *
     * Codex 把「改了哪些文件、每个文件增删多少行」记在 fileChange 条目里，
     * 界面上不该把它画成一行命令，而是一张卡片：标题 + 汇总增删，展开后逐文件。
     */
    const COLLAPSED_FILE_ROWS = 4
    function ChangedFiles({ t, changes, cwd }) {
      const [open, setOpen] = useState(false)
      const files = asObjects(changes?.files)
      if (files.length === 0) return null
      const single = files.length === 1 ? files[0] : null
      // 只有一行时整张卡片就是这个文件本身，不再列清单（DSH 的 data-single）。
      const foldable = files.length > COLLAPSED_FILE_ROWS
      const rows = foldable && !open ? files.slice(0, COLLAPSED_FILE_ROWS) : files
      const title = single
        ? t('changes.singleTitle', { name: baseName(asText(single.path)) })
        : t('changes.title', { count: files.length })
      const counts = h(
        'span',
        { className: 'cxm-files-counts' },
        h('span', { className: 'cxm-files-added' }, `+${asNumber(changes.added)}`),
        h('span', { className: 'cxm-files-deleted' }, `-${asNumber(changes.deleted)}`),
      )
      // DSH 的表头是按钮，点了打开本轮改动的对比视图。插件没有那个侧边栏，
      // 所以这里退一步：同一个位置、同一套样式，点它展开/收起文件清单。
      const head = h(
        'button',
        {
          type: 'button',
          className: 'cxm-files-head',
          'aria-expanded': open ? 'true' : 'false',
          'aria-label': t(open ? 'changes.collapseAria' : 'changes.expandAria', {
            count: files.length,
          }),
          onClick: () => setOpen((v) => !v),
        },
        h(
          'span',
          { className: 'cxm-files-tile', 'aria-hidden': 'true' },
          h(
            'svg',
            { width: 20, height: 20, viewBox: '0 0 20 20', fill: 'none', focusable: 'false' },
            // DSH 的文件类型图标是「实心圆角方块 + 白色字形」，不是一个描边符号。
            h('rect', { x: 1.5, y: 1.5, width: 17, height: 17, rx: 5, fill: 'currentColor' }),
            h('path', {
              d: 'M7.5 7.3 5.1 10.1l2.4 2.8M12.5 7.3l2.4 2.8-2.4 2.8M11.4 7.1 8.6 13.1',
              stroke: 'var(--dsw-alias-label-on-color)', strokeWidth: 1.4,
              strokeLinecap: 'round', strokeLinejoin: 'round',
            }),
          ),
        ),
        h(
          'span',
          { className: 'cxm-files-titles' },
          h('span', { className: 'cxm-files-title' }, title),
          h('span', { className: 'cxm-files-stat' }, counts),
        ),
      )
      return h(
        'div',
        {
          className: 'cxm-files',
          'data-single': single ? 'true' : undefined,
          'data-open': open ? 'true' : 'false',
        },
        head,
        // 单文件时清单是多余的：标题已经说了是哪个文件。
        single
          ? null
          : h(
              'ul',
              { className: 'cxm-files-list' },
              rows.map((file, index) =>
                h(
                  'li',
                  { key: index },
                  h(
                    'div',
                    { className: 'cxm-files-row', title: asText(file.path) },
                    h('span', { className: 'cxm-files-path' }, displayPath(cwd, asText(file.path))),
                    h(
                      'span',
                      { className: 'cxm-files-rowcounts' },
                      h('span', { className: 'cxm-files-added' }, `+${asNumber(file.added)}`),
                      h('span', { className: 'cxm-files-deleted' }, `-${asNumber(file.deleted)}`),
                    ),
                  ),
                ),
              ),
            ),
        // 折叠开关和 DSH 一样：文案在前、箭头在后，收起时说「全部 N 个文件」。
        foldable && !single
          ? h(
              'button',
              {
                type: 'button',
                className: 'cxm-files-toggle',
                'aria-expanded': open ? 'true' : 'false',
                'aria-label': t(open ? 'changes.collapseAria' : 'changes.expandAria', {
                  count: files.length,
                }),
                onClick: () => setOpen((v) => !v),
              },
              h('span', null, open ? t('changes.collapse') : t('changes.all', { count: files.length })),
              h(
                'span',
                {
                  className: 'cxm-files-chevron',
                  style: { display: 'inline-flex', transform: open ? 'rotate(180deg)' : 'none' },
                },
                h(
                  'svg',
                  { width: 14, height: 14, viewBox: '0 0 14 14', fill: 'none', focusable: 'false' },
                  h('path', {
                    d: 'M3.5 5.5 7 9l3.5-3.5',
                    stroke: 'currentColor', strokeWidth: 1.4,
                    strokeLinecap: 'round', strokeLinejoin: 'round',
                  }),
                ),
              ),
            )
          : null,
      )
    }

    /** A project heading: folder glyph, name, and how many sessions need attention. */
    function ProjectHeader({ t, group, collapsed, onToggle }) {
      const badge = group.waiting > 0 ? 'warn' : group.running > 0 ? 'business' : null
      return h(
        'button',
        {
          type: 'button',
          className: 'cxm-group-head',
          'data-collapsed': collapsed ? 'true' : 'false',
          'aria-expanded': collapsed ? 'false' : 'true',
          onClick: onToggle,
          title: group.cwd || group.project,
        },
        h(
          'span',
          { className: 'cxm-group-slot' },
          h('span', { className: 'cxm-group-folder' }, h(FolderGlyph, { open: !collapsed })),
          h('span', { className: 'cxm-group-chevron' }, h(ChevronGlyph)),
        ),
        h('span', { className: 'cxm-group-name' }, group.project),
        badge === null
          ? null
          : h(
              'span',
              { className: 'cxm-chip', 'data-tone': badge },
              group.waiting > 0
                ? t('list.groupWaiting', { n: group.waiting })
                : t('list.groupRunning', { n: group.running }),
            ),
        h('span', { className: 'cxm-group-count' }, String(group.sessions.length)),
      )
    }

    /** 置顶会话的组头。和项目头同一套结构，只是图标换成图钉、没有徽标。 */
    function PinnedHeader({ t, count, collapsed, onToggle }) {
      return h(
        'button',
        {
          type: 'button',
          className: 'cxm-group-head',
          'data-collapsed': collapsed ? 'true' : 'false',
          'aria-expanded': collapsed ? 'false' : 'true',
          onClick: onToggle,
        },
        h(
          'span',
          { className: 'cxm-group-slot' },
          h('span', { className: 'cxm-group-folder' }, h(PinGlyph)),
          h('span', { className: 'cxm-group-chevron' }, h(ChevronGlyph)),
        ),
        h('span', { className: 'cxm-group-name' }, t('list.pinned')),
        h('span', { className: 'cxm-group-count' }, String(count)),
      )
    }

    /**
     * A small Markdown renderer for Codex transcripts.
     *
     * Codex replies in Markdown, so showing the raw source leaves backticks and `**`
     * on screen. A plugin cannot pull in the host's renderer, and pulling a Markdown
     * library would mean shipping a parser plus a sanitiser, so this covers the
     * constructs Codex actually emits — measured across a live profile: inline code
     * (24 of 52 messages), bold (13), links (13), tables (5), lists (4), headings (3).
     *
     * It builds React elements rather than HTML strings. Text is only ever handed to
     * React as text, so a message containing `<script>` renders as those characters and
     * there is no sanitising step that can be forgotten. The only attributes taken from
     * the message are a link `href` (scheme-checked first) and the same `href` as a
     * tooltip on local-file links.
     *
     * Codex writes local paths as ordinary Markdown links — `[截图](/tmp/x.png)`,
     * `[实现](/Users/…/editor.tsx:149)`, `[证据](/Users/…/evidence)`. The browser
     * cannot open those, so they become buttons that open the file preview layer;
     * the backend decides what the path actually is.
     */

    const SAFE_SCHEMES = /^(https?:|mailto:)/i
    // Codex 还会用 Markdown 链接指本机文件：[4001 超高行截图](/tmp/x.png)、
    // [查看实现](/Users/…/editor_layer.tsx:149)、[证据目录](/Users/…/evidence)。
    // 浏览器打不开这些路径，所以做成可点链接，点开由插件的预览层读出来看。
    // 只认绝对路径、~/ 和 file://：相对的写法在正文里多半是文档里的示例
    // （实测 7000 多条全是引用的 skill 文档），拿会话目录去猜会点开一堆错文件。
    const LOCAL_PATH = /^(?:\/(?!\/)|~\/|file:\/\/)/i

    /** Inline spans: code, bold, italic, strikethrough, links. */
    function renderInline(text, keyPrefix, h, onZoom = null, onFile = null) {
      const out = []
      let rest = text
      let n = 0
      const push = (node) => out.push(node)
      const key = () => `${keyPrefix}:i${n++}`

      while (rest.length > 0) {
        // Inline code wins over every other marker, so `**` inside backticks stays literal.
        let m = /^(`+)([\s\S]*?)\1/.exec(rest)
        if (m) {
          push(h('code', { key: key(), className: 'cxm-md-code' }, m[2]))
          rest = rest.slice(m[0].length)
          continue
        }
        // Markdown images: ![alt](src). Codex sends screenshots this way, with the path
        // already turned into a data URL by the backend. Must be checked before the
        // link rule, otherwise the leading ! is swallowed and the image never shows.
        m = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(rest)
        if (m) {
          const src = m[2]
          if (/^(data:image\/|https?:)/i.test(src)) {
            push(
              h('img', {
                key: key(),
                className: 'cxm-md-img',
                src,
                alt: m[1],
                loading: 'lazy',
                onClick: onZoom ? () => onZoom(src) : undefined,
              }),
            )
          } else {
            // 路径读不到（图被删了、或者不在本机），别渲染成碎图标，说明白。
            push(
              h('span', { key: key(), className: 'cxm-md-img-missing' }, m[1] || '图片'),
            )
          }
          rest = rest.slice(m[0].length)
          continue
        }
        // Links: [label](href)
        m = /^\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(rest)
        if (m) {
          const href = m[2]
          if (SAFE_SCHEMES.test(href)) {
            push(
              h(
                'a',
                { key: key(), className: 'cxm-md-link', href, target: '_blank', rel: 'noreferrer noopener' },
                ...renderInline(m[1], key(), h, onZoom, onFile),
              ),
            )
          } else if (onFile && LOCAL_PATH.test(href)) {
            // 本机文件：做成可点的链接，点开在面板里预览（图片 / 源码 / 目录）。
            push(
              h(
                'button',
                {
                  key: key(),
                  type: 'button',
                  className: 'cxm-md-link cxm-md-file',
                  title: href,
                  onClick: () => onFile(href),
                },
                ...renderInline(m[1], key(), h, onZoom, onFile),
              ),
            )
          } else {
            // A javascript:/data: link keeps its label but is not made clickable.
            push(h('span', { key: key() }, ...renderInline(m[1], key(), h, onZoom, onFile)))
          }
          rest = rest.slice(m[0].length)
          continue
        }
        m = /^\*\*([\s\S]+?)\*\*/.exec(rest)
        if (m) {
          push(h('strong', { key: key() }, ...renderInline(m[1], key(), h, onZoom, onFile)))
          rest = rest.slice(m[0].length)
          continue
        }
        m = /^~~([\s\S]+?)~~/.exec(rest)
        if (m) {
          push(h('del', { key: key() }, ...renderInline(m[1], key(), h, onZoom, onFile)))
          rest = rest.slice(m[0].length)
          continue
        }
        // Single-char emphasis, but not the `*` of a `**` run that failed above.
        m = /^\*([^*\n]+)\*/.exec(rest)
        if (m) {
          push(h('em', { key: key() }, ...renderInline(m[1], key(), h, onZoom, onFile)))
          rest = rest.slice(m[0].length)
          continue
        }
        // Plain run up to the next marker.
        m = /^[^`[*~\n]+/.exec(rest)
        if (m) {
          push(m[0])
          rest = rest.slice(m[0].length)
          continue
        }
        // A stray marker character: keep it as text and move on.
        push(rest[0])
        rest = rest.slice(1)
      }
      return out
    }

    function splitRow(line) {
      return line
        .trim()
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((c) => c.trim())
    }

    const isTableDivider = (line) => /^\s*\|?[\s:-]*-[\s:|-]*\|?\s*$/.test(line) && line.includes('-')

    /** Parse a block of Markdown into block-level React nodes. */
    function renderBlocks(source, keyPrefix, h, onZoom = null, onFile = null) {
      const lines = source.replace(/\r\n?/g, '\n').split('\n')
      const blocks = []
      let i = 0
      let n = 0
      const key = () => `${keyPrefix}:b${n++}`

      while (i < lines.length) {
        const line = lines[i]

        if (/^\s*$/.test(line)) {
          i += 1
          continue
        }

        // Fenced code block. Codex puts these around diffs and shell output, where the
        // whitespace is the meaning, so it is rendered verbatim in a pre.
        const fence = /^\s*(`{3,}|~{3,})\s*([\w+-]*)\s*$/.exec(line)
        if (fence) {
          const marker = fence[1]
          const lang = fence[2]
          const body = []
          i += 1
          while (i < lines.length && !new RegExp(`^\\s*${marker[0]}{${marker.length},}\\s*$`).test(lines[i])) {
            body.push(lines[i])
            i += 1
          }
          i += 1 // closing fence (or end of input)
          blocks.push(
            h(
              'pre',
              { key: key(), className: 'cxm-md-pre', 'data-lang': lang || undefined },
              h('code', null, body.join('\n')),
            ),
          )
          continue
        }

        // ATX heading. Levels are kept as written: DSH renders `##` as an h2 too,
        // and its heading ladder (21/19/18/14px) is what makes a reply read the same
        // here as it does there.
        const head = /^\s*(#{1,6})\s+(.*)$/.exec(line)
        if (head) {
          const level = head[1].length
          blocks.push(h(`h${level}`, {
            key: key(),
            className: `cxm-md-h cxm-md-h${level}`,
          }, ...renderInline(head[2].trim(), key(), h, onZoom, onFile)))
          i += 1
          continue
        }

        // Horizontal rule.
        if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
          blocks.push(h('hr', { key: key(), className: 'cxm-md-hr' }))
          i += 1
          continue
        }

        // Blockquote: gather the run, strip the markers, render as one quoted block.
        if (/^\s*>\s?/.test(line)) {
          const body = []
          while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
            body.push(lines[i].replace(/^\s*>\s?/, ''))
            i += 1
          }
          blocks.push(
            h('blockquote', { key: key(), className: 'cxm-md-quote' }, ...renderBlocks(body.join('\n'), key(), h, onZoom, onFile)),
          )
          continue
        }

        // Table: header row, divider row, then body rows.
        if (line.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
          const header = splitRow(line)
          i += 2
          const rows = []
          while (i < lines.length && lines[i].includes('|') && !/^\s*$/.test(lines[i])) {
            rows.push(splitRow(lines[i]))
            i += 1
          }
          blocks.push(
            h(
              'div',
              { key: key(), className: 'cxm-md-table-wrap' },
              h(
                'table',
                { className: 'cxm-md-table' },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    header.map((cell, c) => h('th', { key: c }, ...renderInline(cell, `${key()}:h${c}`, h, onZoom, onFile))),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  rows.map((row, r) =>
                    h(
                      'tr',
                      { key: r },
                      header.map((_, c) =>
                        h('td', { key: c }, ...renderInline(row[c] ?? '', `${key()}:r${r}c${c}`, h, onZoom, onFile)),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          )
          continue
        }

        // Lists. Nesting is tracked by indent so sub-bullets stay sub-bullets.
        const listItem = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line)
        if (listItem) {
          const ordered = /\d/.test(listItem[2])
          const baseIndent = listItem[1].length
          const items = [] // {indent, content[]}
          while (i < lines.length) {
            const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i])
            if (m) {
              items.push({ indent: m[1].length, text: m[3] })
              i += 1
              continue
            }
            // A plain indented line continues the previous item.
            if (items.length > 0 && /^\s{2,}\S/.test(lines[i])) {
              items[items.length - 1].text += ' ' + lines[i].trim()
              i += 1
              continue
            }
            break
          }
          // Simpler and adequate: one level of nesting by grouping consecutive items.
          const listNodes = []
          let k = 0
          while (k < items.length) {
            const level = items[k].indent
            const group = []
            while (k < items.length && items[k].indent >= level) {
              group.push(items[k])
              k += 1
            }
            listNodes.push(
              h(
                ordered ? 'ol' : 'ul',
                { key: key(), className: 'cxm-md-list' },
                group.map((it, idx) =>
                  h('li', { key: idx }, ...renderInline(it.text, `${key()}:li${idx}`, h, onZoom, onFile)),
                ),
              ),
            )
          }
          blocks.push(...listNodes)
          continue
        }

        // Paragraph: consecutive plain lines, joined with a space (Markdown soft wrap).
        const para = []
        while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^\s*(#{1,6})\s+/.test(lines[i]) &&
               !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]) && !/^\s*>\s?/.test(lines[i]) &&
               !/^\s*(`{3,}|~{3,})/.test(lines[i])) {
          para.push(lines[i].trim())
          i += 1
        }
        if (para.length > 0) {
          blocks.push(h('p', { key: key(), className: 'cxm-md-p' }, ...renderInline(para.join(' '), key(), h, onZoom, onFile)))
        } else {
          i += 1 // guard against a line that matched nothing
        }
      }
      return blocks
    }

    /**
     * Render Markdown source to React nodes.
     * @param text - the message body.
     * @param h - React.createElement.
     * @param keyPrefix - stable prefix for keys.
     */
    function renderMarkdown(text, h, keyPrefix = 'md', onZoom = null, onFile = null) {
      // One wrapper carries the Markdown typography token, so the prose inherits
      // --dsw-font-markdown-base and the first/last-margin collapse can be scoped to
      // the message instead of the whole bubble.
      return h('div', { className: 'cxm-md' }, ...renderBlocks(text, keyPrefix, h, onZoom, onFile))
    }

    /** One row in the left list. Selecting it drives the conversation pane. */
    function SessionRow({ t, session, selected, onSelect }) {
      const waiting = session.state === 'waiting'
      const showAsk = waiting && session.question
      return h(
        'button',
        {
          type: 'button',
          className: 'cxm-row',
          'data-selected': selected ? 'true' : 'false',
          'data-waiting': showAsk ? 'true' : 'false',
          'aria-current': selected ? 'true' : undefined,
          onClick: () => onSelect(session.id),
          title: session.title,
        },
        h(
          'span',
          { className: 'cxm-slot' },
          h('span', {
            className: 'cxm-dot',
            style: {
              background: `var(--dsw-alias-state-${STATE_TOKEN[session.state] ?? 'idle'}-primary)`,
            },
          }),
        ),
        h('span', { className: 'cxm-row-name' }, session.title),
        showAsk
          ? h('span', { className: 'cxm-row-ask' }, session.question)
          : h('span', { className: 'cxm-row-time' }, clock(session.updatedAt)),
      )
    }

    // ── attachments ────────────────────────────────────────────────────────
    // 一张 iPhone 截图原图就 4MB 起步，手机上传半天，而 Codex 自己读图也是按
    // 1568px 长边算的。先在浏览器里缩到这个尺寸再传：既快，也不会因为太大被拒。
    const IMAGE_MAX_EDGE = 1568
    const IMAGE_MAX_CHARS = 3_000_000   // base64 长度，约 2.2MB 原图

    function loadImageFile(file) {
      return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file)
        const image = new Image()
        image.onload = () => resolve({ image, url })
        image.onerror = () => {
          URL.revokeObjectURL(url)
          reject(new Error(file.name || 'image'))
        }
        image.src = url
      })
    }

    /** 读成 data URL：长边缩到 1568，PNG 太肥就退 JPEG。 */
    async function prepareImage(file) {
      const { image, url } = await loadImageFile(file)
      try {
        const width = image.naturalWidth || image.width
        const height = image.naturalHeight || image.height
        const scale = Math.min(1, IMAGE_MAX_EDGE / Math.max(width, height, 1))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(width * scale))
        canvas.height = Math.max(1, Math.round(height * scale))
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
        let data = canvas.toDataURL('image/png')
        if (data.length > IMAGE_MAX_CHARS) data = canvas.toDataURL('image/jpeg', 0.9)
        return { data, name: file.name || 'image.png' }
      } finally {
        URL.revokeObjectURL(url)
      }
    }

    // 模型目录整页只拉一次（服务端自己还缓存 5 分钟）。标签上要显示「GPT-6.2 Sol」
    // 这种名字，不能等用户点开选择器才去拉，否则一开始看到的是裸 id。
    let catalogPromise = null
    function loadCatalog() {
      if (!catalogPromise) {
        catalogPromise = call('POST', 'codex-monitor/models', {})
          .then((payload) => payload?.data ?? { models: [] })
          .catch((error) => {
            // 失败不缓存，下次打开选择器还能再试一次。
            catalogPromise = null
            throw error
          })
      }
      return catalogPromise
    }

    const EFFORT_KEY = {
      low: 'effort.low',
      medium: 'effort.medium',
      high: 'effort.high',
      xhigh: 'effort.xhigh',
      max: 'effort.max',
      ultra: 'effort.ultra',
    }

    /** The composer: appends a turn; never answers on the user's behalf. */
    function Composer({
      t,
      threadId,
      model,
      effort,
      dispatch,
      questions,
      onSent,
      onNote,
      onEcho,
      onEchoFailed,
    }) {
      const [draft, setDraft] = useState('')
      const [busy, setBusy] = useState(false)
      const [picked, setPicked] = useState(null)
      // 已经传上去的图：[{ path, name, url }]。url 是本地 data URL，只用来画缩略图。
      const [shots, setShots] = useState([])
      const [uploading, setUploading] = useState(false)
      // 模型目录（含每个模型支持的推理档位），第一次打开选择器时拉一次。
      const [catalog, setCatalog] = useState(null)
      const [pickerOpen, setPickerOpen] = useState(false)
      // 用户在这次打开面板之后选的模型/档位；null 表示没选过，沿用会话自己的设置。
      const [choice, setChoice] = useState(null)
      const inputRef = useRef(null)
      const fileRef = useRef(null)
      const wrapRef = useRef(null)

      // 选项是给人点的按钮。Codex 一直给字符串，但换成一个对象就会把整页带崩，
      // 所以这里既兼容对象也丢掉认不出来的值。
      const optionLabel = (option) => {
        if (typeof option === 'string') return option
        if (typeof option === 'number') return String(option)
        if (option && typeof option === 'object') {
          return asText(option.label ?? option.title ?? option.value ?? option.text ?? '')
        }
        return ''
      }
      const options = asObjects(questions)
        .flatMap((q) => asArray(q.options))
        .map(optionLabel)
        .filter((label) => label !== '')
      // 会话被桌面端占着时只能走 codex queue 送文本，模型由它决定 —— 选择器只读，
      // 点了会说清楚原因，而不是画一个按不动的箭头。
      const canModel = dispatch !== 'queue' && dispatch !== 'busy'
      const current = {
        model: choice?.model ?? model ?? null,
        effort: choice?.effort ?? effort ?? null,
      }
      const catalogModels = asObjects(catalog?.models)
      const nameOf = (id) => catalogModels.find((m) => m.id === id)?.name ?? id
      const effortLabel = (value) => (EFFORT_KEY[value] ? t(EFFORT_KEY[value]) : String(value ?? ''))
      const modelLabel = current.model
        ? [nameOf(current.model), current.effort ? effortLabel(current.effort) : null]
            .filter(Boolean)
            .join(' / ')
        : null
      // 老会话可能没记模型（model 列为空）。那时仍然要能换模型——显示一个「选模型」
      // 的入口，而不是把整个键藏起来；藏起来等于这些会话永远换不了模型。
      const chipLabel = modelLabel ?? (canModel ? t('model.choose') : null)
      const knownModel = (id) => catalogModels.some((entry) => entry.id === id)
      // 会话报的模型 id 还没进目录（或者目录还没回来）时，档位按默认模型那一组画：
      // 总比一个档位都不显示强。
      const currentEfforts = asArray(
        catalogModels.find((entry) => entry.id === current.model)?.efforts
        ?? catalogModels.find((entry) => entry.default)?.efforts
        ?? [],
      )

      // 一挂载就把目录取回来，标签才显示得出模型名。
      useEffect(() => {
        let live = true
        loadCatalog()
          .then((data) => { if (live) setCatalog(data) })
          .catch(() => {})
        return () => { live = false }
      }, [])

      // Switching sessions must not carry a half-typed message into the new one.
      useEffect(() => {
        setDraft('')
        onNote?.(null)
        setPicked(null)
        setShots([])
        setChoice(null)
        setPickerOpen(false)
      }, [threadId])

      // 会话追上来了（新模型已经写回会话）就把本地那次选择收掉，
      // 免得以后每条消息都再带一次覆盖。
      useEffect(() => {
        if (!choice) return
        // 比的是「会话报上来的」模型和档位，不是 current：current 已经把 choice
        // 算进去了，拿它比等于自问自答——刚选完就立刻被当成「会话追上了」清掉，
        // 点模型菜单完全没反应。
        if (model === choice.model && (choice.effort ?? null) === (effort ?? null)) {
          setChoice(null)
        }
      }, [model, effort, choice])

      // 输入区跟着内容长高，最多 14 行（14 × 24 = 336），再多就在里面滚 —— 和
      // DSH 的 .scroll 一样。不写这段的话 textarea 只有 rows=1 那一行，打长句子
      // 时内容被压在 36px 里滚，看起来像被截断。
      useEffect(() => {
        const el = inputRef.current
        if (!el) return
        el.style.height = 'auto'
        el.style.height = `${Math.min(el.scrollHeight, 336)}px`
      }, [draft])

      // 选择器是浮层：点外面或按 Esc 关掉。
      useEffect(() => {
        if (!pickerOpen) return undefined
        const onDown = (event) => {
          if (wrapRef.current && !wrapRef.current.contains(event.target)) setPickerOpen(false)
        }
        const onKey = (event) => {
          if (event.key === 'Escape') setPickerOpen(false)
        }
        document.addEventListener('mousedown', onDown)
        document.addEventListener('keydown', onKey)
        return () => {
          document.removeEventListener('mousedown', onDown)
          document.removeEventListener('keydown', onKey)
        }
      }, [pickerOpen])

      const addImages = async (files) => {
        const list = Array.from(files ?? [])
        if (list.length === 0) return
        setUploading(true)
        try {
          for (const file of list) {
            const prepared = await prepareImage(file)
            // 图先落到插件自己的目录：Codex 的 localImage 要的是本机路径，
            // 交给桌面端排队时更是只能给路径让它自己打开。
            const result = await call('POST', 'codex-monitor/upload', prepared)
            const saved = result?.data
            if (!saved?.path) continue
            setShots((current) => [
              ...current,
              { path: saved.path, name: saved.name ?? prepared.name, url: prepared.data },
            ])
          }
        } catch (error) {
          onNote?.({ ok: false, text: t('attach.failed', { error: error.message }) })
        } finally {
          setUploading(false)
        }
      }

      const openPicker = async () => {
        if (!canModel) {
          // 只读不是死按钮：点一下说清楚为什么切不了。
          onNote?.({ ok: false, text: t('model.locked') })
          return
        }
        setPickerOpen((open) => !open)
        if (catalog) return
        try {
          const result = await call('POST', 'codex-monitor/models', {})
          setCatalog(result?.data ?? { models: [] })
        } catch (error) {
          onNote?.({ ok: false, text: t('model.failed', { error: error.message }) })
        }
      }

      const pickModel = (entry) => {
        setChoice({
          model: entry.id,
          // 换模型时档位要跟着它支持的那一组走，否则会送一个它不认识的档位。
          // 要比的是「现在生效的档位」（会话报的或已选的），不是 pending 的 choice：
          // 没选过档位时 choice 是 null，会把会话的 高 悄悄降回默认的 低。
          effort: entry.efforts.includes(current.effort)
            ? current.effort
            : entry.defaultEffort || entry.efforts[0] || null,
        })
      }

      const pickEffort = (value) => {
        // 目录里没有的 id 不能下发给 Codex（它只认自己列出来的模型）。
        setChoice({ model: knownModel(current.model) ? current.model : null, effort: value })
      }

      const submit = async () => {
        const message = draft.trim()
        if ((!message && shots.length === 0) || busy || uploading) return
        setBusy(true)
        onNote?.(null)
        const sent = shots
        // 先把这条消息画到对话里，旁边挂个转圈。等回执回来再改状态：
        // 成功就等它落地（落地后自动消失），失败就换成红色叹号。
        const echoId = onEcho?.(message, sent.map((shot) => shot.url)) ?? null
        const body = { threadId, message: message || t('attach.defaultAsk') }
        if (choice?.model && knownModel(choice.model)) body.model = choice.model
        if (choice?.effort) body.effort = choice.effort
        if (sent.length > 0) body.images = sent.map((shot) => shot.path)
        try {
          const result = await call('POST', 'codex-monitor/send', body)
          const notes = [
            result?.uncertain
              ? t('reply.handedOverUncertain')
              : result?.native
                ? t('reply.handedOver')
                : t('reply.sent'),
          ]
          // 排队那条路图片是路径，模型是桌面端说了算 —— 都得如实说。
          if (result?.native && sent.length > 0) notes.push(t('attach.handedOver'))
          if (result?.modelApplied === false) notes.push(t('model.notApplied'))
          onNote?.({ ok: true, text: notes.join(' ') })
          setDraft('')
          setPicked(null)
          setShots([])
          onSent?.()
        } catch (error) {
          // 发失败了，把那条上屏的消息标成失败（叹号），同时保留草稿：
          // 丢了你打的字比发送失败更糟。
          if (echoId) onEchoFailed?.(echoId)
          onNote?.({
            ok: false,
            text: error.threadBusy
              ? t('reply.busy')
              : t('reply.failed', { error: error.message }),
          })
        } finally {
          setBusy(false)
        }
      }

      return h(
        'div',
        { className: 'cxm-composer' },
        options.length > 0
          ? h(
              'div',
              { className: 'cxm-opts' },
              h('span', { className: 'cxm-opts-label' }, t('reply.options')),
              options.map((option, index) =>
                h(
                  'button',
                  {
                    key: index,
                    type: 'button',
                    className: 'cxm-opt',
                    'data-picked': picked === index ? 'true' : 'false',
                    'aria-pressed': picked === index,
                    onClick: () => {
                      setDraft(option)
                      setPicked(index)
                    },
                  },
                  option,
                ),
              ),
            )
          : null,
        h(
          'div',
          { className: 'cxm-card' },
          // 附件缩略图排在输入区上面，和 DSH 的附件条一样：传上去就能看见，
          // 每张右上角一个移除键。
          shots.length > 0 || uploading
            ? h(
                'div',
                { className: 'cxm-attach' },
                shots.map((shot, index) =>
                  h(
                    'div',
                    { className: 'cxm-thumb', key: shot.path },
                    h('img', { src: shot.url, alt: shot.name, title: shot.name }),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'cxm-thumb-x',
                        title: t('attach.remove'),
                        'aria-label': t('attach.remove'),
                        onClick: () =>
                          setShots((list) => list.filter((_, i) => i !== index)),
                      },
                      '×',
                    ),
                  ),
                ),
                uploading
                  ? h('div', { className: 'cxm-thumb cxm-thumb-busy' }, t('attach.uploading'))
                  : null,
              )
            : null,
          // 输入区和占位提示叠在一个定位上下文里：提示是绝对定位的一行字，
          // 不参与 textarea 的排版，所以空着的时候输入区就是干干净净的 36px。
          h(
            'div',
            { className: 'cxm-input-wrap' },
            h('textarea', {
              ref: inputRef,
              className: 'cxm-textarea',
              rows: 1,   // 空时只占一行，和 DSH 的 min-height:36px 对应；不写会默认 2 行
              value: draft,
              'aria-label': t('reply.placeholder'),
              onChange: (event) => setDraft(event.target.value),
              onKeyDown: (event) => {
                if (event.key !== 'Enter') return
                // 输入法选词时的 Enter 是确认候选词，不是发送。
                if (event.nativeEvent?.isComposing || event.isComposing) return
                // Enter 发送；Shift/⌘/Ctrl+Enter 换行，和 DSH 的 fixed.newline 一致。
                if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return
                event.preventDefault()
                submit()
              },
            }),
            // 只在真的空着的时候画提示（DSH 的 showPlaceholder 也是 draft === ''）。
            draft === ''
              ? h('div', { className: 'cxm-placeholder', 'aria-hidden': 'true' }, t('reply.placeholder'))
              : null,
          ),
          // 卡片里那一行控件，和 DSH 的 .uV2eYG_row 一致：左边「+」，右边模型
          // 选择器 + 发送键，两端对齐。
          h(
            'div',
            { className: 'cxm-card-row' },
            h(
              'button',
              {
                type: 'button',
                className: 'cxm-attach-btn',
                title: t('attach.add'),
                'aria-label': t('attach.add'),
                disabled: busy || uploading,
                onClick: () => fileRef.current?.click(),
              },
              h(
                'svg',
                { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
                h('path', {
                  d: 'M8 3v10M3 8h10',
                  stroke: 'currentColor',
                  'stroke-width': 1.4,
                  'stroke-linecap': 'round',
                }),
              ),
            ),
            // 真正的文件选择器，藏在按钮后面：accept 只放图片，支持一次选多张。
            h('input', {
              ref: fileRef,
              className: 'cxm-file',
              type: 'file',
              accept: 'image/*',
              multiple: true,
              onChange: (event) => {
                addImages(event.target.files)
                event.target.value = ''
              },
            }),
            h(
              'div',
              { className: 'cxm-trailing' },
              chipLabel
                ? h(
                    'div',
                    { className: 'cxm-model-wrap', ref: wrapRef },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'cxm-model',
                        'data-locked': canModel ? 'false' : 'true',
                        'aria-haspopup': 'menu',
                        'aria-expanded': pickerOpen ? 'true' : 'false',
                        title: canModel ? t('model.pick') : t('model.locked'),
                        onClick: openPicker,
                      },
                      h('span', { className: 'cxm-model-label' }, chipLabel),
                      canModel
                        ? h(
                            'svg',
                            { width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none', 'aria-hidden': 'true' },
                            h('path', {
                              d: 'M3 4.5 6 7.5 9 4.5',
                              stroke: 'currentColor',
                              'stroke-width': 1.3,
                              'stroke-linecap': 'round',
                              'stroke-linejoin': 'round',
                            }),
                          )
                        : null,
                    ),
                    pickerOpen
                      ? h(
                          'div',
                          { className: 'cxm-picker', role: 'menu' },
                          h('div', { className: 'cxm-picker-head' }, t('model.models')),
                          (catalog?.models ?? []).map((entry) =>
                            h(
                              'button',
                              {
                                key: entry.id,
                                type: 'button',
                                role: 'menuitemradio',
                                className: 'cxm-picker-item',
                                'data-active': current.model === entry.id ? 'true' : 'false',
                                'aria-checked': current.model === entry.id,
                                onClick: () => pickModel(entry),
                              },
                              h('span', { className: 'cxm-picker-name' }, entry.name),
                              entry.description
                                ? h('span', { className: 'cxm-picker-desc' }, entry.description)
                                : null,
                            ),
                          ),
                          !catalog
                            ? h('div', { className: 'cxm-picker-note' }, t('model.loading'))
                            : null,
                          currentEfforts.length > 0
                            ? h('div', { className: 'cxm-picker-head' }, t('model.effort'))
                            : null,
                          currentEfforts.length > 0
                            ? h(
                                'div',
                                { className: 'cxm-efforts' },
                                currentEfforts.map((value) =>
                                  h(
                                    'button',
                                    {
                                      key: value,
                                      type: 'button',
                                      className: 'cxm-effort',
                                      'data-active': current.effort === value ? 'true' : 'false',
                                      'aria-pressed': current.effort === value,
                                      onClick: () => pickEffort(value),
                                    },
                                    effortLabel(value),
                                  ),
                                ),
                              )
                            : null,
                        )
                      : null,
                  )
                : null,
              h(
                'button',
                {
                  type: 'button',
                  className: 'cxm-send',
                  'aria-label': busy ? t('reply.sending') : t('reply.send'),
                  title: busy ? t('reply.sending') : t('reply.send'),
                  disabled: busy || uploading || (!draft.trim() && shots.length === 0),
                  onClick: submit,
                },
                // 图标和 DSH 一致：静止时是上箭头，发送中换成转圈。
                busy
                  ? h(
                      'svg',
                      {
                        className: 'cxm-send-spin',
                        viewBox: '0 0 16 16',
                        width: 16,
                        height: 16,
                        'aria-hidden': 'true',
                      },
                      h('circle', {
                        cx: 8, cy: 8, r: 6, fill: 'none',
                        stroke: 'currentColor', strokeOpacity: 0.35, strokeWidth: 2,
                      }),
                      h('path', {
                        d: 'M8 2a6 6 0 0 1 6 6',
                        fill: 'none', stroke: 'currentColor',
                        strokeWidth: 2, strokeLinecap: 'round',
                      }),
                    )
                  : h(
                      'svg',
                      { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' },
                      h('path', {
                        d: 'M8.3125 0.980183C8.66767 1.0531 8.97902 1.20418 9.2627 1.43233C9.48724 1.61297 9.73029 1.85793 9.97949 2.10714L14.707 6.83468L13.293 8.24874L9 3.95577V15.0417H7V3.95577L2.70703 8.24874L1.29297 6.83468L6.02051 2.10714C6.26971 1.85793 6.51277 1.61297 6.7373 1.43233C6.97662 1.23986 7.28445 1.04402 7.6875 0.980183C7.8973 0.947006 8.1031 0.95516 8.3125 0.980183Z',
                        fill: 'currentColor',
                      }),
                    ),
              ),
            ),
          ),
        ),
      )
    }

    /** 列表开合开关。图标是两栏示意：列表在右边，所以填实的是右栏。 */
    function ListToggle({ t, listOpen, onToggle }) {
      const label = listOpen ? t('list.hide') : t('list.show')
      return h(
        'button',
        {
          type: 'button',
          className: 'cxm-list-toggle',
          onClick: onToggle,
          title: label,
          'aria-label': label,
          'aria-expanded': listOpen ? 'true' : 'false',
        },
        h(
          'svg',
          { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
          h('rect', {
            x: 1.75,
            y: 2.75,
            width: 12.5,
            height: 10.5,
            rx: 2,
            stroke: 'currentColor',
            'stroke-width': 1.3,
          }),
          h('path', { d: 'M9.75 2.75v10.5', stroke: 'currentColor', 'stroke-width': 1.3 }),
          // 右栏填实表示列表可见；收起时只留下空栏，图标自己说明状态。
          listOpen
            ? h('rect', { x: 10.8, y: 4.1, width: 2.1, height: 7.8, rx: 0.9, fill: 'currentColor' })
            : null,
        ),
      )
    }

    // 预览层一次渲染多少行正文。一个 256KB 的日志能有上万行，全铺出来手机上会卡；
    // 带行号的链接也只需要目标行附近，所以按窗口渲染。
    const PREVIEW_TEXT_LINES = 1200
    const joinPath = (dir, name) => `${String(dir).replace(/[\\/]+$/, '')}/${name}`

    /**
     * 本机文件的预览层：点开对话里 [截图](/tmp/x.png) 这类链接时出现。
     * 内容由插件后端读（浏览器打不开 file:// 路径），按后端给的 kind 分几种形态：
     * 图片铺开看、PDF 一页页画成图、HTML 进沙箱 iframe、文本带行号（链接带 :行号
     * 就滚到那一行）、目录列一层、其它说明一下。
     */
    /**
     * PDF：服务端用 PDFKit 把每页画成 JPEG，这里按需一页页取。
     * 不在 iframe 里塞 PDF 是因为手机上的 WebView 没有 PDF 阅读器——那样点开是一片白，
     * 而画成图以后手机和桌面看到的是同一个东西。
     */
    function PdfPreview({ t, file, scrollRef, zoomed, onToggleZoom }) {
      const total = Math.max(1, asNumber(file.pages))
      // 每页一个状态：还没取 / 正在画 / 画好了 / 这一页画不出来。
      const [pages, setPages] = useState({})
      // 正在路上的页号放在 ref 里：setState 是异步的，滚动事件会连着来。
      const pending = useRef({})

      const load = (index) => {
        if (index < 1 || index > total || pending.current[index]) return
        pending.current[index] = true
        setPages((prev) => ({ ...prev, [index]: { phase: 'loading' } }))
        call('POST', 'codex-monitor/file', { path: file.path, page: index })
          .then((payload) => {
            const data = payload?.data ?? null
            const ready = data?.ok !== false && typeof data?.dataUrl === 'string'
            setPages((prev) => ({
              ...prev,
              [index]: ready
                ? { phase: 'ready', dataUrl: data.dataUrl }
                : { phase: 'error' },
            }))
          })
          .catch(() => {
            setPages((prev) => ({ ...prev, [index]: { phase: 'error' } }))
          })
      }

      // 第一页先出来，剩下的等滚到附近再取：几十页的 PDF 也不该一次拉几百 MB。
      useEffect(() => {
        pending.current = {}
        setPages({})
        load(1)
      }, [file.path])

      useEffect(() => {
        const box = scrollRef?.current
        if (!box) return
        let stopped = false
        const next = () => {
          for (let index = 1; index <= total; index += 1) {
            if (!pages[index]) return index
          }
          return null
        }
        const maybeLoad = () => {
          if (stopped) return
          const index = next()
          if (index === null) return
          // 一页比屏幕还矮时根本没得滚，那就直接接着取——否则下面永远是空白。
          const notScrollable = box.scrollHeight <= box.clientHeight + 4
          const nearBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 600
          if (notScrollable || nearBottom) load(index)
        }
        box.addEventListener('scroll', maybeLoad, { passive: true })
        // 首屏不满一屏时没有滚动事件，用个慢轮询把后面的页补上。
        const timer = setInterval(maybeLoad, 400)
        maybeLoad()
        return () => {
          stopped = true
          box.removeEventListener('scroll', maybeLoad)
          clearInterval(timer)
        }
      }, [pages, total, file.path])

      const items = []
      for (let index = 1; index <= total; index += 1) {
        const page = pages[index]
        // 还没轮到的页不占位：不然一打开就是几十个空白框。
        if (!page) break
        const zoomedNow = zoomed === index
        items.push(
          h(
            'div',
            {
              key: index,
              className: 'cxm-preview-page',
              'data-zoom': zoomedNow ? 'true' : 'false',
              'data-zoomable': page.phase === 'ready' ? 'true' : 'false',
              onClick: () => {
                if (page.phase === 'ready') onToggleZoom?.(index)
              },
            },
            page.phase === 'ready'
              ? h('img', {
                  className: 'cxm-preview-page-img',
                  src: page.dataUrl,
                  alt: t('file.pdfPage', { n: index, total }),
                })
              : h(
                  'div',
                  { className: 'cxm-preview-note' },
                  page.phase === 'error'
                    ? t('file.pdfFailed')
                    : t('file.pdfLoading', { n: index }),
                ),
            h('div', { className: 'cxm-preview-page-no' }, t('file.pdfPage', { n: index, total })),
          ),
        )
      }
      return h('div', { className: 'cxm-preview-pages' }, items)
    }

    function FilePreview({ t, href, onClose }) {
      // 目录能一层层点进去，「上一级」得知道来路，所以用栈记路径。
      const [stack, setStack] = useState([href])
      const [state, setState] = useState({ phase: 'loading' })
      // 截图按宽度铺满还是按原尺寸看：手机上铺满只有三百多像素，细节还是糊的，
      // 所以点一下切到 1:1。canZoom 由图片加载后量出来，比容器还小的图就别提示。
      const [zoomed, setZoomed] = useState(false)
      const [canZoom, setCanZoom] = useState(false)
      // PDF 的「放大」是按页的：点第几页就放大第几页。
      const [zoomedPage, setZoomedPage] = useState(null)
      const bodyRef = useRef(null)
      const shellRef = useRef(null)
      const current = stack[stack.length - 1]

      useEffect(() => {
        let alive = true
        setState({ phase: 'loading' })
        setZoomed(false)
        setCanZoom(false)
        setZoomedPage(null)
        call('POST', 'codex-monitor/file', { path: current })
          .then((payload) => {
            if (alive) setState({ phase: 'ready', data: payload?.data ?? null })
          })
          .catch((error) => {
            if (alive) setState({ phase: 'error', error: String(error?.message ?? error) })
          })
        return () => {
          alive = false
        }
      }, [current])

      // 打开就把焦点拿过来：Esc 关闭，Tab 也不会跑到后面的对话里。
      useEffect(() => {
        shellRef.current?.focus?.()
      }, [])

      // 带行号的链接，把那一行滚到眼前——不然打开还是文件开头，等于没定位。
      // 不用 scrollIntoView：它连后面的对话一起滚；自己算 scrollTop，并让顶边
      // 落在整行上，否则顶上会露出半行字。
      useEffect(() => {
        const box = bodyRef.current
        if (!box) return
        const hit = box.querySelector('[data-hit="true"]')
        if (!hit) {
          box.scrollTop = 0
          return
        }
        const boxTop = box.getBoundingClientRect().top
        const target = box.scrollTop + hit.getBoundingClientRect().top - boxTop
          - box.clientHeight / 2 + hit.offsetHeight / 2
        box.scrollTop = Math.max(0, target)
      }, [state])

      const data = state.phase === 'ready' ? state.data : null
      const shownPath = data?.path ?? current

      const textBody = (file) => {
        const all = String(file.text ?? '').split('\n')
        const hitLine = file.line && file.line > 0 ? file.line : 0
        let from = 0
        if (all.length > PREVIEW_TEXT_LINES) {
          const half = Math.floor(PREVIEW_TEXT_LINES / 2)
          from = hitLine > half ? Math.min(hitLine - half, all.length - PREVIEW_TEXT_LINES) : 0
        }
        const slice = all.slice(from, from + PREVIEW_TEXT_LINES)
        return h(
          'div',
          null,
          h(
            'div',
            { className: 'cxm-preview-code' },
            slice.map((line, index) => {
              const no = from + index + 1
              return h(
                'div',
                {
                  key: no,
                  className: 'cxm-preview-line',
                  'data-hit': hitLine === no ? 'true' : 'false',
                },
                h('span', { className: 'cxm-preview-ln' }, String(no)),
                h('span', { className: 'cxm-preview-src' }, line),
              )
            }),
          ),
          file.truncated || all.length > PREVIEW_TEXT_LINES
            ? h('div', { className: 'cxm-preview-note' }, t('file.truncated'))
            : null,
        )
      }

      const dirBody = (folder) => {
        const entries = folder.entries ?? []
        return h(
          'div',
          null,
          entries.length === 0
            ? h('div', { className: 'cxm-preview-note' }, t('file.emptyDir'))
            : entries.map((entry) =>
                h(
                  'button',
                  {
                    key: entry.name,
                    type: 'button',
                    className: 'cxm-preview-entry',
                    'data-dir': entry.dir ? 'true' : 'false',
                    onClick: () => setStack((prev) => [...prev, joinPath(folder.path, entry.name)]),
                  },
                  h('span', { className: 'cxm-preview-entry-name' }, entry.dir ? `${entry.name}/` : entry.name),
                  entry.dir
                    ? null
                    : h('span', { className: 'cxm-preview-entry-size' }, humanSize(entry.size)),
                ),
              ),
          folder.truncated ? h('div', { className: 'cxm-preview-note' }, t('file.truncated')) : null,
        )
      }

      let body = null
      let footer = null
      // PDF 一打开就提示怎么放大，和图片预览保持一致。
      if (state.phase === 'ready' && data?.kind === 'pdf') {
        footer = h(
          'div',
          { className: 'cxm-preview-foot' },
          t(zoomedPage !== null ? 'file.zoomOut' : 'file.zoomIn'),
        )
      }
      if (state.phase === 'loading') {
        body = h('div', { className: 'cxm-preview-note' }, t('file.loading'))
      } else if (state.phase === 'error') {
        body = h('div', { className: 'cxm-preview-note' }, t('file.error', { error: state.error }))
      } else if (!data || data.ok === false) {
        body = h(
          'div',
          { className: 'cxm-preview-note' },
          data?.kind === 'denied' ? t('file.denied') : t('file.missing'),
        )
      } else if (data.kind === 'image') {
        const toggle = () => {
          if (canZoom) setZoomed((value) => !value)
        }
        footer = canZoom
          ? h(
              'div',
              { className: 'cxm-preview-foot' },
              t(zoomed ? 'file.zoomOut' : 'file.zoomIn'),
            )
          : null
        body = h(
          'button',
            {
              key: 'figure',
              type: 'button',
              className: 'cxm-preview-figure',
              'data-zoom': zoomed ? 'true' : 'false',
              'data-zoomable': canZoom ? 'true' : 'false',
              onClick: toggle,
              title: canZoom ? t(zoomed ? 'file.zoomOut' : 'file.zoomIn') : null,
            },
            h('img', {
              className: 'cxm-preview-img',
              src: data.dataUrl,
              alt: t('file.imageAlt'),
              onLoad: (event) => {
                const img = event.currentTarget
                setCanZoom(img.naturalWidth > img.clientWidth + 8)
              },
            }),
        )
      } else if (data.kind === 'dir') {
        body = dirBody(data)
      } else if (data.kind === 'text') {
        body = textBody(data)
      } else if (data.kind === 'pdf') {
        body = h(PdfPreview, {
          t,
          file: data,
          scrollRef: bodyRef,
          zoomed: zoomedPage,
          onToggleZoom: (index) => setZoomedPage((prev) => (prev === index ? null : index)),
        })
      } else if (data.kind === 'html') {
        // 本地 HTML 是不可信输入：放进沙箱 iframe（不透明源），脚本能跑但碰不到
        // DSH 的页面和存储。资源已经在服务端内联好了，不需要它再发请求。
        body = h('iframe', {
          className: 'cxm-preview-frame',
          title: baseName(data.path),
          srcDoc: asText(data.html),
          sandbox: 'allow-scripts',
          referrerPolicy: 'no-referrer',
        })
        // 说清楚这是只读沙箱：不然用户会以为在预览里点链接能操作 DSH。
        footer = h(
          'div',
          { className: 'cxm-preview-foot' },
          asNumber(data.dropped) > 0
            ? t('file.htmlDropped', { n: asNumber(data.dropped) })
            : t('file.htmlNote'),
        )
      } else {
        body = h('div', { className: 'cxm-preview-note' }, t('file.binary', { size: humanSize(data.size) }))
      }

      return h(
        'div',
        {
          className: 'cxm-preview',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('file.preview'),
          tabIndex: -1,
          ref: shellRef,
          onKeyDown: (event) => {
            if (event.key === 'Escape') onClose()
          },
        },
        h(
          'div',
          { className: 'cxm-preview-head' },
          stack.length > 1
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'cxm-preview-back',
                  title: t('file.back'),
                  'aria-label': t('file.back'),
                  onClick: () => setStack((prev) => prev.slice(0, -1)),
                },
                ChevronGlyph(),
              )
            : null,
          h(
            'div',
            { className: 'cxm-preview-titles' },
            h('div', { className: 'cxm-preview-name', title: shownPath }, baseName(shownPath)),
            h('div', { className: 'cxm-preview-path', title: shownPath }, shownPath),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'cxm-preview-close',
              title: t('file.close'),
              'aria-label': t('file.close'),
              onClick: onClose,
            },
            CloseGlyph(),
          ),
        ),
        h(
          'div',
          {
            className: 'cxm-preview-body',
            ref: bodyRef,
            'data-frame': data?.kind === 'html' ? 'true' : undefined,
          },
          body,
        ),
        footer,
      )
    }

    /** One transcript entry: a message bubble, or a collapsed action line. */
    /**
     * 一轮里的中间过程：默认收起，只露一行「用时 X」，点开才看到命令和阶段说明。
     * Codex 就是这么显示的——正文留给最终答复，过程收进可展开的一行。
     */
    function WorkBlock({ t, entry }) {
      const [open, setOpen] = useState(false)
      // 折叠块里的正文同样可能带图，点开也要能放大。
      const [zoom, setZoom] = useState(null)
      // 折叠块里也可能有指向本机文件的链接，点开同样要能预览。
      const [preview, setPreview] = useState(null)
      const rows = asObjects(entry.entries)
      const time = elapsed(entry.durationMs)
      const label = time ? t('work.elapsed', { time }) : t('work.steps', { n: rows.length })
      return h(
        'div',
        { className: 'cxm-work', 'data-open': open ? 'true' : 'false' },
        h(
          'button',
          {
            type: 'button',
            className: 'cxm-work-head',
            'aria-expanded': open ? 'true' : 'false',
            'aria-label': open ? t('work.collapse') : t('work.expand'),
            onClick: () => setOpen((v) => !v),
          },
          h('span', { className: 'cxm-work-time' }, label),
          h('span', { className: 'cxm-work-chevron' }, ChevronGlyph()),
        ),
        open
          ? h(
              'div',
              { className: 'cxm-work-body' },
              rows.map((row, index) =>
                row.role === 'action'
                  ? h(
                      'div',
                      { key: index, className: 'cxm-action' },
                      h('b', null, asText(row.label)),
                      h('span', { className: 'cxm-cmd', title: asText(row.text) }, asText(row.text)),
                      (row.count ?? 1) > 1
                        ? h('span', { className: 'cxm-run' }, t('chat.actionRun', { n: row.count }))
                        : null,
                    )
                  : h(
                      'div',
                      { key: index, className: 'cxm-work-say' },
                      renderMarkdown(asText(row.text), h, 'agent', setZoom, setPreview),
                    ),
              ),
            )
          : null,
        zoom
          ? h(
              'div',
              {
                key: 'zoom',
                className: 'cxm-zoom',
                role: 'dialog',
                'aria-modal': 'true',
                'aria-label': t('chat.imageAlt', { n: 1 }),
                tabIndex: 0,
                onClick: () => setZoom(null),
                onKeyDown: (event) => {
                  if (event.key === 'Escape') setZoom(null)
                },
              },
              h('img', { className: 'cxm-zoom-img', src: zoom, alt: '' }),
            )
          : null,
        preview
          ? h(FilePreview, {
              key: `preview:${preview}`,
              t,
              href: preview,
              onClose: () => setPreview(null),
            })
          : null,
      )
    }

    function Entry({ t, entry, cwd }) {
      // 点缩略图放大看。放在这里而不是全局，是因为一次只会展开一张。
      const [zoom, setZoom] = useState(null)
      // 点正文里指向本机文件的链接时，在这里挂预览层（一次只开一个）。
      const [preview, setPreview] = useState(null)
      // 复制成功要当场给个反馈（勾），否则用户不知道点没点上。
      const [copied, setCopied] = useState(false)
      useEffect(() => {
        if (!copied) return undefined
        const timer = setTimeout(() => setCopied(false), 1600)
        return () => clearTimeout(timer)
      }, [copied])
      // 不是对象就当这条不存在。挡在 hook 之后，避免 hook 数量在两次渲染间变来变去。
      if (!entry || typeof entry !== 'object') return null
      const text = asText(entry.text)
      const shots = asArray(entry.images).filter((src) => typeof src === 'string')
      const asks = asObjects(entry.questions)
      if (entry.role === 'work') return h(WorkBlock, { t, entry })
      if (entry.role === 'action') {
        const run = asNumber(entry.count) || 1
        return h(
          'div',
          { className: 'cxm-action' },
          h('b', null, asText(entry.label)),
          h('span', { className: 'cxm-cmd', title: text }, text),
          run > 1
            ? h(
                'span',
                { className: 'cxm-run', title: `${asText(entry.lastLabel)} ${asText(entry.lastText)}`.trim() },
                t('chat.actionRun', { n: run }),
              )
            : null,
        )
      }
      const mine = entry.role === 'user'
      // 刚发出去还没落到历史里的那条：先按用户消息画出来，再挂一个角标。
      const echo = entry.echo ? entry.echo : null
      const body = h(
        'div',
        {
          className: 'cxm-msg',
          'data-role': mine ? 'user' : 'agent',
          'data-final': entry.final ? 'true' : 'false',
          'data-echo': echo ? (echo === 'failed' ? 'failed' : 'true') : undefined,
        },
        // 图放在气泡外面，和 DSH 一样单独成一行：气泡有内边距，塞进去会贴边。
        shots.length > 0
          ? h(
              'div',
              { className: 'cxm-shots' },
              shots.map((src, index) =>
            h('img', {
              key: index,
              className: 'cxm-shot',
              src,
              alt: t('chat.imageAlt', { n: index + 1 }),
              loading: 'lazy',
              tabIndex: 0,
              role: 'button',
              onClick: () => setZoom(src),
              onKeyDown: (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  setZoom(src)
                }
              },
            }),
              ),
            )
          : null,
        text || !mine
          ? h(
              'div',
              { className: 'cxm-bubble' },
              // Codex replies in Markdown; the user's own text stays literal, since it is
              // whatever they typed and reinterpreting it as markup would be surprising.
              text
                ? mine
                  ? text
                  : renderMarkdown(text, h, 'agent', setZoom, setPreview)
                : null,
            )
          : null,
        asks.length > 0
          ? h(
              'div',
              { className: 'cxm-ask-block' },
              h('div', { className: 'cxm-ask-title' }, t('chat.askingYou')),
              asks.map((q, index) =>
                h('div', { key: index, className: 'cxm-ask-q' }, asText(q.title ?? q.question ?? '')),
              ),
            )
          : null,
        // 改过的文件挂在答复下面，和 DSH 一样是这一轮的产出，不是一条命令。
        entry.changes ? h(ChangedFiles, { t, changes: entry.changes, cwd }) : null,
        mine
          ? h(
              'div',
              { className: 'cxm-echo-row' },
              echo ? h(EchoMark, { status: echo }) : null,
              h('div', { className: 'cxm-stamp' }, messageClock(entry.at, t)),
            )
          : null,
        // 答复末尾那排操作：DSH 是 copy + 反馈 + 分支 + 时间。插件能真做的只有
        // 复制，所以只放这一个 —— 摆一排点了没反应的按钮比少几个更糟。
        !mine && text
          ? h(
              'div',
              { className: 'cxm-actions', 'data-clock': 'end' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'cxm-action-btn',
                  'aria-label': copied ? t('chat.copied') : t('chat.copy'),
                  title: copied ? t('chat.copied') : t('chat.copy'),
                  onClick: async () => {
                    try {
                      await navigator.clipboard.writeText(entry.text ?? '')
                      setCopied(true)
                    } catch (error) {
                      // 剪贴板被拒绝（非安全上下文 / 没授权）时不要静默失败。
                      setCopied(false)
                    }
                  },
                },
                copied ? h(CheckGlyph) : h(CopyGlyph),
              ),
              h('span', { className: 'cxm-actions-end' },
                h('span', { className: 'cxm-action-clock' }, messageClock(entry.at, t))),
            )
          : null,
      )
      // 放大看图和文件预览都挂在消息外层；同时只会开一个。
      const overlays = []
      if (zoom) {
        overlays.push(
          h(
            'div',
            {
              key: 'zoom',
              className: 'cxm-zoom',
              role: 'dialog',
              'aria-modal': 'true',
              'aria-label': t('chat.imageAlt', { n: 1 }),
              tabIndex: 0,
              onClick: () => setZoom(null),
              onKeyDown: (event) => {
                if (event.key === 'Escape') setZoom(null)
              },
            },
            h('img', { className: 'cxm-zoom-img', src: zoom, alt: '' }),
          ),
        )
      }
      if (preview) {
        overlays.push(
          h(FilePreview, {
            key: `preview:${preview}`,
            t,
            href: preview,
            onClose: () => setPreview(null),
          }),
        )
      }
      if (overlays.length === 0) return body
      return [body, ...overlays]
    }

    /**
     * 底部那一行：左边是发送回执或操作提示，右边是 DSH 的会话统计。
     *
     * 统计三段的顺序和 DSH 的 dock 一致：轮次步数、token 总量、缓存命中，
     * 最后是上下文占用环。没数据的那几段直接不画，不留空壳。
     */
    function StatusBar({ t, note, stats, contextPercent }) {
      const turns = Number(stats?.turns) || 0
      const steps = Number(stats?.steps) || 0
      const tokensUsed = Number(stats?.tokensUsed) || 0
      const cacheHit = stats?.cacheHitPercent
      const ctx = Number(contextPercent) || 0
      const showCounts = steps > 0
      const showUsage = tokensUsed > 0
      const showCache = cacheHit !== null && cacheHit !== undefined
      return h(
        'div',
        {
          className: 'cxm-statusbar',
          role: 'status',
          'aria-live': 'polite',
          'data-tone': note ? (note.ok ? 'ok' : 'bad') : 'plain',
        },
        h('span', { className: 'cxm-statusbar-dot', 'aria-hidden': 'true' }),
        h('span', { className: 'cxm-statusbar-text' }, note ? note.text : t('reply.note')),
        showCounts || showUsage || showCache || ctx > 0
          ? h(
              'div',
              { className: 'cxm-stats', style: { marginLeft: 'auto' } },
              showCounts
                ? h(
                    'span',
                    { className: 'cxm-stat-pill', title: t('stats.counts', { turns, steps }) },
                    h(GaugeGlyph),
                    h(
                      'span',
                      { className: 'cxm-stat-label' },
                      t('stats.counts', { turns, steps }),
                    ),
                  )
                : null,
              showUsage
                ? h(
                    'span',
                    { className: 'cxm-stat-pill', title: `${formatTokens(tokensUsed)} tok` },
                    h(DatabaseGlyph),
                    h(
                      'span',
                      { className: 'cxm-stat-label' },
                      `${formatTokens(tokensUsed)} tok`,
                    ),
                    showCache
                      ? h('span', {
                          className: 'cxm-stat-sep cxm-stat-cache',
                          'aria-hidden': 'true',
                        }, '·')
                      : null,
                    showCache
                      ? h(
                          'span',
                          { className: 'cxm-stat-label cxm-stat-cache' },
                          t('stats.cacheHit', { percent: cacheHit }),
                        )
                      : null,
                  )
                : null,
              ctx > 0
                ? h(ContextMeter, { percent: ctx, label: t('stats.context', { percent: ctx }) })
                : null,
            )
          : null,
      )
    }

    /** The right pane: header, scrolling transcript, composer. */
    function Conversation({ t, listOpen, onToggleList, session, detail, error, onRetry, onSent }) {
      const scroller = useRef(null)
      const stick = useRef(true)
      // 向上滚加载出来的更早条目。轮询刷新只会换掉 detail 里的最近一页，
      // 这些更早的必须留着，否则每 5 秒就把用户翻上去的内容冲掉。
      const [older, setOlder] = useState([])
      const [before, setBefore] = useState(null)
      const [hasMore, setHasMore] = useState(false)
      // 发送回执放在最底部的状态栏，不塞进输入框：输入框只放输入，
      // 结果和「正在跑」的提示统一在底部一行里说。
      const [note, setNote] = useState(null)
      // 自己刚发出去、还没落进历史的那些消息。发完立刻上屏，否则要等到
      // 下一轮刷新（最多 5 秒）才看得见，用户会以为没发出去。
      const [pending, setPending] = useState([])
      const olderKey = useRef(null)
      const echoSeq = useRef(0)
      // 一次只允许有一个「取上一页」在飞：滚到顶、下拉、滚轮都会调它，
      // 用 state 判断会慢一拍（同一帧里连调两次都看得见还没开始）。
      const loadingRef = useRef(false)
      // 下拉手势的起点：贴到顶边再往下拉时滚动区不动，也就不会有 scroll 事件。
      const pullFrom = useRef(null)
      // 上一次的滚动位置。刚打开会话、内容还在铺开时会先来一个 scrollTop=0 的
      // 事件，那不是用户滚上去的，不该为它去取上一页。
      const lastTop = useRef(null)

      const fresh = asObjects(detail?.transcript)
      // pushEcho 是在回调里读历史的，闭包里那份可能已经过期，用 ref 拿最新的。
      const freshRef = useRef(fresh)
      freshRef.current = fresh
      const base = older.length ? [...older, ...fresh] : fresh
      // 历史里出现了同样的文字，就说明这条真的落地了，把临时的那条收掉。
      // 只比文字不比时间：投递走的是排队，落地的时刻可能比发送晚很多。
      // 同一个句子可能被发过好几次，所以按「第几次出现」对账：发出去的时候
      // 历史里已经有几条同文的，只有多出来的那条才算这条落地。
      const sameText = (entry, text) => entry.role === 'user' && (entry.text ?? '') === text
      const landed = (item) => fresh.filter((e) => sameText(e, item.text)).length > item.seen
      const echoes = pending
        .filter((item) => !landed(item))
        .map((item) => ({
          role: 'user',
          at: item.at,
          text: item.text,
          images: item.images,
          echo: item.status,
        }))
      const entries = echoes.length ? [...base, ...echoes] : base
      // 后台投递是异步的，失败时 HTTP 早就返回成功了。不在这里说一声，
      // 用户只会看到任务「没动静」，然后以为是自己没发出去。
      const delivery = detail?.lastDelivery ?? null
      const deliveryFailed = delivery && delivery.delivered === false ? delivery : null
      const count = entries.length
      const truncated = detail?.transcriptTruncated === true

      // 换会话就把翻上去的内容清掉，否则会串到另一个会话里。
      // stick 也要复位：上一个会话可能被你滚上去过，那不该影响新会话的初始位置。
      useEffect(() => {
        setOlder([])
        setBefore(null)
        setHasMore(false)
        setNote(null)
        // 换会话时把上一条会话的临时消息清掉，否则会串到别的会话里。
        setPending([])
        olderKey.current = null
        lastTop.current = null
        pullFrom.current = null
        stick.current = true
      }, [session.id])

      // 详情每次刷新都会带来新的 before/hasMore，用它同步游标。
      useEffect(() => {
        if (olderKey.current === session.id) return
        if (detail?.transcriptBefore) {
          setBefore(detail.transcriptBefore)
          setHasMore(detail.transcriptHasMore === true)
          olderKey.current = session.id
        }
      }, [detail, session.id])

      // 上屏那一刻就把视图带到底部：自己发的消息自己得看得见。
      const pushEcho = useCallback((text, images) => {
        echoSeq.current += 1
        const id = `echo-${echoSeq.current}`
        stick.current = true
        const history = freshRef.current
        setPending((list) => [
          // 上一条同样的文字发失败了，这次重发就把它顶掉，别堆两条。
          ...list.filter((item) => !(item.text === text && item.status === 'failed')),
          {
            id,
            text,
            // 附件先按本地的 data URL 画出来：图已经传上去了，历史里那条要等
            // Codex 收下才有，不该让用户盯着一片空白等。
            images: images && images.length > 0 ? images : undefined,
            status: 'sending',
            at: Date.now() / 1000,
            // 发出去那一刻历史里已有几条同文（含还在等的），用来认出哪条是自己。
            seen:
              history.filter((e) => e.role === 'user' && (e.text ?? '') === text).length +
              list.filter((item) => item.text === text).length,
          },
        ])
        return id
      }, [])

      const failEcho = useCallback((id) => {
        setPending((list) =>
          list.map((item) => (item.id === id ? { ...item, status: 'failed' } : item)),
        )
      }, [])

      // 历史变长了就清掉已经落地的那几条临时消息。不清的话，等这条真的进了
      // 历史，再发一次同样的文字就会被误判成「已经落地」，界面什么都不显示。
      useEffect(() => {
        setPending((list) => {
          const keep = list.filter(
            (item) =>
              fresh.filter((e) => e.role === 'user' && (e.text ?? '') === item.text).length <=
              item.seen,
          )
          return keep.length === list.length ? list : keep
        })
        // 只跟历史条数走：detail 每次轮询都是新对象，跟它会把 effect 跑成每帧一次。
      }, [fresh.length, session.id])

      // Follow the tail only while the reader is already at the bottom, so a poll
      // cannot yank the view away from something they scrolled back to read.
      // 用 layout effect：在浏览器绘制之前就把位置定好，否则会先画出一帧顶部
      // 再跳到底部，看起来就是「打开会话时自己滚了一下」。
      useLayoutEffect(() => {
        const node = scroller.current
        if (!node || !stick.current) return
        node.scrollTop = node.scrollHeight
      }, [count, session.id])

      // 向上滚到顶附近时取更早的一页。加载完要把滚动位置补回去，
      // 否则新插入的内容会把视口顶走，用户会觉得页面「跳」了一下。
      const loadMore = useCallback(async () => {
        if (loadingRef.current || !hasMore || !before) return
        // 游标得是这个会话自己的：刚切会话时 state 里还是上一个会话的游标，
        // 拿它去翻页会把别人的消息插进来。olderKey 只在同步完这个会话的
        // 游标后才等于 session.id。
        if (olderKey.current !== session.id) return
        loadingRef.current = true
        const forSession = session.id
        const node = scroller.current
        const prevHeight = node ? node.scrollHeight : 0
        const prevTop = node ? node.scrollTop : 0
        try {
          const payload = await call('POST', 'codex-monitor/more', {
            threadId: session.id,
            limit: TRANSCRIPT_PAGE,
            before,
          })
          const page = payload.data ?? {}
          const rows = page.entries ?? []
          // 这一页回来之前又换了会话：整页作废，别污染新会话。
          if (olderKey.current !== forSession) return
          if (rows.length) setOlder((prev) => [...rows, ...prev])
          setBefore(page.before ?? null)
          setHasMore(page.hasMore === true && rows.length > 0)
          // 只有在真的能滚动时才停止跟随底部；内容还不够一屏时本来就在底部，
          // 新消息该继续跟过来。
          if (node && node.scrollHeight > node.clientHeight + 8) stick.current = false
          // 等 DOM 长出新的高度再补滚动位置，否则新内容会把视口顶走。
          requestAnimationFrame(() => {
            const now = scroller.current
            if (now) now.scrollTop = now.scrollHeight - prevHeight + prevTop
          })
        } catch {
          setHasMore(false)
        } finally {
          loadingRef.current = false
        }
      }, [hasMore, before, session.id])

      const onScroll = () => {
        const node = scroller.current
        if (!node) return
        stick.current = node.scrollHeight - node.scrollTop - node.clientHeight < 40
        const prevTop = lastTop.current
        lastTop.current = node.scrollTop
        // 第一个 scroll 事件只用来记住位置（打开会话时那个假的 0 就是它）。
        if (prevTop === null) return
        // 一个事件里往上跳了一屏半，那不是滚出来的：滚轮一格几十像素，手指一帧也就
        // 几百像素，这种跳变是面板重排后浏览器把滚动位置重置了（抽屉开关、内容换高度
        // 都会）。别把它当成「滚到顶」，否则一打开会话就白白多取一页。
        if (prevTop - node.scrollTop > node.clientHeight * 1.5) return
        // 顶部留 80px 余量，快滚到头就提前取，别等真的贴顶。要求「比上一次更靠上」，
        // 这样贴顶不动时的重复事件不会一直翻页。
        if (node.scrollTop < 80 && node.scrollTop < prevTop) loadMore()
      }

      // 桌面上滚到顶之后继续往上滚，滚动区已经不动了，不会再发 scroll。
      const onWheel = (event) => {
        const node = scroller.current
        if (!node || event.deltaY >= 0) return
        if (node.scrollTop <= 0) loadMore()
      }

      // 手机上「下拉碰到边缘」：手指按下时已经在顶上，再往下拖就直接取上一页。
      // 拖够 24px 才算数，免得手一抖就触发。
      const onTouchStart = (event) => {
        const node = scroller.current
        const y = event.touches?.[0]?.clientY
        pullFrom.current =
          node && node.scrollTop <= 0 && typeof y === 'number' ? y : null
      }

      const onTouchMove = (event) => {
        const node = scroller.current
        const from = pullFrom.current
        const y = event.touches?.[0]?.clientY
        if (!node || from === null || typeof y !== 'number') return
        if (node.scrollTop > 0) {
          pullFrom.current = null
          return
        }
        if (y - from > 24) {
          pullFrom.current = null
          loadMore()
        }
      }

      const questions = detail?.questions ?? session.questions ?? []

      return h(
        'div',
        { className: 'cxm-chat-pane' },
        h(
          'div',
          { className: 'cxm-chat-head' },
          h(
            'div',
            { className: 'cxm-chat-titles' },
            h('h2', { className: 'cxm-chat-name', title: session.title }, session.title),
          ),
          h(
            'div',
            { className: 'cxm-chat-side' },
            h(StateChip, { t, state: session.state }),
            h(ListToggle, { t, listOpen, onToggle: onToggleList }),
          ),
        ),
        h(
          'div',
          {
            className: 'cxm-transcript',
            ref: scroller,
            onScroll,
            onWheel,
            onTouchStart,
            onTouchMove,
          },
          truncated
            ? h(
                'div',
                { className: 'cxm-note', style: { textAlign: 'center', flex: 'none' } },
                t('chat.transcriptTruncated', { n: count }),
              )
            : null,
          error
            ? h(
                'div',
                { className: 'cxm-blank' },
                h('div', null, t('chat.error', { error })),
                h(
                  'button',
                  { type: 'button', className: 'cxm-btn', onClick: onRetry },
                  t('chat.retry'),
                ),
              )
            : detail === null
              ? h('div', { className: 'cxm-blank' }, t('chat.loading'))
              : count === 0
                ? h('div', { className: 'cxm-blank' }, t('chat.empty'))
                : h(
                    'div',
                    { className: 'cxm-flow' },
                    entries.map((entry, index) => h(Entry, { key: index, t, entry, cwd: detail?.cwd })),
                  ),
        ),
        deliveryFailed
          ? h(
              'div',
              { className: 'cxm-bad cxm-delivery-failed', role: 'status' },
              deliveryFailed.error
                ? t('reply.deliveryFailed', { error: deliveryFailed.error })
                : t('reply.deliveryFailedNoReason'),
            )
          : null,
        h(Composer, {
          t,
          threadId: session.id,
          model: detail?.model ?? null,
          effort: detail?.reasoningEffort ?? null,
          // direct：插件自己投递，模型/档位/图片都能带；queue：桌面端开着，只能送文本。
          dispatch: detail?.dispatch ?? 'direct',
          questions,
          onSent,
          onNote: setNote,
          onEcho: pushEcho,
          onEchoFailed: failEcho,
        }),
        h(StatusBar, { t, note, stats: detail?.stats ?? null, contextPercent: detail?.stats?.contextPercent }),
      )
    }

    // ── page ────────────────────────────────────────────────────────────────
    // DSH 左侧栏的两个阈值（dsh-client-ui-layout）：
    // 视口 < 1024 自动收起侧栏，视口 < 768 改成抽屉覆盖。
    const SIDEBAR_AUTO_COLLAPSE = 1024
    const DRAWER_MAX = 768

    /** 视口是否窄到该自动收起侧栏。SSR/测试环境没有 matchMedia 时按桌面处理。 */
    function isNarrow() {
      if (typeof window === 'undefined' || !window.matchMedia) return false
      return window.matchMedia(`(max-width: ${SIDEBAR_AUTO_COLLAPSE - 1}px)`).matches
    }

    /** 视口是否窄到该把侧栏改成抽屉覆盖。 */
    function isDrawer() {
      if (typeof window === 'undefined' || !window.matchMedia) return false
      return window.matchMedia(`(max-width: ${DRAWER_MAX - 1}px)`).matches
    }

    function MonitorPage() {
      const t = React.useContext(TranslationContext)
      const snapshot = useSnapshot()
      // 上次看的是哪个会话，先记在心里，等列表回来再决定要不要用它。
      const [selectedId, setSelectedId] = useState(null)
      // Collapsed projects, keyed by project name. Absent means expanded.
      const [collapsed, setCollapsed] = useState({})
      // 分组方式：按项目（Codex 默认）或按最近使用（一条平铺的列表）。
      // 两种视图里置顶会话都单独成组排在最上面。
      const [mode, setMode] = useState('project')
      // Projects whose full session list was expanded past the default cap.
      const [expanded, setExpanded] = useState({})
      // 宽度判定用 matchMedia 而不是读一次 innerWidth，旋转屏幕或改窗口大小时能跟着变。
      const [narrow, setNarrow] = useState(() => isNarrow())
      const [drawer, setDrawer] = useState(() => isDrawer())
      // 列表是否展开。窄到该自动收起时默认收起，先把对话让出来。
      const [listOpen, setListOpen] = useState(() => !isNarrow())

      useEffect(() => {
        if (typeof window === 'undefined' || !window.matchMedia) return undefined
        const mqNarrow = window.matchMedia(`(max-width: ${SIDEBAR_AUTO_COLLAPSE - 1}px)`)
        const mqDrawer = window.matchMedia(`(max-width: ${DRAWER_MAX - 1}px)`)
        const sync = () => {
          setNarrow(mqNarrow.matches)
          setDrawer(mqDrawer.matches)
        }
        sync()
        // Safari 老版本只有 addListener，两个都挂上，缺哪个用另一个。
        const on = (mq) => {
          if (mq.addEventListener) {
            mq.addEventListener('change', sync)
            return () => mq.removeEventListener('change', sync)
          }
          mq.addListener(sync)
          return () => mq.removeListener(sync)
        }
        const offNarrow = on(mqNarrow)
        const offDrawer = on(mqDrawer)
        return () => {
          offNarrow()
          offDrawer()
        }
      }, [])
      const [detail, setDetail] = useState(null)
      const [detailError, setDetailError] = useState(null)

      // 打开面板就先要一次数据。只靠轮询的 5s 心跳会让首屏先挂 5 秒骨架屏——
      // 页面上一次数据都没有时，挂载这一刻就该发请求。
      useEffect(() => {
        const off = monitor.mountPage()
        if (monitor.get().data === null || Date.now() - lastReadyAt > 15000) refreshNow()
        return off
      }, [])

      const data = snapshot.data
      const sessions = asObjects(data?.sessions)
      // 计数一律走本地规整过的值：后端偶尔会漏字段，直接读 data.counts.x 就会白屏。
      const counts = {
        total: asNumber(data?.counts?.total),
        running: asNumber(data?.counts?.running),
        waiting: asNumber(data?.counts?.waiting),
      }
      const selected = sessions.find((s) => s.id === selectedId) ?? null

      // 打开面板时回到上次看的那个会话；没有记录、或者那个会话已经不在了
      // （归档、被删），才退回到列表第一个。
      useEffect(() => {
        if (selectedId !== null || sessions.length === 0) return
        const remembered = readLastSession()
        const hit = remembered && sessions.some((s) => s.id === remembered)
        setSelectedId(hit ? remembered : sessions[0].id)
      }, [selectedId, sessions])

      // 换会话就记下来，下次打开直接回到这里。
      useEffect(() => {
        if (selectedId !== null) writeLastSession(selectedId)
      }, [selectedId])

      const loadDetail = useCallback(async (id) => {
        if (!id) return
        try {
          // 首屏只取最近几十条。一个活跃会话 200 条能有近 500KB，
          // 而用户打开时几乎总是先看最后几句。更早的等向上滚动再要。
          const payload = await call('POST', 'codex-monitor/status', {
            threadId: id,
            items: 8,
            transcript: TRANSCRIPT_PAGE,
          })
          setDetail(payload.data)
          setDetailError(null)
        } catch (error) {
          setDetailError(error.message)
        }
      }, [])

      const busy = counts.running > 0 || counts.waiting > 0

      // Poll the open conversation on its own cadence, and only while the tab is visible.
      useEffect(() => {
        if (!selectedId) return undefined
        let alive = true
        const tick = () => {
          if (document.hidden || !alive) return
          loadDetail(selectedId)
        }
        tick()
        const timer = setInterval(tick, busy ? 5000 : 30000)
        return () => {
          alive = false
          clearInterval(timer)
        }
      }, [selectedId, busy, loadDetail])

      const refresh = () => {
        refreshNow()
        if (selectedId) loadDetail(selectedId)
      }

      const listBody = () => {
        if (snapshot.phase === 'loading') {
          return [h('div', { className: 'cxm-skel', key: 'a' }), h('div', { className: 'cxm-skel', key: 'b' })]
        }
        if (snapshot.phase === 'error') {
          return h(
            'div',
            { className: 'cxm-blank' },
            h('div', null, snapshot.missingPython ? t('page.pythonMissing') : t('page.errorTitle')),
            !snapshot.missingPython ? h('div', { className: 'cxm-note' }, snapshot.error) : null,
            h(
              'button',
              { type: 'button', className: 'cxm-btn', style: { marginTop: 10 }, onClick: refresh },
              t('page.retry'),
            ),
          )
        }
        if (sessions.length === 0) {
          return h('div', { className: 'cxm-blank' }, t('page.empty'))
        }
        const pick = (id) => {
          setSelectedId(id)
          setDetail(null)
          setDetailError(null)
          // 窄屏上列表是覆盖层，选完就该让开，否则一直挡住对话。
          if (isNarrow()) setListOpen(false)
        }
        const pinned = pinnedSessions(sessions)
        const groups = groupSessions(sessions)
        const row = (session) =>
          h(SessionRow, {
            key: session.id,
            t,
            session,
            selected: session.id === selectedId,
            onSelect: pick,
          })

        // 置顶的单独一组，永远在最上面，不掺进任何项目里。
        const pinnedBlock = pinned.length
          ? [
              h(PinnedHeader, {
                key: 'h:pinned',
                t,
                count: pinned.length,
                collapsed: collapsed.__pinned === true,
                onToggle: () =>
                  setCollapsed((prev) => ({ ...prev, __pinned: !prev.__pinned })),
              }),
              ...(collapsed.__pinned === true ? [] : pinned.map(row)),
            ]
          : []

        // 按项目分组：单个项目时不必显示标题，分组只在真能省事时才出现。
        const projectBlock =
          groups.length === 1
            ? groups[0].sessions.map(row)
            : groups.flatMap((group) => {
                const isCollapsed = collapsed[group.project] === true
                const head = h(ProjectHeader, {
                  key: `h:${group.project}`,
                  t,
                  group,
                  collapsed: isCollapsed,
                  onToggle: () =>
                    setCollapsed((prev) => ({ ...prev, [group.project]: !isCollapsed })),
                })
                if (isCollapsed) return [head]
                // One busy project can hold dozens of sessions; show the most urgent few and
                // let the reader pull the rest open, the way Codex's own sidebar does.
                const open = expanded[group.project] === true
                const shown = open ? group.sessions : group.sessions.slice(0, GROUP_PREVIEW)
                const hidden = group.sessions.length - shown.length
                return [
                  head,
                  ...shown.map(row),
                  hidden > 0
                    ? h(
                        'button',
                        {
                          key: `m:${group.project}`,
                          type: 'button',
                          className: 'cxm-group-more',
                          onClick: () =>
                            setExpanded((prev) => ({ ...prev, [group.project]: true })),
                        },
                        t('list.showMore', { n: hidden }),
                      )
                    : null,
                ]
              })

        // 按最近使用：不分项目，一条平铺的列表，置顶的仍然在上面。
        const recentBlock = recentSessions(sessions).map(row)

        return [
          ...pinnedBlock,
          ...(mode === 'recent' ? recentBlock : projectBlock),
        ]
      }

      return h(
        'div',
        { className: 'cxm-page', 'data-drawer': drawer ? 'true' : 'false' },
        h(
          'div',
          { className: 'cxm-list-pane', 'data-open': listOpen ? 'true' : 'false' },
          h(
            'div',
            { className: 'cxm-list-head' },
            h(
              'h1',
              { className: 'cxm-list-title' },
              h('span', null, t('list.title')),
              h(
                'span',
                { className: 'cxm-seg', role: 'tablist', 'aria-label': t('list.groupBy') },
                ...['project', 'recent'].map((value) =>
                  h(
                    'button',
                    {
                      key: value,
                      type: 'button',
                      role: 'tab',
                      className: 'cxm-seg-btn',
                      'data-active': mode === value ? 'true' : 'false',
                      'aria-selected': mode === value ? 'true' : 'false',
                      onClick: () => setMode(value),
                    },
                    t(value === 'project' ? 'list.byProject' : 'list.byRecent'),
                  ),
                ),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'cxm-icon-btn',
                  'data-size': 'sm',
                  'aria-label': t('page.refresh'),
                  title: t('page.refresh'),
                  onClick: refresh,
                  disabled: snapshot.phase === 'loading',
                },
                h(RefreshGlyph),
              ),
            ),
            h(
              'div',
              { className: 'cxm-list-counts' },
              data ? t('page.counts', counts) : t('page.title'),
            ),
          ),
          h('div', { className: 'cxm-list-body' }, listBody()),
        ),
        // 遮罩紧跟列表，靠 CSS 兄弟选择器跟着列表开合，不用第二份状态。
        // 只有抽屉态才需要它；宽屏下它是 pointer-events:none，点不到。
        h('button', {
          type: 'button',
          className: 'cxm-drawer-mask',
          tabIndex: -1,
          'aria-hidden': 'true',
          onClick: () => setListOpen(false),
        }),
        selected
          ? h(Conversation, {
              t,
              listOpen,
              onToggleList: () => setListOpen((v) => !v),
              session: selected,
              detail: detail !== null && detail.id === selected.id ? detail : null,
              error: detailError,
              onRetry: () => loadDetail(selected.id),
              onSent: refresh,
            })
          : h(
              'div',
              { className: 'cxm-chat-pane' },
              h(
                'div',
                { className: 'cxm-chat-top' },
                h(ListToggle, { t, listOpen, onToggle: () => setListOpen((v) => !v) }),
              ),
              h(
                'div',
                { className: 'cxm-blank' },
                h('div', null, t('chat.placeholderPick')),
                h('div', { className: 'cxm-note' }, t('chat.placeholderPickHint')),
              ),
            ),
      )
    }

    // ── translation plumbing ────────────────────────────────────────────────
    // The page and the sidebar glyph are registered into different slots; a context
    // keeps the bound translator available to both without threading it through props.
    const TranslationContext = React.createContext((key) => key)

    // 最近一次渲染崩溃的信息。留在内存里，排查白屏时不用翻历史控制台。
    let lastCrash = null

    /**
     * 插件页是挂在宿主自己的 React 树里的，我们这边抛一次错，宿主会把整棵树拆掉
     * —— 用户看到的就是整页白屏，只能重新连接才好。所以所有渲染都包在这里：
     * 出错只坏这一块，画一张卡片说明情况，点「重试」原地重画。
     * 会话数据在 Codex 那边，重画只是重新取一遍，不会丢东西。
     */
    class PanelBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
        this.retry = this.retry.bind(this)
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      componentDidCatch(error, info) {
        lastCrash = { message: asText(error?.message ?? error), at: Date.now() }
        // 留一行日志：用户反馈白屏时，这行能直接定位到是哪一段渲染挂的。
        console.error('[codex-monitor] render crashed:', error, info?.componentStack ?? '')
      }

      retry() {
        this.setState({ error: null })
        refreshNow()
      }

      render() {
        if (this.state.error) {
          const fallback = this.props.fallback
          if (typeof fallback === 'function') return fallback(this.state.error, this.retry)
          return h(CrashCard, { error: this.state.error, onRetry: this.retry })
        }
        return this.props.children
      }
    }

    /** 兜底卡片：和读取失败那一屏同一个样式，用户不用重新连接。 */
    function CrashCard({ error, onRetry }) {
      const t = React.useContext(TranslationContext)
      const message = asText(error?.message ?? error).slice(0, 240)
      return h(
        'div',
        { className: 'cxm-page cxm-crash', role: 'alert' },
        h(
          'div',
          { className: 'cxm-blank' },
          h('div', { className: 'cxm-crash-title' }, t('page.crashTitle')),
          message ? h('div', { className: 'cxm-crash-msg' }, message) : null,
          h('div', { className: 'cxm-crash-hint' }, t('page.crashHint')),
          h(
            'button',
            { type: 'button', className: 'cxm-btn', style: { marginTop: 10 }, onClick: onRetry },
            t('page.retry'),
          ),
        ),
      )
    }

    function SidebarEntry({ size = 16, active = false }) {
      const snapshot = useSnapshot()
      const waiting = asNumber(snapshot.data?.counts?.waiting)
      return h(CodexGlyph, { size, active, waiting: waiting > 0 })
    }

    // ── polling ─────────────────────────────────────────────────────────────
    let abortCurrent = null

    // 上一次拿到列表的时间。面板重新挂载时用它判断「要不要立刻再要一次」。
    let lastReadyAt = 0

    async function refreshNow() {
      abortCurrent?.abort()
      const controller = new AbortController()
      abortCurrent = controller
      try {
        const payload = await call('GET', 'codex-monitor/state?limit=20', undefined, controller.signal)
        lastReadyAt = Date.now()
        monitor.set({ phase: 'ready', data: payload.data, error: null, missingPython: false })
      } catch (error) {
        if (controller.signal.aborted) return
        monitor.set({
          phase: 'error',
          data: null,
          error: error.message,
          missingPython: error.missingPython === true,
        })
      } finally {
        if (abortCurrent === controller) abortCurrent = null
      }
    }

    // ── registration ────────────────────────────────────────────────────────
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(
          () => ctx.locale.register(NS, { zh, en }),
          'codex-monitor: dictionaries',
        )
        const t = ctx.locale.bind(NS)

        // The sidebar glyph outlives the page, so its badge needs styles even when
        // the Codex page is unmounted. Inject once into the document head.
        ctx.effect(() => {
          const previous = document.querySelector('style[data-plugin-css="codex-monitor"]')
          if (previous !== null) return () => {}
          const style = document.createElement('style')
          style.setAttribute('data-plugin-css', 'codex-monitor')
          style.textContent = CSS
          document.head.appendChild(style)
          return () => style.remove()
        }, 'codex-monitor: styles')

        ctx.effect(
          () =>
            ctx.slots.register(
              {
                name: 'sidebar.panellist',
                id: PANEL_ID,
                order: 12,
                locale: NS,
                // 这个回调跑在宿主的侧边栏里，抛一次就会把整个应用拆掉。
                // 快照只读一次（两次读之间可能刚好被置空），并且全程不假设形状。
                label: () => {
                  try {
                    const waiting = asNumber(monitor.get()?.data?.counts?.waiting)
                    return waiting > 0 ? t('panel.labelWaiting', { n: waiting }) : t('panel.label')
                  } catch {
                    return t('panel.label')
                  }
                },
              },
              // 侧边栏这个图标也会跟着整棵树一起画，崩了同样白屏；
              // 兜底就是不带角标的图标，信息少一点，但页面还在。
              (props) =>
                h(
                  PanelBoundary,
                  {
                    fallback: () =>
                      h(CodexGlyph, {
                        size: props?.size ?? 16,
                        active: props?.active === true,
                        waiting: false,
                      }),
                  },
                  h(SidebarEntry, props ?? {}),
                ),
            ),
          'codex-monitor: sidebar entry',
        )

        ctx.effect(
          () =>
            ctx.slots.register(
              { name: 'main', key: PANEL_ID, locale: NS },
              () =>
                h(
                  TranslationContext.Provider,
                  { value: t },
                  h(PanelBoundary, null, h(MonitorPage, null)),
                ),
            ),
          'codex-monitor: page',
        )

        ctx.effect(() => {
          let alive = true
          const tick = () => {
            if (!alive || !monitor.busy() || document.hidden) return
            refreshNow()
          }
          tick()
          const timer = setInterval(tick, 5000)
          return () => {
            alive = false
            clearInterval(timer)
            abortCurrent?.abort()
          }
        }, 'codex-monitor: poller')
      },
    }
  },
})
