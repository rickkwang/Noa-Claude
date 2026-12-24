import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import electron from "electron"

const output = mkdtempSync(join(tmpdir(), "noa-personal-inbox-"))
const fixture = Bun.spawn([process.execPath, "tests/bridge.e2e.ts"], {
  cwd: resolve(import.meta.dir, ".."),
  env: { ...process.env, NOA_GUI_BROWSER_FIXTURE: "1", NOA_GUI_BRIEFINGS_FIXTURE: "1" },
  stdout: "pipe",
  stderr: "inherit",
})
const main = String.raw`
const { app, BrowserWindow, nativeTheme } = require("electron")
const { writeFileSync } = require("node:fs")
const assert = require("node:assert/strict")
const [url, output] = process.argv.slice(2)
app.setPath("userData", output + "/profile")
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1150, height: 800, show: true, webPreferences: { backgroundThrottling: false } })
  const run = (js) => win.webContents.executeJavaScript(js)
  const wait = async (js, label) => {
    for (let n = 0; n < 200; n++) {
      if (await run("!!(" + js + ")")) return
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    throw Error("Timed out: " + label)
  }
  const capture = async (name) => {
    win.webContents.sendInputEvent({ type: "mouseMove", x: 12, y: 12 })
    await run("document.activeElement.blur()")
    await new Promise(resolve => setTimeout(resolve, 220))
    await run("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    writeFileSync(output + "/" + name + ".png", (await win.webContents.capturePage()).toPNG())
  }
  try {
    await win.loadURL(url)
    await run("localStorage.setItem('noa-agent.appMode', 'personal'); localStorage.setItem('noa-agent.homeBriefingsFolded', 'true')")
    await win.loadURL(url)
    await wait("!!document.querySelector('[role=group][aria-label=\"Briefings\"]')", "Personal home is loaded")
    assert.deepEqual(await run("[...document.querySelectorAll('.noa-start-card')].map(e => getComputedStyle(e).borderTopColor)"), ["rgba(0, 0, 0, 0.12)", "rgba(0, 0, 0, 0.12)"], "both empty-page cards share the notice outline")
    await capture("personal-start-light")
    await run("document.querySelector('[data-personal-briefings]').click()")
    const pending = "document.querySelector('section[aria-label=\"Needs your attention\"]')"
    const recent = "document.querySelector('[data-briefings-recent]')"
    const button = (label) => "[...document.querySelectorAll('[data-personal-briefings-page] button')].find(e => e.textContent.trim() === " + JSON.stringify(label) + ")"
    const click = (label) => run(button(label) + ".click()")
    const group = recent + ".querySelector('[data-briefing-group]')"
    const result = recent + ".querySelector('[data-personal-update-id=\"latest-result\"]')"
    const api = (limit = 500) => fetch(new URL("/api/personal/updates?limit=" + limit, url)).then(r => r.json())
    const change = (action, ids) => fetch(new URL("/api/personal/updates", url), {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, ids }),
    }).then(r => r.json())
    await wait(pending + "?.textContent.includes('Which date works?')", "old choice is still actionable")
    await wait("!document.querySelector('[data-personal-unread-badge]')", "visible cards are marked read")
    const schedules = await (await fetch(new URL("/api/schedule", url))).json()
    assert.equal(schedules.find(task => task.name === "Visible scheduled notice").unreadRuns, 0, "reading a visible schedule acknowledges its run")
    assert.equal(schedules.find(task => task.name === "Older scheduled notice").unreadRuns, 2, "an unrelated notice read cannot reset another schedule's unread counter")
    assert.equal(await run(recent + ".children.length"), 3)
    assert.equal(await run(recent + ".querySelectorAll('article').length"), 3)
    assert.ok(await run("!!" + button("Earlier")))
    assert.ok(await run("!!document.querySelector('[data-titlebar] [aria-label=\"Briefings actions\"]')"))
    assert.ok(!await run("document.querySelector('.noa-briefing-panel').textContent.includes('Clear read')"))
    assert.ok(await run(group + ".textContent.includes('+2')"))
    assert.equal(await run(group + ".querySelector('.noa-briefing-glyph').dataset.kind"), "stack")
    assert.equal(await run(result + ".querySelector('.noa-briefing-glyph').dataset.kind"), "coding")
    const aligned = (card, first, second) => run("(() => { const c = " + card + ";const x = s => c.querySelector(s).getBoundingClientRect().left;return Math.abs(x(" + JSON.stringify(first) + ") - x(" + JSON.stringify(second) + ")) <= 1 })()")
    assert.ok(await aligned(result, ".noa-briefing-card-title .truncate", ".noa-briefing-card-summary"), "title and preview share the same text edge")
    assert.ok(await aligned(pending, ".noa-briefing-card-title .truncate", ".noa-briefing-card-body p"), "approval title and full body share the same text edge")
    const pendingRects = () => run("(() => { const c = " + pending + ";const p = c.querySelector('p').getBoundingClientRect();const b = c.querySelector('.noa-briefing-choice').getBoundingClientRect();return [p.top,p.bottom,p.right,b.top,b.bottom,b.left]; })()")
    const glyphCentered = (card, bottomSelector) => run("(() => {const c = " + card + ";const glyph = c.querySelector('.noa-briefing-glyph').getBoundingClientRect();const title = c.querySelector('.noa-briefing-card-title').getBoundingClientRect();const bottom = c.querySelector(" + JSON.stringify(bottomSelector) + ").getBoundingClientRect().bottom;return Math.abs((glyph.y + glyph.height / 2) - (title.top + bottom) / 2) <= 2})()")
    for (const card of [result, group]) {
      assert.ok(await glyphCentered(card, ".noa-briefing-card-summary"), "notification glyphs center on the combined title and summary")
    }
    assert.ok(await glyphCentered(pending, ".noa-briefing-card-body p"), "a pending question shares the title and glyph center")
    const wide = await pendingRects()
    assert.ok(wide[4] > wide[0] && wide[3] < wide[1] && wide[5] > wide[2], "short approval options sit beside the question")
    assert.ok(Math.abs((wide[0] + wide[1]) / 2 - (wide[3] + wide[4]) / 2) <= 1, "question and quick replies are vertically centered")
    const quickReply = pending + ".querySelector('.noa-briefing-choice')"
    assert.equal(await run("getComputedStyle(" + quickReply + ").borderTopColor"), "rgba(0, 0, 0, 0)", "quick replies do not add a second outline within the card")
    await run("document.querySelector('.noa-briefing-panel').style.maxWidth = '230px'")
    const narrow = await pendingRects()
    assert.ok(narrow[3] >= narrow[1], "the option group wraps below the question on narrow cards")
    await run("document.querySelector('.noa-briefing-panel').style.removeProperty('max-width')")
    const right = (leftExpr, rightExpr) => run("Math.abs((" + leftExpr + ").getBoundingClientRect().right - (" + rightExpr + ").getBoundingClientRect().right) <= 1")
    const time = result + ".querySelector('time')"
    assert.ok(await right(time, group + ".querySelector('time')"), "the group count does not shift the timestamp")
    assert.ok(await aligned(pending, ".noa-briefing-capybara", ".noa-briefing-glyph"), "the capybara shares the card icon rail")
    assert.ok(await aligned(pending, ".noa-briefing-section-label span", ".noa-briefing-card-title .truncate"), "the pending label shares the card title rail")
    for (const card of [pending, result, group]) {
      assert.ok(await run("(() => {const c = " + card + ";const glyph = c.querySelector('.noa-briefing-glyph').getBoundingClientRect();const title = c.querySelector('.noa-briefing-card-title').getBoundingClientRect();return Math.abs(title.left - glyph.right - 16) <= 1})()"), "notification titles have breathing room after the icon")
    }
    await run("document.querySelector('[aria-label=\"Briefings actions\"]').click()")
    await wait("[...document.querySelectorAll('[role=menuitem]')].some(e => e.textContent.trim() === 'Clear read')", "clear lives in the page toolbar menu")
    await run("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))")
    await wait("!document.querySelector('[role=\"menu\"]')", "close the toolbar menu")
    const avatar = "document.querySelector('.noa-briefing-frame > [data-agent-avatar]')"
    await wait(avatar + "?.querySelector('button img')?.naturalWidth > 0", "fixture avatar is visible")
    const avatarGap = () => run("document.querySelector('.noa-briefing-panel').getBoundingClientRect().top - " + avatar + ".querySelector('button').getBoundingClientRect().bottom")
    assert.ok(await avatarGap() >= 20, "the visible avatar and name pill do not crowd the feed")
    await run(avatar + ".classList.add('invisible')")
    assert.equal(await run("getComputedStyle(document.querySelector('.noa-briefing-scroll')).paddingTop"), "20px", "no unused avatar space")
    await run(avatar + ".classList.remove('invisible')")
    const cardStyle = await run("(() => { const s = getComputedStyle(" + result + "); return [s.borderRadius, s.borderTopColor, s.backgroundColor] })()")
    assert.deepEqual(cardStyle, ["12px", "rgba(0, 0, 0, 0.12)", "rgba(0, 0, 0, 0)"], "notice cards have a clearer outline without a resting fill")
    assert.ok(await run(group + ".textContent.includes('The usage limit was reached.')"))
    assert.ok(!await run(group + ".textContent.includes('personal-agent-dispatch')"))
    assert.equal((await api()).updates.find(row => row.id === "quota-earlier-1").read, false, "collapsed runs are not marked read")
    assert.equal((await api()).updates.find(row => row.id === "note-509").read, false, "older entries stay unread")
    assert.deepEqual((await change("shelve", ["old-choice"])).changedIds, [], "an actionable choice cannot be cleared")
    assert.deepEqual((await change("shelve-read", ["note-509"])).changedIds, [], "clear read cannot hide an unread older notification")
    await capture("briefings-light")
    nativeTheme.themeSource = "dark"
    await win.setSize(950, 720)
    await wait("document.documentElement.dataset.theme === 'dark'", "dark theme applied")
    assert.equal(await run("getComputedStyle(" + result + ").borderTopColor"), "rgba(255, 255, 255, 0.12)", "dark cards keep a visible outline")
    assert.equal(await run("getComputedStyle(" + result + ").backgroundColor"), "rgba(0, 0, 0, 0)", "dark cards have no resting fill")
    await capture("briefings-dark")
    const keyboardToggle = result + ".querySelector('button.noa-briefing-card-end')"
    win.focus()
    win.webContents.focus()
    await run(keyboardToggle + ".focus()")
    assert.ok(await run(keyboardToggle + " === document.activeElement"), "the timestamp is focusable")
    win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Enter" })
    win.webContents.sendInputEvent({ type: "char", keyCode: "\r" })
    win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Enter" })
    await wait(keyboardToggle + ".getAttribute('aria-expanded') === 'true'", "Enter opens the focused timestamp")
    assert.ok(await run(keyboardToggle + " === document.activeElement"), "keyboard focus stays on the same affordance")
    win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Space" })
    win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Space" })
    await wait(keyboardToggle + ".getAttribute('aria-expanded') === 'false'", "Space closes the focused timestamp")
    await run("document.activeElement.blur(); document.querySelector('.noa-briefing-panel').style.maxWidth = '320px'")
    assert.ok(await run("(() => {const panel = document.querySelector('.noa-briefing-panel');return panel.scrollWidth <= panel.clientWidth + 1})()"), "long timestamps and previews don't overflow a narrow panel")
    await run("document.querySelector('.noa-briefing-panel').style.removeProperty('max-width')")

    await run(group + ".querySelector('button').click()")
    await wait(group + ".querySelectorAll('[data-personal-update-id]').length === 3", "the stack opens all three runs")
    assert.equal(await run(group + ".querySelectorAll('.noa-briefing-glyph').length"), 1, "the expanded stack does not repeat the group glyph")
    assert.equal(await run("getComputedStyle(" + group + ".querySelector('.noa-briefing-nested'), '::before').borderEndStartRadius"), "6px")
    assert.equal(await run(group + ".querySelectorAll('.noa-briefing-inline-dot, .noa-briefing-dot').length"), 0)
    assert.ok(await run("(() => {const g = " + group + ".querySelector('.noa-briefing-glyph');const wash = getComputedStyle(g, '::before');const line = getComputedStyle(g, '::after');return wash.maskImage !== 'none' && line.maskImage !== 'none' && wash.maskImage !== line.maskImage && wash.backgroundColor !== line.backgroundColor})()"), "the original wash and outline render as separate masks")
    assert.ok(await right(time, button("Clear group")), "group Clear shares the timestamp edge")
    assert.ok(await right(time, group + ".querySelector('.noa-briefing-nested time')"), "nested timestamps share the same edge")
    assert.equal(await run(group + ".textContent.split('Weekly project check').length"), 2, "the identical title is drawn only once in an expanded stack")
    assert.ok(await aligned(group, ".noa-briefing-card-title .truncate", ".noa-briefing-nested .noa-briefing-card-summary"), "stack title and nested notices share the same text edge")
    const nested = group + ".querySelector('.noa-briefing-nested')"
    const nestedY = (selector) => run("(" + nested + ").querySelector(" + JSON.stringify(selector) + ").getBoundingClientRect().top")
    const nestedPreviewY = await nestedY(".noa-briefing-card-summary")
    await run(nested + ".querySelector('button').click()")
    assert.ok(Math.abs(await nestedY(".noa-briefing-card-body p") - nestedPreviewY) <= 1, "nested text stays put without inserting another title")
    await run(nested + ".querySelector('button').click()")
    assert.ok(await aligned(group, ".noa-briefing-nested:first-child .noa-briefing-card-summary", ".noa-briefing-nested:last-of-type .noa-briefing-card-summary"), "unread dots do not move the text")
    await capture("briefings-stack-dark")
    await run(group + ".querySelector('button').click()")
    await wait(group + ".querySelectorAll('[data-personal-update-id]').length === 1", "the stack collapses")
    await run(group + ".querySelector('button').click()")
    await click("Clear group")
    await wait("!" + group, "clear group removes the whole stack")
    const cleared = (await api()).updates.filter(row => row.scheduleId === "fixture-routine")
    assert.equal(cleared.length, 3)
    assert.ok(cleared.every(row => row.shelved))
    await click("Undo")
    await wait("!!" + group, "undo restores the stack")
    const isOpen = await run(group + ".querySelector('button').getAttribute('aria-expanded') === 'true'")
    if (!isOpen) await run(group + ".querySelector('button').click()")
    await run(group + ".querySelector('[data-personal-update-id=\"quota-run\"] button').click()")
    await run("[...(" + group + ").querySelector('[data-personal-update-id=\"quota-run\"]').querySelectorAll('button')].find(e => e.textContent.trim() === 'Clear').click()")
    await wait("!" + group + ".querySelector('[data-personal-update-id=\"quota-run\"]')", "one notification clears")
    assert.equal((await api()).updates.find(row => row.id === "quota-run").shelved, true)
    await win.loadURL(url)
    await wait("!!document.querySelector('[role=group][aria-label=\"Briefings\"]')", "Personal home loaded after reload")
    await run("document.querySelector('[data-personal-briefings]').click()")
    await wait(recent + "?.querySelector('[data-personal-update-id=\"latest-result\"]')", "briefings loaded after reload")
    assert.ok(!await run("document.querySelector('[data-personal-update-id=\"quota-run\"]')"))
    await run("document.querySelector('.noa-briefing-history-toggle').scrollIntoView({ block: 'center' })")
    const earlierPosition = () => run("(() => {const b = document.querySelector('.noa-briefing-history-toggle');return [b, b.querySelector('.noa-briefing-history-label'), b.querySelector('svg')].map(e => {const r = e.getBoundingClientRect();return [r.x, r.y, r.width, r.height]})})()")
    const withHover = async (selector, check) => {
      const debug = win.webContents.debugger
      debug.attach("1.3")
      try {
        await debug.sendCommand("DOM.enable")
        await debug.sendCommand("CSS.enable")
        const { root } = await debug.sendCommand("DOM.getDocument")
        const { nodeId } = await debug.sendCommand("DOM.querySelector", { nodeId: root.nodeId, selector })
        await debug.sendCommand("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["hover"] })
        await check()
      } finally {
        debug.detach()
      }
    }
    await withHover(".noa-briefing-history-toggle", async () => {
      assert.notEqual(await run("getComputedStyle(document.querySelector('.noa-briefing-history-toggle')).backgroundColor"), "rgba(0, 0, 0, 0)", "the Earlier control gets its own highlight")
    })
    const closedEarlier = await earlierPosition()
    assert.ok(closedEarlier[2][0] - closedEarlier[1][0] - closedEarlier[1][2] <= 7, "the chevron sits next to the visible label without reserved blank space")
    await click("Earlier")
    const openedEarlier = await earlierPosition()
    for (const index of [0, 1, 2]) {
      assert.ok(openedEarlier[index].slice(0, 2).every((v, n) => Math.abs(v - closedEarlier[index][n]) <= 1), "the Earlier button, label and chevron stay put")
    }
    assert.equal(openedEarlier[0][2], closedEarlier[0][2], "the Earlier highlight has the same width in both states")
    await wait("!!document.querySelector('#briefing-older [data-shelved]')", "earlier notifications include cleared entries")
    const olderCards = "document.querySelectorAll('#briefing-older > :is(article, [data-briefing-group])')"
    assert.equal(await run(olderCards + ".length"), 6, "history starts with a short batch")
    assert.equal(await run("getComputedStyle(document.querySelector('#briefing-older .noa-briefing-card-summary')).webkitLineClamp"), "1", "older previews take a single line")
    const shortNotice = "document.querySelector('#briefing-older [data-personal-update-id=note-509]')"
    const textMetrics = (node, selector) => run("(() => {const s = getComputedStyle((" + node + ").querySelector(" + JSON.stringify(selector) + "));return [s.fontSize, s.lineHeight]})()")
    const previewMetrics = await textMetrics(shortNotice, ".noa-briefing-card-summary")
    const textOrigin = (card, selector) => run("(() => {const node = (" + card + ").querySelector(" + JSON.stringify(selector) + ");const text = new Range();text.selectNodeContents(node);const r = text.getBoundingClientRect();const c = (" + card + ").getBoundingClientRect();return [r.x - c.x, r.y - c.y]})()")
    await run(shortNotice + ".scrollIntoView({ block: 'center' })")
    const scrollPosition = () => run("document.querySelector('.noa-briefing-scroll').scrollTop")
    const scrollBeforeOpening = await scrollPosition()
    const shortOrigin = await textOrigin(shortNotice, ".noa-briefing-card-summary")
    await run(shortNotice + ".querySelector('.noa-briefing-card-title').click()")
    assert.ok(!await run(shortNotice + ".querySelector('.noa-briefing-card-body')"), "the title no longer toggles the entire card")
    const toggle = shortNotice + ".querySelector('button.noa-briefing-card-end')"
    assert.equal(await run(toggle + ".getAttribute('aria-expanded')"), "false")
    await run(toggle + ".click()")
    assert.equal(await run(toggle + ".getAttribute('aria-expanded')"), "true")
    assert.equal(await run(shortNotice + ".querySelector('.noa-briefing-card-body p').textContent"), "The run ended without a reply.")
    assert.deepEqual(await textMetrics(shortNotice, ".noa-briefing-card-body p"), previewMetrics, "an expanded run keeps its preview font size and line height")
    const expandedOrigin = await textOrigin(shortNotice, ".noa-briefing-card-body p")
    assert.ok(expandedOrigin.every((value, index) => Math.abs(value - shortOrigin[index]) <= 1), "the earlier notice text holds its position when expanded: " + JSON.stringify([shortOrigin, expandedOrigin]))
    assert.equal(await scrollPosition(), scrollBeforeOpening, "opening a notice does not nudge the viewport")
    assert.ok(await glyphCentered(shortNotice, ".noa-briefing-card-body p"), "an expanded one-line notice centers on the text, not its footer")
    await wait("getComputedStyle(" + avatar + ").visibility === 'hidden'", "the floating avatar does not cover scrolled cards")
    assert.ok(await run("(() => {const c = " + shortNotice + ";const button = c.querySelector('.noa-briefing-detail-actions > button');const text = new Range();text.selectNodeContents(button);return Math.abs(c.querySelector('p').getBoundingClientRect().left - text.getBoundingClientRect().left) <= 1})()"), "action labels stay on the body rail while the hover target extends around them")
    assert.ok(await run("(() => {const c = " + shortNotice + ";const text = new Range();text.selectNodeContents(c.querySelector('.noa-briefing-detail-actions > button:last-child'));return Math.abs(c.querySelector('time').getBoundingClientRect().right - text.getBoundingClientRect().right) <= 1})()"), "the clear label remains aligned with the timestamp")
    assert.deepEqual(await textMetrics(shortNotice, ".noa-briefing-detail-actions > button:nth-child(1)"), await textMetrics(shortNotice, ".noa-briefing-detail-actions > button:nth-child(2)"), "the details and follow-up actions share the same type")
    await run(shortNotice + ".scrollIntoView({ block: 'center' })")
    await capture("briefings-detail-dark")
    const action = (index) => shortNotice + ".querySelector('.noa-briefing-detail-actions > button:nth-child(" + index + ")')"
    const fill = (element) => run("getComputedStyle(" + element + ").backgroundColor")
    for (const index of [1, 3, 2]) {
      await withHover("#briefing-older [data-personal-update-id=note-509] .noa-briefing-detail-actions > button:nth-child(" + index + ")", async () => {
        assert.notEqual(await fill(action(index)), "rgba(0, 0, 0, 0)", "each action draws its own highlight")
        assert.equal(await fill(shortNotice), "rgba(0, 0, 0, 0)", "action hover does not highlight the card")
        assert.equal(await fill(action(index === 1 ? 2 : 1)), "rgba(0, 0, 0, 0)", "other actions stay unhighlighted")
        if (index === 2) writeFileSync(output + "/briefings-action-hover-dark.png", (await win.webContents.capturePage()).toPNG())
      })
    }
    await run(toggle + ".click(); document.querySelector('.noa-briefing-scroll').scrollTop = 0")
    await wait("getComputedStyle(" + avatar + ").visibility === 'visible'", "the avatar returns at the top")
    await capture("briefings-earlier-dark")
    await click("Show more")
    assert.equal(await run(olderCards + ".length"), 12, "more history remains available on demand")
    await run("document.querySelector('#briefing-older [data-personal-update-id=\"quota-run\"] button').click()")
    await click("Restore")
    await wait("!!" + group + "?.querySelector('[data-personal-update-id=\"quota-run\"]')", "restored into its stack")
    await click("Earlier")
    assert.equal(await run(olderCards + ".length"), 0, "closing history resets the batch")
    await run(result + ".querySelector('button').click()")
    const inlineFilename = result + ".querySelector('.noa-briefing-card-body p code')"
    assert.equal(await run(inlineFilename + ".textContent"), "README.md")
    assert.deepEqual(await run("(() => {const e = " + inlineFilename + ";const s = getComputedStyle(e);const p = getComputedStyle(e.parentElement);return [s.backgroundColor, s.paddingLeft, s.fontFamily === p.fontFamily, s.fontSize === p.fontSize]})()"), ["rgba(0, 0, 0, 0)", "0px", true, true], "inline filenames do not gain a badge or change type when expanded")
    await click("View run")
    await wait("!document.querySelector('[data-personal-briefings-page]') && [...document.querySelectorAll('.noa-selectable')].some(e => e.textContent.includes('Source chat for Weekly summary'))", "result opens the source transcript")
    await run("document.querySelector('[data-personal-briefings]').click()")
    await wait(pending + "?.textContent.includes('Which date works?')", "reopen Briefings")
    await run("document.querySelector('[aria-label=\"Briefings actions\"]').click()")
    await run("[...document.querySelectorAll('[role=menuitem]')].find(e=>e.textContent.trim() === 'Clear read').click()")
    await wait("!!" + button("Undo"), "clear read responds with undo")
    assert.ok(await run(pending + ".textContent.includes('Which date works?')"))
    await click("Undo")
    await wait("!!" + recent + "?.querySelector('[data-personal-update-id=\"latest-result\"]')", "undo restores the result")
    await run("[...(" + pending + ").querySelectorAll('button')].find(e => e.textContent.trim() === 'Tuesday').click()")
    await wait("!document.querySelector('[data-personal-briefings-page]')", "choice returns to its source chat")
    const answered = await (await fetch(new URL("/api/personal/updates?limit=1", url))).json()
    assert.deepEqual(answered.updates.map(row => row.id), ["latest-result"])
    const repeat = await fetch(new URL("/api/personal/updates", url), {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "answer", id: "old-choice", choice: "Friday" }),
    })
    assert.equal(repeat.status, 409)
    console.log("PASS three notification groups, stack expansion, group clear/undo, single clear/restore, source navigation and protected old approval")

    await run("localStorage.setItem('noa-agent.appMode', 'coding')")
    await win.loadURL(url)
    const scheduled = "[...document.querySelectorAll('[data-sidebar-nav-row]')].find(e => e.textContent.trim() === 'Scheduled')"
    await wait("!!" + scheduled, "Coding schedule navigation")
    await run(scheduled + ".click()")
    const receiptRow = (title) => "document.querySelector('[data-settings-label=" + JSON.stringify(title) + "]')"
    await wait(receiptRow("Queued receipt fixture") + "?.textContent.includes('Queued for Briefings')", "pending Briefing is not shown as saved")
    await wait(receiptRow("Saved receipt fixture") + "?.textContent.includes('Saved to Briefings')", "persisted Briefing is shown as saved")
    assert.ok(!await run(receiptRow("Queued receipt fixture") + ".textContent.includes('Saved to Briefings')"))
    const row = "document.querySelector('[data-settings-label=\"Weekly digest\"]')"
    await wait(row + "?.textContent.includes('Paused after 3 unread runs')", "schedule pause reason")
    const scheduleRow = row + ".parentElement"
    assert.ok(await run("!" + scheduleRow + ".querySelector('details').open"))
    await run(scheduleRow + ".querySelector('summary').click()")
    await wait(scheduleRow + ".querySelector('details').open", "run history expands")
    assert.ok(await run(scheduleRow + ".querySelector('details').textContent.includes('Nothing changed since the last check.')"))
    await capture("schedule-dark")
    nativeTheme.themeSource = "light"
    await wait("!document.documentElement.hasAttribute('data-theme')", "light theme applied")
    await capture("schedule-light")
    console.log("PASS Schedule makes the pause reason visible and keeps skip details in expandable history")
    app.exit(0)
  } catch (error) {
    console.error(error)
    await capture("failure").catch(() => {})
    app.exit(1)
  }
})
`
writeFileSync(join(output, "main.cjs"), main)
let child: ReturnType<typeof Bun.spawn> | undefined
const timeout = setTimeout(() => { fixture.kill(); child?.kill("SIGKILL") }, 75_000)
try {
  const decoder = new TextDecoder()
  let log = ""
  let url: string | undefined
  for await (const chunk of fixture.stdout) {
    log += decoder.decode(chunk, { stream: true })
    url = log.match(/BROWSER_FIXTURE (http:\/\/[^\s]+)/)?.[1]
    if (url) break
  }
  assert.ok(url, `Fixture never started: ${log}`)
  child = Bun.spawn([electron, join(output, "main.cjs"), url, output], { stdout: "inherit", stderr: "inherit" })
  process.exitCode = await child.exited
  console.log(JSON.stringify({ revision: Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"]).stdout.toString().trim(), output, exitCode: process.exitCode }))
} finally {
  clearTimeout(timeout)
  fixture.kill("SIGTERM")
  await fixture.exited
}
