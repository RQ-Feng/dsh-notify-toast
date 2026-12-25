// Harness: exercise dsh-notify-toast/index.js routes without a Host.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// The config routes below really write config.json; put the user's file back
// afterwards (including "there was no file before").
const configFile = new URL('./config.json', import.meta.url)
const hadConfig = existsSync(configFile)
const originalConfig = hadConfig ? readFileSync(configFile) : null
const restoreConfig = () => {
  try {
    if (hadConfig) writeFileSync(configFile, originalConfig)
    else rmSync(configFile, { force: true })
  } catch (error) {
    console.log('restore config.json failed:', String(error?.message ?? error))
  }
}

const routes = new Map()

function fakeServer() {
  return {
    register(options) {
      routes.set(`${options.kind}:${options.path}`, options)
      return () => routes.delete(`${options.kind}:${options.path}`)
    },
  }
}

const plugin = await import('./index.js')
plugin.apply({
  logger: { warn: (message) => console.log('warn:', message) },
  effect: () => {},
  inject: (_names, callback) => callback({ webServer: fakeServer(), logger: { warn: () => {} } }),
})

const maybe = await new Promise((resolve) => setTimeout(resolve, 30))

function call(kindPath, { method = 'GET', headers = {}, body } = {}) {
  const route = routes.get(kindPath)
  if (route === undefined) throw new Error(`missing route ${kindPath}`)
  return new Promise((resolve) => {
    const res = {
      status: 0,
      payload: undefined,
      writeHead(status) { this.status = status },
      end(text) { this.payload = text === undefined ? undefined : JSON.parse(text); resolve(this) },
    }
    const request = {
      method,
      url: kindPath.split(':').slice(1).join(':'),
      headers: { host: '127.0.0.1:44427', ...headers },
      on(event, handler) {
        if (event === 'data' && body !== undefined) handler(Buffer.from(body))
        if (event === 'end') handler()
      },
    }
    route.handler(request, res)
  })
}

const loop = { host: '127.0.0.1:44427' }

const config = await call('exact:/dsh-notify/config', { headers: loop })
console.log('config:', config.status, JSON.stringify(config.payload))

const saved = await call('exact:/dsh-notify/config', {
  method: 'POST',
  headers: { ...loop, 'content-type': 'application/json' },
  body: JSON.stringify({ volume: 0.35 }),
})
console.log('save:', saved.status, 'volume:', saved.payload.volume)
const savedFocus = await call('exact:/dsh-notify/config', {
  method: 'POST',
  headers: { ...loop, 'content-type': 'application/json' },
  body: JSON.stringify({ attention: { focused: { toast: true, sound: false } } }),
})
console.log('focus save:', savedFocus.status,
  'focused.toast:', savedFocus.payload.attention?.focused?.toast,
  'unfocused.toast:', savedFocus.payload.attention?.unfocused?.toast)
await call('exact:/dsh-notify/config', { method: 'POST', headers: loop, body: JSON.stringify({ volume: 0.5 }) })

const forbidden = await call('exact:/dsh-notify/config', { headers: { host: 'evil.example' } })
console.log('forbidden:', forbidden.status)

// audio: packaged sounds only
const audioRoute = routes.get('prefix:/dsh-notify/audio')
const wav = await audioRoute.resource({ url: '/dsh-notify/audio/complete.wav' })
console.log('audio:', wav.status, wav.headers.get('content-type'), wav.headers.get('content-length'))
const missing = await audioRoute.resource({ url: '/dsh-notify/audio/../index.js' })
console.log('traversal:', missing.status)

// toast: really shells out to PowerShell
const toast = await call('exact:/dsh-notify/toast', {
  method: 'POST',
  headers: { ...loop, 'content-type': 'application/json' },
  body: JSON.stringify({ id: 'test-session-1', body: '会话: 测试会话\n需要你回答问题' }),
})
console.log('toast:', toast.status, JSON.stringify(toast.payload))

// jump: nothing parked yet
const empty = await call('exact:/dsh-notify/jump', { headers: loop })
console.log('jump empty:', empty.status, JSON.stringify(empty.payload))

// jump: the protocol handler parks one, the poll consumes it
const jumpFile = new URL('./jump.json', import.meta.url)
process.env.TEST = '1'
const { execFileSync } = await import('node:child_process')
const jumpScript = fileURLToPath(new URL('./assets/jump.vbs', import.meta.url))
try {
  execFileSync('C:\\WINDOWS\\System32\\wscript.exe', [jumpScript, 'dshnotify:open?id=abc-123'], { windowsHide: true })
} catch (error) {
  console.log('jump.vbs run failed:', String(error?.message ?? error))
}
console.log('jump.json written:', existsSync(jumpFile))
const jumped = await call('exact:/dsh-notify/jump', { headers: loop })
console.log('jump:', jumped.status, JSON.stringify(jumped.payload), 'consumed:', !existsSync(jumpFile))
rmSync(jumpFile, { force: true })
restoreConfig()
console.log('done', maybe)
// apply() now starts the resident toast worker (a child process), which would
// otherwise keep this harness alive forever.
process.exit(0)
