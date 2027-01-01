// Times the module-graph build of the four-module fixture, or of a project
// with the same layout: clean, unchanged, a string edit, a method body edit
// in a leaf module, an edit in the app and an ABI change in a leaf module.
// Reports wall time and the peak resident memory of the whole process tree
// (builder, workers, compilers, D8, build helper). Needs the environment of
// BS_GRAPH_APK=1 in tests/forge-graph.test.cjs.
//
//   node perf/forge/graph.cjs OUT_DIR [ROUNDS] [PROJECT]
const fs = require('fs'), cp = require('child_process'), path = require('path'), crypto = require('crypto')
const [out, roundsArg, sample] = process.argv.slice(2)
const repo = path.resolve(__dirname, '../..')
const bin = process.env.BS_BIN || repo + '/build'
const rounds = +(roundsArg || 3)
const project = out + '/project', data = out + '/data', scratch = out + '/scratch'
fs.mkdirSync(out, { recursive: true })
fs.rmSync(project, { recursive: true, force: true })
if (sample) fs.cpSync(sample, project, { recursive: true, filter: s => !/\/build$/.test(s) })
else for (const [name, text] of Object.entries(require('../../tests/graph-fixture.cjs').files)) {
  fs.mkdirSync(path.dirname(project + '/' + name), { recursive: true })
  fs.writeFileSync(project + '/' + name, text)
}
for (const dir of [data, scratch + '/session', scratch + '/home']) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
const tag = 'graph-' + process.pid
const env = { ...process.env, BS_APP: repo, BS_BIN: bin, BS_PROJECT: project, BS_KEY: 'bench', BS_OS: 'linux',
  BS_SESSION: scratch + '/session', BS_DATA: data, HOME: scratch + '/home', BENCH_TAG: tag }
const read = p => fs.readFileSync(p, 'utf8')
const edit = (file, from, to) => { const p = project + '/' + file, t = read(p); if (!t.includes(from)) throw new Error('no ' + from + ' in ' + file); fs.writeFileSync(p, t.replace(from, to)) }
function sample_rss() {
  let total = 0
  for (const id of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(id)) continue
    try {
      if (!read('/proc/' + id + '/environ').split('\0').includes('BENCH_TAG=' + tag)) continue
      const t = read('/proc/' + id + '/stat'), a = t.slice(t.lastIndexOf(')') + 2).split(' ')
      total += +a[21] * 4
    } catch {}
  }
  return total / 1024
}
async function build(stage, round, expect) {
  let peak = 0
  const start = performance.now()
  const child = cp.spawn(bin + '/builder', ['build'], { env, cwd: repo })
  let output = ''
  child.stdout.on('data', d => output += d)
  child.stdin.end('{"trust":true}')
  const tick = setInterval(() => { peak = Math.max(peak, sample_rss()) }, 25)
  await new Promise(r => child.on('close', r))
  const ms = performance.now() - start
  clearInterval(tick)
  const resp = JSON.parse(output)
  if (!resp.ok) throw new Error(stage + ': ' + resp.log)
  if (expect && !expect.test(resp.log)) throw new Error(stage + ' expected ' + expect + '\n' + resp.log)
  const apk = fs.readFileSync(resp.apk)
  if (crypto.createHash('sha256').update(apk).digest('hex') !== resp.sha256) throw new Error('digest')
  const jobs = (resp.log.match(/at most (\d+) at once \((\d+) cores, (\d+) MiB/) || []).slice(1).join('/')
  const row = { stage, round, ms: Math.round(ms), peakMiB: Math.round(peak), jobs, built: (resp.log.match(/(\d+) of \d+ nodes built/) || [])[1] }
  console.log(JSON.stringify(row))
  return { ...row, log: resp.log }
}
const clean = () => { for (const d of ['forge-res', 'project-model']) fs.rmSync(data + '/' + d, { recursive: true, force: true }); for (const d of fs.existsSync(data + '/forge-graph') ? fs.readdirSync(data + '/forge-graph') : []) if (d !== 'cds') fs.rmSync(data + '/forge-graph/' + d, { recursive: true, force: true }); fs.rmSync(project + '/app/build', { recursive: true, force: true }) }
;(async () => {
  const rows = []
  // Fill the dependency caches outside the timer.
  await build('warm', 0)
  for (let r = 1; r <= rounds; r++) {
    clean()
    rows.push(await build('clean', r, /6 of 6 nodes built/))
    rows.push(await build('unchanged', r, /APK cache hit/))
    edit('feature/src/main/res/values/strings.xml', '>Feature', '>Feature ' + r)
    rows.push(await build('string', r, /0 of 6 nodes built/))
    edit('core/src/main/java/com/example/core/Store.java', '+ VERSION', '+ ' + r + ' + VERSION')
    rows.push(await build('leaf body', r, /1 of 6 nodes built, 1 kept/))
    edit('app/src/main/java/com/example/multi/MainActivity.kt', '"Resume', '"Resume' + r)
    rows.push(await build('app body', r, /1 of 6 nodes built/))
    edit('util/src/main/java/com/example/util/Words.kt', 'fun shout(text: String', 'fun shout(text: String, extra' + r + ': Int = 0')
    rows.push(await build('leaf ABI', r, /3 of 6 nodes built/))
  }
  const med = a => { a = [...a].sort((x, y) => x - y); return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2 }
  const summary = {}
  for (const stage of ['clean', 'unchanged', 'string', 'leaf body', 'app body', 'leaf ABI']) {
    const s = rows.filter(r => r.stage === stage)
    summary[stage] = { ms: med(s.map(r => r.ms)), peakMiB: med(s.map(r => r.peakMiB)), jobs: s[0].jobs }
  }
  fs.writeFileSync(out + '/rows.json', JSON.stringify(rows, null, 1))
  fs.writeFileSync(out + '/summary.json', JSON.stringify(summary, null, 1))
  console.log(JSON.stringify(summary, null, 1))
})().catch(e => { console.error(e); process.exitCode = 1 })
