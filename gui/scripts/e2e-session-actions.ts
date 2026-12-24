import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import electron from "electron"

const gui = resolve(import.meta.dir, "..")
const output = mkdtempSync(join(tmpdir(), "noa-session-actions-e2e-"))
const fixture = Bun.spawn([process.execPath, "tests/bridge.e2e.ts"], {
  cwd: gui,
  env: { ...process.env, NOA_GUI_BROWSER_FIXTURE: "1" },
  stdout: "pipe",
  stderr: "inherit",
})
let resolveUrl: (url: string) => void
const ready = new Promise<string>((resolve) => { resolveUrl = resolve })
const read = (async () => {
  let log = ""
  for await (const chunk of fixture.stdout) {
    log += new TextDecoder().decode(chunk)
    const url = log.match(/BROWSER_FIXTURE (http:\/\/[^\s]+)/)?.[1]
    if (url) resolveUrl(url)
  }
})()
const main = String.raw`
const { app, BrowserWindow } = require('electron')
const fs = require('fs')
const [url, output] = process.argv.slice(2)
app.setPath('userData', output + '/profile')
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1280, height: 900, show: true, webPreferences: { backgroundThrottling: false } })
  const run = code => win.webContents.executeJavaScript(code)
  const evaluate = (fn, ...args) => run('(' + fn.toString() + ')(' + args.map(value => JSON.stringify(value)).join(',') + ')')
  const wait = async (fn, ...args) => {
    const deadline = Date.now() + 25000
    while (!await evaluate(fn, ...args)) {
      if (Date.now() > deadline) throw new Error('Timed out: ' + fn.toString())
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }
  // Clicking a disabled button does nothing, so wait until the button is there and enabled.
  const click = async label => {
    await wait(label => { const button = document.querySelector('[aria-label=' + JSON.stringify(label) + ']'); return !!button && !button.disabled }, label)
    await evaluate(label => document.querySelector('[aria-label=' + JSON.stringify(label) + ']').click(), label)
  }
  const rewind = async index => {
    await wait(index => [...document.querySelectorAll('[data-rewind]')].at(index)?.disabled === false, index)
    await evaluate(index => [...document.querySelectorAll('[data-rewind]')].at(index).click(), index)
  }
  const textButton = async text => {
    await wait(text => { const button = [...document.querySelectorAll('button')].find(element => element.textContent.trim() === text); return !!button && !button.disabled }, text)
    await evaluate(text => [...document.querySelectorAll('button')].find(element => element.textContent.trim() === text).click(), text)
  }
  const capture = async name => { await run('Promise.all([...document.querySelectorAll(".noa-confirm-dialog")].flatMap(element => element.getAnimations()).filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})))'); await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))'); fs.writeFileSync(output + '/' + name + '.png', (await win.webContents.capturePage()).toPNG()) }
  const send = async text => {
    await evaluate(text => { const e=document.querySelector('textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,text); e.dispatchEvent(new Event('input',{bubbles:true})) }, text)
    await click('Run task')
    await wait(() => !!document.querySelector('[aria-label="Task actions"]') && !document.querySelector('[aria-label="Task actions"]').disabled && !document.querySelector('[aria-label="Stop (Esc)"]'))
    await new Promise(resolve => setTimeout(resolve, 150))
  }
  try {
    await win.loadURL(url)
    await wait(() => !!document.querySelector('textarea') && !/Starting|disconnected/.test(document.querySelector('textarea').placeholder))
    const typeDraft = text => evaluate(text => {
      const e = document.querySelector('textarea[aria-label="Task instruction"]')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(e, text)
      e.dispatchEvent(new Event('input', { bubbles: true }))
    }, text)
    const openSeed = async () => {
      await wait(() => !!document.querySelector('[aria-label="Right panel"]'))
      if (!await evaluate(() => !!document.querySelector('[aria-label="Edit file"], [aria-label="Edit file content"], [aria-label="Project files"]'))) await click('Right panel')
      // A task with no saved panel starts on the tool list.
      await wait(() => !!document.querySelector('#panel-files [role=treeitem]') || [...document.querySelectorAll('button')].some(e => e.textContent.startsWith('Files')))
      if (!await evaluate(() => !!document.querySelector('#panel-files [role=treeitem]'))) await evaluate(() => [...document.querySelectorAll('button')].find(e => e.textContent.startsWith('Files')).click())
      await wait(() => [...document.querySelectorAll('[role=treeitem]')].some(e => e.textContent.trim() === 'seed.txt'))
      await evaluate(() => [...document.querySelectorAll('[role=treeitem]')].find(e => e.textContent.trim() === 'seed.txt').click())
      await wait(() => !!document.querySelector('[aria-label="Edit file"]'))
      await click('Edit file')
      await wait(() => document.querySelector('[aria-label="Edit file content"]')?.value === 'seed\n')
    }
    await openSeed()
    const editSeed = value => evaluate(value => {
      const e = document.querySelector('[aria-label="Edit file content"]')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(e, value)
      e.dispatchEvent(new Event('input', { bubbles: true }))
    }, value)
    const seedDraft = () => Object.keys(sessionStorage).some(k => k.startsWith('noa-file-draft:') && k.endsWith(':seed.txt'))
    await editSeed('temporary text')
    await wait(seedDraft)
    await editSeed('seed\n')
    await wait(() => !Object.keys(sessionStorage).some(k => k.startsWith('noa-file-draft:') && k.endsWith(':seed.txt')))
    await new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.reload() })
    await openSeed()
    await textButton('Cancel')
    await click('Right panel')
    if (fs.readFileSync(require('node:path').join(new URL(url).searchParams.get('cwd'), 'seed.txt'), 'utf8') !== 'seed\n') throw Error('Undo changed the disk file')
    console.log('PASS reverting a file to its original content clears recovery storage and reopens the original after reload')
    await typeDraft('First project draft')
    await evaluate(() => document.querySelector('[data-project-group$="/plain"] [aria-label="New task in project"]').click())
    await wait(() => JSON.parse(localStorage.getItem('noa-agent.current')).cwd.endsWith('/plain') && !!document.querySelector('textarea'))
    await typeDraft('Coding draft')
    await click('Personal Agent')
    await wait(() => document.body.innerText.includes('Briefings') && !!document.querySelector('textarea'))
    await typeDraft('Personal draft')
    await click('Coding Agent')
    await wait(() => document.querySelector('textarea')?.value === 'Coding draft')
    await click('Personal Agent')
    await wait(() => document.querySelector('textarea')?.value === 'Personal draft')
    await new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.reload() })
    await wait(() => document.querySelector('textarea')?.value === 'Personal draft')
    await click('Coding Agent')
    await wait(() => document.querySelector('textarea')?.value === 'Coding draft' && !/Starting|disconnected/.test(document.querySelector('textarea').placeholder))
    await wait(() => JSON.parse(localStorage.getItem('noa-agent.current')).cwd.endsWith('/plain'))
    console.log('PASS independent unsent drafts survive mode switches and reload from a project URL')
    await evaluate(() => document.querySelector('[data-project-group$="/workspace"] [aria-label="New task in project"]').click())
    await wait(() => JSON.parse(localStorage.getItem('noa-agent.current')).cwd.endsWith('/workspace') && document.querySelector('textarea')?.value === '' && !/Starting|disconnected/.test(document.querySelector('textarea').placeholder))
    await evaluate(() => {
      const original = WebSocket.prototype.send
      WebSocket.prototype.send = function(data) {
        if (JSON.parse(data).message?.content === 'GUI_SESSION_KEEP') {
          WebSocket.prototype.send = original
          this.close()
          return
        }
        return original.call(this, data)
      }
      const input = document.querySelector('textarea')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, 'GUI_SESSION_KEEP')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click('Run task')
    await wait(() => document.body.textContent.includes('Noa did not confirm this message') && document.querySelector('textarea')?.value === 'GUI_SESSION_KEEP')
    await textButton('Retry')
    await wait(() => document.querySelector('textarea')?.value === 'GUI_SESSION_KEEP' && !/Starting|disconnected/.test(document.querySelector('textarea').placeholder))
    await click('Run task')
    await evaluate(async () => {
      const deadline = Date.now() + 5000
      while (document.querySelector('textarea')?.value !== '') {
        if (Date.now() > deadline) throw new Error('Acknowledged draft did not clear')
        await new Promise(requestAnimationFrame)
      }
      if (Object.keys(localStorage).some(key => key.startsWith('noa-agent.draft:') && localStorage.getItem(key) === 'GUI_SESSION_KEEP')) {
        throw new Error('The acknowledged draft is still in storage and would reappear on remount')
      }
    })
    await wait(() => !!document.querySelector('[aria-label="Task actions"]') && !document.querySelector('[aria-label="Task actions"]').disabled)
    console.log('PASS a dropped send keeps the draft through reconnect; acknowledged send clears it')
    await send('GUI_SESSION_REMOVE')
    const original = await evaluate(() => JSON.parse(localStorage.getItem('noa-agent.current')).resume)
    await click('Task actions')
    await wait(() => !!document.querySelector('[role=menu]'))
    await capture('task-menu')
    await textButton('Fork conversation')
    await wait(original => JSON.parse(localStorage.getItem('noa-agent.current')).resume !== original && !!document.querySelector('[aria-label="Task actions"]') && !document.querySelector('[aria-label="Task actions"]').disabled, original)
    const fork = await evaluate(() => JSON.parse(localStorage.getItem('noa-agent.current')).resume)
    if (!fork) throw new Error('Fork did not open a saved conversation')
    console.log('PASS task menu forks and opens a separate conversation')
    await evaluate(() => { const row = document.querySelector('[data-project-group] > div > [aria-expanded=false]'); if (row) row.click() })
    const forkRow = id => !!document.querySelector('[data-project-list] [data-session-id=' + JSON.stringify(id) + ']')
    await wait(id => document.querySelectorAll('[aria-label="Recents"] [data-session-id=' + JSON.stringify(id) + ']').length === 1, fork)
    await wait(forkRow, fork)
    await click('Search')
    await wait(() => !!document.querySelector('dialog input[role=combobox]'))
    await evaluate(() => {
      const input = document.querySelector('dialog input[role=combobox]')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'workspace-alias')
      input.dispatchEvent(new Event('input', {bubbles:true}))
    })
    await wait(() => [...document.querySelectorAll('dialog [role=option]')].some(row => row.textContent.includes('workspace-alias') && row.textContent.includes('(fork)')))
    await evaluate(() => document.querySelector('dialog[aria-label="Search Noa"]').dispatchEvent(new Event('cancel', {cancelable:true})))
    await wait(() => !document.querySelector('dialog[aria-label="Search Noa"]'))
    console.log('PASS searching by a secondary project alias finds its fork')
    const nesting = await evaluate((original, fork) => {
      const parent = document.querySelector('[data-project-list] [data-session-id=' + JSON.stringify(original) + ']')
      const child = document.querySelector('[data-project-list] [data-session-id=' + JSON.stringify(fork) + ']')
      const toggle = parent?.querySelector('[aria-label="Hide nested sessions"]')
      return {
        parentTitle: parent?.querySelector('.noa-marquee-content')?.textContent,
        childTitle: child?.querySelector('.noa-marquee-content')?.textContent,
        sameFamily: !!parent && parent.closest('[data-project-group]') === child?.closest('[data-project-group]'),
        deeper: !!child && !!parent && parseFloat(getComputedStyle(child).paddingLeft) > parseFloat(getComputedStyle(parent).paddingLeft),
        toggle: !!toggle,
      }
    }, original, fork)
    if (!nesting.sameFamily || !nesting.deeper || !nesting.toggle || nesting.childTitle !== nesting.parentTitle + ' (fork)') throw new Error('Fork is not nested under its task: ' + JSON.stringify(nesting))
    await capture('fork-nested')
    await click('Hide nested sessions')
    await wait(() => !!document.querySelector('[aria-label="Show nested sessions"]') && ![...document.querySelectorAll('[data-project-list] [role=button]')].some(row => row.querySelector('.noa-marquee-content')?.textContent.endsWith(' (fork)')))
    await capture('fork-hidden')
    await click('Show nested sessions')
    await wait(forkRow, fork)
    console.log('PASS the fork is titled "<task> (fork)", nests under its task and hides and shows with the toggle')
    const taskMenu = id => evaluate(id => document.querySelector('[data-project-list] [data-session-id=' + JSON.stringify(id) + '] [aria-label="Task options"]').click(), id)
    const key = keyCode => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode }) }
    await taskMenu(original)
    await wait(() => !!document.querySelector('[role=menu][aria-label="Task options"]'))
    const menuItems = await evaluate(() => [...document.querySelectorAll('[role=menu][aria-label="Task options"] > .noa-context-menu-entry > [role=menuitem]')].map(item => item.textContent.trim()))
    if (JSON.stringify(menuItems) !== JSON.stringify(['Open in', 'Open in split view', 'PinP', 'RenameR', 'ForkF', 'DeleteD'])) throw new Error('Task menu items: ' + JSON.stringify(menuItems))
    await capture('task-row-menu')
    key('R')
    await wait(() => document.activeElement?.getAttribute('aria-label') === 'Task name')
    await evaluate(() => { const e = document.activeElement; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, 'GUI renamed task'); e.dispatchEvent(new Event('input', { bubbles: true })) })
    key('Enter')
    await wait(id => document.querySelector('[data-project-list] [data-session-id=' + JSON.stringify(id) + '] .noa-marquee-content')?.textContent === 'GUI renamed task', original)
    console.log('PASS the task menu lists Open in, Open in split view, Pin, Rename, Fork and Delete with letter keys, and R renames the task in place')
    await wait(() => [...document.querySelectorAll('[data-rewind]')].filter(button => !button.disabled).length === 2)
    // No files changed after the message, so rewinding needs no choice: it happens at once.
    await rewind(-1)
    await wait(() => document.querySelector('textarea')?.value === 'GUI_SESSION_REMOVE')
    if (await evaluate(() => !!document.querySelector('[role=dialog]'))) throw new Error('Rewind without file changes opened a dialog')
    await wait(() => [...document.querySelectorAll('[data-virtual-turn-id]')].every(element => !element.textContent.includes('GUI_SESSION_REMOVE')))
    await wait(() => document.body.textContent.includes('Rewound to here'))
    await capture('rewound-conversation')
    console.log('PASS rewind without file changes skips the dialog, restores the prompt and marks the cut')
    const hasRemoved = () => [...document.querySelectorAll('[data-virtual-turn-id]')].some(element => element.textContent.includes('GUI_SESSION_REMOVE'))
    await wait(() => [...document.querySelectorAll('button')].some(element => element.textContent.trim() === 'Undo rewind' && !element.disabled))
    await textButton('Undo rewind')
    await wait(hasRemoved)
    await wait(() => document.querySelector('textarea')?.value === '' && !document.body.textContent.includes('Rewound to here'))
    await capture('rewind-undone')
    console.log('PASS undo brings the messages back and takes the untouched prompt out of the composer')
    // A plain reload opens a new task. Reopen the saved conversation explicitly.
    const reopenFork = async () => {
      const target = new URL(url)
      target.searchParams.set('resume', fork)
      await win.loadURL(target.href)
      await wait(id => JSON.parse(localStorage.getItem('noa-agent.current')).resume === id && !!document.querySelector('textarea') && !/Starting|disconnected/.test(document.querySelector('textarea').placeholder), fork)
    }
    await reopenFork()
    await wait(hasRemoved)
    if (await evaluate(() => /Rewound|Rewind undone/.test(document.body.textContent))) throw new Error('An undone rewind left a marker after reload')
    console.log('PASS an undone rewind stays undone after reload and leaves no marker')
    // Rewinding twice before sending, then undoing, brings back the conversation as it was before both.
    await rewind(-1)
    await wait(() => document.querySelector('textarea')?.value === 'GUI_SESSION_REMOVE')
    await wait(() => ![...document.querySelectorAll('[data-virtual-turn-id]')].some(element => element.textContent.includes('GUI_SESSION_REMOVE')) && document.body.textContent.includes('Rewound to here'))
    await rewind(0)
    await wait(() => document.querySelector('textarea')?.value === 'GUI_SESSION_KEEP' && ![...document.querySelectorAll('[data-virtual-turn-id]')].some(element => element.textContent.includes('GUI_SESSION_KEEP')))
    await wait(() => [...document.querySelectorAll('button')].some(element => element.textContent.trim() === 'Undo rewind' && !element.disabled))
    await textButton('Undo rewind')
    await wait(() => [...document.querySelectorAll('[data-virtual-turn-id]')].some(element => element.textContent.includes('GUI_SESSION_REMOVE')) && document.querySelector('textarea')?.value === '' && !document.body.textContent.includes('Rewound to here'))
    await reopenFork()
    await wait(() => [...document.querySelectorAll('[data-virtual-turn-id]')].some(element => element.textContent.includes('GUI_SESSION_REMOVE')) && [...document.querySelectorAll('[data-virtual-turn-id]')].some(element => element.textContent.includes('GUI_SESSION_KEEP')))
    if (await evaluate(() => /Rewound/.test(document.body.textContent))) throw new Error('Undoing two rewinds left a marker after reload')
    console.log('PASS one undo takes back every rewind since the last send, and it survives reload')
    // Rewinding again after an undo works like the first time.
    await rewind(-1)
    await wait(() => document.querySelector('textarea')?.value === 'GUI_SESSION_REMOVE')
    await wait(() => ![...document.querySelectorAll('[data-virtual-turn-id]')].some(element => element.textContent.includes('GUI_SESSION_REMOVE')) && document.body.textContent.includes('Rewound to here'))
    console.log('PASS rewinding again after an undo works')
    await evaluate(() => { const e=document.querySelector('textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'GUI_SESSION_AFTER_REWIND');e.dispatchEvent(new Event('input',{bubbles:true})) })
    await click('Run task')
    await wait(() => !!document.querySelector('[aria-label="Task actions"]') && !document.querySelector('[aria-label="Task actions"]').disabled)
    await reopenFork()
    await wait(() => document.body.textContent.includes('GUI_SESSION_AFTER_REWIND'))
    if (await evaluate(() => [...document.querySelectorAll('[data-virtual-turn-id]')].some(element => element.textContent.includes('GUI_SESSION_REMOVE')))) throw new Error('Removed prompt returned after reload')
    // Once a message follows the rewind, its marker is history: no undo, and wording that says what happened.
    await wait(() => document.body.textContent.includes('Rewound here · later messages were removed') && ![...document.querySelectorAll('button')].some(element => element.textContent.trim() === 'Undo rewind'))
    console.log('PASS rewound conversation, its marker and continuation survive Electron reload')
    // A rewound message goes in front of the user's own draft; rewinding further back swaps it, and undo
    // takes it out again, leaving the draft.
    const draft = text => evaluate(text => { const e=document.querySelector('textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,text);e.dispatchEvent(new Event('input',{bubbles:true})) }, text)
    await wait(() => { const buttons = [...document.querySelectorAll('[data-rewind]')]; return buttons.length === 2 && buttons.every(button => !button.disabled) })
    await draft('GUI_SESSION_DRAFT')
    await wait(() => document.querySelector('textarea')?.value === 'GUI_SESSION_DRAFT')
    await rewind(-1)
    await wait(() => document.querySelector('textarea')?.value === 'GUI_SESSION_AFTER_REWIND\n\nGUI_SESSION_DRAFT')
    await capture('rewind-keeps-draft')
    await wait(() => { const buttons = [...document.querySelectorAll('[data-rewind]')]; return buttons.length === 1 && !buttons[0].disabled })
    await rewind(0)
    await wait(() => document.querySelector('textarea')?.value === 'GUI_SESSION_KEEP\n\nGUI_SESSION_DRAFT')
    await wait(() => [...document.querySelectorAll('button')].some(element => element.textContent.trim() === 'Undo rewind' && !element.disabled))
    await textButton('Undo rewind')
    await wait(() => document.querySelector('textarea')?.value === 'GUI_SESSION_DRAFT' && [...document.querySelectorAll('[data-virtual-turn-id]')].some(element => element.textContent.includes('GUI_SESSION_AFTER_REWIND')))
    console.log('PASS a rewound message joins the draft, a further rewind swaps it, and undo leaves the draft')
    // Rewinding the message sent right after an earlier rewind puts two markers side by side; only one shows.
    await draft('')
    await rewind(-1)
    await wait(() => document.querySelector('textarea')?.value === 'GUI_SESSION_AFTER_REWIND' && document.body.textContent.includes('Rewound to here'))
    const markers = () => evaluate(() => document.body.textContent.match(/Rewound/g)?.length ?? 0)
    if (await markers() !== 1) throw new Error('Rewinding to the same point twice showed ' + await markers() + ' markers')
    await capture('rewound-twice-one-marker')
    await reopenFork()
    await wait(() => !!document.querySelector('textarea') && !/Starting|disconnected/.test(document.querySelector('textarea').placeholder) && document.body.textContent.includes('Rewound to here'))
    if (await markers() !== 1) throw new Error('Reload showed ' + await markers() + ' rewind markers')
    console.log('PASS rewinding to the same point twice leaves one marker, live and after reload')
    // Restoring only files leaves the chat as it is, so the dialog stays to confirm it.
    await draft('GUI_WRITE')
    await click('Run task')
    await wait(() => [...document.querySelectorAll('button')].some(element => element.textContent.trim() === 'Allow once'))
    await textButton('Allow once')
    await wait(() => !!document.querySelector('[aria-label="Task actions"]') && !document.querySelector('[aria-label="Task actions"]').disabled && !document.querySelector('[aria-label="Stop (Esc)"]') && [...document.querySelectorAll('[data-rewind]')].every(button => !button.disabled))
    await rewind(-1)
    await wait(() => !!document.querySelector('[role=dialog] [role=radiogroup]'))
    await textButton('Files only')
    await textButton('Restore files')
    await wait(() => document.querySelector('[role=dialog]')?.textContent.includes('Files restored'))
    await capture('files-restored')
    await textButton('Done')
    await wait(() => !document.querySelector('[role=dialog]') && [...document.querySelectorAll('[data-virtual-turn-id]')].some(element => element.textContent.includes('GUI_WRITE')) && document.body.textContent.includes('A rewind restored these files'))
    console.log('PASS restoring only files confirms it in the dialog and keeps the chat')
    await evaluate(() => document.querySelector('button[aria-label^="Project actions for "]').click())
    await textButton('Coordinator')
    await wait(fork => JSON.parse(localStorage.getItem('noa-agent.current')).resume !== fork && !/Starting|disconnected/.test(document.querySelector('textarea').placeholder), fork)
    await wait(() => [...document.querySelectorAll('button')].some(button => button.getAttribute('aria-label') === 'Run task'))
    await send('GUI_COORDINATOR_READY')
    await wait(() => [...document.querySelectorAll('[data-virtual-turn-id]')].some(element => element.textContent.includes('GUI_COORDINATOR_READY')))
    const question = '/btw keep the draft until acknowledgment'
    await evaluate(() => {
      const original = WebSocket.prototype.send
      WebSocket.prototype.send = function(data) {
        if (JSON.parse(data).message?.content?.startsWith?.('Side question:')) {
          WebSocket.prototype.send = original
          this.close()
          return
        }
        return original.call(this, data)
      }
    })
    await evaluate(() => document.querySelector('textarea').focus())
    await draft(question)
    await evaluate(() => { const e = document.querySelector('textarea'); e.setSelectionRange(e.value.length, e.value.length); e.dispatchEvent(new Event('select', { bubbles: true })) })
    await click('Run task')
    await wait(question => document.body.textContent.includes('Noa did not confirm this message') && document.querySelector('textarea')?.value === question, question)
    await textButton('Retry')
    await wait(question => document.querySelector('textarea')?.value === question && !/Starting|disconnected/.test(document.querySelector('textarea').placeholder), question)
    await click('Run task')
    await wait(() => document.querySelector('textarea')?.value === '' && [...document.querySelectorAll('[data-virtual-turn-id]')].some(element => element.textContent.includes('Side question: keep the draft until acknowledgment')))
    console.log('PASS project /btw keeps an unconfirmed draft and clears it after acceptance')
    // Forking a task that is not open opens it and forks once it is ready.
    await wait(() => !!document.querySelector('[aria-label="Task actions"]') && !document.querySelector('[aria-label="Task actions"]').disabled)
    const coordinator = await evaluate(() => JSON.parse(localStorage.getItem('noa-agent.current')).resume)
    await taskMenu(original)
    await wait(() => !!document.querySelector('[role=menu][aria-label="Task options"]'))
    key('F')
    await wait(ids => {
      const id = JSON.parse(localStorage.getItem('noa-agent.current')).resume
      const row = document.querySelector('[data-project-list] [data-session-id=' + JSON.stringify(id) + ']')
      return !!id && !ids.includes(id) && row?.querySelector('.noa-marquee-content')?.textContent === 'GUI renamed task (fork)'
    }, [original, fork, coordinator])
    console.log('PASS Fork in the menu of a task that is not open forks that task')
    const schedule = (request, method = 'POST') => evaluate(async (request, method) => {
      const response = await fetch('/api/schedule', method === 'GET' ? undefined : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) })
      if (!response.ok) throw Error(await response.text())
      return response.json()
    }, request, method)
    const cwd = new URL(url).searchParams.get('cwd')
    const base = { name: 'Conflict fixture', prompt: 'original prompt', cwd, mode: 'plan', frequency: { kind: 'manual' } }
    const { id, revision } = (await schedule({ action: 'create', ...base })).find(task => task.name === base.name)
    await textButton('Scheduled')
    await wait(() => !!document.querySelector('[aria-label="Actions for Conflict fixture"]'))
    await click('Actions for Conflict fixture')
    await wait(() => [...document.querySelectorAll('[role=menuitem]')].some(e => e.textContent.trim() === 'Edit'))
    await evaluate(() => [...document.querySelectorAll('[role=menuitem]')].find(e => e.textContent.trim() === 'Edit').click())
    await wait(() => !!document.querySelector('textarea[aria-label="Instructions"]'))
    await evaluate(() => { const e = document.querySelector('textarea[aria-label="Instructions"]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(e, 'my edit'); e.dispatchEvent(new Event('input', { bubbles: true })) })
    await schedule({ action: 'update', id, expectedRevision: revision, ...base, prompt: 'changed elsewhere', enabled: false })
    await textButton('Save')
    await wait(() => document.querySelector('[data-confirm-dialog]')?.textContent.includes('changed elsewhere'))
    await capture('schedule-conflict')
    if (await evaluate(() => document.querySelector('textarea[aria-label="Instructions"]').value) !== 'my edit') throw Error('The conflict discarded the edit')
    if ((await schedule(null, 'GET')).find(task => task.id === id).prompt !== 'changed elsewhere') throw Error('The conflict was overwritten before confirmation')
    await textButton('Save mine')
    await wait(() => !document.querySelector('textarea[aria-label="Instructions"]'))
    const resolved = (await schedule(null, 'GET')).find(task => task.id === id)
    if (resolved.prompt !== 'my edit' || resolved.enabled) throw Error('Wrong saved task: ' + JSON.stringify(resolved))
    console.log('PASS a schedule changed during editing keeps the edit, shows the latest version and saves after confirmation')
    await click('Personal Agent')
    await wait(() => localStorage.getItem('noa-agent.appMode') === 'personal')
    const paths = await evaluate(async () => (await (await fetch('/api/projects')).json()).filter(project => project.kind !== 'personal').map(project => project.path))
    // Aliases are links to the same folder, so rename links and folders alike.
    for (const path of paths) fs.renameSync(path, path + '-unmounted')
    await win.loadURL(new URL(url).origin)
    await wait(() => document.body.innerText.includes('Briefings') && !!document.querySelector('textarea'))
    await click('Coding Agent')
    await wait(() => !!document.querySelector('[aria-labelledby="add-project-title"]'))
    await capture('coding-without-projects')
    console.log('PASS Coding with every project folder missing opens the project picker')
    fs.writeFileSync(output + '/result.json', JSON.stringify({ pass: true, original, fork }))
    app.quit()
  } catch (error) {
    console.error(error)
    await capture('failure')
    fs.writeFileSync(output + '/result.json', JSON.stringify({ pass: false, error: String(error) }))
    app.exit(1)
  }
})
`
writeFileSync(join(output, "main.cjs"), main)
let child: ReturnType<typeof Bun.spawn> | undefined
const deadline = setTimeout(() => { fixture.kill(); child?.kill("SIGKILL") }, 90000)
try {
  const url = await Promise.race([ready, fixture.exited.then(code => { throw new Error(`Fixture exited: ${code}`) })])
  child = Bun.spawn([electron, join(output, "main.cjs"), url, output], { stdout: "inherit", stderr: "inherit" })
  const code = await child.exited
  const result = await Bun.file(join(output, "result.json")).json()
  console.log(JSON.stringify({ output, ...result }))
  if (code !== 0 || !result.pass) process.exitCode = 1
} finally {
  clearTimeout(deadline)
  fixture.kill("SIGTERM")
  await fixture.exited
  await read
}
