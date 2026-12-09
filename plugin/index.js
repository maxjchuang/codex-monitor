/**
 * Host half of codex-monitor.
 *
 * Owns ONE long-lived `codex_ctl.py serve` child and proxies the Web client's requests
 * to it.
 *
 * Why a resident child instead of one process per request: an app-server dies with the
 * process that spawned it, and Codex marks the in-flight turn `interrupted` on the way
 * out. Spawning per request therefore killed every dispatched turn within ~100ms, so the
 * work never ran. The resident child keeps one app-server alive across requests.
 *
 * All Codex logic lives in codex_ctl.py, so the CLI and the UI cannot disagree.
 */
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(HERE, 'codex_ctl.py')

const STATE_ROUTE = '/codex-monitor/state'
const STATUS_ROUTE = '/codex-monitor/status'
const MORE_ROUTE = '/codex-monitor/more'
const SEND_ROUTE = '/codex-monitor/send'
const MODELS_ROUTE = '/codex-monitor/models'
const UPLOAD_ROUTE = '/codex-monitor/upload'
const FILE_ROUTE = '/codex-monitor/file'
const PING_ROUTE = '/codex-monitor/ping'

const CALL_TIMEOUT_MS = 120_000
const READY_TIMEOUT_MS = 30_000
// 普通请求（状态、对话）都很小；上传的图是 base64，得单独放宽。
const BODY_LIMIT = 1_000_000
const UPLOAD_LIMIT = 12_000_000

/** Candidate interpreters, in preference order; the first that answers --version wins. */
function probe(bin) {
  return new Promise((resolve) => {
    try {
      const child = spawn(bin, ['--version'], { stdio: 'ignore' })
      child.on('error', () => resolve(false))
      child.on('exit', (code) => resolve(code === 0))
    } catch {
      resolve(false)
    }
  })
}

async function detectPython() {
  if (process.env.CODEX_MONITOR_PYTHON) return process.env.CODEX_MONITOR_PYTHON
  for (const bin of ['python3', '/opt/homebrew/bin/python3', '/usr/bin/python3']) {
    if (await probe(bin)) return bin
  }
  return null
}

function sendJson(res, status, body) {
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(payload.length),
    'Cache-Control': 'no-store',
  })
  res.end(payload)
}

/**
 * 本地 HTML 预览跑在不透明源（Origin: null）的沙箱 iframe 里。它读不到响应，
 * 但仍然能把请求发出来 —— 不拦的话，一份别人发来的 HTML 就能替用户给 Codex 派活。
 * 只拦 "null"：正常页面同源请求带的是自己的 origin，Pocket 走代理也不会变成 null。
 */
function isSandboxOrigin(req) {
  const origin = req.headers?.origin
  return typeof origin === 'string' && origin.trim().toLowerCase() === 'null'
}

function rejectSandboxOrigin(req, res) {
  if (!isSandboxOrigin(req)) return false
  sendJson(res, 403, { ok: false, error: 'sandboxed origin is not allowed to write' })
  return true
}

async function readBody(req, limit = BODY_LIMIT) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new Error('request body too large')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Error('malformed JSON body')
  }
}

export function apply(ctx) {
  /** The resident serve child, started on first use and restarted after a crash. */
  let child = null
  let port = null
  let starting = null
  let lastError = null

  const stop = () => {
    if (child !== null) {
      try {
        child.kill('SIGTERM')
      } catch {
        /* already gone */
      }
    }
    child = null
    port = null
    starting = null
  }

  /** Start the resident server (idempotent) and resolve with its port. */
  const ensureServer = () => {
    if (port !== null && child !== null && child.exitCode === null) return Promise.resolve(port)
    if (starting !== null) return starting
    starting = (async () => {
      const bin = await detectPython()
      if (!bin) throw Object.assign(new Error('python3 not found'), { missingPython: true })

      const proc = spawn(bin, [SCRIPT, 'serve'], {
        cwd: HERE,
        env: { ...process.env, PYTHONUNBUFFERED: '1' },
      })
      child = proc
      port = null
      lastError = null

      const ready = await new Promise((resolve, reject) => {
        let out = ''
        const timer = setTimeout(() => {
          reject(new Error('codex_ctl.py serve did not become ready'))
        }, READY_TIMEOUT_MS)
        const settle = (fn, value) => {
          clearTimeout(timer)
          fn(value)
        }
        proc.stdout.setEncoding('utf8')
        proc.stdout.on('data', (chunk) => {
          out += chunk
          const line = out.split('\n').find((l) => l.trim().startsWith('{'))
          if (!line) return
          try {
            const parsed = JSON.parse(line)
            if (parsed.ready === true) settle(resolve, parsed.port)
          } catch {
            /* keep buffering */
          }
        })
        proc.stderr.setEncoding('utf8')
        proc.stderr.on('data', (chunk) => {
          lastError = String(chunk).trim().slice(0, 500) || lastError
        })
        proc.on('error', (error) => settle(reject, error))
        proc.on('exit', (code) => {
          // A resident child exiting is fatal for every in-flight request.
          if (port === null) {
            settle(reject, new Error(lastError ?? `codex_ctl.py serve exited with ${code}`))
          }
        })
      })

      port = ready
      proc.on('exit', () => {
        if (child === proc) stop()
      })
      starting = null
      return ready
    })().catch((error) => {
      stop()
      throw error
    })
    return starting
  }

  /** POST to the resident server and return its whole JSON body. */
  const callRaw = async (path, body) => {
    const target = await ensureServer()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), CALL_TIMEOUT_MS)
    try {
      // Plain loopback fetch: this runs in the host, not the browser shell, so the
      // client transport carrier does not apply here.
      const response = await fetch(`http://127.0.0.1:${target}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
        signal: controller.signal,
      })
      const payload = await response.json()
      if (!payload?.ok) {
        // Keep the python body on the error: 「会话被占着」要原样传到浏览器，
        // 不然界面只能笼统地说「发送失败」。
        throw Object.assign(new Error(payload?.error ?? `HTTP ${response.status}`), {
          payload,
          status: response.status,
        })
      }
      return payload
    } finally {
      clearTimeout(timer)
    }
  }

  /** POST to the resident server and return the `data` field. */
  const call = async (path, body) => (await callRaw(path, body)).data

  ctx.effect(() => stop, 'codex-monitor: server')

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: PING_ROUTE,
      handler: async (req, res) => {
        try {
          const target = await ensureServer()
          sendJson(res, 200, { ok: true, python: await detectPython(), port: target })
        } catch (error) {
          sendJson(res, error?.missingPython ? 503 : 500, {
            ok: false,
            error: String(error?.message ?? error),
          })
        }
      },
    }),
  )

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: STATE_ROUTE,
      handler: async (req, res) => {
        try {
          const url = new URL(req.url ?? '/', 'http://localhost')
          const limit = Number(url.searchParams.get('limit') ?? 12) || 12
          const data = await call('/codex-monitor/state', { limit })
          sendJson(res, 200, { ok: true, data })
        } catch (error) {
          sendJson(res, error?.missingPython ? 503 : 500, {
            ok: false,
            error: String(error?.message ?? error),
          })
        }
      },
    }),
  )

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: STATUS_ROUTE,
      handler: async (req, res) => {
        try {
          const body = await readBody(req)
          if (!body.threadId) {
            sendJson(res, 400, { ok: false, error: 'threadId required' })
            return
          }
          const data = await call('/codex-monitor/status', {
            threadId: body.threadId,
            items: Number(body.items ?? 8),
            // 首屏只取一页对话：整个会话一次能到 600KB，手机上是实打实的等待。
            // 漏传这个参数会让 serve 退回默认的 200 条，等于每开一次都把全会话搬一遍。
            transcript: Number(body.transcript ?? 40),
          })
          sendJson(res, 200, { ok: true, data })
        } catch (error) {
          sendJson(res, error?.missingPython ? 503 : 500, {
            ok: false,
            error: String(error?.message ?? error),
          })
        }
      },
    }),
  )

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: MORE_ROUTE,
      handler: async (req, res) => {
        try {
          const body = await readBody(req)
          if (!body.threadId) {
            sendJson(res, 400, { ok: false, error: 'threadId required' })
            return
          }
          const data = await call('/codex-monitor/more', {
            threadId: body.threadId,
            limit: Number(body.limit ?? 30),
            before: body.before ?? null,
          })
          sendJson(res, 200, { ok: true, data })
        } catch (error) {
          sendJson(res, error?.missingPython ? 503 : 500, {
            ok: false,
            error: String(error?.message ?? error),
          })
        }
      },
    }),
  )

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: MODELS_ROUTE,
      handler: async (req, res) => {
        try {
          const data = await call('/codex-monitor/models', {})
          sendJson(res, 200, { ok: true, data })
        } catch (error) {
          sendJson(res, error?.missingPython ? 503 : 500, {
            ok: false,
            error: String(error?.message ?? error),
          })
        }
      },
    }),
  )

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: UPLOAD_ROUTE,
      handler: async (req, res) => {
        try {
          if (rejectSandboxOrigin(req, res)) return
          const body = await readBody(req, UPLOAD_LIMIT)
          const data = await call('/codex-monitor/upload', {
            name: String(body.name ?? 'image'),
            data: String(body.data ?? ''),
          })
          sendJson(res, 200, { ok: true, data })
        } catch (error) {
          sendJson(res, error?.missingPython ? 503 : 400, {
            ok: false,
            error: String(error?.message ?? error),
          })
        }
      },
    }),
  )

  // 对话里指向本机文件的链接（截图、源码、证据目录）：把路径转给 python 读，
  // 由它决定是给图片、正文还是目录列表。
  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: FILE_ROUTE,
      handler: async (req, res) => {
        try {
          const body = await readBody(req)
          const target = String(body.path ?? '').trim()
          if (!target) {
            sendJson(res, 400, { ok: false, error: 'path required' })
            return
          }
          // page 是 PDF 的页号（从 1 开始）：前端一页页取，一次只画一页。
          const page = Number.isFinite(Number(body.page)) ? Math.trunc(Number(body.page)) : null
          const data = await call('/codex-monitor/file', { path: target, page })
          sendJson(res, 200, { ok: true, data })
        } catch (error) {
          sendJson(res, error?.missingPython ? 503 : 500, {
            ok: false,
            error: String(error?.message ?? error),
          })
        }
      },
    }),
  )

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: SEND_ROUTE,
      handler: async (req, res) => {
        try {
          if (rejectSandboxOrigin(req, res)) return
          const body = await readBody(req)
          const message = String(body.message ?? '').trim()
          if (!body.threadId || !message) {
            sendJson(res, 400, { ok: false, error: 'threadId and message required' })
            return
          }
          const result = await callRaw('/codex-monitor/send', {
            threadId: body.threadId,
            message,
            // 只有用户在界面上真的选过才带：没选就沿用会话自己的模型。
            model: body.model ? String(body.model) : null,
            effort: body.effort ? String(body.effort) : null,
            images: Array.isArray(body.images) ? body.images : [],
          })
          // 原样带回：queued/native/uncertain/attachments 决定底栏那条回执怎么写，
          // 以前这里只回 {ok,delivered}，界面永远只能显示「已发送」。
          sendJson(res, 200, { ok: true, ...result })
        } catch (error) {
          // 409「别的进程占着」是状态不是故障，照 python 的说法回给界面。
          const busy = error?.payload?.busy === true || error?.status === 409
          sendJson(res, busy ? 409 : error?.missingPython ? 503 : 500, {
            ok: false,
            busy,
            error: String(error?.message ?? error),
          })
        }
      },
    }),
  )

  // 先把常驻的 serve 子进程拉起来：python 启动 + 打开两个 sqlite 要几百毫秒，
  // 留到用户第一次点开面板时付，那就是实打实的一下卡顿。这里失败不影响使用——
  // 真正要用的时候 ensureServer 会再试一次，并把原因带回去。
  ensureServer().catch(() => {})
}

export const inject = ['webServer']
