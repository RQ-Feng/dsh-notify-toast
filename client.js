/**
 * Client half of dsh-notify-toast.
 *
 * Watches the Session status projection, and for the three attention events
 * (question waiting, approval waiting, non-foreground run finished) raises a
 * system toast plus the matching packaged sound. A toast click selects the
 * Session in the main view. The settings page edits the three per-kind switches
 * and the shared volume through the Host configuration route.
 */
window.__ModuleLoader__.load({
  id: 'dsh-notify-toast',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const KINDS = ['question', 'approval', 'plan', 'completion']
    const FILES = {
      question: 'ask-default.wav',
      approval: 'approve-default.wav',
      plan: 'approve-default.wav',
      completion: 'complete.wav',
    }
    const BEHAVIOR = {
      question: '需要你回答问题',
      approval: '需要你授权',
      plan: '计划已完成，等待你审批',
      completion: '会话已完成',
    }
    const KIND_LABEL = {
      question: '提问',
      approval: '授权',
      plan: '计划审批（/plan）',
      completion: '完成',
    }
    const DEFAULTS = {
      enabled: { question: true, approval: true, plan: true, completion: true },
      sound: { question: true, approval: true, plan: true, completion: true },
      attention: {
        focused: { toast: false, sound: true },
        unfocused: { toast: true, sound: true },
      },
      volume: 0.5,
    }

    /** Coerce whatever the Host returns into a complete document. */
    function normalize(raw) {
      const source = raw !== null && typeof raw === 'object' ? raw : {}
      const group = (key) => KINDS.reduce((out, kind) => {
        out[kind] = typeof source[key]?.[kind] === 'boolean' ? source[key][kind] : DEFAULTS[key][kind]
        return out
      }, {})
      const attention = (state) => {
        const raw = source.attention?.[state]
        return {
          toast: typeof raw?.toast === 'boolean' ? raw.toast : DEFAULTS.attention[state].toast,
          sound: typeof raw?.sound === 'boolean' ? raw.sound : DEFAULTS.attention[state].sound,
        }
      }
      const volume = Number(source.volume)
      return {
        enabled: group('enabled'),
        sound: group('sound'),
        attention: { focused: attention('focused'), unfocused: attention('unfocused') },
        volume: Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : DEFAULTS.volume,
      }
    }

    async function fetchConfig() {
      try {
        const response = await fetch('/dsh-notify/config', { cache: 'no-store' })
        if (!response.ok) return normalize(DEFAULTS)
        return normalize(await response.json())
      } catch {
        return normalize(DEFAULTS)
      }
    }

    async function saveConfig(next) {
      const response = await fetch('/dsh-notify/config', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(next),
      })
      if (!response.ok) throw new Error(`保存失败 (${response.status})`)
      return normalize(await response.json())
    }

    /** Shared live configuration; the settings page writes through it too. */
    const store = {
      value: normalize(DEFAULTS),
      listeners: new Set(),
      set(next) {
        this.value = normalize(next)
        for (const listener of [...this.listeners]) listener(this.value)
      },
    }

    const players = new Map()
    function playerFor(kind) {
      let audio = players.get(kind)
      if (audio === undefined) {
        audio = new Audio(`/dsh-notify/audio/${FILES[kind]}`)
        audio.preload = 'auto'
        players.set(kind, audio)
      }
      return audio
    }

    function playSound(kind) {
      const config = store.value
      if (!config.sound[kind]) return
      const audio = playerFor(kind)
      audio.volume = config.volume
      try {
        audio.currentTime = 0
      } catch {}
      audio.play().catch(() => {})
    }

    /** Chromium may hold audio until the page sees one gesture; prime silently. */
    function primeAudio() {
      for (const kind of KINDS) {
        const audio = playerFor(kind)
        audio.volume = 0
        audio.play().then(() => {
          audio.pause()
          audio.currentTime = 0
        }).catch(() => {})
      }
    }

    /** Last toast outcome, surfaced in the plugin's own page for diagnosis. */
    const diagnostics = { shown: 0, lastError: '', lastDecision: '' }

    /**
     * Which of the two attention profiles applies right now. A blurred window
     * (or a hidden tab) is "unfocused": that is when a toast is worth the
     * interruption, while a focused window already shows the conversation.
     */
    function focusState() {
      try {
        if (typeof document === 'undefined') return 'focused'
        if (document.visibilityState === 'hidden') return 'unfocused'
        return document.hasFocus() ? 'focused' : 'unfocused'
      } catch {
        return 'unfocused'
      }
    }

    function permissionState() {
      return { shown: diagnostics.shown, lastError: diagnostics.lastError }
    }

    /** Bring the DSH window to the foreground (the page cannot raise it itself). */
    function focusWindow() {
      fetch('/dsh-notify/focus', { method: 'POST' }).catch(() => {})
    }

    /** Switch to a session that still exists (a stale id would spawn a blank one). */
    function openSession(target) {
      if (typeof target !== 'string' || target === '') return false
      try {
        if (!ctx.sessions.list.getSnapshot().ids.includes(target)) return false
      } catch {
        return false
      }
      try {
        ctx.uiWorkspace.openSession(target)
        return true
      } catch {
        return false
      }
    }

    /**
     * Primary toast path: the browser's own Notification, which Electron turns
     * into a Windows toast in-process. Nothing is spawned, so it appears
     * immediately; a click both raises the window and opens the session.
     */
    function postNativeToast(sessionId, kind, body) {
      if (typeof Notification === 'undefined') return false
      try {
        if (Notification.permission === 'denied') return false
        const notification = new Notification('DSH 提醒', {
          body,
          tag: `dsh-notify:${kind}:${String(sessionId)}`,
          // The plugin plays its own sound; asking for a silent toast keeps
          // Windows from adding a second ding on top of it.
          silent: true,
        })
        notification.onclick = () => {
          focusWindow()
          openSession(sessionId)
        }
        diagnostics.shown += 1
        return true
      } catch (error) {
        diagnostics.lastError = `系统通知失败：${String(error?.message ?? error)}`
        return false
      }
    }

    /**
     * Fallback toast: the Host shows it through the Windows toast API. Used only
     * when the page cannot raise a Notification (permission denied or missing
     * API); it costs a PowerShell round trip, hence the fallback ordering.
     */
    function postHostToast(sessionId, kind, body) {
      return fetch('/dsh-notify/toast', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: String(sessionId), body }),
      }).then((response) => {
        if (!response.ok) throw new Error(`宿主返回 ${response.status}`)
        diagnostics.shown += 1
        return true
      }).catch((error) => {
        diagnostics.lastError = `系统通知失败：${String(error && error.message ? error.message : error)}`
        return false
      })
    }

    function postToast(sessionId, kind, title) {
      const body = `会话: ${title}\n${BEHAVIOR[kind]}`
      diagnostics.lastError = ''
      // The Host path is the primary one: Electron does not forward an in-page
      // Notification to Windows here (the app has no AppUserModelID, so the
      // page toast is dropped silently), while the Host toast is a real Windows
      // toast. The in-page API stays as a last-resort fallback.
      postHostToast(sessionId, kind, body).then((ok) => {
        if (ok) return
        if (postNativeToast(sessionId, kind, body)) return
        diagnostics.lastError = '通知未能显示'
      })
    }

    /**
     * Single entry point for a reminder: the per-kind switches are master
     * switches, the attention profile adds the focus-dependent gate.
     * options.force is used by the settings "test" buttons.
     */
    function notify(sessionId, kind, title, options = {}) {
      const config = store.value
      const state = focusState()
      const attention = config.attention[state]
      const force = options.force === true
      const toast = force || (config.enabled[kind] && attention.toast)
      const sound = force || (config.sound[kind] && attention.sound)
      diagnostics.lastDecision = `${state === 'focused' ? '焦点' : '焦点外'} · 通知${toast ? '开' : '关'} · 音效${sound ? '开' : '关'}`
      if (sound) playSound(kind)
      if (toast) postToast(sessionId, kind, title)
    }

    let ctx
    // Set once the status table is reachable; the settings page reads it too.
    let statusRef

    return {
      // `uiSession.sessionStatus` is a nested service in DSH 0.3, so it is taken
      // through a scoped inject below: a missing status table must only cost the
      // automatic reminders, never the settings page or the toast jumps.
      inject: ['slots', 'sessions', 'uiSession', 'uiWorkspace'],

      apply(root) {
        ctx = root
        const disposers = []

        const load = fetchConfig().then((config) => {
          store.set(config)
          return config
        })

        const configPage = () => h(NotifySettings, { store, onTest: (kind) => {
          const snapshot = ctx.sessions.list.getSnapshot()
          const current = statusRef?.getSnapshot() ?? new Map()
          const first = snapshot.ids.find((id) => current.has(id)) ?? snapshot.ids[0]
          const title = first === undefined ? '测试会话' : (snapshot.byId[first]?.displayTitle ?? String(first))
          notify(first ?? 'test', kind, title, { force: true })
        } })

        // 插件自己的配置页：注册在 Plugins 页面的 bundle 详情里，点开本插件即可配置。
        disposers.push(ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: 'dsh-notify-toast',
        }, configPage)))

        // —— status watchers ——
        const previous = new Map()

        const titleOf = (sessionId) => {
          const summary = ctx.sessions.list.getSnapshot().byId[sessionId]
          const title = summary?.displayTitle
          return typeof title === 'string' && title.trim() !== '' ? title : String(sessionId)
        }

        /**
         * The status table carries the publisher's own discriminator. A plan
         * presented by /plan (exit_plan_mode) is a question-domain request with
         * `kind: 'plan-review'` (dsh-plan-mode sets intent.kind 'plan-review' and
         * PendingQuestion derives its kind from it), so it is remapped onto its
         * own reminder kind instead of being ignored or counted as a question.
         */
        const PENDING_KIND = {
          question: 'question',
          approval: 'approval',
          'plan-review': 'plan',
        }
        const pendingKind = (status) => {
          const interaction = status?.pendingInteraction
          if (interaction === undefined || interaction === null) return undefined
          return PENDING_KIND[interaction.kind]
        }

        const reconcile = () => {
          if (statusRef === undefined) return
          const snapshot = statusRef.getSnapshot()
          for (const [sessionId, status] of snapshot) {
            const before = previous.get(sessionId)
            const kind = pendingKind(status)
            // The request key identifies one review: a second plan presented in
            // the same Session gets a new key and reminds again, while repeated
            // snapshots for the same review do not (one notification per plan).
            const interaction = status?.pendingInteraction
            const key = kind === undefined ? undefined : (interaction.key ?? kind)
            if (kind !== undefined && key !== before?.pendingKey) {
              notify(sessionId, kind, titleOf(sessionId))
            }
            const unread = status.completionUnread === true
            // A plan waiting for review is not a finished conversation: while
            // that request is pending the plan reminder is the only toast.
            if (unread && before?.unread !== true && kind !== 'plan') {
              notify(sessionId, 'completion', titleOf(sessionId))
            }
            previous.set(sessionId, { pendingKind: kind, pendingKey: key, unread })
          }
          for (const sessionId of [...previous.keys()]) {
            if (!snapshot.has(sessionId)) previous.delete(sessionId)
          }
        }

        // DSH 0.3 exposes the status table as the nested service `uiSession.sessionStatus`
        // from @deepseek-ai/dsh-client-ui-session-status. Cordis refuses to read a nested
        // service that is not declared on the reading context, so take it through a scoped
        // inject: without that package only the automatic reminders go away.
        const startWatching = (scope) => {
          statusRef = scope.uiSession.sessionStatus
          disposers.push(statusRef.subscribe(reconcile))
          reconcile()
        }
        if (typeof ctx.inject === 'function') {
          ctx.inject(['uiSession.sessionStatus'], startWatching)
        } else if (ctx.uiSession.sessionStatus !== undefined) {
          startWatching(ctx)
        } else {
          console.warn('[dsh-notify-toast] uiSession.sessionStatus is unavailable; automatic reminders stay off')
        }
        disposers.push(ctx.sessions.list.subscribe(() => {}))

        // Keep the three players alive so the first cue is not delayed by a fetch.
        for (const kind of KINDS) {
          const audio = playerFor(kind)
          try {
            audio.load()
          } catch {}
        }

        // A toast click hands the session id over through the dshnotify: protocol;
        // the Host parks it in jump.json and this poll picks it up.
        const pickUpJump = () => {
          fetch('/dsh-notify/jump').then((response) => (
            response.ok ? response.json() : null
          )).then((payload) => {
            const target = payload?.id
            if (typeof target !== 'string' || target === '') return
            // Only switch to a session that still exists: a stale id would
            // create a fresh blank conversation instead of selecting one.
            const known = ctx.sessions.list.getSnapshot().ids
            if (!known.includes(target)) return
            try {
              window.focus()
            } catch {}
            try {
              ctx.uiWorkspace.openSession(target)
            } catch {}
          }).catch(() => {})
        }
        const jumpTimer = window.setInterval(pickUpJump, 1500)
        disposers.push(() => window.clearInterval(jumpTimer))

        const onGesture = () => {
          primeAudio()
          window.removeEventListener('pointerdown', onGesture, true)
          window.removeEventListener('keydown', onGesture, true)
        }
        window.addEventListener('pointerdown', onGesture, true)
        window.addEventListener('keydown', onGesture, true)
        disposers.push(() => {
          window.removeEventListener('pointerdown', onGesture, true)
          window.removeEventListener('keydown', onGesture, true)
        })

        load.then(() => {
          // Re-run once the saved switches are in, so a reminder never fires with defaults.
          reconcile()
        })

        return () => {
          for (const dispose of disposers) {
            try {
              dispose()
            } catch {}
          }
        }
      },
    }

    /** Bundle configuration page: one pair of switches per kind plus one shared volume. */
    function NotifySettings(props) {
      const { store: state, onTest } = props
      const [config, setConfig] = React.useState(state.value)
      const [note, setNote] = React.useState('')
      const [perm, setPerm] = React.useState(permissionState())
      const [live, setLive] = React.useState(focusState())

      React.useEffect(() => {
        const update = () => setLive(focusState())
        window.addEventListener('focus', update)
        window.addEventListener('blur', update)
        document.addEventListener('visibilitychange', update)
        return () => {
          window.removeEventListener('focus', update)
          window.removeEventListener('blur', update)
          document.removeEventListener('visibilitychange', update)
        }
      }, [])

      React.useEffect(() => {
        const listener = (next) => setConfig(next)
        state.listeners.add(listener)
        setConfig(state.value)
        return () => state.listeners.delete(listener)
      }, [state])

      const persist = (next) => {
        setConfig(next)
        state.set(next)
        saveConfig(next).then((saved) => {
          state.set(saved)
          setNote('已保存')
          window.setTimeout(() => setNote(''), 1500)
        }).catch((error) => setNote(String(error?.message ?? error)))
      }

      const toggle = (group, kind) => persist({
        ...config,
        [group]: { ...config[group], [kind]: !config[group][kind] },
      })

      const setVolume = (value) => persist({ ...config, volume: value })

      const toggleAttention = (state, field) => persist({
        ...config,
        attention: {
          ...config.attention,
          [state]: { ...config.attention[state], [field]: !config.attention[state][field] },
        },
      })

      const attentionRow = (state, label, hint) => h('div', { key: state, style: rowStyle },
        h('div', { style: labelStyle },
          label,
          h('div', { style: { fontSize: '11px', opacity: 0.55 } }, hint),
        ),
        h('label', { style: checkStyle },
          h('input', {
            type: 'checkbox',
            checked: config.attention[state].toast === true,
            onChange: () => toggleAttention(state, 'toast'),
          }),
          '通知',
        ),
        h('label', { style: checkStyle },
          h('input', {
            type: 'checkbox',
            checked: config.attention[state].sound === true,
            onChange: () => toggleAttention(state, 'sound'),
          }),
          '音效',
        ),
      )

      const rowStyle = { display: 'flex', alignItems: 'center', gap: '12px', padding: '8px 0' }
      const labelStyle = { flex: '1 1 auto', fontSize: '13px' }
      const checkStyle = { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', opacity: 0.85 }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', padding: '4px 2px' } },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: '8px' } },
          h('div', { style: { fontSize: '14px', fontWeight: '600' } }, '提醒设置'),
          h('div', { style: { fontSize: '12px', opacity: 0.55 } }, '弹出系统通知并播放对应音效'),
        ),
        h('div', { style: { fontSize: '13px', opacity: 0.7 } },
          '在这四种情况发生时提醒你。「通知」「音效」是总开关，下面的「焦点 / 焦点外」再各挡一层。'),
        ...KINDS.map((kind) => h('div', { key: kind, style: rowStyle },
          h('div', { style: labelStyle }, KIND_LABEL[kind]),
          h('label', { style: checkStyle },
            h('input', {
              type: 'checkbox',
              checked: config.enabled[kind] === true,
              onChange: () => toggle('enabled', kind),
            }),
            '通知',
          ),
          h('label', { style: checkStyle },
            h('input', {
              type: 'checkbox',
              checked: config.sound[kind] === true,
              onChange: () => toggle('sound', kind),
            }),
            '音效',
          ),
          h('button', {
            type: 'button',
            onClick: () => onTest(kind),
            style: {
              fontSize: '12px',
              padding: '3px 10px',
              borderRadius: '6px',
              border: '1px solid rgba(128,128,128,0.4)',
              background: 'transparent',
              color: 'inherit',
              cursor: 'pointer',
            },
          }, '测试'),
        )),
        h('div', { style: { marginTop: '4px', fontSize: '13px', fontWeight: '600' } }, '焦点 / 焦点外'),
        h('div', { style: { fontSize: '12px', opacity: 0.7 } },
          '焦点＝DSH 窗口在最前（此时再弹通知意义不大）；焦点外＝窗口在别处或被最小化。'),
        attentionRow('focused', '焦点', '窗口在最前'),
        attentionRow('unfocused', '焦点外', '窗口不在最前或被最小化'),
        h('div', { style: { fontSize: '12px', opacity: 0.55 } },
          `当前：${live === 'focused' ? '焦点' : '焦点外'}` +
          (diagnostics.lastDecision === '' ? '' : ` · 上次提醒：${diagnostics.lastDecision}`)),
        h('div', { style: rowStyle },
          h('div', { style: labelStyle }, '音效音量'),
          h('input', {
            type: 'range',
            min: 0,
            max: 100,
            step: 1,
            value: Math.round(config.volume * 100),
            onChange: (event) => setVolume(Number(event.target.value) / 100),
            style: { flex: '2 1 160px' },
          }),
          h('div', { style: { width: '42px', textAlign: 'right', fontSize: '12px', opacity: 0.8 } },
            `${Math.round(config.volume * 100)}%`),
        ),
        h('div', { style: { fontSize: '12px', opacity: 0.6, minHeight: '16px' } }, note),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', fontSize: '12px', opacity: 0.75, flexWrap: 'wrap' } },
          h('span', null, '系统通知：由 DSH 宿主调用 Windows 弹出，点击通知本体即可跳转到该会话'),
          h('span', { style: { opacity: 0.7 } }, `已触发 ${perm.shown} 次`),
          perm.lastError === '' ? null : h('span', { style: { color: '#c0392b' } }, perm.lastError),
          h('button', {
            type: 'button',
            onClick: () => setPerm(permissionState()),
            style: {
              fontSize: '12px',
              padding: '2px 8px',
              borderRadius: '6px',
              border: '1px solid rgba(128,128,128,0.4)',
              background: 'transparent',
              color: 'inherit',
              cursor: 'pointer',
            },
          }, '刷新状态'),
        ),
      )
    }

  },
})
