// 直接驱动宿主插件（index.js）的 HTTP 处理器，验证它把参数原样转给了 serve。
//
// 这一层最容易漏：client 要一页对话，index.js 忘了转发 transcript，serve 就退回
// 默认的 200 条——功能看着正常，只是每开一次会话都把整个历史搬一遍。路由漏注册
// 更隐蔽：client 的 catch 会把「加载更早」的按钮收起来，用户以为历史就这么短。
//
// 不经过 DSH 进程、不碰 Codex 的任何写入，只用真实会话读数据。
import { execSync } from 'node:child_process'
import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const target = process.argv[2] ?? join(HERE, 'index.js')
const { apply } = await import(target)

const routes = new Map()
apply({
  effect: (fn) => fn(),
  webServer: {
    register(route) {
      routes.set(route.path, route.handler)
      return () => routes.delete(route.path)
    },
  },
})

function mockReq(body, headers = {}) {
  const req = (async function* () {
    if (body !== undefined) yield Buffer.from(JSON.stringify(body))
  })()
  req.headers = headers
  req.url = '/'
  return req
}
function mockRes() {
  const res = {
    status: null,
    headers: null,
    body: null,
    writeHead(status, headers) {
      res.status = status
      res.headers = headers
    },
    end(payload) {
      res.body = JSON.parse(Buffer.from(payload).toString('utf8'))
    },
  }
  return res
}
async function hit(path, body, headers) {
  const handler = routes.get(path)
  if (!handler) return { status: 404, headers: null, body: { ok: false, error: 'not registered' } }
  const res = mockRes()
  await handler(mockReq(body, headers), res)
  return res
}

const results = []
const check = (name, ok, detail = '') => {
  results.push(ok)
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

try {
  const state = await hit('/codex-monitor/state')
  check('GET /state', state.status === 200 && state.body.ok === true, `status=${state.status}`)
  const sessions = state.body.data?.sessions ?? []
  check('state returns sessions', sessions.length > 0, `${sessions.length} sessions`)
  if (sessions.length === 0) throw new Error('no sessions to test with')

  const threadId = sessions[0].id
  const status = await hit('/codex-monitor/status', { threadId, items: 8, transcript: 6 })
  const page = status.body.data ?? {}
  const entries = page.transcript ?? []
  check(
    '/status forwards transcript',
    entries.length > 0 && entries.length <= 6,
    `${entries.length} entries, ${status.headers?.['Content-Length'] ?? '?'} bytes`,
  )
  check('/status reports hasMore', page.transcriptHasMore === true, `before=${page.transcriptBefore}`)

  const more = await hit('/codex-monitor/more', { threadId, limit: 5, before: page.transcriptBefore })
  const older = more.body.data?.entries ?? []
  check(
    '/more is registered and returns a page',
    more.status === 200 && older.length > 0,
    `status=${more.status}, ${older.length} entries`,
  )
  const firstIds = new Set(entries.map((entry) => entry.at))
  const overlap = older.filter((entry) => firstIds.has(entry.at)).length
  check('/more returns strictly older entries', older.length > 0 && overlap === 0, `${overlap} overlapping`)

  const missing = await hit('/codex-monitor/status', { items: 8 })
  check('/status rejects a missing threadId', missing.status === 400, `status=${missing.status}`)

  // 投递路径决定 composer 能不能换模型：direct 才能带 model/effort/images。
  check(
    '/status reports the dispatch path',
    ['direct', 'queue', 'busy'].includes(page.dispatch),
    `dispatch=${page.dispatch}`,
  )

  // 模型目录：选择器靠它画名字和推理档位。空目录等于选择器是个空壳。
  const models = await hit('/codex-monitor/models')
  const catalog = models.body.data ?? {}
  const list = catalog.models ?? []
  check(
    'GET /models returns a catalog',
    models.status === 200 && list.length > 0,
    `status=${models.status}, ${list.length} models, default=${catalog.default}`,
  )
  check(
    'every model carries its effort levels',
    list.length > 0 && list.every((m) => m.id && m.name && Array.isArray(m.efforts) && m.efforts.length > 0),
  )

  // 附件：浏览器传上来的图要落到插件自己的目录，返回绝对路径给 Codex。
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const upload = await hit('/codex-monitor/upload', { name: 'verify-host.png', data: png })
  const saved = upload.body.data ?? {}
  check(
    'POST /upload saves the image and returns its path',
    upload.status === 200 && typeof saved.path === 'string' && existsSync(saved.path),
    `status=${upload.status}, path=${saved.path}`,
  )
  check(
    'the upload keeps a readable file name',
    typeof saved.path === 'string' && saved.path.endsWith('-verify-host.png'),
    String(saved.name),
  )
  // 对话里点开的本机文件：正文里的链接把路径送上来，后端要能把内容读回去。
  // 三类结果都要走一遍——能看、没了、不允许。
  const probe = join('/tmp', `verify-host-${process.pid}.txt`)
  writeFileSync(probe, 'line one\nline two\nline three\n')
  const file = await hit('/codex-monitor/file', { path: `${probe}:2` })
  const shown = file.body.data ?? {}
  check(
    'POST /file reads a local file and keeps its :line suffix',
    file.status === 200 && shown.ok === true && shown.kind === 'text'
      && shown.line === 2 && String(shown.text ?? '').includes('line two'),
    `status=${file.status}, kind=${shown.kind}, line=${shown.line}`,
  )
  const gone = await hit('/codex-monitor/file', { path: '/tmp/verify-host-not-here.png' })
  check('POST /file says when a file is gone', gone.body.data?.kind === 'missing')
  const denied = await hit('/codex-monitor/file', { path: '/etc/hosts' })
  check('POST /file refuses paths outside the allowed roots', denied.body.data?.kind === 'denied')
  const noPath = await hit('/codex-monitor/file', {})
  check('POST /file rejects a missing path', noPath.status === 400, `status=${noPath.status}`)
  try {
    unlinkSync(probe)
  } catch {
    /* already gone */
  }
  const rejected = await hit('/codex-monitor/upload', { name: 'notes.txt', data: 'data:text/plain;base64,aGk=' })
  check('POST /upload rejects non-images', rejected.status === 400, `status=${rejected.status}`)

  // PDF：第一次问页数，第二次要某一页；page 必须原样转到 serve，否则永远只有第一页。
  const pdfText = join('/tmp', `verify-host-${process.pid}.txt`)
  const pdfProbe = join('/tmp', `verify-host-${process.pid}.pdf`)
  writeFileSync(pdfText, 'first page\n\fsecond page\n')
  let madePdf = false
  try {
    execSync(`/usr/sbin/cupsfilter -m application/pdf ${pdfText} > ${pdfProbe} 2>/dev/null`)
    madePdf = existsSync(pdfProbe)
  } catch {
    madePdf = false
  }
  if (madePdf) {
    const info = await hit('/codex-monitor/file', { path: pdfProbe })
    check(
      'POST /file reports the PDF page count',
      info.body.data?.kind === 'pdf' && info.body.data?.pages >= 2,
      `kind=${info.body.data?.kind}, pages=${info.body.data?.pages}`,
    )
    const rendered = await hit('/codex-monitor/file', { path: pdfProbe, page: 2 })
    check(
      'POST /file forwards the page number and returns an image',
      rendered.body.data?.kind === 'pdfPage' && rendered.body.data?.page === 2
        && String(rendered.body.data?.dataUrl ?? '').startsWith('data:image/jpeg;base64,'),
      `kind=${rendered.body.data?.kind}, page=${rendered.body.data?.page}`,
    )
  }

  // 本地 HTML 预览跑在不透明源的沙箱 iframe 里：它能发请求，但不能替用户操作 Codex。
  // 用一个不存在的 threadId：万一守卫失效，也只是「找不到会话」，不会真发出去。
  const foreign = await hit(
    '/codex-monitor/send',
    { threadId: '00000000-0000-0000-0000-000000000000', message: 'x' },
    { origin: 'null' },
  )
  check('POST /send refuses a sandboxed origin', foreign.status === 403, `status=${foreign.status}`)
  const foreignUpload = await hit(
    '/codex-monitor/upload',
    { name: 'x.png', data: png },
    { origin: 'null' },
  )
  check('POST /upload refuses a sandboxed origin', foreignUpload.status === 403,
    `status=${foreignUpload.status}`)
  for (const junk of [pdfText, pdfProbe]) {
    try {
      unlinkSync(junk)
    } catch {
      /* already gone */
    }
  }
  if (typeof saved.path === 'string' && saved.path.includes('/.codex-monitor/uploads/')) {
    try {
      unlinkSync(saved.path)
    } catch {
      /* already gone */
    }
  }
} catch (error) {
  check('suite completed', false, String(error?.message ?? error))
} finally {
  try {
    const kids = execSync(`pgrep -P ${process.pid}`, { encoding: 'utf8' }).trim().split('\n').filter(Boolean)
    for (const pid of kids) {
      try {
        process.kill(Number(pid), 'SIGTERM')
      } catch {
        /* already gone */
      }
    }
  } catch {
    /* no children */
  }
}

const failed = results.filter((ok) => !ok).length
console.log(`\n${results.length - failed}/${results.length} host checks passed`)
process.exitCode = failed === 0 ? 0 : 1
