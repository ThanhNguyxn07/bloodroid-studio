// Simulated IPC replies control when a save, build or deployment finishes.
// The device worker's own Apply checks live in p23-deploy.test.cjs.
const assert = require('node:assert/strict')
const path = require('node:path')
const {browserSuite} = require('./browser.cjs')
const {app} = require('./session.cjs')

async function launch(page, devices = [{serial:'phone',model:'Phone',state:'device'}], platform = 'linux') {
  await page.route('http://apply.test/**', route => {
    const file = new URL(route.request().url()).pathname.slice(1)
    if (!/^[\w.-]+\.(html|css|js|svg)$/.test(file)) return route.fallback()
    return route.fulfill({path:path.join(app,'web',file)})
  })
  await page.addInitScript(({devices,platform}) => {
    let project = {name:'First',key:'first',root:'/First',files:['a.java','b.java']}, revision = 0
    let cancelCheck
    Object.assign(window, {devices, writes:[], runs:[], checks:[], hold:false, holdCheck:false, holdSave:false,
      reply:{ok:true,log:'Deployed'}, debugActive:true, tools:{java:true}})
    window.bloodroid = {platform, async request(op, args) {
      switch (op) {
        case 'open':
          project = {...project,name:'Other',key:'other',root:'/Other'}
          return project
        case 'info':
        case 'refresh': return project
        case 'read': return {text:'original\n',revision:'initial'}
        case 'analyze':
        case 'index':
        case 'code': return {tokens:[],diagnostics:[],symbols:[]}
        case 'tools': return tools
        case 'progress': return {}
        case 'cancelDiagnostics': return {ok:true}
        case 'diagnostics':
          checks.push(args.text)
          if (holdCheck) await new Promise((_, reject) => { cancelCheck = reject })
          return {path:args.path,revision:args.revision,diagnostics:[]}
        case 'devices': return {devices:window.devices,avds:[],errors:[],virtual:{state:'stopped'}}
        case 'debug':
          // The panel parks one request until the session changes.
          if (args.command === 'wait') while (debugActive) await new Promise(done => setTimeout(done, 20))
          return {active:debugActive,seq:1,status:debugActive?'running':'ended',log:'',breakpoints:[]}
        case 'save':
          if (window.saveError) throw Error(saveError)
          if (holdSave) await new Promise(resolve => { window.releaseSave = resolve })
          writes.push(args.path)
          return {revision:String(++revision)}
        case 'execute':
          runs.push(args)
          // The host cancels a running compiler check when a task starts.
          cancelCheck?.(Error('Diagnostics cancelled'))
          if (hold) await new Promise(resolve => { window.release = resolve })
          return reply
        default: throw Error('Unexpected request '+op)
      }
    }}
  }, {devices,platform})
  await page.goto('http://apply.test/index.html')
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'Ready')
  await page.waitForFunction(serial => document.querySelector('#device').value === serial, devices[0]?.serial || '')
}
const pressed = page => page.getAttribute('#applyOnSave','aria-pressed')
const actions = page => page.evaluate(() => runs.map(r => r.action))
const idle = (page, count) => page.waitForFunction(count =>
  runs.length === count && !document.body.classList.contains('busy'), count)
async function enable(page) {
  await page.click('#applyOnSave')
  await page.click('#submit')
  await page.waitForFunction(() => !document.querySelector('#dialog').open)
  assert.equal(await pressed(page),'true')
  await page.focus('#editor textarea')
}
async function edit(page, text = 'x') {
  await page.keyboard.type(text)
  await page.keyboard.press('Control+s')
}
// Let queued microtasks and timers run before checking that nothing started.
const settle = page => page.waitForTimeout(150)

browserSuite('Apply on save', browserTest => {
  browserTest('is off by default and requires a device and build trust', async page => {
    await launch(page, [])
    assert.equal(await pressed(page),'false')
    await page.click('#applyOnSave')
    assert.match(await page.textContent('#toast'),/Select a connected device/)
    assert.equal(await pressed(page),'false')
    await page.evaluate(() => { devices = [{serial:'phone',model:'Phone',state:'device'}] })
    await page.click('#showDevices')
    await page.waitForFunction(() => document.querySelector('#device').value === 'phone')

    await page.click('#applyOnSave')
    assert.match(await page.innerText('#fields'),/execute scripts in \/First/)
    await page.click('#cancel')
    assert.equal(await pressed(page),'false')
    await page.focus('#editor textarea')
    await edit(page)
    await page.waitForFunction(() => writes.length === 1)
    await settle(page)
    assert.deepEqual(await actions(page),[])
  })

  browserTest('applies only what was saved, and only when a file changed', async page => {
    await launch(page)
    await page.keyboard.type('unsaved')
    await page.locator('#list').getByText('b.java',{exact:true}).click()
    await page.waitForFunction(() => document.querySelector('#crumbs').textContent.includes('b.java'))
    await enable(page)
    assert.deepEqual(await actions(page),[])
    await edit(page)
    await idle(page,1)
    assert.deepEqual(await page.evaluate(() => runs.map(({action,serial,trust,key}) => ({action,serial,trust,key}))),
      [{action:'apply',serial:'phone',trust:true,key:'first'}])
    assert.deepEqual(await page.evaluate(() => writes),['b.java'])

    await page.keyboard.press('Control+s')
    await settle(page)
    assert.equal((await actions(page)).length,1)

    await page.click('#project')
    await page.click('#saveAll')
    await idle(page,2)
    assert.deepEqual(await page.evaluate(() => writes),['b.java','a.java'])

    await page.click('#applyOnSave')
    await page.focus('#editor textarea')
    await edit(page)
    await page.waitForFunction(() => writes.length === 3)
    await settle(page)
    assert.equal((await actions(page)).length,2)
  })

  browserTest('saves during a task share one follow-up, which turning it off cancels', async page => {
    await launch(page)
    await enable(page)
    await page.evaluate(() => { hold = true })
    await edit(page)
    await page.waitForFunction(() => runs.length === 1)
    for (const count of [2,3,4]) {
      await edit(page)
      await page.waitForFunction(count => writes.length === count, count)
    }
    assert.equal((await actions(page)).length,1)
    await page.evaluate(() => release())
    await page.waitForFunction(() => runs.length === 2)
    await page.evaluate(() => { hold = false; release() })
    await idle(page,2)
    await settle(page)
    assert.deepEqual(await actions(page),['apply','apply'])

    await page.evaluate(() => { hold = true })
    await edit(page)
    await page.waitForFunction(() => runs.length === 3)
    await edit(page)
    await page.waitForFunction(() => writes.length === 6)
    await page.click('#applyOnSave')
    await page.evaluate(() => release())
    await idle(page,3)
    await settle(page)
    assert.equal((await actions(page)).length,3)
  })

  browserTest('keeps the open panel on success and shows the build log on failure', async page => {
    await launch(page)
    await enable(page)
    await page.click('[data-tool=Problems]')
    await page.focus('#editor textarea')
    await edit(page)
    await idle(page,1)
    assert.equal(await page.textContent('#status'),'apply completed')
    assert.equal(await page.locator('[data-tool].active').getAttribute('data-tool'),'Problems')
    await page.evaluate(() => { reply = {ok:false,log:'a.java:1: error'} })
    await edit(page)
    await idle(page,2)
    assert.equal(await page.locator('[data-tool].active').getAttribute('data-tool'),'Build')
    assert.match(await page.innerText('#output'),/a\.java:1: error/)
    await settle(page)
    assert.equal((await actions(page)).length,2)

    // Studio reports a rejected save in the toast. Keep it out of pageerror.
    await page.evaluate(() => {
      addEventListener('unhandledrejection',event => event.preventDefault())
      saveError = 'Changed on disk'
    })
    await edit(page)
    await page.waitForFunction(() => /Changed on disk/.test(document.querySelector('#toast').textContent))
    await settle(page)
    assert.equal((await actions(page)).length,2)
  })

  browserTest('holds saves made while debugging until the session ends', async page => {
    await launch(page)
    await enable(page)
    const debug = async count => {
      await page.evaluate(() => { debugActive = true })
      await page.click('[data-action=debug]')
      await idle(page,count)
      await page.focus('#editor textarea')
      await edit(page)
      await page.waitForFunction(() => /when debugging ends/.test(document.querySelector('#status').textContent))
      await settle(page)
      assert.equal((await actions(page)).length,count)
    }
    await debug(1)
    await edit(page)
    await page.waitForFunction(() => writes.length === 2)
    await page.evaluate(() => { debugActive = false })
    await idle(page,2)
    await settle(page)
    assert.deepEqual(await actions(page),['debug','apply'])

    // Stop closes the app. A held save must not start it again.
    await debug(3)
    await page.click('[data-action=stop]')
    await idle(page,4)
    await settle(page)
    assert.deepEqual((await actions(page)).slice(2),['debug','stop'])

    // Turning the option off forgets the held save, even if it is turned on again.
    await debug(5)
    await page.click('#applyOnSave')
    await page.click('#applyOnSave')
    assert.equal(await pressed(page),'true')
    await page.evaluate(() => { debugActive = false })
    await page.waitForTimeout(600)
    assert.equal((await actions(page)).length,5)
  })

  browserTest('runs the editor compiler check after the build, not beside it', async page => {
    await launch(page)
    await enable(page)
    await page.evaluate(() => { hold = true })
    await edit(page)
    await page.waitForFunction(() => runs.length === 1)
    // The editor asks for a check 1,050 ms after the last edit.
    await page.waitForTimeout(1400)
    assert.deepEqual(await page.evaluate(() => checks),[])
    await page.evaluate(() => { hold = false; release() })
    await page.waitForFunction(() => checks.length === 1)
    assert.match(await page.evaluate(() => checks[0]),/^xoriginal/)

    // A build cancels a check that is already running. It starts again afterwards.
    await page.evaluate(() => { holdCheck = true })
    await page.keyboard.type('y')
    await page.waitForFunction(() => checks.length === 2)
    await page.evaluate(() => { holdCheck = false })
    await page.keyboard.press('Control+s')
    await idle(page,2)
    await page.waitForFunction(() => checks.length === 3)
    assert.equal(await page.evaluate(() => checks[2]),await page.evaluate(() => checks[1]))
    await page.waitForTimeout(1200)
    assert.equal(await page.evaluate(() => checks.length),3)
  })

  browserTest('does not report a build into a project opened meanwhile', async page => {
    await launch(page)
    await enable(page)
    // Studio blocks project changes during a build, but not a dialog that was
    // already open when the save finished and its Apply started.
    await page.evaluate(() => { hold = holdSave = true })
    await edit(page)
    await page.waitForFunction(() => window.releaseSave)
    await page.click('#project')
    await page.click('#openProject')
    await page.fill('input[name=root]','/Other')
    await page.evaluate(() => releaseSave())
    await page.waitForFunction(() => runs.length === 1)
    await page.click('#submit')
    await page.waitForFunction(() => document.title.startsWith('Other') &&
      document.querySelector('#status').textContent === 'Ready')
    await page.evaluate(() => { reply = {ok:false,log:'First failed'}; release() })
    await idle(page,1)
    await settle(page)
    assert.equal(await page.locator('[data-tool].active').count(),0)
    assert.equal(await page.textContent('#status'),'Ready')
    await page.click('[data-tool=Build]')
    assert.doesNotMatch(await page.innerText('#output'),/First failed/)
  })

  browserTest('opens setup on macOS when a failed build is missing tools', async page => {
    await launch(page,undefined,'darwin')
    await enable(page)
    const setup = () => page.evaluate(() => document.querySelector('#setup').open)
    await page.evaluate(() => { reply = {ok:false,log:'a.java:1: error'} })
    await edit(page)
    await idle(page,1)
    await settle(page)
    assert.equal(await setup(),false)
    await page.evaluate(() => { tools = {java:false} })
    await edit(page)
    await idle(page,2)
    await page.waitForFunction(() => document.querySelector('#setup').open)
  })

  browserTest('never picks a replacement device and turns off with the project', async page => {
    await launch(page)
    await enable(page)
    await page.evaluate(() => { devices = [{serial:'other',model:'Other',state:'device'}] })
    await page.click('#showDevices')
    await page.waitForFunction(() => document.querySelector('#device').value === '')
    await page.focus('#editor textarea')
    await edit(page)
    await page.waitForFunction(() => /Saved\. Select a connected device/.test(document.querySelector('#toast').textContent))
    await settle(page)
    assert.deepEqual(await actions(page),[])

    await page.click('#project')
    await page.click('#openProject')
    await page.fill('input[name=root]','/Other')
    await page.click('#submit')
    await page.waitForFunction(() => document.title.startsWith('Other') && !document.querySelector('#dialog').open)
    assert.equal(await pressed(page),'false')
  })
})
