// Time real deployments to one connected device through the router, the way
// Electron drives it. Run only against a disposable emulator or test phone:
// every round uninstalls and reinstalls the benchmark package.
//
//   RUNS=5 node perf/deploy.cjs /path/to/checkout /path/to/scratch emulator-5554
//
// The checkout needs compiled workers in build/. PATH must provide adb, a JDK
// and Android build tools. BIG=<MiB> adds an incompressible asset of that size.
// LANGUAGE=kotlin KOTLIN=<toolchain dir> measures the Kotlin starter instead.
// QUIET=<load> waits before each round, up to QUIET_WAIT seconds, until the
// one-minute load average is below that value. Each round records its load.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync, execFileSync } = require('node:child_process')
const { stats } = require('./common.cjs')

const [app, scratch, serial] = process.argv.slice(2).map((v, i) => i < 2 ? path.resolve(v) : v)
assert.ok(app && scratch && serial, 'usage: deploy.cjs <checkout> <scratch> <serial>')
const runs = Number(process.env.RUNS || 5)
const big = Number(process.env.BIG || 0)
const language = process.env.LANGUAGE || 'java'
const pkg = 'com.example.deploybench'
const realAdb = execFileSync('/bin/sh', ['-c', 'command -v adb'], { encoding: 'utf8' }).trim()

fs.rmSync(scratch, { recursive: true, force: true })
const home = path.join(scratch, 'home')
const trace = path.join(scratch, 'adb.trace')
const project = path.join(scratch, 'Bench')
const data = path.join(home, 'data', 'bloodroid-studio')
// Studio prefers its managed Platform Tools. This stand-in records each ADB
// call and its duration, then runs the real client unchanged.
const shim = path.join(data, 'platform-tools')
fs.mkdirSync(shim, { recursive: true, mode: 0o700 })
fs.writeFileSync(path.join(shim, 'adb'), `#!/bin/sh
s=$(date +%s%N)
'${realAdb}' "$@"
rc=$?
printf '%s %s\\n' "$(( ($(date +%s%N) - s) / 1000000 ))" "$*" >> '${trace}'
exit $rc
`, { mode: 0o700 })
// KOTLIN=<dir> supplies an already verified Kotlin 2.1.21 toolchain for LANGUAGE=kotlin.
if (process.env.KOTLIN) fs.cpSync(process.env.KOTLIN, path.join(data, 'kotlin/2.1.21'), { recursive: true })
const env = { ...process.env, HOME: home, XDG_DATA_HOME: path.join(home, 'data'),
  XDG_CONFIG_HOME: path.join(home, 'config'), BS_OS: 'linux', BS_ARCH: process.arch,
  BS_DATA: data, BS_APP: app, BS_BIN: path.join(app, 'build') }

let key, sessions = 0
function newSession() {
  // Electron creates a fresh private session per launch and deletes it on quit.
  if (env.BS_SESSION) { request('shutdown'); fs.rmSync(env.BS_SESSION, { recursive: true, force: true }) }
  env.BS_SESSION = path.join(scratch, 'session-' + ++sessions)
  fs.mkdirSync(env.BS_SESSION, { mode: 0o700 })
  key = undefined
}
function request(op, fields = {}, launch = []) {
  const start = performance.now()
  // GNU time reports the largest resident set of any process in the request.
  const rss = path.join(scratch, 'rss')
  const result = spawnSync('/usr/bin/time', ['-f', '%M', '-o', rss, path.join(env.BS_BIN, 'router'), op, ...launch], {
    cwd: app, env, input: JSON.stringify({ key, ...fields }), encoding: 'utf8', timeout: 900000,
    maxBuffer: 64 * 1024 * 1024 })
  const ms = performance.now() - start
  assert.ifError(result.error)
  assert.equal(result.status, 0, op + ' ' + result.stderr)
  const response = JSON.parse(result.stdout)
  assert.equal(response.error, undefined, op + ': ' + response.error)
  if (response.key) key = response.key
  return { ...response, ms, rssKiB: Number(fs.readFileSync(rss, 'utf8').trim().split('\n').pop()) }
}
const adb = (...args) => spawnSync(realAdb, ['-s', serial, ...args], { encoding: 'utf8', timeout: 120000 })
const shell = (...args) => adb('shell', ...args).stdout.trim()

function deploy(action) {
  fs.writeFileSync(trace, '')
  const r = request('execute', { action, serial, trust: true })
  assert.equal(r.ok, true, r.log)
  const calls = fs.readFileSync(trace, 'utf8').split('\n').filter(Boolean)
  const number = pattern => { const m = r.log.match(pattern); return m ? Number(m[1]) : 0 }
  const pid = shell('pidof', pkg)
  assert.match(pid, /^\d+$/, 'app is not running after ' + action + '\n' + r.log)
  // Deployment is the request minus the builder's own total.
  const build = number(/BloodForge total · (\d+) ms/)
  return { total: r.ms, build, deploy: r.ms - build, adbMs: calls.reduce((n, c) => n + Number(c.split(' ')[0]), 0),
    install: number(/Install · (\d+) ms/), launch: number(/Launch · (\d+) ms/),
    installs: calls.filter(c => / install(-multiple)? /.test(c)).length, adbCalls: calls.length, calls,
    hostMiB: r.rssKiB / 1024, pid, log: r.log }
}
function appPss() {
  const m = adb('shell', 'dumpsys', 'meminfo', pkg).stdout.match(/TOTAL PSS:\s+(\d+)/) ||
    adb('shell', 'dumpsys', 'meminfo', pkg).stdout.match(/TOTAL\s+(\d+)/)
  return m ? Number(m[1]) / 1024 : NaN
}

const source = language === 'kotlin' ? 'app/src/main/java/com/example/deploybench/MainActivity.kt'
  : 'app/src/main/java/com/example/deploybench/MainActivity.java'
const strings = 'app/src/main/res/values/strings.xml'
const file = name => path.join(project, name)
let edits = 0
function editString() {
  const text = fs.readFileSync(file(strings), 'utf8')
  const next = text.replace(/(<string name="app_name">)[^<]*/, '$1Bench ' + ++edits)
  assert.notEqual(next, text)
  fs.writeFileSync(file(strings), next)
}
function editCode() {
  const text = fs.readFileSync(file(source), 'utf8')
  // A new private constant changes classes.dex and no resource.
  const stamp = language === 'kotlin' ? `private val benchEdit = ${++edits}\n` : `    private static final int BENCH_EDIT = ${++edits};\n`
  const cleaned = text.replace(/^.*(?:benchEdit|BENCH_EDIT).*\n/m, '')
  const at = language === 'kotlin' ? cleaned.indexOf('class ') : cleaned.indexOf('{', cleaned.indexOf('class ')) + 2
  fs.writeFileSync(file(source), cleaned.slice(0, at) + stamp + cleaned.slice(at))
}

newSession()
request('info')
request('create', { root: project, language, name: 'Bench', package: pkg })
if (big) {
  const { randomBytes } = require('node:crypto')
  fs.mkdirSync(file('app/src/main/assets'), { recursive: true })
  fs.writeFileSync(file('app/src/main/assets/blob.bin'), randomBytes(big * 1024 * 1024))
}
const api = shell('getprop', 'ro.build.version.sdk')
const samples = {}
const add = (name, r) => { (samples[name] ||= []).push(r); process.stderr.write(
  `${name}: total ${r.total.toFixed(0)} deploy ${r.deploy.toFixed(0)} install ${r.install} launch ${r.launch} installs ${r.installs} adb ${r.adbCalls}\n`) }
const load = () => Number(fs.readFileSync('/proc/loadavg', 'utf8').split(' ')[0])
const loads = []
function quiet() {
  const limit = Number(process.env.QUIET || 0)
  const end = Date.now() + Number(process.env.QUIET_WAIT || 120) * 1000
  while (limit && load() >= limit && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000)
  loads.push(load())
}

for (let round = 0; round < runs; round++) {
  quiet()
  adb('uninstall', pkg)
  newSession(); request('info', {}, [project])
  if (!key) request('open', { root: project })
  editString()
  add('first install (run)', deploy('run'))
  add('unchanged, app running (apply)', deploy('apply'))
  add('unchanged (run)', deploy('run'))
  editCode()
  add('code-only change (apply)', deploy('apply'))
  editString()
  add('resource-only change (apply)', deploy('apply'))
  const pss = appPss()
  // Quit and reopen Studio: the private session is gone, user data remains.
  newSession(); request('info', {}, [project])
  if (!key) request('open', { root: project })
  add('first deploy after restart, unchanged (run)', deploy('run'))
  add('first deploy after restart, unchanged (apply)', deploy('apply'))
  samples.pss = (samples.pss || []).concat(pss)
}
request('shutdown')
const apk = file('app/build/outputs/apk/debug/app-debug.apk')
const report = { app, serial, api: Number(api), adb: execFileSync(realAdb, ['version'], { encoding: 'utf8' }).split('\n')[1],
  language, apkBytes: fs.statSync(apk).size, runs, loads, scenarios: {} }
for (const [name, list] of Object.entries(samples)) {
  if (name === 'pss') { report.appPssMiB = stats(list); continue }
  report.scenarios[name] = { total: stats(list.map(r => r.total)), build: stats(list.map(r => r.build)),
    deploy: stats(list.map(r => r.deploy)), adbMs: stats(list.map(r => r.adbMs)), install: stats(list.map(r => r.install)),
    launch: stats(list.map(r => r.launch)), installs: list.map(r => r.installs), adbCalls: list.map(r => r.adbCalls),
    hostPeakMiB: stats(list.map(r => r.hostMiB)), lastLog: list.at(-1).log.split('\n'), lastCalls: list.at(-1).calls }
}
console.log(JSON.stringify(report, null, 1))
