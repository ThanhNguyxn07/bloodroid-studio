const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {session} = require('./session.cjs')

test('scoped workers reject stale keys and require explicit consent', t => {
  const {denied} = session(t,true)
  for (const op of ['wireless','profileSample']) {
    assert.match(denied(op,{key:'stale',trust:true}), /Project changed/)
  }
  for (const trust of [false,null,1,'true',undefined]) {
    for (const op of ['wireless']) {
      assert.match(denied(op,{trust}), /confirmation required/)
    }
    assert.match(denied('execute',{action:'apply',trust}), /trust this project/)
  }
  assert.match(denied('wireless',{trust:true,code:'9'.repeat(510)}), /Invalid wireless request/)
  assert.match(denied('profileSample',{serial:'@studio'}), /not ready/)
})

test('changing projects forgets the build receipt and keeps device-checked deployment records', t => {
  const {env,dir,call,denied} = session(t,true)
  const receipt = path.join(env.BS_SESSION,'artifact.json')
  // Deployment records persist in user data. Each one names its project and
  // is verified on the device before reuse, so a project switch leaves them.
  const record = path.join(env.BS_DATA,'deploy','phone~org.example.json')
  fs.mkdirSync(path.dirname(record))
  for (const file of [receipt,record]) fs.writeFileSync(file, '{}')
  denied('open',{root:'relative'})
  assert.ok(fs.existsSync(receipt))
  const root = path.join(dir,'Other app')
  fs.mkdirSync(root)
  call('open',{root})
  assert.equal(fs.existsSync(receipt),false)
  assert.equal(fs.readFileSync(record,'utf8'),'{}')
})

test('project token and Android navigation key are independent',t=>{
  const {call,denied,write,tools,env}=session(t,true)
  const events=path.join(tools,'events')
  const adb=write('platform-tools/adb',`#!/bin/sh
if [ "$1" = devices ]; then
  printf 'List of devices attached\\nphone device\\n'
else
  echo "$@" >> "${events}"
fi
`,env.BS_DATA)
  fs.chmodSync(adb,0o700)
  const input={serial:'phone',action:'key',keyCode:'KEYCODE_DPAD_DOWN'}
  assert.match(denied('screen',{...input,keyCode:'BAD'}),/Invalid Android key/)
  call('screen',input)
  assert.equal(fs.readFileSync(events,'utf8').trim(),'-s phone shell input keyevent KEYCODE_DPAD_DOWN')
})
