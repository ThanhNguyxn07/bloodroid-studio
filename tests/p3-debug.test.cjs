// The Debug panel against a scripted session. The native client's own checks
// are in native-debugger.test.cjs.
const assert = require('node:assert/strict')
const path = require('node:path')
const {browserSuite} = require('./browser.cjs')
const {app} = require('./session.cjs')

const file = 'app/src/main/java/com/demo/Main.kt'
const text = `package com.demo

class Main {
    fun run(count: Int) {
        val label = "n" + count
        println(label)
    }
}
inline fun twice(block: () -> Unit) { block(); block() }
`

async function launch(page) {
  await page.route('http://debug.test/**', route => {
    const name = new URL(route.request().url()).pathname.slice(1)
    if (!/^[\w.-]+\.(html|css|js|svg)$/.test(name)) return route.fallback()
    return route.fulfill({path:path.join(app, 'web', name)})
  })
  await page.addInitScript(({file, text}) => {
    const info = {root:'/Orbit', name:'Orbit', files:[file, 'app/src/main/java/com/demo/Other.java'], projects:'/Projects', key:'test'}
    const place = line => ({file:'Main.kt', dir:'com/demo', line, class:'com.demo.Main', method:'run', inlined:false})
    Object.assign(window, {calls:[], lists:[], runs:[], session:{active:false, seq:0, status:'ended', log:'', breakpoints:[]}, parked:0})
    // The test moves the session. A parked wait answers when it does.
    window.move = change => { session = {...session, ...change, seq:session.seq + 1} }
    window.place = place
    const snapshot = () => ({...session, breakpoints:(lists.at(-1)?.breakpoints || []).filter(b => b.enabled)
      .map(b => ({key:b.path + ':' + b.line, verified:b.line !== 9, note:''}))})
    window.bloodroid = {platform:'linux', async request(op, args) {
      if (op === 'info' || op === 'refresh') return info
      if (op === 'index' || op === 'analyze' || op === 'code') return {symbols:[], diagnostics:[], tokens:[]}
      if (op === 'devices') return {devices:[{serial:'phone', model:'Phone', state:'device'}], avds:[], errors:[], virtual:{state:'stopped'}}
      if (op === 'read') return {text:args.path === file ? text : 'class Other {}\n', revision:'1'}
      if (op === 'tools') return {java:true, kotlin:true}
      if (op === 'progress' || op === 'cancelDiagnostics') return {}
      if (op === 'diagnostics') return {path:args.path, revision:args.revision, diagnostics:[]}
      if (op === 'execute') {
        runs.push(args.action)
        if (args.action === 'debug' || args.action === 'attach') move({active:true, status:'running', log:'Attached to com.demo'})
        else move({active:false, status:'ended'})
        return {ok:true, log:'Started'}
      }
      if (op !== 'debug') throw Error('Unexpected call ' + op)
      const {key, command, ...rest} = args
      calls.push({command, ...rest})
      switch (command) {
        case 'breakpoints': lists.push(args.list); return snapshot()
        case 'state': return snapshot()
        case 'wait':
          parked++
          while (session.active && session.seq === args.seq) await new Promise(done => setTimeout(done, 15))
          parked--
          return snapshot()
        case 'exit': move({active:false, status:'ended'}); return snapshot()
        case 'pause': move({status:'stopped', reason:'pause', thread:'7', at:place(5)}); return snapshot()
        case 'resume': move({status:'running', at:null}); return snapshot()
        case 'step': move({status:'stopped', reason:'step', thread:'7', at:place(session.at.line + 1)}); return snapshot()
        case 'threads': return {current:'7', threads:[{id:'7', name:'main', status:'running', suspended:true},
          {id:'8', name:'worker', status:'waiting', suspended:true}]}
        case 'frames': return args.start ? {total:22, start:20, frames:[place(1), place(2)]} : {total:22, start:0,
          frames:[place(session.at.line), ...Array.from({length:19}, (_, i) => ({file:'Looper.java', dir:'android/os', line:i + 1, class:'android.os.Looper', method:'loop', inlined:false}))]}
        case 'locals': return {vars:[
          {name:'this', type:'com.demo.Main', value:'Main', kind:'object', ref:'40'},
          {name:'count', type:'int', value:String(args.frame ? 99 : 3), kind:'primitive'},
          {name:'label', type:'java.lang.String', value:'n3', kind:'string', ref:'41'}]}
        case 'children': return args.start ? {total:101, vars:[{name:'[100]', type:'int', value:'100', kind:'primitive'}]} :
          {total:101, vars:Array.from({length:100}, (_, i) => ({name:'[' + i + ']', type:'int', value:String(i), kind:'primitive'}))}
        case 'eval':
          if (args.compile) return {type:'int', value:'6', kind:'primitive'}
          if (args.expression.includes('->')) return {failed:'Lambdas need the compiler', complex:true}
          if (args.expression === 'nope') return {failed:'Unknown name nope'}
          return {type:'int', value:String(args.expression.length), kind:'primitive'}
      }
      throw Error('Unknown debug command')
    }}
  }, {file, text})
  await page.setViewportSize({width:1400, height:900})
  await page.goto('http://debug.test/index.html')
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'Ready')
  await page.waitForFunction(() => document.querySelector('#device').value === 'phone')
}
const commands = page => page.evaluate(() => calls.map(c => c.command))
const row = (page, line) => page.locator('.bs-num', {hasText:new RegExp('^' + line + '$')})
const gutter = (page, line, button = 'left') => row(page, line).click({position:{x:9, y:9}, button})
const tool = (page, name) => page.getByRole('button', {name, exact:false})
async function debug(page) {
  await page.click('[data-action=debug]')
  await page.click('#submit')
  await page.waitForFunction(() => parked === 1)
}

browserSuite('Debugger panel', browserTest => {
  browserTest('gutter breakpoints are sent with their classes, follow edits and persist', async page => {
    const loaded = () => page.evaluate(() => performance.getEntriesByType('resource').some(e => e.name.endsWith('/debugger.js')))
    await launch(page)
    // Nothing of the debugger is loaded until it is used.
    assert.equal(await loaded(), false)
    await gutter(page, 5)
    await page.waitForSelector('.bs-num.bs-bp')
    assert.equal(await loaded(), true)
    assert.equal(await row(page, 5).evaluate(el => el.className.includes('bs-bp')), true)
    let list = await page.evaluate(() => lists.at(-1))
    assert.deepEqual(list, {breakpoints:[{path:file, line:5, enabled:true, condition:'',
      classes:["com.demo.MainKt", "com.demo.Main"], inline:true}], caught:false, uncaught:true})

    // Clicking the number itself still selects the line.
    await row(page, 6).click({position:{x:40, y:9}})
    assert.equal(await page.locator('.bs-num.bs-bp').count(), 1)

    // A condition through the gutter menu.
    await gutter(page, 6, 'right')
    await page.fill('.dbg-pop input:not([type])', 'count > 2')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => lists.at(-1).breakpoints.length === 2)
    assert.equal(await row(page, 6).evaluate(el => el.classList.contains('bs-bp-cond')), true)
    list = await page.evaluate(() => lists.at(-1))
    assert.deepEqual(list.breakpoints.map(b => [b.line, b.condition]), [[5, ''], [6, 'count > 2']])

    // A new line above moves both. A line typed below does not.
    await page.focus('#editor textarea')
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => lists.at(-1).breakpoints[0].line === 6)
    assert.deepEqual((await page.evaluate(() => lists.at(-1))).breakpoints.map(b => b.line), [6, 7])
    assert.equal(await row(page, 7).evaluate(el => el.classList.contains('bs-bp-cond')), true)
    await page.keyboard.press('Control+z')
    await page.waitForFunction(() => lists.at(-1).breakpoints[0].line === 5)

    // The panel lists them. Disabling keeps the marker hollow.
    await page.click('[data-tool=Debug]')
    assert.deepEqual(await page.locator('.dbg-break').evaluateAll(rows => rows.map(r => r.textContent)), ['Main.kt:5Add condition', 'Main.kt:6if count > 2'])
    await page.locator('.dbg-break input').first().uncheck()
    await page.waitForFunction(() => lists.at(-1).breakpoints[0].enabled === false)
    assert.equal(await row(page, 5).evaluate(el => el.classList.contains('bs-bp-off')), true)
    await page.getByLabel('Caught exceptions', {exact:true}).check()
    await page.waitForFunction(() => lists.at(-1).caught === true)

    // Only source files take breakpoints. A second click removes one.
    await gutter(page, 6)
    await page.waitForFunction(() => lists.at(-1).breakpoints.length === 1)
    await page.reload()
    await page.waitForFunction(() => document.querySelector('#status').textContent === 'Ready')
    await page.waitForSelector('.bs-num.bs-bp-off')
    assert.equal(await page.locator('.bs-num.bs-bp').count(), 1)
  })

  browserTest('a session waits instead of polling and shows where the app paused', async page => {
    await launch(page)
    await gutter(page, 5)
    await gutter(page, 9)
    await debug(page)
    assert.deepEqual(await page.evaluate(() => runs), ['debug'])
    // The list reaches the session before the app starts.
    const order = await commands(page)
    assert.equal(order.includes('breakpoints'), true)
    assert.match(await page.locator('.dbg-state').textContent(), /Running/)
    // A line whose class is not loaded yet is drawn as pending.
    assert.equal(await row(page, 9).evaluate(el => el.classList.contains('bs-bp-pending')), true)
    const before = (await commands(page)).length
    await page.waitForTimeout(700)
    assert.equal((await commands(page)).length, before, 'an idle session makes no requests')
    assert.equal(await page.evaluate(() => parked), 1)

    await page.evaluate(() => move({status:'stopped', reason:'breakpoint', thread:'7', at:place(5)}))
    await page.waitForSelector('.bs-row.bs-exec')
    assert.equal(await page.locator('.bs-num.bs-exec').textContent(), '5')
    assert.match(await page.locator('.dbg-state').textContent(), /Breakpoint · Main\.kt:5 · run\(\)/)
    await page.waitForSelector('.dbg-frame')
    assert.equal(await page.locator('.dbg-frame').count(), 20)
    await page.waitForFunction(() => document.querySelectorAll('.dbg-pane .dbg-name').length >= 3)
    const names = () => page.locator('.dbg-pane:nth-child(2) .dbg-list .dbg-name').allTextContents()
    assert.deepEqual(await names(), ['this', 'count', 'label'])
    assert.equal(await page.locator('.dbg-string').first().textContent(), '"n3"')
    assert.deepEqual(await page.locator('.dbg-bar select option').allTextContents(), ['main · paused', 'worker · paused'])

    // One level per click, one page per request.
    await page.locator('.dbg-var.dbg-open').first().click()
    await page.waitForFunction(() => document.querySelectorAll('.dbg-pane:nth-child(2) .dbg-list .dbg-name').length === 103)
    await page.locator('.dbg-pane:nth-child(2) .dbg-more').click()
    await page.waitForFunction(() => document.querySelectorAll('.dbg-pane:nth-child(2) .dbg-list .dbg-name').length === 104)
    assert.deepEqual((await page.evaluate(() => calls.filter(c => c.command === 'children'))).map(c => [c.ref, c.start]), [['40', 0], ['40', 100]])
    await page.locator('.dbg-var.dbg-open').first().click()
    assert.equal((await names()).length, 3)

    // Frames page in. Another frame shows its own locals and line.
    await page.locator('.dbg-list .dbg-more').first().click()
    await page.waitForFunction(() => document.querySelectorAll('.dbg-frame').length === 22)
    await page.locator('.dbg-frame').nth(21).click()
    await page.waitForFunction(() => document.querySelector('.dbg-primitive')?.textContent === '99')
    assert.equal(await page.locator('.bs-num.bs-exec.bs-exec-frame').textContent(), '2')
    await page.locator('.dbg-frame').first().click()
    await page.waitForFunction(() => document.querySelector('.dbg-primitive')?.textContent === '3')

    // Evaluate natively. The compiler runs only when asked.
    await page.fill('[aria-label="Evaluate expression"]', 'count')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.querySelector('.dbg-console .dbg-value')?.textContent === '5')
    await page.fill('[aria-label="Evaluate expression"]', 'list.map { it -> 1 }')
    await page.keyboard.press('Enter')
    await page.waitForSelector('.dbg-compile')
    assert.equal((await page.evaluate(() => calls.filter(c => c.compile))).length, 0)
    await page.click('.dbg-compile')
    await page.waitForFunction(() => !document.querySelector('.dbg-compile'))
    assert.deepEqual((await page.evaluate(() => calls.filter(c => c.compile))).map(c => c.expression), ['list.map { it -> 1 }'])
    await page.fill('[aria-label="Add watch"]', 'nope')
    await page.keyboard.press('Enter')
    await page.waitForSelector('.dbg-watch .dbg-failed')
    assert.equal(await page.locator('.dbg-watch .dbg-failed').textContent(), 'Unknown name nope')

    // Stepping moves the line. Resume clears it.
    await tool(page, 'Step over').click()
    await page.waitForFunction(() => document.querySelector('.bs-num.bs-exec')?.textContent === '6')
    await page.keyboard.press('F8')
    await page.waitForFunction(() => document.querySelector('.bs-num.bs-exec')?.textContent === '7')
    await page.keyboard.press('F9')
    await page.waitForFunction(() => !document.querySelector('.bs-exec'))
    assert.match(await page.locator('.dbg-state').textContent(), /Running/)
    assert.equal(await page.locator('.dbg-frame').count(), 0)
    await tool(page, 'Pause').click()
    await page.waitForFunction(() => document.querySelector('.bs-num.bs-exec')?.textContent === '5')

    await tool(page, 'Stop debugging').click()
    await page.waitForFunction(() => /Not debugging/.test(document.querySelector('.dbg-state').textContent))
    assert.equal(await page.locator('.bs-exec').count(), 0)
    const after = (await commands(page)).length
    await page.waitForTimeout(500)
    assert.equal((await commands(page)).length, after, 'nothing runs after the session')
    assert.equal(await page.evaluate(() => parked), 0)

    await page.getByRole('button', {name:'Attach to running app'}).click()
    await page.waitForFunction(() => parked === 1)
    assert.deepEqual(await page.evaluate(() => runs), ['debug', 'attach'])
  })
})
