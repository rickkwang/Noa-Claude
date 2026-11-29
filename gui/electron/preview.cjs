const { session, shell, WebContentsView } = require('electron')
const { createHash, randomUUID } = require('crypto')

// Any HTTP(S) address without credentials; 0.0.0.0 means this machine.
function webUrl(raw) {
  try {
    const url = new URL(raw)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
    if (url.hostname === '0.0.0.0') url.hostname = '127.0.0.1'
    return url.href
  } catch { return null }
}

// Loopback, link-local, private-network and .local names. URL has already normalized
// numeric IPv4 spellings (2130706433, 0x7f.1) to dotted form.
const PRIVATE_V4 = [/^127\./, /^10\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^169\.254\./, /^0\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./]
function privateHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  if (host.includes(':')) return host === '::1' || host === '::' || /^f[cd]/.test(host) || /^fe[89ab]/.test(host) || host.startsWith('::ffff:')
  return host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || PRIVATE_V4.some(range => range.test(host))
}
const isPrivate = raw => { try { return privateHost(new URL(raw).hostname) } catch { return false } }

// Preview pages never share the app's localhost authentication cookie or its preload; each project has its own session. Any web
// address can be opened, but a public page may not navigate, redirect or send requests to this
// machine or the private network; only an address the user enters can.
function registerPreview({ ipcMain, getWindow, blockedOrigins }) {
  const pages = new Map()
  const partitions = new Map()
  function allowed(raw) {
    const url = webUrl(raw)
    return url && !(isPrivate(url) && blockedOrigins().some(origin => new URL(origin).port === new URL(url).port)) ? url : null
  }
  // A page-initiated move from a public page into a private address.
  const intoPrivate = (from, to) => !!from && !isPrivate(from) && isPrivate(to)
  const PRIVATE_BLOCKED = 'A public page can’t open local or private-network addresses. Enter the address above to open it.'
  const loadError = url => isPrivate(url) ? 'Could not load this page. Check that the local server is running, then retry.' : 'Could not load this page. Check the address and your connection, then retry.'
  // Bounds are clamped to the window's content so a view never spills past its edge.
  function place(page, x, y, w, h, width, height) {
    x = Math.max(0, Math.min(width, x)); y = Math.max(0, Math.min(height, y))
    w = Math.max(0, Math.min(width - x, w)); h = Math.max(0, Math.min(height - y, h))
    page.layout = { x, y, w, h, width, height }
    page.view.setBounds({ x, y, width: w, height: h })
    page.view.setVisible(w > 0 && h > 0 && page.painted)
  }
  // The renderer reports exact bounds a frame or more after the window resizes; until then each view
  // keeps its distance from the window's right and bottom edges, as the right column does.
  const anchored = new WeakSet()
  function follow(win) {
    if (anchored.has(win)) return
    anchored.add(win)
    const relayout = () => {
      if (win.isDestroyed()) return
      const [width, height] = win.getContentSize()
      for (const page of pages.values()) {
        const layout = page.layout
        if (!layout || page.view.webContents.isDestroyed() || (layout.width === width && layout.height === height)) continue
        const right = layout.width - layout.x - layout.w, bottom = layout.height - layout.y - layout.h
        place(page, width - right - layout.w, layout.y, layout.w, height - bottom - layout.y, width, height)
      }
    }
    win.on('resize', () => { relayout(); setImmediate(relayout) })
  }
  function send(page) {
    const win = getWindow(), contents = page.view.webContents
    if (!win || win.isDestroyed() || contents.isDestroyed()) return
    win.webContents.send('noa:preview-state', {
      id: page.id, url: page.url, title: contents.getTitle(),
      loading: contents.isLoading(), canBack: contents.navigationHistory.canGoBack(),
      canForward: contents.navigationHistory.canGoForward(), error: page.error,
    })
  }
  function close(page) {
    pages.delete(page.id)
    const win = getWindow()
    if (win && !win.isDestroyed()) win.contentView.removeChildView(page.view)
    if (!page.view.webContents.isDestroyed()) page.view.webContents.close()
  }
  function navigate(page, url) {
    page.url = url
    page.pending = url
    page.error = undefined
    void page.view.webContents.loadURL(url).catch(error => {
      if (pages.get(page.id) !== page || page.url !== url || error.code === 'ERR_ABORTED') return
      page.error ??= loadError(url)
      send(page)
    })
  }
  function ensurePartition(cwd) {
    let partition = partitions.get(cwd)
    if (!partition) {
      // Persisted per project: the HTTP cache and sign-ins survive restarts.
      partition = session.fromPartition(`persist:noa-preview-${createHash('sha256').update(cwd).digest('hex')}`)
      partition.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
      partition.setPermissionCheckHandler(() => false)
      partition.on('will-download', event => event.preventDefault())
      // Subresources and frames of a public page cannot reach this machine or the private network.
      partition.webRequest.onBeforeRequest((details, respond) => {
        const owner = [...pages.values()].find(page => !page.view.webContents.isDestroyed() && page.view.webContents.id === details.webContentsId)
        respond({ cancel: details.resourceType !== 'mainFrame' && !!owner && intoPrivate(owner.url, details.url) })
      })
      partitions.set(cwd, partition)
    }
    return partition
  }
  function createViewPage(win, id, url, cwd) {
    const partition = ensurePartition(cwd)
    follow(win)
    const view = new WebContentsView({ webPreferences: { session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false } })
    const page = { id, cwd, view, url, painted: false }
    pages.set(id, page)
    view.setVisible(false)
    win.contentView.addChildView(view)
    const current = page, contents = view.webContents
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      const key = input.key.toLowerCase()
      const appShortcut = (input.meta || input.control) && (['n', 'k', ','].includes(key) || key === 'j' && !input.shift && !input.alt)
      const terminalShortcut = input.control && !input.meta && !input.alt && input.code === 'Backquote'
      if (!appShortcut && !terminalShortcut) return
      event.preventDefault()
      win.webContents.send('noa:preview-shortcut', { key: input.key, code: input.code, metaKey: input.meta, ctrlKey: input.control, shiftKey: input.shift, altKey: input.alt })
    })
    for (const name of ['did-start-loading', 'did-stop-loading', 'page-title-updated']) contents.on(name, () => send(current))
    const reveal = () => {
      if (current.painted) return
      current.painted = true
      const layout = current.layout
      if (layout) current.view.setVisible(layout.w > 0 && layout.h > 0)
    }
    contents.on('dom-ready', reveal)
    contents.on('did-fail-load', (_event, _code, _description, _url, mainFrame) => { if (mainFrame) reveal() })
    contents.on('did-navigate', (_event, nextUrl) => {
      if (allowed(nextUrl)) { current.url = nextUrl; current.pending = nextUrl; current.error = undefined }
      send(current)
    })
    contents.on('did-navigate-in-page', (_event, nextUrl, mainFrame) => {
      if (mainFrame && allowed(nextUrl)) { current.url = nextUrl; current.error = undefined }
      send(current)
    })
    contents.on('did-fail-load', (_event, code, _description, failedUrl, mainFrame) => {
      if (mainFrame && code !== -3) {
        if (allowed(failedUrl)) current.url = failedUrl
        current.error ??= loadError(failedUrl)
        send(current)
      }
    })
    contents.on('will-prevent-unload', event => event.preventDefault())
    contents.on('render-process-gone', () => { current.error = 'This page stopped responding. Reload to try again.'; send(current) })
    for (const name of ['will-navigate', 'will-redirect']) contents.on(name, (event, target, _inPlace, mainFrame = true) => {
      const from = name === 'will-redirect' && mainFrame ? current.pending ?? current.url : current.url
      const blocked = !allowed(target) ? 'This address can’t be opened here.' : intoPrivate(from, target) ? PRIVATE_BLOCKED : undefined
      if (blocked) {
        event.preventDefault()
        if (!mainFrame) return
        current.error = blocked
        send(current)
      } else if (mainFrame) { current.pending = target; current.error = undefined }
    })
    contents.setWindowOpenHandler(({ url: nextUrl }) => {
      const target = allowed(nextUrl)
      if (target && !intoPrivate(current.url, target)) navigate(current, target)
      else if (target) { current.error = PRIVATE_BLOCKED; send(current) }
      return { action: 'deny' }
    })
    return page
  }
  ipcMain.handle('noa:preview', (event, message) => {
    const win = getWindow()
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return
    if (!message || typeof message.id !== 'string' || !/^[\da-f-]{36}$/.test(message.id)) return
    let page = pages.get(message.id)
    if (message.action === 'create' && !page) {
      const url = allowed(message.url)
      if (!url || typeof message.cwd !== 'string') return { error: 'Enter an HTTP or HTTPS address. The app’s own server cannot be opened here.' }
      page = createViewPage(win, message.id, url, message.cwd)
      navigate(page, url)
    }
    if (!page) return
    const contents = page.view.webContents
    switch (message.action) {
      case 'navigate': {
        const url = allowed(message.url)
        if (!url) return { error: 'Enter an HTTP or HTTPS address. The app’s own server cannot be opened here.' }
        navigate(page, url)
        break
      }
      case 'bounds': {
        const rect = message.rect
        if (!rect || !['x', 'y', 'width', 'height'].every(key => Number.isFinite(rect[key]))) { page.layout = undefined; page.view.setVisible(false); return }
        const scale = win.webContents.getZoomFactor(), [width, height] = win.getContentSize()
        let x = Math.round(rect.x * scale), y = Math.round(rect.y * scale), w = Math.round(rect.width * scale), h = Math.round(rect.height * scale)
        // During a live resize the renderer measures for a window size that has already changed. Its rect
        // still has the panel's latest width, so keep that and re-anchor it to the right and bottom edges.
        const viewport = Array.isArray(message.viewport) && message.viewport.every(Number.isFinite) ? message.viewport.map(n => Math.round(n * scale)) : [width, height]
        if (Math.abs(viewport[0] - width) > 2) x = width - (viewport[0] - x - w) - w
        if (Math.abs(viewport[1] - height) > 2) h = height - (viewport[1] - y - h) - y
        place(page, x, y, w, h, width, height)
        return
      }
      case 'back': if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack(); break
      case 'forward': if (contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward(); break
      case 'reload': navigate(page, page.url); break
      case 'stop': contents.stop(); break
      case 'close': close(page); return
      case 'external': void shell.openExternal(page.url); break
    }
    send(page)
  })

  function waitLoad(contents, timeoutMs = 12000) {
    return new Promise((resolve) => {
      if (!contents.isLoading()) return setTimeout(resolve, 250)
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(timer)
        contents.removeListener('did-finish-load', finish)
        contents.removeListener('did-fail-load', finish)
        contents.removeListener('dom-ready', finish)
        setTimeout(resolve, 250)
      }
      const timer = setTimeout(finish, timeoutMs)
      contents.once('did-finish-load', finish)
      contents.once('did-fail-load', finish)
      contents.once('dom-ready', finish)
    })
  }

  function findPageFor(cwd, tabId) {
    if (tabId && pages.has(tabId)) return pages.get(tabId)
    const matching = [...pages.values()].filter(p => p.cwd === cwd && !p.view.webContents.isDestroyed())
    return matching[matching.length - 1]
  }

  async function executeAction(method, params = {}) {
    const win = getWindow()
    if (!win || win.isDestroyed()) throw new Error('Desktop window is not available.')
    const cwd = typeof params.cwd === 'string' ? params.cwd : ''
    if (!cwd) throw new Error('Missing workspace cwd.')

    if (method === 'browser.open') {
      const url = allowed(params.url)
      if (!url || isPrivate(url)) throw new Error('Agent browser_open only allows public HTTP or HTTPS URLs.')
      let page = findPageFor(cwd, typeof params.tabId === 'string' ? params.tabId : undefined)
      if (!page) page = createViewPage(win, randomUUID(), url, cwd)
      navigate(page, url)
      win.webContents.send('noa:preview-agent-open', { id: page.id, cwd, url })
      await waitLoad(page.view.webContents)
      send(page)
      return { tabId: page.id, url: page.url, title: page.view.webContents.getTitle(), error: page.error }
    }

    const page = findPageFor(cwd, typeof params.tabId === 'string' ? params.tabId : undefined)
    if (!page || page.view.webContents.isDestroyed()) throw new Error('No open browser tab. Call browser_open first.')
    const contents = page.view.webContents

    if (method === 'browser.snapshot') {
      const snap = await contents.executeJavaScript(`(() => {
        const isVisible = (el) => {
          const rect = el.getBoundingClientRect();
          if (rect.width < 2 || rect.height < 2) return false;
          const style = getComputedStyle(el);
          return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0;
        };
        document.querySelectorAll('[data-noa-ref]').forEach(el => el.removeAttribute('data-noa-ref'));
        const nodes = [...document.querySelectorAll('a[href],button,input,textarea,select,[role="button"],[role="link"],[role="textbox"]')].filter(isVisible).slice(0, 60);
        const interactive = nodes.map((el, i) => {
          const ref = 'e' + (i + 1);
          el.setAttribute('data-noa-ref', ref);
          const label = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.value || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
          return { ref, tag: el.tagName.toLowerCase(), role: el.getAttribute('role') || undefined, label, href: el.getAttribute('href') || undefined };
        });
        const text = (document.body?.innerText || '').replace(/\\n{3,}/g, '\\n\\n').trim().slice(0, 12000);
        return { url: location.href, title: document.title, text, interactive };
      })()`, true)
      return { tabId: page.id, ...snap }
    }

    if (method === 'browser.interact') {
      const action = String(params.action || '')
      if (action === 'back') {
        if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack()
        await waitLoad(contents, 6000)
      } else if (action === 'reload') {
        navigate(page, page.url)
        await waitLoad(contents, 8000)
      } else if (action === 'scroll') {
        const deltaY = Number.isFinite(params.deltaY) ? Number(params.deltaY) : 600
        await contents.executeJavaScript(`window.scrollBy(0, ${deltaY})`, true)
      } else if (action === 'click' || action === 'type') {
        const ref = typeof params.ref === 'string' ? params.ref : ''
        if (!/^e\d+$/.test(ref)) throw new Error('Provide a valid element ref from browser_snapshot (e.g. "e1").')
        const text = typeof params.text === 'string' ? params.text : ''
        const submit = params.submit === true
        const res = await contents.executeJavaScript(`(() => {
          const el = document.querySelector('[data-noa-ref="${ref}"]');
          if (!el) return { error: 'Element ${ref} not found. Run browser_snapshot again.' };
          el.scrollIntoView({ block: 'center', behavior: 'instant' });
          if (${JSON.stringify(action)} === 'click') {
            el.focus?.();
            el.click();
            return { ok: true };
          }
          el.focus?.();
          if ('value' in el) {
            el.value = ${JSON.stringify(text)};
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          } else if (el.isContentEditable) {
            el.textContent = ${JSON.stringify(text)};
            el.dispatchEvent(new Event('input', { bubbles: true }));
          }
          if (${JSON.stringify(submit)}) {
            el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            el.form?.requestSubmit?.();
          }
          return { ok: true };
        })()`, true)
        if (res?.error) throw new Error(res.error)
        await waitLoad(contents, 5000)
      } else {
        throw new Error(`Unsupported browser action: ${action}`)
      }
      send(page)
      return { tabId: page.id, url: page.url, title: contents.getTitle(), ok: true }
    }

    if (method === 'browser.screenshot') {
      let image = await contents.capturePage()
      const size = image.getSize()
      if (size.width > 1280) image = image.resize({ width: 1280 })
      return { tabId: page.id, url: page.url, title: contents.getTitle(), mimeType: 'image/jpeg', data: image.toJPEG(75).toString('base64') }
    }

    throw new Error(`Unknown host browser method: ${method}`)
  }

  const closeAll = () => { for (const page of pages.values()) close(page) }
  closeAll.execute = executeAction
  return closeAll
}

module.exports = { registerPreview }
