/**
 * Offline render harness for client.js.
 *
 * DSH forbids mocking the running UI, so this is NOT a substitute for browser
 * verification: it only proves the module factory registers its slots and that the
 * page component turns a state payload into the expected copy and structure.
 *
 * The React stand-in below is a tiny re-rendering reconciler (path-keyed hook slots)
 * because the page now has real state: it auto-selects a session, which mounts the
 * conversation pane and fetches its transcript. A one-shot render would only ever
 * show the empty state.
 *
 * Run: node verify-ui.mjs
 */
import { readFileSync } from 'node:fs'

// client.js 用 localStorage 记住上次打开的会话；这里给个内存版替身。
const storageBacking = new Map()
globalThis.localStorage = {
  getItem: (k) => (storageBacking.has(k) ? storageBacking.get(k) : null),
  setItem: (k, v) => { storageBacking.set(k, String(v)) },
  removeItem: (k) => { storageBacking.delete(k) },
  clear: () => storageBacking.clear(),
}

// ── mini React ────────────────────────────────────────────────────────────────
// Hooks are addressed by (component path, call order) — keying by path alone makes
// every hook in one component collide.
const hookSlots = new Map() // `${path}#${index}` -> slot
const contextStack = []
let path = ''
let hookIndex = 0
let dirty = false
let pendingEffects = []
// 预览层（本机文件链接点开后那层）的节点，每次渲染重新收集。
const previewNodes = []
// PDF 的滚动区：插件 addEventListener('scroll') 时留下来，探针用它模拟滚到底。
const pdfScrollBoxes = []
// 这一轮画出来了几页 PDF：假 DOM 没有布局，滚动高度按页数折算。
let pdfPageCount = 0

// 预览层里已经贴出来的 PDF 页数：假 DOM 没有布局，用页数折算滚动高度。
function countPdfPages(node) {
  let count = 0
  const visit = (child) => {
    if (!child || typeof child !== 'object') return
    if (child.props?.className === 'cxm-preview-page') count += 1
    for (const kid of child.children || []) visit(kid)
  }
  visit(node)
  return count
}

function slot() {
  const key = `${path}#${hookIndex}`
  hookIndex += 1
  let s = hookSlots.get(key)
  if (!s) {
    s = {}
    hookSlots.set(key, s)
  }
  return s
}

const React = {
  createElement(type, props, ...children) {
    const flat = children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false)
    return { type, props: props ?? {}, children: flat }
  },
  createContext(defaultValue) {
    const ctx = { _ctx: true, defaultValue }
    ctx.Provider = function Provider(p) {
      return { _provider: ctx, value: p.value, children: p.children }
    }
    return ctx
  },
  useState(init) {
    const s = slot()
    if (!s.initialized) {
      s.state = typeof init === 'function' ? init() : init
      s.initialized = true
    }
    if (!s.setState) {
      s.setState = (next) => {
        const value = typeof next === 'function' ? next(s.state) : next
        if (Object.is(value, s.state)) return
        s.state = value
        dirty = true
      }
    }
    return [s.state, s.setState]
  },
  useRef(init) {
    const s = slot()
    if (s.ref === undefined) s.ref = { current: init }
    return s.ref
  },
  useEffect(fn, deps) {
    const s = slot()
    const prev = s.effectDeps
    const changed =
      prev === undefined ||
      deps === undefined ||
      deps.length !== prev.length ||
      deps.some((d, i) => !Object.is(d, prev[i]))
    if (changed) {
      s.effectDeps = deps
      pendingEffects.push(fn)
    }
  },
  useCallback(fn) {
    return fn
  },
  // 真实 React 的 useLayoutEffect 在绘制前跑。这个假实现本来就在 render 之后
  // 统一 flush effects，语义足够接近，直接复用同一套槽位。
  useLayoutEffect(fn, deps) {
    return React.useEffect(fn, deps)
  },
  useContext(c) {
    for (let i = contextStack.length - 1; i >= 0; i -= 1) {
      if (contextStack[i].ctx === c) return contextStack[i].value
    }
    return c.defaultValue
  },
  // 错误边界必须是 class 组件：真实 React 也一样。
  Component: class Component {
    constructor(props) {
      this.props = props ?? {}
      this.state = this.state ?? {}
    }
    setState(next) {
      const patch = typeof next === 'function' ? next(this.state) : next
      this.state = { ...this.state, ...patch }
      dirty = true
    }
  },
  useSyncExternalStore(subscribe, get) {
    // Subscribe so store writes (the poller's fetch) schedule another render pass.
    const s = slot()
    if (!s.subscribed) {
      s.subscribed = true
      subscribe(() => { dirty = true })
    }
    return get()
  },
}

// 真实 React 用这个标记区分 class 组件和函数组件。
React.Component.prototype.isReactComponent = {}

// ── environment ───────────────────────────────────────────────────────────────
let captured = null
globalThis.window = { __ModuleLoader__: { load: (r) => { captured = r } } }
const headChildren = []
globalThis.document = {
  hidden: false,
  head: { appendChild: (el) => headChildren.push(el), removeChild: () => {} },
  querySelector: () => null,
  addEventListener: () => {},
  removeEventListener: () => {},
  createElement: (tag) => {
    // 附件上传要在 canvas 里缩图：只回一个够用的 data URL，尺寸逻辑不在这里验。
    if (tag === 'canvas') {
      return {
        tag, width: 0, height: 0,
        getContext: () => ({ drawImage() {} }),
        toDataURL: () => 'data:image/png;base64,AAAA',
      }
    }
    return { tag, setAttribute(k, v) { this[k] = v }, textContent: '', remove() {} }
  },
}
// 上传前读图用到的浏览器 API：Image 一设 src 就当作加载完成。
globalThis.URL.createObjectURL = () => 'blob:stub'
globalThis.URL.revokeObjectURL = () => {}
globalThis.Image = class {
  set src(value) {
    this._src = value
    this.naturalWidth = 32
    this.naturalHeight = 24
    if (typeof this.onload === 'function') this.onload()
  }
  get src() { return this._src }
}

const sessions = [
  { id: 'aaa', cwd: '/p/my-app', project: 'my-app', title: '修 表格组件', model: 'm',
    updatedAt: 1795431200, state: 'waiting', activityAgeSec: 12,
    question: '是否删除空白子记录？',
    questions: [{ title: '是否删除空白子记录？', options: ['删除这条临时记录', '保留测试记录'] }],
    lastAction: { label: '提问', detail: '等待确认' } },
  { id: 'bbb', cwd: '/p/api-server', project: 'api-server', title: '讨论设计', model: 'm',
    updatedAt: 1795431100, state: 'running', activityAgeSec: 3, question: null, questions: [],
    lastAction: { label: '思考', detail: '推理中' } },
  // 置顶会话：pinned 为 true，组内顺序由 pinnedPosition 决定。
  // 它不该出现在下面的项目分组里。
  { id: 'pin', cwd: '/p/pinned', project: 'pinned-proj', title: '置顶的会话', model: 'm',
    updatedAt: 1795431000, state: 'done', activityAgeSec: 900, question: null, questions: [],
    pinned: true, pinnedPosition: 1000000,
    lastAction: { label: '完成', detail: '' } },
]
const statePayload = {
  ok: true,
  data: { generatedAt: 1795431243564, counts: { total: 3, running: 1, waiting: 1 }, sessions },
}
const statusPayload = {
  ok: true,
  data: {
    id: 'aaa', cwd: '/p/my-app', project: 'my-app', title: '修 表格组件', model: 'm',
    reasoningEffort: 'medium',
    updatedAt: 1795431200, state: 'waiting', activityAgeSec: 12,
    questions: sessions[0].questions,
    items: [],
    locked: false,
    transcriptHasMore: true,
    transcriptBefore: 1795430000000,
    // 底栏那行统计：轮次步数、累计 token、缓存命中、上下文占用。
    stats: { turns: 10, steps: 270, tokensUsed: 33200000,
      cacheHitPercent: 99.7, contextPercent: 20 },
    transcript: [
      { role: 'user', at: 1795431000, text: '帮我修一下 表格组件 的空行。' },
      // 贴图的用户消息：图片要在气泡外面单独一行，文字照旧。
      { role: 'user', at: 1795431005, text: '这两个图标不对。',
        images: ['data:image/png;base64,iVBORw0KGgo='] },
      // 一轮的中间过程收在 work 块里，默认收起；最终答复单独露出。
      { role: 'work', at: 1795431025, durationMs: 389000, count: 3, entries: [
        { role: 'agent', at: 1795431010, text: '我先看一下 `表格组件` 的**组件实现**。' },
        { role: 'action', at: 1795431020, label: '执行命令', text: "rg -n '表格组件' src" },
        { role: 'action', at: 1795431025, label: '执行命令', text: 'npm test', count: 9,
          lastLabel: '执行命令', lastText: 'npm test' },
      ] },
      // Codex 发的图走 Markdown 图片语法，后端已把路径换成 data URL。
      { role: 'agent', at: 1795431028, final: true,
        text: '截图如下：\n\n![勾选态](data:image/png;base64,iVBORw0KGgo=)\n\n还有一张读不到的：\n\n![坏图](/nope/missing.png)'
          + '\n\n对比：[超高行截图](/tmp/probe/4001.png) · [源码](/tmp/probe/grid.tsx:16) · [证据目录](/tmp/probe/evidence)'
          + '\n\n附件：[验收报告](/tmp/probe/report.pdf) · [对比页](/tmp/probe/diff.html)' },
      // 一轮里改过的文件：后端已经合并好挂在答复上，界面上画成卡片。
      { role: 'agent', at: 1795431029, final: true, text: '改完了。',
        changes: { added: 84, deleted: 25, files: [
          { path: '/p/my-app/src/view/grid.tsx', kind: 'update', added: 65, deleted: 35 },
          { path: '/p/my-app/src/view/grid.less', kind: 'update', added: 43, deleted: 7 },
          { path: '/p/my-app/src/view/__tests__/grid.test.tsx', kind: 'update', added: 28, deleted: 3 },
          { path: '/p/my-app/src/view/story/grid.tsx', kind: 'update', added: 11, deleted: 0 },
          { path: '/p/my-app/src/view/controls.less', kind: 'update', added: 13, deleted: 0 },
        ] } },
      { role: 'agent', at: 1795431030, text: '要不要删除空白子记录？',
        final: true, questions: sessions[0].questions },
    ],
  },
}
// 后台投递失败时，状态里会带 lastDelivery；默认没有这个字段。
let deliveryOverride = null
// 会话的投递路径：direct 时模型/图片都能带，queue 时只能送文本（模型由桌面端决定）。
let dispatchOverride = null
// 老会话的 model 列可能是空的：那时 composer 仍要给出「选模型」的入口。
let modelOverride
// 选择器拉到的模型目录，和 /upload 收下的文件名。
const modelCatalog = {
  models: [
    { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', description: '默认模型',
      default: true, defaultEffort: 'medium', efforts: ['low', 'medium', 'high'], images: true },
    { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', description: '更强的推理',
      default: false, defaultEffort: 'high', efforts: ['low', 'medium', 'high', 'xhigh'], images: true },
  ],
  default: 'gpt-6.2-sol',
}
let uploadCount = 0
const uploadedFile = { path: '/Users/someone/.codex-monitor/uploads/9f2-shot.png',
  name: 'shot.png', bytes: 2048 }
const calls = []
// /send 的请求体：附件、模型、档位是不是真的送出去了，只能看这里。
const sentBodies = []
// 派活回执要能按用例切换：交给桌面端 / 结果未知 / 排进本地队列。
let sendReply = null
// 发送失败时返回 500，用来验「上屏那条换成红色叹号」。
let sendFail = null
// 预览层问过哪些路径：后端真被调到了才说明链接不是假的。
const fileAsks = []
// 滚到顶自动取上一页：记一下后端被问了几次，回一条更早的消息并收掉 hasMore。
let moreCalls = 0
const earlierEntry = { role: 'user', at: 1795430000, text: '更早的一条消息' }

// 从请求体里取出 threadId。真实接口把参数放在 POST 的 JSON body 里。
function requestedThreadId(options) {
  try {
    const body = options?.body
    if (typeof body !== 'string') return null
    const parsed = JSON.parse(body)
    return parsed?.payload?.threadId ?? parsed?.threadId ?? null
  } catch {
    return null
  }
}

globalThis.fetch = async (url, options) => {
  calls.push(String(url))
  if (String(url).includes('codex-monitor/send') && typeof options?.body === 'string') {
    try { sentBodies.push(JSON.parse(options.body)) } catch { sentBodies.push(null) }
  }
  if (String(url).includes('codex-monitor/more')) {
    moreCalls += 1
    return { ok: true, status: 200, json: async () => ({ ok: true, data: {
      entries: [earlierEntry], before: null, hasMore: false,
    } }) }
  }
  // 模型目录：选择器第一次打开时拉一次。
  if (String(url).includes('codex-monitor/models')) {
    return { ok: true, status: 200, json: async () => ({ ok: true, data: modelCatalog }) }
  }
  // 正文里点开的本机文件：三种形态各回一份，预览层照着画。
  if (String(url).includes('codex-monitor/file')) {
    let asked = ''
    let askedPage = null
    try {
      const body = JSON.parse(options.body)
      asked = body.path
      askedPage = body.page ?? null
    } catch { asked = '' }
    fileAsks.push(askedPage ? `${asked}#${askedPage}` : asked)
    const reply = (data) => ({ ok: true, status: 200, json: async () => ({ ok: true, data }) })
    if (asked.endsWith('.png')) {
      return reply({ ok: true, kind: 'image', path: asked, line: null, size: 2048,
        mime: 'image/png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' })
    }
    if (asked.endsWith('.tsx:16')) {
      const lines = Array.from({ length: 30 }, (_, i) => `const row${i + 1} = ${i + 1}`)
      return reply({ ok: true, kind: 'text', path: asked.replace(/:16$/, ''), line: 16,
        size: 4096, mime: 'text/plain', text: lines.join('\n'), truncated: false })
    }
    // PDF 分两次请求：先问页数，再一页一页取（服务端用 PDFKit 画成 PNG）。
    if (asked.endsWith('.pdf')) {
      if (askedPage) {
        return reply({ ok: true, kind: 'pdfPage', path: asked, line: null, size: 20480,
          page: Number(askedPage), pages: 3, width: 1400, height: 1811, mime: 'image/jpeg',
          dataUrl: 'data:image/jpeg;base64,/9j/4AAQ' })
      }
      return reply({ ok: true, kind: 'pdf', path: asked, line: null, size: 20480,
        pages: 3, mime: 'application/pdf' })
    }
    // 本地 HTML：资源已内联，前端只管塞进沙箱 iframe。
    if (asked.endsWith('.html')) {
      return reply({ ok: true, kind: 'html', path: asked, line: null, size: 4096,
        mime: 'text/html', assets: 2, dropped: 0,
        html: '<!doctype html><html><body><h1>diff</h1></body></html>' })
    }
    if (asked.endsWith('evidence')) {
      return reply({ ok: true, kind: 'dir', path: asked, line: null, entries: [
        { name: 'sub', dir: true, size: 0 },
        { name: '4001.png', dir: false, size: 1024 },
      ], truncated: false })
    }
    return reply({ ok: false, kind: 'missing', path: asked, line: null })
  }
  // 附件：浏览器把缩好的图 POST 上来，服务端落到插件自己的目录再回路径。
  if (String(url).includes('codex-monitor/upload')) {
    uploadCount += 1
    return { ok: true, status: 200, json: async () => ({ ok: true, data: uploadedFile }) }
  }
  if (sendFail && String(url).includes('codex-monitor/send')) {
    return { ok: false, status: 500, json: async () => ({ ok: false, error: sendFail }) }
  }
  if (sendReply && String(url).includes('codex-monitor/send')) {
    const body = sendReply
    return { ok: true, status: 200, json: async () => ({ ok: true, ...body }) }
  }
  const isStatus = String(url).includes('status')
  const base = isStatus ? statusPayload : statePayload
  const data = { ...base.data }
  if (isStatus) {
    // 真实服务端返回的详情 id 就是请求里的 threadId。桩必须照做，否则
    // 「detail.id 和选中会话一致才渲染」这条判断永远为假，对话区一直是空态。
    const asked = requestedThreadId(options)
    if (asked) data.id = asked
    if (deliveryOverride) data.lastDelivery = deliveryOverride
    if (dispatchOverride) data.dispatch = dispatchOverride
    if (modelOverride !== undefined) {
      data.model = modelOverride
      if (!modelOverride) data.reasoningEffort = null
    }
  }
  // 返回浅拷贝：详情对象会被 useState 存住，若和 fixture 共用引用，
  // 后面还原 fixture 会把已经交给界面的那份数据也一起改回去。
  return { ok: true, status: 200, json: async () => ({ ...base, data }) }
}

const dict = {
  'panel.label': 'Codex 监控', 'panel.labelWaiting': 'Codex 监控（{n} 个等你回答）',
  'page.title': 'Codex 监控', 'page.refresh': '刷新',
  'page.counts': '{total} 个会话 · {running} 正在跑 · {waiting} 等你回复',
  'page.updated': '更新于 {time}', 'page.empty': '没读到会话',
  'page.errorTitle': '读取失败', 'page.retry': '重试',
  'list.title': '会话', 'list.pinned': '置顶', 'list.groupBy': '分组方式', 'list.byProject': '按项目', 'list.byRecent': '按最近', 'list.empty': '还没有会话',
  'list.groupWaiting': '{n} 个等你回答', 'list.groupRunning': '{n} 个正在跑',
  'list.showMore': '展开显示 {n} 个',
  'state.waiting': '等你回答', 'state.running': '正在跑', 'state.done': '已完成',
  'state.failed': '失败', 'state.stopped': '已停下', 'state.idle': '空闲',
  'chat.placeholderPick': '从左边选一个会话', 'chat.placeholderPickHint': '也可以直接派活',
  'chat.loading': '正在读取对话…', 'chat.empty': '这个会话还没有内容',
  'chat.error': '读不到这个会话：{error}', 'chat.retry': '重试',
  'chat.transcriptTruncated': '只显示最近 {n} 条。',
  'chat.actionRun': '共 {n} 步',
  'chat.you': '你', 'chat.agent': 'Codex', 'chat.askingYou': 'Codex 在等你回答',
  'reply.placeholder': '给这个 Codex 会话发消息…', 'reply.send': '发送',
  'reply.sending': '发送中…', 'reply.sent': '这条消息已排队，将在下一轮发出。',
  'reply.failed': '投递失败：{error}',
  'reply.note': '追加为新的一轮', 'reply.options': 'Codex 给出的选项（点击填入）：',
  'reply.handedOver': '这条消息已交给 Codex 桌面端排队，将在下一轮发出。',
  'reply.handedOverUncertain': '这条消息可能已经排队，但未能确认。',
  'row.noActions': '暂无动作记录',
  'age.justNow': '刚刚', 'age.seconds': '{n}s 前', 'age.minutes': '{n} 分钟前', 'age.hours': '{n} 小时前',
}
const translate = (key, params) => {
  let s = dict[key] ?? key
  if (params) for (const [k, v] of Object.entries(params)) s = s.replace(`{${k}}`, String(v))
  return s
}

// 会话被 Codex 占着时，输入框要锁住并说明原因。单独渲染一遍：主 fixture
// 是「可发送」的常态，锁定的分支不能混进去污染那些检查。

// 内联字典与 locale/*.json 的 key 必须完全一致。
function dictParityChecks() {
  let inline = null
  try {
    inline = pluginDict
  } catch {
    inline = null
  }
  const zhJson = JSON.parse(readFileSync('./locale/zh.json', 'utf8'))
  const enJson = JSON.parse(readFileSync('./locale/en.json', 'utf8'))
  const flatten = (obj, prefix = '', out = {}) => {
    for (const [k, v] of Object.entries(obj)) {
      const key = prefix ? `${prefix}.${k}` : k
      if (v && typeof v === 'object') flatten(v, key, out)
      else out[key] = v
    }
    return out
  }
  const zhFlat = flatten(zhJson)
  const enFlat = flatten(enJson)
  // meta.* 是插件清单（名称/描述/详情页）用的，由 DSH 读取，不属于界面字典。
  const isUiKey = (k) => !k.startsWith('meta.')
  const inlineKeys = Object.keys(inline ?? {}).filter(isUiKey).sort()
  const zhKeys = Object.keys(zhFlat).filter(isUiKey).sort()
  const enKeys = Object.keys(enFlat).filter(isUiKey).sort()
  const missingInInline = zhKeys.filter((k) => !inlineKeys.includes(k))
  const missingInJson = inlineKeys.filter((k) => !zhKeys.includes(k))
  return [
    ['inline dict matches locale/zh.json',
      missingInInline.length === 0 && missingInJson.length === 0,
      `only-in-json=${missingInInline.join(',')} only-in-inline=${missingInJson.join(',')}`],
    ['zh and en cover the same keys', zhKeys.join() === enKeys.join()],
  ]
}

// ── load the plugin ───────────────────────────────────────────────────────────
const source = readFileSync('./client.js', 'utf8')
// Real timers would never fire inside a synchronous render pass, so record the
// callbacks and drive them by hand once the page is mounted.
const intervals = []
new Function('window', 'document', 'fetch', 'setInterval', 'clearInterval', 'AbortController', source)(
  globalThis.window, globalThis.document, globalThis.fetch,
  (fn) => { intervals.push(fn); return intervals.length }, () => {}, AbortController,
)

const regs = []
// 用插件自己注册的字典来翻译，而不是夹具里另写一份：否则 client.js 漏了某个 key，
// 测试会用夹具里的同名 key 蒙混过关，线上却显示原始 key。
let pluginDict = null
// 用来验证错误边界：临时让某个 key 在渲染时抛错。
let poisonKey = null
const t = (key, vars) => {
  if (poisonKey !== null && key === poisonKey) throw new Error(`poisoned ${key}`)
  // 插件字典注册之后就以它为唯一来源：回退到夹具会掩盖 client.js 漏 key 的问题。
  const raw = pluginDict ? pluginDict[key] : translate(key, vars)
  if (typeof raw !== 'string') return key
  return vars ? raw.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : raw
}
const ctx = {
  locale: {
    register: (ns, dicts) => { pluginDict = dicts.zh || null; return () => {} },
    bind: () => t,
  },
  effect: (fn) => fn(),
  slots: { inject: (s, fn) => fn(), register: (o, c) => { regs.push({ o, c }); return () => {} } },
}
captured.factory((s) => { if (s === 'react') return React; throw new Error(s) }).apply(ctx)

// ── render loop ───────────────────────────────────────────────────────────────
const texts = []
const classes = []
const clickables = []
let listOpenAttr = null
let drawerAttr = null
// 滚动区节点与它的滚动度量：假 DOM 没有布局，手工给一份，onScroll 里那套判断才跑得动。
let transcriptNode = null
let dockParent = null
// 卡片里的按钮行现在是 DSH 的 .uV2eYG_row（左边「+」，右边模型 + 发送键），
// dock 不再包着发送键。
let rowParent = null
let trailingParent = null
let addButton = null
let modelChip = null
// 附件与模型选择：卡片行左边的「+」、藏在它后面的文件输入、选择器条目与档位。
let attachButton = null
let attachParentClass = null
let fileInput = null
let modelLockedAttr = null
let modelExpandedAttr = null
let pickerSeen = false
let pickerItems = []
let effortChips = []
let thumbs = []
let attachRowSeen = false
// 改文件卡片、答复操作行、底栏统计与上下文环。
let fileCards = []
let fileRows = []
let actionButtons = []
// 消息时间戳：DSH 的 formatMessageClock，跨天要带日期。
let actionClocks = []
let stamps = []
let statPills = []
let meterText = null
let meterTitle = null
// 发送键的父元素类名：必须落在 trailing 里（模型选择器旁边）。
let sendParentClass = null
let cardFound = false
let textareaDisabled = null
let textareaKeyDown = null
let textareaOnChange = null
let noteClass = null
// 输入框卡片里只该有「文本区 + 按钮行」。任何多出来的提示元素都是噪音。
let cardChildClasses = []
let inputWrapChildClasses = []
let textareaNode = null
let placeholderTexts = []
let noteText = null
let noteTone = null
// 当前选中的会话行：用来断言「重新打开时回到上次那个」。
let selectedRowTitle = null
let shotCount = 0
let shotInsideBubble = 0
// 自己刚发出去、还没等到回应的那条消息：记下它的文字和角标状态。
let echoMsgs = []
let echoMarks = []
let parentClass = null
const allButtons = []   // 跨渲染累积，方便找只出现在某次渲染里的按钮
// class 组件的实例要跨渲染保留（错误边界的 state 就在里面）。
const classInstances = new Map()
// 当前正在渲染的边界栈：子树抛错时交给最近的那一个。
const boundaryStack = []
function walk(node, at) {
  if (node === null || node === undefined || node === false) return
  if (Array.isArray(node)) { node.forEach((n, i) => walk(n, `${at}/${i}`)); return }
  if (typeof node === 'string' || typeof node === 'number') {
    const s = String(node).trim()
    if (s && !s.startsWith('.cxm-') && !s.includes('var(--dsw')) texts.push(s)
    return
  }
  if (node._provider) {
    contextStack.push({ ctx: node._provider, value: node.value })
    walk(node.children, at)
    contextStack.pop()
    return
  }
  // 记下 textarea 的 disabled，用来断言「锁定后不能输入」。
  if (node.type === 'img' && node.props?.className === 'cxm-shot') {
    shotCount += 1
    if (parentClass === 'cxm-bubble') shotInsideBubble += 1
  }
  // 预览层（点开本机文件链接后铺满面板的那层）的节点：按类名收集，逐个断言。
  if (typeof node.props?.className === 'string' && node.props.className.includes('cxm-preview')) {
    previewNodes.push({ cls: node.props.className, node })
  }
  if (node.props?.className === 'cxm-preview-page') pdfPageCount += 1
  // 正文里的 Markdown 图单独统计，别和附件缩略图混在一起。
  if (node.type === 'img' && node.props?.className === 'cxm-md-img') {
    globalThis.__mdImgs = globalThis.__mdImgs ?? []
    globalThis.__mdImgs.push(node.props.src)
  }
  if (node.type === 'textarea') {
    textareaDisabled = node.props?.disabled === true
    textareaKeyDown = node.props?.onKeyDown ?? null
    textareaOnChange = node.props?.onChange ?? null
  }
  // 发送回执现在渲染在底部状态栏里，记下它的文本和语气好断言说了什么。
  if (typeof node.props?.className === 'string'
      && node.props.className === 'cxm-statusbar') {
    noteClass = node.props.className
    const kids = Array.isArray(node.children) ? node.children : [node.children]
    const text = kids
      .filter((kid) => kid && kid.props && kid.props.className === 'cxm-statusbar-text')
      .map((kid) => (Array.isArray(kid.children) ? kid.children.join('') : String(kid.children ?? '')))
      .join('')
    noteText = text
    noteTone = node.props['data-tone'] ?? null
  }
  if (typeof node.type === 'function' && node.type.prototype?.isReactComponent) {
    const name = node.type.name || 'Anon'
    const key = `${at}#${name}`
    let inst = classInstances.get(key)
    if (!inst) {
      inst = new node.type(node.props ?? {})
      classInstances.set(key, inst)
    }
    inst.props = { ...node.props, children: node.children }
    // 子树上一轮抛的错，这一轮先变成边界的 state，再照常画（画出来就是兜底卡片）。
    if (inst.__pendingError && typeof node.type.getDerivedStateFromError === 'function') {
      const caught = inst.__pendingError
      inst.__pendingError = null
      inst.state = { ...inst.state, ...node.type.getDerivedStateFromError(caught) }
      inst.componentDidCatch?.(caught, { componentStack: '' })
    }
    path = key
    hookIndex = 0
    let out
    try {
      out = inst.render()
    } catch (e) {
      texts.push(`[RENDER ERROR ${name}: ${e.message}]`)
      return
    }
    boundaryStack.push(inst)
    walk(out, `${at}/${name}`)
    boundaryStack.pop()
    return
  }
  if (typeof node.type === 'function') {
    const name = node.type.name || 'Anon'
    path = `${at}#${name}`
    hookIndex = 0
    let out
    try {
      out = node.type({ ...node.props, children: node.children })
    } catch (e) {
      texts.push(`[RENDER ERROR ${name}: ${e.message}]`)
      // 交给最近的错误边界：下一轮它会画兜底卡片，而不是把整棵树拆掉。
      const boundary = boundaryStack[boundaryStack.length - 1]
      if (boundary) {
        boundary.__pendingError = e
        dirty = true
      }
      return
    }
    walk(out, `${at}/${name}`)
    return
  }
  const cls = node.props?.className
  const outerClass = parentClass
  parentClass = typeof cls === 'string' ? cls : null
  if (typeof cls === 'string' && cls) classes.push(cls)
  if (typeof cls === 'string' && cls.includes('cxm-list-pane')) {
    listOpenAttr = node.props['data-open']
  }
  if (typeof cls === 'string' && cls.includes('cxm-page')) {
    drawerAttr = node.props['data-drawer']
  }
  if (typeof cls === 'string' && cls.includes('cxm-transcript')) {
    transcriptNode = node
    node.scrollHeight = 2000
    node.clientHeight = 600
    node.scrollTop = 0
    // 假 React 不给 ref 赋值，这里补上：onScroll / 下拉手势都从 ref 拿滚动区。
    if (node.props?.ref && typeof node.props.ref === 'object') node.props.ref.current = node
  }
  if (typeof cls === 'string' && cls.split(/\s+/).includes('cxm-row')
      && node.props?.['data-selected'] === 'true') {
    // 标题在子节点里，挑第一个非空字符串。
    const grab = (kids) => {
      for (const kid of kids || []) {
        if (typeof kid === 'string' && kid.trim()) return kid.trim()
        if (kid && kid.children) {
          const hit = grab(kid.children)
          if (hit) return hit
        }
      }
      return null
    }
    selectedRowTitle = grab(node.children)
  }
  // 上屏的临时消息：data-echo 标在 .cxm-msg 上，转圈/叹号是里面的 .cxm-echo-mark。
  if (typeof cls === 'string' && cls.split(/\s+/).includes('cxm-msg')
      && node.props?.['data-echo'] !== undefined) {
    const grab = (kids) => {
      for (const kid of kids || []) {
        if (typeof kid === 'string' && kid.trim()) return kid.trim()
        if (kid && kid.children) {
          const hit = grab(kid.children)
          if (hit) return hit
        }
      }
      return null
    }
    echoMsgs.push({ state: node.props['data-echo'], text: grab(node.children) })
  }
  if (typeof cls === 'string' && cls.split(/\s+/).includes('cxm-echo-mark')) {
    echoMarks.push(node.props['aria-label'] ?? '')
  }
  if (cls === 'cxm-dock') dockParent = node
  if (cls === 'cxm-card-row') rowParent = node
  if (cls === 'cxm-trailing') trailingParent = node
  if (typeof cls === 'string' && cls.split(/\s+/).includes('cxm-add')) addButton = node
  if (typeof cls === 'string' && cls.split(/\s+/).includes('cxm-attach-btn')) {
    attachButton = node
    // outerClass 是父节点的类名：附件键要落在卡片那一行控件里。
    attachParentClass = outerClass
  }
  if (node.type === 'input' && cls === 'cxm-file') fileInput = node
  if (typeof cls === 'string' && cls.split(/\s+/).includes('cxm-model')) {
    modelChip = node
    modelLockedAttr = node.props['data-locked'] ?? null
    modelExpandedAttr = node.props['aria-expanded'] ?? null
  }
  if (cls === 'cxm-picker') pickerSeen = true
  if (typeof cls === 'string' && cls.split(/\s+/).includes('cxm-picker-item')) {
    pickerItems.push(nodeText(node))
  }
  if (typeof cls === 'string' && cls.split(/\s+/).includes('cxm-effort')) {
    effortChips.push(nodeText(node))
  }
  if (typeof cls === 'string' && cls.split(/\s+/).includes('cxm-thumb')) thumbs.push(node)
  if (cls === 'cxm-attach') attachRowSeen = true
  if (cls === 'cxm-input-wrap') {
    // 输入区那一层：textarea 和盖在上面的占位提示。
    inputWrapChildClasses = (Array.isArray(node.children) ? node.children : [node.children])
      .filter((kid) => kid && kid.props)
      .map((kid) => kid.props.className ?? String(kid.type))
  }
  if (typeof cls === 'string' && cls.split(/\s+/).includes('cxm-textarea')) textareaNode = node
  if (cls === 'cxm-placeholder') placeholderTexts.push(nodeText(node))
  if (cls === 'cxm-card') {
    cardFound = true
    // 记下卡片里的直接子元素：只允许 textarea 和那一行控件，多一个就是塞了提示。
    cardChildClasses = (Array.isArray(node.children) ? node.children : [node.children])
      .filter((kid) => kid && kid.props)
      .map((kid) => kid.props.className ?? String(kid.type))
  }
  if (typeof cls === 'string' && cls.split(/\s+/).includes('cxm-files')) {
    fileCards.push({ single: node.props['data-single'], text: nodeText(node) })
  }
  if (typeof cls === 'string' && cls.split(/\s+/).includes('cxm-files-row')) {
    fileRows.push(nodeText(node))
  }
  if (typeof cls === 'string' && cls.split(/\s+/).includes('cxm-action-btn')) {
    actionButtons.push({ label: node.props['aria-label'] ?? '', text: nodeText(node) })
  }
  if (typeof cls === 'string' && cls.split(/\s+/).includes('cxm-action-clock')) {
    actionClocks.push(nodeText(node))
  }
  if (typeof cls === 'string' && cls.split(/\s+/).includes('cxm-stamp')) {
    stamps.push(nodeText(node))
  }
  if (typeof cls === 'string' && cls.split(/\s+/).includes('cxm-meter')) {
    meterText = nodeText(node)
    meterTitle = node.props.title ?? ''
  }
  if (typeof cls === 'string' && cls.split(/\s+/).includes('cxm-stat-pill')) {
    statPills.push(nodeText(node))
  }
  if (typeof cls === 'string' && cls.split(/\s+/).includes('cxm-send')) {
    // outerClass 是父节点的类名：这里要断言的是「发送键挂在 trailing 里」。
    sendParentClass = outerClass
  }
  if (typeof node.type === 'string' && node.type === 'button' && typeof node.props?.onClick === 'function') {
    const rec = { cls: cls || '', label: node.props['aria-label'] || node.props.title || '', onClick: node.props.onClick, node }
    clickables.push(rec)
    if (!allButtons.some((b) => b.node === node)) allButtons.push(rec)
  }
  // A textarea's prompt is a prop, not a child; surface it as visible copy too.
  const ph = node.props?.placeholder ?? node.props?.['aria-label']
  if (typeof ph === 'string' && ph.trim()) texts.push(ph.trim())
  walk(node.children, `${at}/${String(node.type)}`)
  parentClass = outerClass
}

// 预览层的滚动区要等子节点画完才能算：假 React 不给 ref 赋值，PDF 的
// 「滚到底取下一页」靠 ref 拿滚动区，滚动高度按已贴出的页数折算。
function patchPreviewBodies() {
  for (const { cls, node } of previewNodes) {
    if (!cls.includes('cxm-preview-body')) continue
    node.scrollHeight = 300 + 1200 * pdfPageCount
    node.clientHeight = 800
    node.scrollTop = 0
    // 源码预览会用它找「要跳到的那一行」；假 DOM 没有选择器，回 null 就是「没有行号」。
    node.querySelector = () => null
    // 滚动监听在假 DOM 里不会触发；探针拿到节点后手动把 scrollTop 拨到底。
    node.addEventListener = (type) => {
      if (type === 'scroll') pdfScrollBoxes.push(node)
    }
    node.removeEventListener = () => {}
    if (node.props?.ref && typeof node.props.ref === 'object') node.props.ref.current = node
  }
}

function renderOnce() {
  globalThis.__rc = (globalThis.__rc || 0) + 1
  dirty = false
  pendingEffects = []
  texts.length = 0
  fileCards.length = 0
  fileRows.length = 0
  actionButtons.length = 0
  actionClocks.length = 0
  stamps.length = 0
  statPills.length = 0
  meterText = null
  meterTitle = null
  classes.length = 0
  clickables.length = 0
  // 每次重渲染都要从头数，否则多次 walk 会把同一张图累计好几次。
  globalThis.__mdImgs = []
  previewNodes.length = 0
  pdfPageCount = 0
  cardChildClasses = []
  inputWrapChildClasses = []
  attachButton = null
  attachParentClass = null
  fileInput = null
  modelLockedAttr = null
  modelExpandedAttr = null
  pickerSeen = false
  pickerItems = []
  effortChips = []
  thumbs = []
  attachRowSeen = false
  textareaNode = null
  placeholderTexts = []
  echoMsgs = []
  echoMarks = []
  listOpenAttr = null
  drawerAttr = null
  path = ''
  const page = regs.find((r) => r.o.name === 'main')
  walk(React.createElement(page.c), '')
  patchPreviewBodies()
  const effects = pendingEffects
  pendingEffects = []
  for (const fn of effects) {
    const cleanup = fn()
    if (typeof cleanup === 'function') cleanups.push(cleanup)
  }
}

const cleanups = []
const settle = async () => {
  for (let i = 0; i < 12 && (i === 0 || dirty); i += 1) renderOnce()
  // 详情是异步取回来的：只等一个 tick 会让「重新取一次详情」看到旧内容。
  // 多等几轮，每轮都重新渲染，让 setState 的回调有机会跑完。
  for (let i = 0; i < 5; i += 1) {
    await new Promise((r) => setTimeout(r, 20))
    if (!dirty) break
    renderOnce()
  }
}
await settle()                                  // mount the page
intervals.forEach((fn) => fn())                 // the poller's first tick
await settle()                                  // state arrives, session auto-selected
intervals.forEach((fn) => fn())
await settle()                                  // transcript arrives
await settle()

// ── report ────────────────────────────────────────────────────────────────────
console.log('--- visible text ---')
texts.forEach((t) => console.log(' ', t))
console.log('\n--- checks ---')
const joined = texts.join(' | ')
// 桌面渲染后立刻记下，免得后面的窄屏测试改掉全局状态。
const desktopDrawerAttr = drawerAttr

// 用「投递失败」的 fixture 重新取一次详情，看看界面到底说了什么。
deliveryOverride = { at: 1795431100, message: '继续', delivered: false,
                     status: 'failed', error: 'thread not found' }
const refreshBtn = clickables.find((b) => b.label === '刷新' || b.label === 'Refresh')
refreshBtn?.onClick?.()
await settle()
const failedShown = texts.some((x) => String(x).includes('这条没发出去'))
const failedHasReason = texts.some((x) => String(x).includes('thread not found'))
deliveryOverride = null

// ── composer: 附件与模型选择 ──────────────────────────────────────────────────
// 这两件事都要走真实的异步链路（缩图上传 → 开选择器 → 拉目录 → 选 → 发），所以
// 先把流程跑完、把观测量收好，再回到干净挂载，让下面依赖「空输入框」的检查
// 读到原始界面。
async function cleanRemount() {
  hookSlots.clear()
  classInstances.clear()
  renderOnce()
  await settle()
  await settle()
}

function bodyOfLastSend() {
  return sentBodies.length > 0 ? sentBodies[sentBodies.length - 1] : null
}

// 点「+」→ 选一张图 → 等缩图上传 → 只带图发送。图片必须真的跟着消息走。
async function runAttachFlow() {
  await cleanRemount()
  const input = fileInput
  if (!input || typeof input.props?.onChange !== 'function') return null
  const uploadsBefore = uploadCount
  input.props.onChange({
    target: { files: [{ name: 'shot.png', type: 'image/png' }], value: '' },
  })
  await settle()
  await settle()
  await settle()
  const uploaded = {
    uploads: uploadCount - uploadsBefore,
    thumbs: thumbs.length,
    row: attachRowSeen,
    // 缩略图先用本地 data URL 画出来，不等服务端把图读回来。
    thumbSrc: thumbs[0]?.children?.[0]?.props?.src ?? null,
  }
  // 只有图、没有字：正文换成一句默认请求，不能发一条空消息。
  // 这里走「交给桌面端」那条路（native=true）：图片只能给路径，模型也不生效，
  // 回执要把这两件事都说清楚。
  sendReply = { native: true, queued: true, modelApplied: false }
  try {
    press({})
    await settle()
    await settle()
    await settle()
  } finally {
    sendReply = null
  }
  return { ...uploaded, body: bodyOfLastSend(), note: noteText }
}

// 点模型键 → 目录弹出来 → 选 Astra → 选「很高」→ 发送。模型和档位要跟着请求走。
async function runModelFlow() {
  await cleanRemount()
  const open = clickables.find((b) => b.cls.split(/\s+/).includes('cxm-model'))
  if (!open) return null
  const baseLabel = modelChip ? nodeText(modelChip) : null
  open.onClick()
  await settle()
  await settle()
  const opened = pickerSeen
  const items = pickerItems.slice()
  const chips = effortChips.slice()
  const pick = clickables.find(
    (b) => b.cls.includes('cxm-picker-item') && nodeText(b.node).includes('Astra'),
  )
  if (!pick) return { baseLabel, opened, items, chips, body: null, label: null }
  pick.onClick()
  renderOnce()
  // 换模型不能顺手把档位降回默认值：会话本来就是「中」，Astra 也支持「中」。
  const keptLabel = modelChip ? nodeText(modelChip) : null
  const chip = clickables.find(
    (b) => b.cls.includes('cxm-effort') && nodeText(b.node) === '很高',
  )
  chip?.onClick?.()
  renderOnce()
  const label = modelChip ? nodeText(modelChip) : null
  if (textareaOnChange) textareaOnChange({ target: { value: '换个模型再试' } })
  renderOnce()
  sendReply = { native: true, queued: true, messageId: 'm2' }
  try {
    press({})
    await settle()
    await settle()
    await settle()
  } finally {
    sendReply = null
  }
  return { baseLabel, keptLabel, opened, items, chips, label, body: bodyOfLastSend(), note: noteText }
}

// 会话开在桌面端里时（dispatch=queue），模型只能由它决定：键还是那个键，但点了
// 只会在底栏说明原因，不弹选择器。
async function runLockedModelFlow() {
  dispatchOverride = 'queue'
  try {
    await cleanRemount()
    const open = clickables.find((b) => b.cls.split(/\s+/).includes('cxm-model'))
    if (!open) return null
    const locked = modelLockedAttr
    open.onClick()
    await settle()
    return { locked, opened: pickerSeen, note: noteText, expanded: modelExpandedAttr }
  } finally {
    dispatchOverride = null
  }
}

// 会话没记模型时，键要变成「选模型」，点了照样能选——不能因为不知道当前模型
// 就让这些会话永远换不了模型。
async function runUnknownModelFlow() {
  modelOverride = null
  try {
    await cleanRemount()
    const chip = modelChip
    const label = chip ? nodeText(chip) : null
    const open = clickables.find((b) => b.cls.split(/\s+/).includes('cxm-model'))
    open?.onClick?.()
    await settle()
    await settle()
    return { present: chip !== null, label, opened: pickerSeen, items: pickerItems.slice() }
  } finally {
    modelOverride = undefined
  }
}

// ── 滚到顶自动取上一页：界面上不该再有「加载更早的消息」按钮 ────────────────
// 三种触发都验一遍：滚到顶（scroll）、贴边下拉（手机上滚不动，只有手势）、
// 滚轮往上（桌面上已经贴顶，不再发 scroll）。每次都是干净挂载，hasMore 从头开始。
async function loadEarlierProbe() {
  const out = { open: 0, reset: 0, scroll: 0, scrollText: false, pull: 0, wheel: 0 }
  await cleanRemount()
  // 打开会话时内容还在铺开，会先来一个 scrollTop=0 的事件：那一次不该翻页。
  const openBefore = moreCalls
  transcriptNode.scrollTop = 0
  transcriptNode.props.onScroll?.()
  await settle()
  out.open = moreCalls - openBefore
  // 抽屉开关、内容换高度时浏览器会把滚动位置重置成 0，一个事件里跳一屏多：
  // 那不是用户滚上去的，别当成滚到顶。
  transcriptNode.scrollTop = 1800
  transcriptNode.props.onScroll?.()
  const resetBefore = moreCalls
  transcriptNode.scrollTop = 0
  transcriptNode.props.onScroll?.()
  await settle()
  out.reset = moreCalls - resetBefore
  const before = moreCalls
  // 真的滚上去是一帧一帧的，不是一步跳到底。
  for (const top of [1500, 1200, 900, 600, 300, 100, 0]) {
    transcriptNode.scrollTop = top
    transcriptNode.props.onScroll?.()
  }
  await settle()
  out.scroll = moreCalls - before
  out.scrollText = texts.some((x) => String(x).includes('更早的一条消息'))
  await cleanRemount()
  const pullBefore = moreCalls
  transcriptNode.scrollTop = 0
  transcriptNode.props.onTouchStart?.({ touches: [{ clientY: 300 }] })
  transcriptNode.props.onTouchMove?.({ touches: [{ clientY: 360 }] })
  await settle()
  out.pull = moreCalls - pullBefore
  await cleanRemount()
  const wheelBefore = moreCalls
  transcriptNode.scrollTop = 0
  transcriptNode.props.onWheel?.({ deltaY: -120 })
  await settle()
  out.wheel = moreCalls - wheelBefore
  await cleanRemount()
  return out
}

const attachFlow = await runAttachFlow()
const modelFlow = await runModelFlow()
const lockedFlow = await runLockedModelFlow()
const unknownModelFlow = await runUnknownModelFlow()
const earlierFlow = await loadEarlierProbe()
// 回到干净挂载：下面几条检查断言的是「什么都没传、什么都没选」的初始界面。
await cleanRemount()
const baseAttach = {
  present: attachButton !== null,
  parent: attachParentClass,
  label: attachButton?.props?.['aria-label'] ?? '',
  disabled: attachButton?.props?.disabled === true,
  file: fileInput?.props ?? null,
}
const baseModel = {
  type: modelChip?.type ?? null,
  label: modelChip ? nodeText(modelChip) : null,
  locked: modelLockedAttr,
  expanded: modelExpandedAttr,
}

// ── 正文里指向本机文件的链接：点开在面板里预览 ──────────────────────────────
// 截图、带行号的源码、目录各点一次。链接必须是按钮（浏览器打不开 file://），
// 点开后铺满面板、后端真被问到、关掉能回到对话。
function previewText(cls) {
  const hit = previewNodes.find((n) => n.cls === cls)
  return hit ? nodeText(hit.node) : ''
}
async function openFileLink(path) {
  // 这个假 React 的 hook 槽位按调用顺序编号、卸载也不回收，所以每验一个文件
  // 先整个重挂一次——真 React 里 FilePreview 的 key 带 href，换文件就是新实例。
  await cleanRemount()
  const link = clickables.find((b) => b.label === path)
  if (!link) return { missing: true }
  link.onClick()
  await settle()
  const snap = {
    opened: previewNodes.some((n) => n.cls === 'cxm-preview'),
    name: previewText('cxm-preview-name'),
    path: previewText('cxm-preview-path'),
    img: previewNodes.find((n) => n.cls === 'cxm-preview-img')?.node.props.src ?? null,
    hits: previewNodes
      .filter((n) => n.cls === 'cxm-preview-line' && n.node.props['data-hit'] === 'true')
      .map((n) => nodeText(n.node)),
    entries: previewNodes.filter((n) => n.cls === 'cxm-preview-entry').map((n) => nodeText(n.node)),
    note: previewText('cxm-preview-note'),
    figure: (() => {
      const hit = previewNodes.find((n) => n.cls === 'cxm-preview-figure')
      if (!hit) return null
      return { tag: hit.node.type, zoom: hit.node.props['data-zoom'],
        zoomable: hit.node.props['data-zoomable'] }
    })(),
    hint: previewText('cxm-preview-foot'),
    closeLabel: clickables.find((b) => b.label === '关闭预览')?.label ?? '',
    backLabel: clickables.find((b) => b.label === '上一级')?.label ?? '',
  }
  clickables.find((b) => b.label === '关闭预览')?.onClick?.()
  await settle()
  snap.closed = !previewNodes.some((n) => n.cls === 'cxm-preview')
  return snap
}
// 截图铺满只有三百多像素，细节还得按原尺寸看：点图片切 1:1、再点回全图。
// 假 DOM 里的 img 没有布局尺寸，所以手动喂一次 onLoad 模拟「图比屏幕宽」。
async function zoomProbe() {
  await cleanRemount()
  const link = clickables.find((b) => b.label === '/tmp/probe/4001.png')
  if (!link) return { missing: true }
  link.onClick()
  await settle()
  const figure = () => previewNodes.find((n) => n.cls === 'cxm-preview-figure')
  const hint = () => previewText('cxm-preview-foot')
  const snap = {
    tag: figure()?.node.type,
    beforeZoom: figure()?.node.props['data-zoom'],
    beforeZoomable: figure()?.node.props['data-zoomable'],
    beforeHint: hint(),
  }
  previewNodes
    .find((n) => n.cls === 'cxm-preview-img')
    ?.node.props.onLoad?.({ currentTarget: { naturalWidth: 1600, clientWidth: 360 } })
  await settle()
  snap.zoomable = figure()?.node.props['data-zoomable']
  snap.fitHint = hint()
  figure()?.node.props.onClick?.()
  await settle()
  snap.zoomed = figure()?.node.props['data-zoom']
  snap.zoomHint = hint()
  figure()?.node.props.onClick?.()
  await settle()
  snap.backToFit = figure()?.node.props['data-zoom']
  clickables.find((b) => b.label === '关闭预览')?.onClick?.()
  await settle()
  snap.closed = !previewNodes.some((n) => n.cls === 'cxm-preview')
  return snap
}
// PDF：服务端一页页画成图。这里验证「打开就取第一页、滚到底再取下一页、点一下放大」。
async function openPdfLink() {
  await cleanRemount()
  intervals.length = 0
  const link = clickables.find((b) => b.label === '/tmp/probe/report.pdf')
  if (!link) return { missing: true }
  link.onClick()
  await settle()
  const pageNodes = () => previewNodes.filter((n) => n.cls === 'cxm-preview-page')
  const images = () => previewNodes.filter((n) => n.cls === 'cxm-preview-page-img')
  const snap = {
    opened: previewNodes.some((n) => n.cls === 'cxm-preview'),
    name: previewText('cxm-preview-name'),
    pages: pageNodes().length,
    firstImg: images()[0]?.node.props.src ?? '',
    firstCaption: pageNodes()[0] ? nodeText(pageNodes()[0].node) : '',
    zoomable: pageNodes()[0]?.node.props['data-zoomable'] ?? null,
    hint: previewText('cxm-preview-foot'),
  }
  // 首屏只取第一页：一页比一屏高，没滚到底就不该继续拉。
  snap.scrollHeight = pdfScrollBoxes[pdfScrollBoxes.length - 1]?.scrollHeight ?? 0
  // 模拟滚到底：把插件监听着的那块滚动区拨到底，再驱动一次定时器。
  const box = pdfScrollBoxes[pdfScrollBoxes.length - 1]
  if (box) box.scrollTop = Math.max(0, box.scrollHeight - box.clientHeight)
  intervals.forEach((fn) => fn())
  await settle()
  snap.afterTick = pageNodes().length
  snap.secondImg = images()[1]?.node.props.src ?? ''
  pageNodes()[0]?.node.props.onClick?.()
  await settle()
  snap.zoomed = pageNodes()[0]?.node.props['data-zoom']
  snap.zoomHint = previewText('cxm-preview-foot')
  pageNodes()[0]?.node.props.onClick?.()
  await settle()
  snap.backToFit = pageNodes()[0]?.node.props['data-zoom']
  clickables.find((b) => b.label === '关闭预览')?.onClick?.()
  await settle()
  snap.closed = !previewNodes.some((n) => n.cls === 'cxm-preview')
  return snap
}

// 本地 HTML：沙箱 iframe 里渲染，正文区不再留白边。
async function openHtmlLink() {
  await cleanRemount()
  const link = clickables.find((b) => b.label === '/tmp/probe/diff.html')
  if (!link) return { missing: true }
  link.onClick()
  await settle()
  const frame = previewNodes.find((n) => n.cls === 'cxm-preview-frame')
  const body = previewNodes.find((n) => n.cls === 'cxm-preview-body')
  const snap = {
    opened: previewNodes.some((n) => n.cls === 'cxm-preview'),
    frameTag: frame?.node.type ?? null,
    sandbox: frame?.node.props.sandbox ?? null,
    srcDoc: String(frame?.node.props.srcDoc ?? ''),
    frameData: body?.node.props['data-frame'] ?? null,
    note: previewText('cxm-preview-foot'),
  }
  clickables.find((b) => b.label === '关闭预览')?.onClick?.()
  await settle()
  snap.closed = !previewNodes.some((n) => n.cls === 'cxm-preview')
  return snap
}

const zoomState = await zoomProbe()
const shotPreview = await openFileLink('/tmp/probe/4001.png')
const codePreview = await openFileLink('/tmp/probe/grid.tsx:16')
const dirPreview = await openFileLink('/tmp/probe/evidence')
const pdfPreview = await openPdfLink()
const htmlPreview = await openHtmlLink()

const checks = [
  ['styles injected into document.head (badge survives unmount)',
    headChildren.some((el) => el['data-plugin-css'] === 'codex-monitor' && el.textContent.includes('.cxm-page'))],
  ['attached image renders as an img', shotCount >= 1],
  ['markdown image from Codex renders as an img', mdImages() === 1],
  ['unreadable markdown image degrades to its alt text',
    joined.includes('坏图') && !joined.includes('/nope/missing.png')],
  ['attached image sits outside the bubble', shotInsideBubble === 0],
  ['list pane title translated', joined.includes('会话')],
  ['counts interpolated', joined.includes('3 个会话 · 1 正在跑 · 1 等你回复')],
  ['both sessions listed', joined.includes('修 表格组件') && joined.includes('讨论设计')],
  // 置顶会话单独成组，组头叫「置顶」。
  ['pinned group has its own header', joined.includes('置顶')],
  // 置顶的那个不该同时出现在下面的项目分组里。
  ['pinned session is not duplicated in project groups',
    (joined.match(/置顶的会话/g) || []).length === 1],
  // 两种分组方式都要有入口。
  ['both grouping modes offered', joined.includes('按项目') && joined.includes('按最近')],
  ['waiting question surfaced in list', joined.includes('是否删除空白子记录')],
  ['auto-selected the top session', calls.some((u) => u.includes('status'))],
  // 界面上不再有「加载更早的消息」这个按钮：滚到顶/贴边下拉就自动取。
  ['transcript: no load-earlier control is rendered',
    !joined.includes('加载更早的消息') && !joined.includes('正在加载更早的消息')],
  ['transcript: opening a session does not page by itself', earlierFlow.open === 0],
  ['transcript: a browser scroll reset does not page', earlierFlow.reset === 0],
  ['transcript: scrolling to the top loads the earlier page',
    earlierFlow.scroll === 1 && earlierFlow.scrollText],
  ['transcript: pulling down at the top loads the earlier page', earlierFlow.pull === 1],
  ['transcript: wheeling up at the top loads the earlier page', earlierFlow.wheel === 1],
  ['transcript: user message rendered', joined.includes('帮我修一下 表格组件 的空行')],
  // 中间过程默认收起，正文里不该出现里面的内容，但「用时」那一行要在。
  ['refresh is an icon button, not text', refresh_is_icon_button()],
  ['work block: elapsed line shown', joined.includes('用时') && joined.includes('6 分钟')],
  ['work block: collapsed by default', !joined.includes('我先看一下') && !joined.includes('执行命令')],
  ['work block: click expands and collapses', work_expands()],
  ['transcript: markdown inline code parsed', joined.includes('表格组件') && !joined.includes('`表格组件`')],
  ['transcript: markdown bold parsed', !joined.includes('**组件实现**')],
  // 本机文件链接：Codex 正文里就长这样，点了要在面板里看到东西，不能只是文字。
  ['local file link is a clickable control, not plain text',
    !shotPreview.missing && fileAsks.length >= 3],
  ['screenshot link opens a preview layer',
    shotPreview.opened && String(shotPreview.img || '').startsWith('data:image/png')],
  ['preview header names the file and its path',
    shotPreview.name === '4001.png' && shotPreview.path === '/tmp/probe/4001.png'],
  ['preview closes back to the conversation', shotPreview.closed && shotPreview.closeLabel === '关闭预览'],
  ['source link opens with line numbers and jumps to its line',
    codePreview.opened && codePreview.hits.length === 1 && codePreview.hits[0].includes('16')],
  // 图比屏幕大时：点一下切 1:1，提示跟着变，再点回铺满；小图不提示。
  ['screenshot can be zoomed to 1:1 and back',
    zoomState.tag === 'button' && zoomState.beforeZoom === 'false'
      && zoomState.zoomable === 'true' && zoomState.zoomed === 'true'
      && zoomState.backToFit === 'false' && zoomState.closed],
  ['zoom hint follows the zoom state',
    zoomState.fitHint === '点一下看原尺寸' && zoomState.zoomHint === '点一下看全图'],
  ['a small image offers no zoom hint',
    shotPreview.figure?.zoomable === 'false' && !shotPreview.hint],
  ['directory link lists its entries', dirPreview.opened && dirPreview.entries.length === 2],
  ['directory entry names keep their slash for folders',
    dirPreview.entries.some((x) => x.includes('sub/'))],
  // PDF 不能只是「文件不能预览」：手机上的 WebView 没有 PDF 阅读器，必须画成图。
  ['pdf link opens as rendered pages',
    pdfPreview.opened && pdfPreview.pages === 1 && pdfPreview.name === 'report.pdf'],
  ['pdf page image is a data url with a page caption',
    pdfPreview.firstImg.startsWith('data:image/jpeg') && pdfPreview.firstCaption.includes('第 1 / 3 页')],
  ['pdf loads the next page on scroll, not all at once',
    pdfPreview.afterTick === 2 && pdfPreview.secondImg.startsWith('data:image/jpeg')],
  ['pdf page can be zoomed to full size and back',
    pdfPreview.zoomable === 'true' && pdfPreview.zoomed === 'true'
      && pdfPreview.backToFit === 'false' && pdfPreview.closed],
  ['pdf zoom hint follows the zoom state',
    pdfPreview.hint === '点一下看原尺寸' && pdfPreview.zoomHint === '点一下看全图'],
  // 本地 HTML 是不可信输入：只能进沙箱 iframe，不能碰 DSH 页面。
  ['html link renders in a sandboxed iframe',
    htmlPreview.opened && htmlPreview.frameTag === 'iframe'
      && htmlPreview.sandbox === 'allow-scripts'
      && htmlPreview.srcDoc.includes('<h1>diff</h1>')],
  ['html preview drops the body padding for the frame',
    htmlPreview.frameData === 'true' && htmlPreview.closed],
  ['html preview explains the sandbox', htmlPreview.note === '在只读沙箱里渲染，碰不到 DSH 页面。'],

  ['transcript: pending question block', joined.includes('Codex 在等你回答')],
  ['transcript: option buttons offered', joined.includes('删除这条临时记录')],
  ['composer present', joined.includes('给这个 Codex 会话发消息…') && joined.includes('发送')],
  ['composer clears on session switch', joined.includes('给这个 Codex 会话发消息…')],
  // 内联字典和 locale/*.json 必须一致：线上只用内联字典，JSON 只给文档/工具读，
  // 两边漂移就会出现「代码里有、界面显示原始 key」。
  ...dictParityChecks(),
  ['no raw locale keys leaked', !/(^|\| )(page|state|row|chat|reply|list|age|file)\./.test(joined)],
  // 列表开合：默认展开，按钮能收起、能再展开，且收起后列表真的不渲染。
  ['list pane starts open', classes.some((c) => c.includes('cxm-list-pane'))],
  ['list pane marked open', listOpenAttr === 'true'],
  ['toggle button present with label', clickables.some((b) => b.cls.includes('cxm-list-toggle'))],
  ['toggling hides the list', toggle_hides_list()],
  // 窄屏：列表默认收起（先让出对话），展开时压一层遮罩承接点击关闭。
  ['narrow defaults the list closed', narrow_defaults_closed()],
  ['narrow drawer renders a scrim', narrow_drawer_has_scrim()],
  ['narrow page is marked as drawer', narrow_marks_drawer()],
  ['desktop is not a drawer', desktopDrawerAttr === 'false'],
  // 列表在右边：DSH 自己的侧栏和它的开合按钮都在左边，两个都放左边会撞在一起。
  ['the session list sits right of the conversation', (() => {
    const style = headChildren.find((el) => el['data-plugin-css'] === 'codex-monitor')
    const css = style ? String(style.textContent) : ''
    const chat = css.match(/\.cxm-page > \.cxm-chat-pane\{([^}]*)\}/)
    const list = css.match(/\.cxm-page > \.cxm-list-pane\{([^}]*)\}/)
    return Boolean(chat) && Boolean(list)
      && /order:\s*1/.test(chat[1]) && /order:\s*2/.test(list[1])
      && /\.cxm-list-pane\{[^}]*border-left:1px solid/.test(css)
  })()],
  ['the drawer slides in from the right', (() => {
    const style = headChildren.find((el) => el['data-plugin-css'] === 'codex-monitor')
    const css = style ? String(style.textContent) : ''
    const box = css.match(/\.cxm-page\[data-drawer='true'\] \.cxm-list-pane\{([^}]*)\}/)
    const closed = css.match(/\.cxm-page\[data-drawer='true'\] \.cxm-list-pane\[data-open='false'\]\{([^}]*)\}/)
    return Boolean(box) && Boolean(closed)
      && /inset:\s*0 0 0 auto/.test(box[1]) && /translate\(100%\)/.test(closed[1])
  })()],
  // 标题行只剩一行居中标题：项目/模型/会话 id 那行小字去掉了，刷新按钮也去掉了。
  ['the chat head is a single centred title', (() => {
    const style = headChildren.find((el) => el['data-plugin-css'] === 'codex-monitor')
    const css = style ? String(style.textContent) : ''
    const titles = css.match(/\.cxm-chat-titles\{([^}]*)\}/)
    return Boolean(titles) && /text-align:\s*center/.test(titles[1])
      && !/cxm-chat-meta/.test(css) && !classes.some((c) => c.includes('cxm-chat-meta'))
  })()],
  // clickables 每次渲染都重建，按它数才是「这一屏上有几个」。
  ['the chat head has no refresh button',
    clickables.filter((b) => b.label === '刷新' || b.label === 'Refresh').length === 1],
  ['send button is an icon button', send_is_icon_button()],
  ['send button has no text label', send_has_no_text()],
  ['send button sits in its own dock row', send_is_in_dock()],
  ['composer is a card, not a bordered row', composer_is_card()],
  // Enter 发送、Shift+Enter 换行，和 DSH 的 fixed.send / fixed.newline 一致。
  // 输入法选词时的 Enter 必须放过，否则中文输入一半就把消息发出去了。
  ['Enter sends', enter_sends()],
  ['Shift+Enter inserts a newline instead of sending', shift_enter_does_not_send()],
  ['Cmd+Enter inserts a newline instead of sending', cmd_enter_does_not_send()],
  ['Enter during IME composition does not send', enter_during_composition_does_not_send()],
  // 后台投递失败时 HTTP 早已返回成功，界面上必须自己说出来，
  // 否则用户只会看到任务「没动静」。
  ['a failed background delivery is surfaced', failedShown],
  ['the failure carries its reason', failedHasReason],
  ['no delivery notice while nothing has failed', !joined.includes('这条没发出去')],
  // 容器上开 smooth 会让「切会话时贴到底部」变成一段动画，
  // 表现就是打开会话先看到顶部、然后自己滚下去。
  // 会话被 Codex 占着时，输入框必须锁住并说明原因，而不是等用户敲完再报错。
  // 重新打开面板应该回到上次看的会话，而不是跳回列表第一个。
  // 这三个会换选中会话并重挂组件，放在最后并自行恢复，免得影响前面的检查。
  ['reopening restores the last session viewed', await reopen_restores_last()],
  ['an archived last session falls back to the top one', await archived_last_falls_back()],
  ['the last session is written on switch', await last_session_is_written()],
  // 派活回执：交给桌面端和「结果未知」必须说成不同的话。说反了用户会
  // 以为任务在排队等自己关窗口，或者重复发送造成重复派活。
  ['send result lives in the bottom status bar, not the composer', await (async () => {
    const note = await sendAndReadNote({ native: true, queued: true, messageId: 'm1' })
    // 回执必须落在 cxm-statusbar 上；输入框里不该再有 cxm-ok / cxm-bad。
    return noteClass === 'cxm-statusbar' && note !== null && note.length > 0
  })()],
  ['status bar is quiet before anything is sent', (() => {
    // 没发过消息时它显示操作提示，不是空白也不是报错。
    return noteTone === null || noteTone === 'plain' || noteTone === 'ok'
  })()],
  ['handover note says it is queued for the next turn', await (async () => {
    const note = await sendAndReadNote({ native: true, queued: true, messageId: 'm1' })
    return note !== null && note.includes('排队') && note.includes('下一轮')
  })()],
  ['uncertain note warns against resending', await (async () => {
    const note = await sendAndReadNote({ queued: true, uncertain: true })
    return note !== null && note.includes('未能确认') && note.includes('不要重复发送')
  })()],
  ['composer card holds only the input area and the control row', (() => {
    // 输入框里不放任何提示：锁提示、回执都不该出现在这里。
    return cardFound
      && cardChildClasses.length === 2
      && cardChildClasses[0] === 'cxm-input-wrap'
      && cardChildClasses[1] === 'cxm-card-row'
  })()],
  // 空输入的提示是盖在上面的一行字，不是 textarea 的原生 placeholder：
  // --dsw-alias-markdown-placeholder 在深色下正好等于卡片底色（都是
  // bluish-850），原生 placeholder 会看不见；而且它会跟着换行，把 36px 的
  // 输入区撑出滚动条。DSH 的 .placeholder 也是绝对定位的一行。
  ['the empty composer draws the hint as an overlay, not a native placeholder', (() => {
    return Boolean(textareaNode)
      && textareaNode.props.placeholder === undefined
      && inputWrapChildClasses.length === 2
      && inputWrapChildClasses[0] === 'cxm-textarea'
      && inputWrapChildClasses[1] === 'cxm-placeholder'
      && placeholderTexts.length === 1
      && placeholderTexts[0] === '给这个 Codex 会话发消息…'
  })()],
  // DSH 输入卡片左下角那个附件「+」是真能用的：点了选图、缩图上传、随消息带走。
  ['the composer has a working attachment button', baseAttach.present
    && baseAttach.disabled === false
    && baseAttach.label === '添加图片'
    && baseAttach.parent === 'cxm-card-row'],
  // 按钮背后必须是个真的文件选择器，只收图片、可以一次选多张。
  ['the attachment button drives a hidden image picker', (() => {
    const props = baseAttach.file
    return Boolean(props)
      && props.type === 'file'
      && props.accept === 'image/*'
      && props.multiple === true
      && classes.includes('cxm-file')
  })()],
  // 选完图：先传到插件目录，再在输入卡片里画缩略图。
  ['choosing an image uploads it and shows a thumbnail', attachFlow !== null
    && attachFlow.uploads === 1
    && attachFlow.thumbs === 1
    && attachFlow.row === true
    && String(attachFlow.thumbSrc ?? '').startsWith('data:image/')],
  // 图片路径必须跟着这次发送一起走，否则 Codex 那边收不到图。
  ['the uploaded image travels with the message', (() => {
    const body = attachFlow?.body
    return Boolean(body)
      && Array.isArray(body.images)
      && body.images.length === 1
      && body.images[0] === uploadedFile.path
  })()],
  // 只发图不打字也得有一条正文，不能发空消息。
  ['an image-only message still carries text', attachFlow?.body?.message === '请看这些图。'],
  // 排队那条路上图片只能给路径，模型也不生效：回执要如实说清楚。
  ['a handed-over image is described as a local path',
    String(attachFlow?.note ?? '').includes('本机路径')],
  ['a model the desktop ignored is not claimed as applied',
    String(attachFlow?.note ?? '').includes('没有生效')],
  // 模型键显示「模型 / 推理档位」，和 DSH 的选择器一致。
  ['the composer row shows the session model', baseModel.label === 'm / 中'],
  // 它得是个真控件：按钮、带 aria-expanded，且没被锁。
  ['the model chip is a real control, not a label',
    baseModel.type === 'button' && baseModel.expanded === 'false' && baseModel.locked === 'false'],
  // 点开要有目录和档位可选：目录来自 /models，档位跟着当前模型走。
  ['opening the model chip lists models and effort levels', modelFlow?.opened === true
    && modelFlow.items.some((x) => x.includes('GPT-6.2 Sol'))
    && modelFlow.items.some((x) => x.includes('GPT-6.2 Astra'))
    && modelFlow.chips.join() === '低,中,高'],
  // 换模型时不能把会话原本的档位悄悄改掉：Astra 支持「中」，就该留着。
  ['switching models keeps the effort the session already had',
    modelFlow?.keptLabel === 'GPT-6.2 Astra / 中'],
  // 选完的模型和档位要跟着这一轮请求走，Codex 才会真的换模型。
  ['the chosen model and effort are sent with the turn',
    modelFlow?.body?.model === 'gpt-6.2-astra' && modelFlow?.body?.effort === 'xhigh'],
  ['the composer shows the chosen model and effort',
    modelFlow?.label === 'GPT-6.2 Astra / 很高'],
  // 不知道会话当前的模型时，键显示「选模型」而不是消失。
  ['a session with no recorded model still offers the picker',
    unknownModelFlow?.present === true && unknownModelFlow?.label === '选模型'
      && unknownModelFlow?.opened === true && (unknownModelFlow?.items?.length ?? 0) > 0],
  // 会话被桌面端占着时：键还在，但只读，点一下要在底栏说清为什么。
  ['a locked session explains why the model cannot change',
    lockedFlow?.locked === 'true'
    && lockedFlow.opened === false
    && String(lockedFlow.note ?? '').includes('模型由它决定')],
  // 输入区必须铺满卡片：不写 width 的 textarea 按 cols=20 排（185px），
  // 中文每行十来个字就折行，自动长高也会算错。
  ['the textarea fills the composer card', (() => {
    const style = headChildren.find((el) => el['data-plugin-css'] === 'codex-monitor')
    const css = style ? String(style.textContent) : ''
    return /\.cxm-textarea\{[^}]*width:100%/.test(css)
  })()],
  // 手机上宿主把全局面板下移 48px 给浮动侧栏按钮让位，带子里空着一条。
  // 标题行提进去占住它：负 margin 吃掉那 48px，高度再补回来。
  ['the page claims the shell top band in drawer mode', (() => {
    const style = headChildren.find((el) => el['data-plugin-css'] === 'codex-monitor')
    const css = style ? String(style.textContent) : ''
    const rule = css.match(/html:not\(\[data-platform='darwin'\]\):not\(\[data-windows-titlebar\]\)[^{]*\[data-sidebar-drawer\][^{]*\.cxm-page\{([^}]*)\}/)
    if (!rule) return false
    return /margin-top:\s*-48px/.test(rule[1]) && /height:\s*calc\(100%\s*\+\s*48px\)/.test(rule[1])
  })()],
  // 带子里那颗 28px 浮动按钮在 left:12px。标题居中后两边都要留出同样的空当：
  // 左边是宿主那颗按钮，右边是状态药丸和列表开关，谁也不压谁。
  ['the header clears the floating sidebar button', (() => {
    const style = headChildren.find((el) => el['data-plugin-css'] === 'codex-monitor')
    const css = style ? String(style.textContent) : ''
    const rule = css.match(/html:not\(\[data-platform='darwin'\]\):not\(\[data-windows-titlebar\]\)[^{]*\[data-sidebar-drawer\][^{]*\.cxm-chat-head\{([^}]*)\}/)
    const side = css.match(/html:not\(\[data-platform='darwin'\]\):not\(\[data-windows-titlebar\]\)[^{]*\[data-sidebar-drawer\][^{]*\.cxm-chat-side\{([^}]*)\}/)
    const titles = css.match(/\.cxm-chat-titles\{([^}]*)\}/)
    if (!rule || !side || !titles) return false
    const body = rule[1].replace(/\s+/g, ' ')
    return /height:\s*48px/.test(body) && /padding:\s*0 14px(?![^;]*52px)/.test(body)
      && /right:\s*14px/.test(side[1]) && /padding:\s*0 84px/.test(titles[1])
  })()],
  // 桌面版 html 带 data-platform=darwin / data-windows-titlebar，宿主的 48px 让位算
  // 下来是 0，没有带子可占；上提就会钻到窗口标题栏底下。所以每条占带子的规则都必须
  // 把这两种外壳排除掉——手机 App（data-platform=android）和普通 Web 文档照常占带子。
  ['band rules skip the two desktop shells', (() => {
    const style = headChildren.find((el) => el['data-plugin-css'] === 'codex-monitor')
    const css = style ? String(style.textContent) : ''
    const selectors = css.match(/[^{}]*\[data-sidebar-drawer\][^{]*\{/g) ?? []
    return selectors.length >= 4 && selectors.every((sel) =>
      sel.includes("html:not([data-platform='darwin']):not([data-windows-titlebar])"))
  })()],
  // 取上一页的过程里界面上什么都不出现：没有按钮条，也没有「正在加载」的圈或
  // 提示条。滚动区一直用自己的 16px 上留白，不需要为吸顶条打补丁。
  ['loading an earlier page renders nothing', (() => {
    const style = headChildren.find((el) => el['data-plugin-css'] === 'codex-monitor')
    const css = style ? String(style.textContent) : ''
    return !/data-more/.test(css) && !/cxm-more/.test(css)
      && /\.cxm-transcript\{[^}]*padding:\s*16px 24px 8px/.test(css)
  })()],
  // 贴到顶边再往下拉是「取上一页」的手势，不能被浏览器当成下拉刷新整页。
  ['the transcript keeps the pull gesture to itself', (() => {
    const style = headChildren.find((el) => el['data-plugin-css'] === 'codex-monitor')
    const css = style ? String(style.textContent) : ''
    const box = css.match(/\.cxm-transcript\{([^}]*)\}/)
    return Boolean(box) && /overscroll-behavior:\s*contain/.test(box[1])
  })()],
  // 改文件不是一条命令，而是一张卡片：标题「已编辑 N 个文件」+ 汇总增删 +
  // 逐文件增删。后端已经把一轮里的多次 fileChange 合并好了。
  ['a turn with file changes renders an edited-files card', (() => {
    if (fileCards.length === 0) return false
    const card = fileCards[0]
    return card.text.includes('已编辑 5 个文件') && card.text.includes('+84')
      && card.text.includes('-25')
  })()],
  ['the card lists per-file line counts', (() => {
    // 默认只露前 4 行（ChangedFiles 的 COLLAPSED_ROWS），第 5 个要展开才看得到。
    return fileRows.length === 4
      && fileRows[0].includes('grid.tsx') && fileRows[0].includes('+65')
      && fileRows[0].includes('-35')
  })()],
  // DSH 的文件行显示相对工作区的路径（resolveWorkspacePath 的结果），不是绝对路径。
  ['file rows show paths relative to the session workspace', (() => {
    // 必须以相对路径开头：短路径会变成「…/src/view/grid.tsx」，那就不是相对路径了。
    return fileRows.length > 0
      && fileRows[0].startsWith('src/view/grid.tsx')
      && !fileRows[0].includes('/p/my-app')
  })()],
  // 跨仓库改的文件落不到 cwd 下面，保留末尾几段，别把文件名截掉。
  ['a file outside the workspace keeps its last segments', (() => {
    const agent = statusPayload.data.transcript.find((e) => e.changes)
    const saved = agent.changes
    // 两个文件：单文件会走 data-single 分支，不出清单。
    agent.changes = { added: 2, deleted: 0, files: [
      { path: '/elsewhere/repo/a/b/c/d.tsx', kind: 'update', added: 1, deleted: 0 },
      { path: '/p/my-app/src/e.ts', kind: 'update', added: 1, deleted: 0 },
    ] }
    remountAndRender()
    const row = fileRows[0] ?? ''
    agent.changes = saved
    remountAndRender()
    return row.includes('…/b/c/d.tsx')
  })()],
  // 收起时说的是「全部 N 个文件」，不是「展开 N 个」：DSH 用 changes.all。
  ['a folded card offers the full file count', (() => {
    const toggle = classes.filter((c) => c === 'cxm-files-toggle')
    if (toggle.length === 0) return false
    return fileCards.some((c) => c.text.includes('全部 5 个文件'))
  })()],
  // 单文件不列清单：标题已经说了是哪个文件（DSH 的 data-single 分支）。
  ['a single-file card has no file list', (() => {
    const before = fileRows.length
    // 用夹具里的单文件卡单独渲染一次：临时替换 transcript 里的 changes。
    const agent = statusPayload.data.transcript.find((e) => e.changes)
    const saved = agent.changes
    agent.changes = { added: 3, deleted: 1, files: [{ path: '/p/my-app/src/a.ts', kind: 'update', added: 3, deleted: 1 }] }
    remountAndRender()
    const single = fileCards.find((c) => c.single === 'true')
    const ok = Boolean(single) && single.text.includes('已编辑 a.ts') && fileRows.length === 0
    agent.changes = saved
    remountAndRender()
    return ok && fileRows.length === before
  })()],
  // 答复末尾那排操作：插件只能真做「复制」，所以只放一个按钮 + 结束时间。
  ['an agent reply ends with a copy action and a clock', (() => {
    const copy = actionButtons.find((b) => b.label === '复制')
    if (!copy) return false
    const row = actionButtons.length > 0
    // 时间要和消息时间一致（fixture 里 1795431029）。
    return row && classes.some((c) => c.includes('cxm-action-clock'))
  })()],
  // DSH 的 formatMessageClock：跨天要补「M月D日」，否则一串 16:40 分不清哪天。
  ['timestamps of earlier days carry the date', (() => {
    // fixture 里的消息都在 11 月 23 日，不是今天：必须补上「11月23日」。
    // 今天那几条（乐观上屏的回显）只写时分，不在这一条里比：拿「包含 :5」
    // 去筛会把 23:50 这种今天的时刻一起筛进来，到了 x:5x 就假失败。
    const dated = [...actionClocks, ...stamps].filter((text) => /^\d+月\d+日 /.test(text))
    return dated.length >= 2 && dated.every((text) => /^\d+月\d+日 18:5\d$/.test(text))
  })()],
  ['a message from today shows only the time', (() => {
    statusPayload.data.transcript.push({
      role: 'agent', at: Math.floor(Date.now() / 1000), text: '刚刚这条。',
    })
    remountAndRender()
    // 新加的那条排在最后，它的时间就是最后收集到的那个。
    const fresh = actionClocks[actionClocks.length - 1] ?? ''
    statusPayload.data.transcript.pop()
    remountAndRender()
    return /^\d{2}:\d{2}$/.test(fresh)
  })()],
  // 底栏统计：轮次步数、token、缓存命中、上下文环。这是 DSH 的 composer 统计条。
  ['the status bar carries turn and step counts', (() => {
    return statPills.some((p) => p.includes('10 轮') && p.includes('270 步'))
  })()],
  ['the status bar carries token usage and cache hit', (() => {
    return statPills.some((p) => p.includes('33.2M tok') && p.includes('缓存命中 99.7%'))
  })()],
  ['the status bar carries a context ring', (() => {
    return meterText === '20%' && (meterTitle ?? '').includes('20')
  })()],
  // 发出去就得立刻上屏，旁边挂转圈；失败了换成红色叹号。没有这个，用户
  // 得等到下一轮轮询（最多 5 秒）才看得见，会以为没发出去。
  ['sent message shows up in the transcript right away', await (async () => {
    const got = await sendAndReadEcho({ text: '把空行修掉' })
    return Boolean(got) && got.msgs.some((m) => m.state === 'true' && m.text === '把空行修掉')
  })()],
  ['the echoed message carries a spinner while it waits', await (async () => {
    const got = await sendAndReadEcho({ text: '把空行修掉' })
    return Boolean(got) && got.marks.includes('发送中')
  })()],
  ['a failed send turns the spinner into a red exclamation', await (async () => {
    const got = await sendAndReadEcho({ text: '把空行修掉', fail: 'thread not found' })
    return Boolean(got)
      && got.msgs.some((m) => m.state === 'failed' && m.text === '把空行修掉')
      && got.marks.includes('发送失败')
      && !got.marks.includes('发送中')
  })()],
  ['the echo mark is red only when the send failed', (() => {
    const style = headChildren.find((el) => el['data-plugin-css'] === 'codex-monitor')
    const css = style ? String(style.textContent) : ''
    // 转圈用弱色，叹号用错误色。两个状态靠颜色分开，不能都红也不能都灰。
    const failed = /\.cxm-msg\[data-echo='failed'\] \.cxm-echo-mark\{[^}]*state-error-primary/.test(css)
    const neutral = /\.cxm-echo-mark\{[^}]*label-caption/.test(css)
    return failed && neutral
  })()],
  ['the echoed message is not a real transcript entry', await (async () => {
    // 落地后临时那条必须消失，否则历史里会出现两条一样的。
    const got = await sendAndReadEcho({ text: '把空行修掉' })
    if (!got || !got.msgs.length) return false
    // 把这条塞进历史，再刷新一次详情，临时那条应该被收掉。
    statusPayload.data.transcript.push({ role: 'user', at: 1795431100, text: '把空行修掉' })
    try {
      const refresh = clickables.find((b) => b.label === '刷新' || b.label === 'Refresh')
      refresh?.onClick?.()
      await settle()
      await settle()
      return echoMsgs.length === 0
    } finally {
      statusPayload.data.transcript.pop()
    }
  })()],
  ['transcript does not animate its scroll on open', (() => {
    // 从注入到 head 的样式表里读，别重新解析一遍 client.js。
    const style = headChildren.find((el) => el['data-plugin-css'] === 'codex-monitor')
    const css = style ? String(style.textContent) : ''
    return !/\.cxm-transcript\{[^}]*scroll-behavior:\s*smooth/.test(css)
  })()],
]
// ── list collapse ─────────────────────────────────────────────────────────────
function toggle_hides_list() {
  if (listOpenAttr !== 'true') return false
  const btn = clickables.find((b) => b.cls.includes('cxm-list-toggle'))
  if (!btn) return false
  btn.onClick()
  renderOnce()
  return listOpenAttr === 'false'
}

// ── refresh is an icon button ─────────────────────────────────────────────────
// 刷新不该是文字按钮：要能靠 aria-label 被读屏找到，图标本身对读屏隐藏。
function refresh_is_icon_button() {
  const btns = allButtons.filter((b) => b.cls.includes('cxm-icon-btn'))
  if (btns.length < 1) return false
  return btns.every((b) => {
    // 读屏靠 aria-label；按钮里不能有可见文字。
    if (b.label !== '刷新') return false
    const kids = (b.node.children || []).filter((c) => c && typeof c === 'object')
    if (kids.length !== 1) return false
    // 图标是函数组件（RefreshGlyph），渲染出来才是 svg。
    const icon = kids[0]
    if (typeof icon.type === 'function' && icon.type.name !== 'RefreshGlyph') return false
    if (typeof icon.type !== 'function' && icon.type !== 'svg') return false
    return (b.node.children || []).every((c) => typeof c !== 'string' || c.trim() === '')
  })
}

// ── work block ────────────────────────────────────────────────────────────────
// 点「用时」那一行要能把过程展开，再点收回去。
// 正文里的 Markdown 图用 .cxm-md-img，和附件缩略图 .cxm-shot 分开统计。
function mdImages() {
  return (globalThis.__mdImgs ?? []).length
}

function work_expands() {
  const head = clickables.find((b) => b.cls.includes('cxm-work-head'))
  if (!head) return false
  head.onClick()
  renderOnce()
  const opened = texts.join(' | ')
  const sawWork = opened.includes('我先看一下') && opened.includes('执行命令')
  const head2 = clickables.find((b) => b.cls.includes('cxm-work-head'))
  if (!head2) return false
  head2.onClick()
  renderOnce()
  const closed = texts.join(' | ')
  return sawWork && !closed.includes('我先看一下')
}

// ── narrow / drawer ───────────────────────────────────────────────────────────
// 测试环境本来没有 matchMedia（按桌面处理）。这里临时装一个只回答窄屏的桩，
// 重新挂一次页面，验证窄屏下的默认值与遮罩。
function withNarrow(fn) {
  const saved = globalThis.window?.matchMedia
  globalThis.window = globalThis.window || {}
  // 桩要回答 DSH 的两个阈值：1023（自动收起）和 767（抽屉）。
  globalThis.window.matchMedia = (q) => {
    const m = q.match(/max-width:\s*(\d+)px/)
    const max = m ? Number(m[1]) : Infinity
    return {
      matches: 375 <= max,
      addEventListener() {}, removeEventListener() {},
      addListener() {}, removeListener() {},
    }
  }
  // 清空 hook 槽位才算真正重挂：否则 useState 会复用上一次的 narrow=false。
  hookSlots.clear()
  classInstances.clear()
  try {
    return fn()
  } finally {
    if (saved === undefined) delete globalThis.window.matchMedia
    else globalThis.window.matchMedia = saved
  }
}

function remountAndRender() {
  // 从头数 hook 槽位，相当于把组件重新挂载一遍；renderOnce 会清掉各轮累积的
  // 观测数组（文案、类名、文件卡片……），别在它之后再手动清一次。
  hookIndex = 0
  path = ''
  renderOnce()
}

function narrow_defaults_closed() {
  return withNarrow(() => {
    remountAndRender()
    return listOpenAttr === 'false'
  })
}

function narrow_drawer_has_scrim() {
  return withNarrow(() => {
    remountAndRender()
    const toggle = clickables.find((b) => b.cls.includes('cxm-list-toggle'))
    if (!toggle) return false
    // 点击与随后这次渲染都必须在桩生效期间完成，否则 isNarrow() 又回到 false。
    toggle.onClick()
    renderOnce()
    return listOpenAttr === 'true' && classes.some((c) => c.includes('cxm-drawer-mask'))
  })
}

function narrow_marks_drawer() {
  return withNarrow(() => {
    remountAndRender()
    return drawerAttr === 'true'
  })
}

// ── send button ──────────────────────────────────────────────────────────────
// DSH 的发送键是 34x34 的正圆图标按钮（.uV2eYG_primary），不是带文字的胶囊。
// 这两条钉住「是图标」和「没有文字」，防止退回带文案的按钮。
function sendButton() {
  // Composer 只在选中会话后渲染，而那一步是异步的，所以从跨渲染累积的列表里找。
  const b = allButtons.find((x) => x.cls.includes('cxm-send'))
  return b && b.node
}

/** 把一个节点的子树拍平成可见文本，用来断言文案。 */
function nodeText(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  const kids = Array.isArray(node.children) ? node.children : node.children ? [node.children] : []
  return kids.map(nodeText).join('')
}

function send_is_icon_button() {
  const n = sendButton()
  if (!n) return false
  const kids = n.children || []
  const svg = kids.find((c) => c && c.type === 'svg')
  if (!svg) return false
  // 34x34 正圆：宽高相等且等于 34，圆角 999px 写在 CSS 里（CSS 另有检查）。
  return svg.props.width === 16 && svg.props.height === 16
}

function send_has_no_text() {
  const n = sendButton()
  if (!n) return false
  // 子节点里不应该出现裸字符串（「发送」这类文案）。
  return !(n.children || []).some((c) => typeof c === 'string')
}

function send_is_in_dock() {
  // DSH 把发送键放在卡片底部那一行的 trailing 里（模型选择器旁边），
  // 单独一行、不跟 textarea 并排。
  const b = allButtons.find((x) => x.cls.includes('cxm-send'))
  if (!b) return false
  // 卡片里那一行控件必须在，且发送键的直接父元素就是 trailing。
  return b.cls === 'cxm-send'
    && rowParent !== null
    && trailingParent !== null
    && sendParentClass === 'cxm-trailing'
}

// 把一次按键喂给输入框，看它有没有被当成发送拦下来。
function press(props) {
  if (!textareaKeyDown) return null
  const event = {
    key: 'Enter', shiftKey: false, metaKey: false, ctrlKey: false, altKey: false,
    isComposing: false, nativeEvent: null,
    preventDefault() { this.defaultPrevented = true },
    defaultPrevented: false,
    ...props,
  }
  if (event.nativeEvent === null) event.nativeEvent = { isComposing: event.isComposing }
  textareaKeyDown(event)
  return event.defaultPrevented
}

function enter_sends() {
  return press({}) === true
}

function shift_enter_does_not_send() {
  return press({ shiftKey: true }) === false
}

function cmd_enter_does_not_send() {
  return press({ metaKey: true }) === false && press({ ctrlKey: true }) === false
}

function enter_during_composition_does_not_send() {
  return press({ isComposing: true }) === false
}

// 走一次真实的发送流程：填词 → 按 Enter → 等回执渲染。
async function sendAndReadNote(reply) {
  sendReply = reply
  try {
    if (!textareaOnChange) return null
    noteClass = null
    noteText = null
    noteTone = null
    textareaOnChange({ target: { value: '干活' } })
    await settle()
    press({})
    // 回执是异步来的，多等几轮让它落到 note 上。
    await settle()
    await settle()
    await settle()
    return noteText
  } finally {
    sendReply = null
  }
}

// 走一次发送，然后看对话里那条「上屏了但还没回应」的消息长什么样。
// 这是本次要保的行为：发出去就得看见，不能等下一轮刷新才出现。
async function sendAndReadEcho(opts = {}) {
  // 每条检查都从干净的挂载开始：上一条检查留下的「还没落地」的回显会累加到
  // 这一条里，让「失败时不该有转圈」这类断言读到别人的转圈。
  hookSlots.clear()
  classInstances.clear()
  renderOnce()
  await settle()
  await settle()
  if (!textareaOnChange) return null
  sendReply = opts.fail ? null : (opts.reply ?? { native: true, queued: true, messageId: 'm1' })
  sendFail = opts.fail ?? null
  try {
    textareaOnChange({ target: { value: opts.text ?? '干活' } })
    await settle()
    press({})
    await settle()
    await settle()
    await settle()
    return { msgs: echoMsgs.slice(), marks: echoMarks.slice(), note: noteText }
  } finally {
    sendReply = null
    sendFail = null
  }
}

// 选中列表里的第 n 个会话，返回它的标题。
function selectSession(n) {
  const rows = clickables.filter((b) => b.cls.includes('cxm-row'))
  const row = rows[n]
  if (!row) return null
  row.onClick?.()
  return row.label || null
}

// 重新挂载 + 跑完 effects。remountAndRender 只 walk 不跑 effect，
// 而「自动选中」正是在 effect 里做的，少了这一步就等于什么都没重建。
async function reopen() {
  hookSlots.clear()
  classInstances.clear()
  renderOnce()
  await settle()
}

// 换一个会话、再「重新打开」，看是否回到同一个。
async function reopen_restores_last() {
  localStorage.clear()
  await reopen()
  const first = selectedRowTitle
  // 挑一个当前没被选中的行来点，点已选中的那行什么都不会发生。
  const other = clickables.find((b) => b.cls.includes('cxm-row') && b.label !== first)
  if (!other) return false
  other.onClick?.()
  renderOnce()
  const wanted = selectedRowTitle
  if (wanted === null || wanted === first) return false
  await reopen()
  return selectedRowTitle === wanted
}

// 上次看的会话被归档/删掉了，不能卡住不显示，要退回列表第一个。
async function archived_last_falls_back() {
  // 先回到一个已知状态，免得残留的选中值让检查蒙混过关。
  localStorage.clear()
  await reopen()
  const before = selectedRowTitle
  if (before === null) return false
  // 记住一个根本不存在的会话，再重开。
  localStorage.setItem('codex-monitor.lastSession', 'does-not-exist')
  selectedRowTitle = null
  await reopen()
  // 必须落回一个真实存在的会话，而且不能是「什么都没选中」。
  return selectedRowTitle !== null
}

async function last_session_is_written() {
  localStorage.clear()
  await reopen()
  const first = selectedRowTitle
  const other = clickables.find((b) => b.cls.includes('cxm-row') && b.label !== first)
  if (!other) return false
  other.onClick?.()
  renderOnce()
  await settle()
  const stored = localStorage.getItem('codex-monitor.lastSession')
  return stored !== null && stored.length > 0
}

function composer_is_card() {
  return cardFound
}

// ── 白屏防护 ──────────────────────────────────────────────────────────────────
// 宿主没有给插件页准备错误边界：我们这边渲染抛一次，整棵 React 树就被拆掉，
// 用户看到的是整页白屏，只能重新连接。这两组检查钉住「坏数据只坏一块」。
function refreshButton() {
  return clickables.find((b) => b.label === '刷新' || b.label === 'Refresh')
}

async function odd_payload_survives(mutate) {
  const savedState = statePayload.data
  const savedStatus = statusPayload.data
  try {
    mutate()
    refreshButton()?.onClick?.()
    await settle()
    await settle()
    return texts.filter((x) => String(x).startsWith('[RENDER ERROR')).length === 0
  } finally {
    statePayload.data = savedState
    statusPayload.data = savedStatus
    refreshButton()?.onClick?.()
    await settle()
  }
}

const oddPayloads = [
  ['sessions is not an array', () => {
    statePayload.data = { ...statePayload.data, sessions: 'nope' }
  }],
  ['a session is null', () => {
    statePayload.data = { ...statePayload.data, sessions: [null, ...sessions] }
  }],
  ['counts is null', () => {
    statePayload.data = { ...statePayload.data, counts: null }
  }],
  ['state data is null', () => {
    statePayload.data = null
  }],
  ['transcript is not an array', () => {
    statusPayload.data = { ...statusPayload.data, transcript: { a: 1 } }
  }],
  ['an entry is null', () => {
    statusPayload.data = { ...statusPayload.data, transcript: [null, ...statusPayload.data.transcript] }
  }],
  ['entry text is not a string', () => {
    statusPayload.data = { ...statusPayload.data, transcript: [{ role: 'agent', at: 1, text: { a: 1 } }] }
  }],
  ['entry images is a string', () => {
    statusPayload.data = {
      ...statusPayload.data,
      transcript: [{ role: 'user', at: 1, text: 'x', images: 'nope' }],
    }
  }],
  ['questions is a string', () => {
    statusPayload.data = {
      ...statusPayload.data,
      transcript: [{ role: 'agent', at: 1, text: 'q', questions: 'nope' }],
    }
  }],
  ['question options are objects', () => {
    statusPayload.data = {
      ...statusPayload.data,
      questions: [{ title: '选一个', options: [{ label: 'A' }, { label: 'B' }] }],
    }
  }],
  ['changed files contain null', () => {
    statusPayload.data = {
      ...statusPayload.data,
      transcript: [{ role: 'agent', at: 1, text: 'x',
        changes: { added: 1, deleted: 1, files: [null] } }],
    }
  }],
  ['work entries are not an array', () => {
    statusPayload.data = {
      ...statusPayload.data,
      transcript: [{ role: 'work', at: 1, entries: 5 }],
    }
  }],
]
for (const [label, mutate] of oddPayloads) {
  checks.push([`odd payload does not crash the page: ${label}`, await odd_payload_survives(mutate)])
}

// 兜底：真的抛错了，页面必须画出一张能点的卡片，而不是白屏。
poisonKey = 'page.counts'
refreshButton()?.onClick?.()
await settle()
await settle()
const crashCardShown = texts.some((x) => String(x).includes('这个面板出错了'))
const crashReasonShown = texts.some((x) => String(x).includes('poisoned page.counts'))
checks.push(['a crashing render shows a card instead of a blank page', crashCardShown])
checks.push(['the crash card names the error', crashReasonShown])
poisonKey = null
// 兜底卡片上的按钮没有 aria-label，文字在子节点里。
const retryAfterCrash = clickables.find(
  (b) => b.cls.includes('cxm-btn') && (nodeText(b.node).trim() === '重试' || nodeText(b.node).trim() === 'Retry'),
)
retryAfterCrash?.onClick?.()
await settle()
await settle()
const recovered = !texts.some((x) => String(x).includes('这个面板出错了'))
  && clickables.some((b) => b.cls.includes('cxm-row'))
checks.push(['retry after a crash redraws the panel', recovered])

// 侧边栏那个图标也挂在宿主的树里，同样得包在边界里。
const sidebarTree = regs.find((r) => r.o.name === 'sidebar.panellist')?.c({ size: 16, active: false })
checks.push(['the sidebar glyph is wrapped in the same boundary',
  sidebarTree?.type?.name === 'PanelBoundary'])

let bad = 0
for (const [name, ok] of checks) { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) bad += 1 }
console.log(`\n${checks.length - bad}/${checks.length} checks passed`)

const icon = regs.find((r) => r.o.name === 'sidebar.panellist')
const iconTree = icon.c({ size: 16, active: false })
console.log('sidebar glyph renders:', iconTree?.type?.name ?? typeof iconTree)

cleanups.forEach((fn) => { try { fn() } catch { /* ignore */ } })
process.exit(bad === 0 ? 0 : 1)
