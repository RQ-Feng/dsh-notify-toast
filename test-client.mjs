// Harness: exercise dsh-notify-toast/client.js outside a browser.
// Stubs React, ModuleLoader, fetch, Audio and the DSH client services.
import { readFileSync } from 'node:fs'

const toasts = []
const sounds = []
const opened = []
// Host-first delivery: the page Notification is only a fallback now.
let hostToastOk = true
const focusRequests = []
let jumpPayload = { id: null }
let jumpTimer = null

class FakeAudio {
  constructor(src) { this.src = src; this.volume = 1; this.currentTime = 0; this.preload = '' }
  play() { sounds.push({ src: this.src, volume: this.volume }); return Promise.resolve() }
  pause() {}
  load() {}
}

const React = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useState: (value) => [value, () => {}],
  useEffect: () => {},
}

let pluginFactory
let windowFocused = false
globalThis.window = {
  __ModuleLoader__: { load: ({ factory }) => { pluginFactory = factory } },
  addEventListener() {},
  removeEventListener() {},
  focus() {},
  setTimeout: (fn) => fn,
  setInterval: (fn) => { jumpTimer = fn; return 1 },
  clearInterval: () => { jumpTimer = null },
}

globalThis.document = {
  hasFocus: () => windowFocused,
  visibilityState: 'visible',
  addEventListener() {},
  removeEventListener() {},
}

globalThis.fetch = async (url, init) => {
  if (url === '/dsh-notify/config') {
    if (init?.method === 'POST') return { ok: true, json: async () => JSON.parse(init.body) }
    return {
      ok: true,
      json: async () => ({
        enabled: { question: true, approval: true, plan: true, completion: true },
        sound: { question: true, approval: true, plan: true, completion: true },
        attention: {
          focused: { toast: false, sound: true },
          unfocused: { toast: true, sound: true },
        },
        volume: 0.5,
      }),
    }
  }
  if (url === '/dsh-notify/toast') {
    toasts.push(JSON.parse(init.body))
    if (!hostToastOk) return { ok: false, json: async () => ({ ok: false }) }
    return { ok: true, json: async () => ({ ok: true }) }
  }
  if (url === '/dsh-notify/jump') {
    return { ok: true, json: async () => jumpPayload }
  }
  if (url === '/dsh-notify/focus') {
    focusRequests.push(init?.method ?? 'GET')
    return { ok: true, json: async () => ({ ok: true }) }
  }
  throw new Error(`unexpected fetch ${url}`)
}

// The file is classic script; evaluate it with the stubs in scope.
const path = new URL('./client.js', import.meta.url)
const code = readFileSync(path, 'utf8')
// eslint-disable-next-line no-new-func
new Function('window', 'fetch', 'Audio', code)(globalThis.window, globalThis.fetch, FakeAudio)

const plugin = pluginFactory((id) => {
  if (id === 'react') return React
  throw new Error(`unexpected require ${id}`)
})

function observable(initial) {
  let value = initial
  const listeners = new Set()
  return {
    getSnapshot: () => value,
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener) },
    set: (next) => { value = next; for (const listener of [...listeners]) listener(next) },
  }
}

const status = observable(new Map())
const list = observable({ ids: ['s1'], byId: { s1: { displayTitle: '测试会话' } }, phase: 'ready' })
const registrations = []

const ctx = {
  slots: {
    inject: (_name, callback) => callback(),
    register: (options, component) => { registrations.push({ options, component }); return () => {} },
  },
  sessions: { list },
  uiSession: { sessionStatus: status },
  uiWorkspace: { openSession: (id) => opened.push(id) },
}

plugin.apply(ctx)
console.log('inject:', plugin.inject)
console.log('slot:', registrations[0]?.options.name, 'key:', registrations[0]?.options.key)

const settle = () => new Promise((resolve) => setTimeout(resolve, 15))

// let fetchConfig settle
await settle()

status.set(new Map([['s1', { running: true, pendingInteraction: undefined, completionUnread: false }]]))
await settle()
console.log('after running -> toasts:', toasts.length, 'sounds:', sounds.length)

status.set(new Map([['s1', { running: true, pendingInteraction: { kind: 'question' }, completionUnread: false }]]))
await settle()
console.log('question ->', JSON.stringify(toasts.at(-1)?.body), 'id:', toasts.at(-1)?.id, 'sound:', sounds.at(-1)?.src, sounds.at(-1)?.volume)

status.set(new Map([['s1', { running: false, pendingInteraction: undefined, completionUnread: true }]]))
await settle()
console.log('completion ->', JSON.stringify(toasts.at(-1)?.body), 'id:', toasts.at(-1)?.id, 'sound:', sounds.at(-1)?.src)

status.set(new Map([['s1', { running: true, pendingInteraction: { kind: 'approval' }, completionUnread: false }]]))
await settle()
console.log('approval ->', JSON.stringify(toasts.at(-1)?.body))

// ——— /plan review: PendingQuestion with kind 'plan-review' ———
const planToastsBefore = toasts.length
const planReview = { kind: 'plan-review', key: 'question:s1:call-plan-1', questions: [] }
status.set(new Map([['s1', { running: true, pendingInteraction: planReview, completionUnread: false }]]))
await settle()
console.log('plan-review ->', JSON.stringify(toasts.at(-1)?.body), '| new toasts:', toasts.length - planToastsBefore,
  '| sound:', sounds.at(-1)?.src, sounds.at(-1)?.volume)

// The same review re-published (new object, same key) must NOT remind again.
const planAfterFirst = toasts.length
status.set(new Map([['s1', { running: true, pendingInteraction: { ...planReview }, completionUnread: false }]]))
await settle()
status.set(new Map([['s1', { running: false, pendingInteraction: { ...planReview }, completionUnread: true }]]))
await settle()
console.log('plan-review repeat + unread completion suppressed -> new toasts:', toasts.length - planAfterFirst)

// Settle, then a second plan in the same Session reminds once more.
status.set(new Map([['s1', { running: true, pendingInteraction: undefined, completionUnread: false }]]))
await settle()
const beforeSecondPlan = toasts.length
status.set(new Map([['s1', { running: true, pendingInteraction: { ...planReview, key: 'question:s1:call-plan-2' }, completionUnread: false }]]))
await settle()
console.log('second plan-review ->', JSON.stringify(toasts.at(-1)?.body), '| new toasts:', toasts.length - beforeSecondPlan)

// a toast click comes back as a jump id; the poll selects that session
jumpPayload = { id: 's1' }
jumpTimer()
await settle()
console.log('jump opened:', opened)
jumpPayload = { id: null }
jumpTimer()
await settle()
console.log('idle poll opened:', opened)

// ——— focus-aware gating ———
// Window is in the background here, so the unfocused profile (toast+sound) applies.
console.log('unfocused profile -> toasts:', toasts.length, 'sounds:', sounds.length)

// Bring the window to the front: the focused profile keeps the cue but drops the toast.
windowFocused = true
const toastsBefore = toasts.length
const soundsBefore = sounds.length
status.set(new Map([['s1', { running: true, pendingInteraction: undefined, completionUnread: false }]]))
await settle()
status.set(new Map([['s1', { running: true, pendingInteraction: { kind: 'question' }, completionUnread: false }]]))
await settle()
console.log('focused question -> new toasts:', toasts.length - toastsBefore, 'new sounds:', sounds.length - soundsBefore)

// ——— in-page Notification fallback ———
// The Host route is primary; when it fails the plugin falls back to a page
// Notification, and clicking that must still open the session.
hostToastOk = false
const native = []
globalThis.Notification = class FakeNotification {
  static permission = 'granted'
  constructor(title, options) {
    this.title = title
    this.options = options
    native.push(this)
  }
}
const hostPostsBefore = toasts.length
windowFocused = false
status.set(new Map([['s1', { running: true, pendingInteraction: { kind: 'approval' }, completionUnread: false }]]))
await settle()
console.log('native ->', native.at(-1)?.title, '|', JSON.stringify(native.at(-1)?.options.body), '| host posts added:', toasts.length - hostPostsBefore)
native.at(-1).onclick()
await settle()
console.log('native click -> opened:', opened.at(-1), 'focus requests:', focusRequests.length)

// Denied permission falls back to the Host route.
hostToastOk = true
globalThis.Notification.permission = 'denied'
const deniedBefore = toasts.length
status.set(new Map([['s1', { running: true, pendingInteraction: undefined, completionUnread: false }]]))
await settle()
status.set(new Map([['s1', { running: true, pendingInteraction: { kind: 'question' }, completionUnread: false }]]))
await settle()
console.log('denied -> host posts added:', toasts.length - deniedBefore)
delete globalThis.Notification

// Back to the background profile for the final tally.
windowFocused = false
status.set(new Map([['s1', { running: false, pendingInteraction: undefined, completionUnread: true }]]))
await settle()
console.log('final toasts total:', toasts.length, 'sounds total:', sounds.length)

// The settings page must expose the two attention rows.
const fakeStore = {
  value: {
    enabled: { question: true, approval: true, plan: true, completion: true },
    sound: { question: true, approval: true, plan: true, completion: true },
    attention: { focused: { toast: false, sound: true }, unfocused: { toast: true, sound: true } },
    volume: 0.5,
  },
  listeners: new Set(),
  set() {},
}
const settings = registrations.find((entry) => entry.options.name === 'plugins.bundle.config')
// The slot component is a wrapper returning h(NotifySettings, props); render it.
const wrapper = settings.component({ store: fakeStore, onTest: () => {} })
const tree = typeof wrapper?.type === 'function' ? wrapper.type(wrapper.props) : wrapper
const texts = []
const walk = (node) => {
  if (node === null || node === undefined || node === false) return
  if (typeof node === 'string') { texts.push(node); return }
  if (Array.isArray(node)) { node.forEach(walk); return }
  if (node.children) node.children.forEach(walk)
}
walk(tree)
for (const needle of ['焦点 / 焦点外', '焦点外', '音效音量', '计划审批（/plan）']) {
  console.log('settings has', JSON.stringify(needle), texts.some((t) => String(t).includes(needle)))
}
