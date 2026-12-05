// 直接驱动宿主插件（index.js）的 HTTP 处理器，验证它把参数原样转给了 serve。
//
// 这一层最容易漏：client 要一页对话，index.js 忘了转发 transcript，serve 就退回
// 默认的 200 条——功能看着正常，只是每开一次会话都把整个历史搬一遍。路由漏注册
// 更隐蔽：client 的 catch 会把「加载更早」的按钮收起来，用户以为历史就这么短。
//
// 不经过 DSH 进程、不碰 Codex 的任何写入，只用真实会话读数据。
import { execSync } from 'node:child_process'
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

function mockReq(body) {
  return (async function* () {
    if (body !== undefined) yield Buffer.from(JSON.stringify(body))
  })()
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
async function hit(path, body) {
  const handler = routes.get(path)
  if (!handler) return { status: 404, headers: null, body: { ok: false, error: 'not registered' } }
  const res = mockRes()
  await handler(mockReq(body), res)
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
