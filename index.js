/**
 * Host half of dsh-notify-toast.
 *
 * Everything the Client half needs from the Host: a persisted configuration
 * document and the packaged sound files. Both are small, cache-free JSON/audio
 * responses on the Host web server, so the Client half never needs a Host RPC
 * endpoint and the settings page can save without restarting anything.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const CONFIG_PATH = join(HERE, 'config.json')
const ASSETS = join(HERE, 'assets')

/** Kind -> packaged sound file. */
const SOUNDS = {
  question: 'ask-default.wav',
  approval: 'approve-default.wav',
  // A /plan review waits for an approval-style decision; it reuses the approval cue.
  plan: 'approve-default.wav',
  completion: 'complete.wav',
}

const KINDS = ['question', 'approval', 'plan', 'completion']

const JUMP_PATH = join(HERE, 'jump.json')

/**
 * Spool directory for the long-lived toast worker (assets/toastd.ps1).
 *
 * Spawning powershell.exe once per notification costs 3.5-4.5 s here, which is
 * perceived as "the toast arrives late". The worker keeps the WinRT toast types
 * loaded and drains this directory, so a notification costs one small file
 * write plus one poll interval.
 */
const QUEUE_DIR = join(tmpdir(), 'dsh-notify-toast-queue')

/** Worker bookkeeping: `child` is the running powershell process, if any. */
const worker = { child: null, ready: false, starting: false }

/** Milliseconds from enqueue to `Show()` that we consider healthy. */
const WORKER_READY_FILE = join(QUEUE_DIR, 'worker.log')

export function defaultConfig() {
  return {
    enabled: { question: true, approval: true, plan: true, completion: true },
    sound: { question: true, approval: true, plan: true, completion: true },
    // While the DSH window is focused ("焦点") a toast adds little because the
    // conversation is right there, so only the cue plays; outside focus both.
    attention: {
      focused: { toast: false, sound: true },
      unfocused: { toast: true, sound: true },
    },
    volume: 0.5,
  }
}

/** Coerce any stored payload into a complete, in-range configuration. */
export function normalizeConfig(raw) {
  const base = defaultConfig()
  if (raw === null || typeof raw !== 'object') return base
  const pick = (group, fallback) => KINDS.reduce((out, kind) => {
    const source = raw[group]
    out[kind] = typeof source?.[kind] === 'boolean' ? source[kind] : fallback[kind]
    return out
  }, {})
  const attention = (state) => {
    const source = raw.attention?.[state]
    return {
      toast: typeof source?.toast === 'boolean' ? source.toast : base.attention[state].toast,
      sound: typeof source?.sound === 'boolean' ? source.sound : base.attention[state].sound,
    }
  }
  const volume = Number(raw.volume)
  return {
    enabled: pick('enabled', base.enabled),
    sound: pick('sound', base.sound),
    attention: { focused: attention('focused'), unfocused: attention('unfocused') },
    volume: Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : base.volume,
  }
}

function readConfig() {
  try {
    return normalizeConfig(JSON.parse(readFileSync(CONFIG_PATH, 'utf8')))
  } catch {
    return defaultConfig()
  }
}

function writeConfig(config) {
  const normalized = normalizeConfig(config)
  mkdirSync(dirname(CONFIG_PATH), { recursive: true })
  writeFileSync(CONFIG_PATH, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8')
  return normalized
}

function json(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  })
  res.end(text)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 1e6) {
        reject(new Error('payload too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/** Only a loopback authority may read or write the configuration. */
function allowed(req) {
  const headers = req.headers ?? {}
  const host = String(headers.host ?? '').toLowerCase()
  const hostname = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '')
  const loopback = hostname === 'localhost' || hostname === '::1' || /^127\.\d+\.\d+\.\d+$/.test(hostname)
  if (!loopback) return false
  return String(headers['sec-fetch-site'] ?? '').toLowerCase() !== 'cross-site'
}

/** Run one packaged PowerShell helper and wait for it to exit. */
function runPowerShell(script, args, timeoutMs = 25000) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn('powershell.exe', [
        '-NoProfile',
        '-WindowStyle', 'Hidden',
        '-ExecutionPolicy', 'Bypass',
        '-File', join(ASSETS, script),
        ...args,
      ], { windowsHide: true })
    } catch (error) {
      resolve({ ok: false, error: String(error?.message ?? error) })
      return
    }
    let output = ''
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {}
      finish({ ok: false, error: 'timeout' })
    }, timeoutMs)
    child.stdout?.on('data', (chunk) => {
      output += String(chunk)
    })
    child.stderr?.on('data', (chunk) => {
      output += String(chunk)
    })
    child.on('error', (error) => finish({ ok: false, error: String(error?.message ?? error) }))
    child.on('close', (code) => finish({
      ok: code === 0,
      detail: output.trim().slice(0, 500) || `exit ${code}`,
    }))
  })
}

/** Create the spool directory and drop stale worker markers. */
function ensureQueueDir() {
  try {
    mkdirSync(QUEUE_DIR, { recursive: true })
  } catch {}
  for (const stale of ['failed', 'worker.log']) {
    try {
      rmSync(join(QUEUE_DIR, stale), { force: true })
    } catch {}
  }
}

/**
 * Start the long-lived worker (once). It keeps the WinRT projection loaded so a
 * notification is a file write instead of a 4 second process start.
 */
function startToastWorker(logger) {
  if (process.platform !== 'win32') return
  if (worker.child !== null || worker.starting) return
  worker.starting = true
  ensureQueueDir()
  let child
  try {
    child = spawn('powershell.exe', [
      '-NoProfile',
      '-WindowStyle', 'Hidden',
      '-ExecutionPolicy', 'Bypass',
      '-File', join(ASSETS, 'toastd.ps1'),
      '-QueueDir', QUEUE_DIR,
    ], { windowsHide: true, stdio: 'ignore' })
  } catch (error) {
    worker.starting = false
    logger?.warn?.(`[dsh-notify-toast] toast worker failed to start: ${String(error)}`)
    return
  }
  worker.child = child
  const readyPoll = setInterval(() => {
    if (!existsSync(WORKER_READY_FILE)) return
    clearInterval(readyPoll)
    worker.ready = true
    worker.starting = false
  }, 60)
  // If WinRT is unavailable the worker exits; stop waiting and let the slow
  // per-toast path handle the next notification.
  const giveUp = setTimeout(() => {
    clearInterval(readyPoll)
    worker.starting = false
    if (!worker.ready) logger?.warn?.('[dsh-notify-toast] toast worker not ready, using fallback')
  }, 20000)
  child.on('error', (error) => {
    clearInterval(readyPoll)
    clearTimeout(giveUp)
    worker.child = null
    worker.ready = false
    worker.starting = false
    logger?.warn?.(`[dsh-notify-toast] toast worker error: ${String(error)}`)
  })
  child.on('close', (code) => {
    clearInterval(readyPoll)
    clearTimeout(giveUp)
    worker.child = null
    worker.ready = false
    worker.starting = false
    // A worker that died (idle timeout, crash) is restarted on the next toast
    // rather than in a tight loop.
    if (code !== 0) logger?.warn?.(`[dsh-notify-toast] toast worker exited with ${code}`)
  })
}

/**
 * Wait (briefly) for a worker that is still loading WinRT. The first toast after
 * a restart lands here; spending ~1 s in the request beats paying 4 s for a
 * cold powershell.exe start.
 */
function waitForWorker(timeoutMs) {
  if (worker.ready || !worker.starting) return Promise.resolve(worker.ready)
  return new Promise((resolve) => {
    const started = Date.now()
    const timer = setInterval(() => {
      if (worker.ready || Date.now() - started > timeoutMs) {
        clearInterval(timer)
        resolve(worker.ready)
      }
    }, 50)
  })
}

/** Hand one toast to the running worker; false means "no worker, spawn one". */function enqueueToast(body, id) {
  if (!worker.ready) return false
  try {
    const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`
    const staging = join(QUEUE_DIR, `${name}.tmp`)
    writeFileSync(staging, JSON.stringify({ body, id, queuedAt: Date.now() }), 'utf8')
    renameSync(staging, join(QUEUE_DIR, name))
    return true
  } catch {
    return false
  }
}

/** Introspection for tests/tools: current resident-worker state. */
export function workerState() {
  return { ready: worker.ready, starting: worker.starting, pid: worker.child?.pid ?? null }
}

/** Stop the worker (plugin unload). */
function stopToastWorker() {
  const child = worker.child
  worker.child = null
  worker.ready = false
  worker.starting = false
  if (child === null) return
  try {
    child.kill()
  } catch {}
}

/** Register the toast identity and the dshnotify: protocol once per load. */
function registerWindowsIntegration(logger) {
  // The Client uses this route as its primary path, so warm the worker now:
  // its startup (PowerShell + WinRT) is paid once at boot instead of on the
  // first notification. It exits by itself after a long idle period.
  startToastWorker(logger)
  for (const script of ['register-protocol.ps1', 'register-shortcut.ps1']) {
    runPowerShell(script, []).then((result) => {
      if (!result.ok) logger?.warn?.(`[dsh-notify-toast] ${script}: ${result.error ?? result.detail}`)
    }).catch(() => {})
  }
}

export function apply(root) {
  const disposers = []
  root.effect(() => () => {
    stopToastWorker()
    for (const dispose of disposers.splice(0)) {
      try {
        dispose()
      } catch {}
    }
  })
  // Register the routes only once the Host web server exists: touching a
  // missing service during apply() would throw, and the rows must not be
  // registered against an absent server anyway.
  registerWindowsIntegration(root.logger)
  root.inject(['webServer'], (ctx) => {
    try {
      registerRoutes(ctx, disposers)
    } catch (error) {
      ctx.logger?.warn?.(`[dsh-notify-toast] route registration failed: ${String(error)}`)
    }
  })
}

function registerRoutes(ctx, disposers) {
  {
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/dsh-notify/toast',
      handler: async (req, res) => {
        if (!allowed(req)) return json(res, 403, { error: 'forbidden' })
        if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' })
        let payload
        try {
          payload = JSON.parse(await readBody(req))
        } catch (error) {
          return json(res, 400, { error: String(error?.message ?? error) })
        }
        const body = typeof payload?.body === 'string' ? payload.body.slice(0, 400) : ''
        if (body === '') return json(res, 400, { error: 'body required' })
        const id = typeof payload?.id === 'string' ? payload.id.slice(0, 200) : ''
        // Fast path: the resident worker shows the toast in ~100 ms. The worker
        // is started on demand here, because the Client normally uses the
        // in-page Notification API and never reaches this route. The spawn path
        // below is the last resort if WinRT cannot be loaded at all.
        if (!worker.ready && !worker.starting) startToastWorker(ctx.logger)
        await waitForWorker(6000)
        if (enqueueToast(body, id.replace(/"/g, ''))) {
          return json(res, 202, { ok: true, mode: 'worker' })
        }
        const encoded = Buffer.from(body, 'utf8').toString('base64')
        const actionLabel = Buffer.from('打开会话', 'utf8').toString('base64')
        const result = await runPowerShell('toast.ps1', [
          '-BodyB64', encoded,
          '-ActionB64', actionLabel,
          '-Id', id.replace(/"/g, ''),
        ])
        if (!result.ok) {
          ctx.logger?.warn?.(`[dsh-notify-toast] toast failed: ${result.error ?? result.detail}`)
          return json(res, 500, { error: result.error ?? result.detail ?? 'toast failed' })
        }
        return json(res, 200, { ok: true })
      },
    }))
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/dsh-notify/jump',
      handler: (req, res) => {
        if (!allowed(req)) return json(res, 403, { error: 'forbidden' })
        try {
          const raw = readFileSync(JUMP_PATH, 'utf8').replace(/^\uFEFF/, '')
          rmSync(JUMP_PATH, { force: true })
          const parsed = JSON.parse(raw)
          const id = typeof parsed?.id === 'string' && parsed.id !== '' ? parsed.id : null
          return json(res, 200, { id })
        } catch {
          return json(res, 200, { id: null })
        }
      },
    }))
    // In-page toast clicks cannot raise the OS window, so the Client asks for
    // this helper: it only foregrounds DSH (the page does the session switch).
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/dsh-notify/focus',
      handler: (req, res) => {
        if (!allowed(req)) return json(res, 403, { error: 'forbidden' })
        if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' })
        if (process.platform !== 'win32') return json(res, 501, { error: 'windows only' })
        try {
          const child = spawn('wscript.exe', [join(ASSETS, 'focus.vbs')], { windowsHide: true, detached: true, stdio: 'ignore' })
          child.unref()
          return json(res, 202, { ok: true })
        } catch (error) {
          return json(res, 500, { error: String(error?.message ?? error) })
        }
      },
    }))
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/dsh-notify/config',      handler: async (req, res) => {
        if (!allowed(req)) return json(res, 403, { error: 'forbidden' })
        if (req.method === 'GET' || req.method === 'HEAD') return json(res, 200, readConfig())
        if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' })
        try {
          const parsed = JSON.parse(await readBody(req))
          return json(res, 200, writeConfig(parsed))
        } catch (error) {
          return json(res, 400, { error: String(error?.message ?? error) })
        }
      },
    }))
    disposers.push(ctx.webServer.register({
      kind: 'prefix',
      path: '/dsh-notify/audio',
      resource: (request) => {
        const name = new URL(request.url, 'http://x').pathname.split('/').pop() ?? ''
        const file = Object.values(SOUNDS).find((candidate) => candidate === name)
        if (file === undefined) return new Response('not found', { status: 404 })
        let bytes
        try {
          bytes = readFileSync(join(ASSETS, file))
        } catch {
          return new Response('not found', { status: 404 })
        }
        return new Response(bytes, {
          headers: {
            'content-type': 'audio/wav',
            'content-length': String(bytes.length),
            'cache-control': 'public, max-age=3600',
          },
        })
      },
    }))
  }
}

export { SOUNDS, CONFIG_PATH }
