#!/usr/bin/env node
// Times the native project model reader and compares it with a Gradle export.
// node perf/model.cjs <project>             read time, peak memory, native and import counts
// node perf/model.cjs <project> --gradle    also run Gradle once and diff every project
// BS_BIN selects the worker build. BS_DATA keeps the Gradle export between runs.
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

// Reader state is not part of the model. Dependency order is not significant.
function canonical(m) {
  const { status, reasons, ...rest } = m
  const key = d => JSON.stringify(d, Object.keys(d).sort())
  return { ...rest, dependencies: [...(m.dependencies || [])].sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0) }
}

function differences(a, b, at = '', out = []) {
  const plain = v => v && typeof v === 'object' && !Array.isArray(v)
  if (plain(a) && plain(b)) {
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      if (!(k in a)) out.push([at + '.' + k, undefined, b[k]])
      else if (!(k in b)) out.push([at + '.' + k, a[k], undefined])
      else differences(a[k], b[k], at + '.' + k, out)
    }
  } else if (Array.isArray(a) && Array.isArray(b)) {
    const text = v => JSON.stringify(v, plain(v) ? Object.keys(v).sort() : undefined)
    const left = a.map(text), right = b.map(text)
    const before = out.length
    for (const x of left) if (!right.includes(x)) out.push([at + '[]', JSON.parse(x), undefined])
    for (const x of right) if (!left.includes(x)) out.push([at + '[]', undefined, JSON.parse(x)])
    if (out.length === before && left.join() !== right.join()) out.push([at, 'order', 'order'])
  } else if (a !== b) out.push([at, a, b])
  return out
}

function worker(bin, op, env, input, timeout) {
  // /usr/bin/time reports the peak resident set of the worker itself.
  const timed = fs.existsSync('/usr/bin/time')
  const file = path.join(env.BS_DATA, 'rss')
  const start = process.hrtime.bigint()
  const run = timed
    ? spawnSync('/usr/bin/time', ['-f', '%M', '-o', file, path.join(bin, 'model'), op], { env, input, encoding: 'utf8', timeout, maxBuffer: 1 << 28 })
    : spawnSync(path.join(bin, 'model'), [op], { env, input, encoding: 'utf8', timeout, maxBuffer: 1 << 28 })
  const ms = Number(process.hrtime.bigint() - start) / 1e6
  if (run.status !== 0) throw new Error(run.stderr || 'model worker failed')
  return { result: JSON.parse(run.stdout), ms, kib: timed ? Number(fs.readFileSync(file, 'utf8').trim().split('\n').pop()) : null }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[sorted.length >> 1]
}

function main() {
  const args = process.argv.slice(2)
  const gradle = args.includes('--gradle')
  const verbose = args.includes('--verbose')
  const target = args.find(a => !a.startsWith('--'))
  if (!target) { console.error('usage: node perf/model.cjs <project> [--gradle] [--verbose]'); process.exit(2) }
  const root = fs.realpathSync(target)
  const app = path.resolve(__dirname, '..')
  const bin = process.env.BS_BIN || path.join(app, 'build')
  const runs = Number(process.env.RUNS || 11)
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'model-perf-'))
  const data = process.env.BS_DATA || path.join(scratch, 'data')
  const base = { PATH: process.env.PATH, HOME: process.env.HOME, BS_BIN: bin, BS_APP: app, BS_PROJECT: root }
  for (const name of ['JAVA_HOME', 'ANDROID_HOME', 'GRADLE_USER_HOME', 'BS_GRADLE']) if (process.env[name]) base[name] = process.env[name]
  try {
    const cold = [], warm = []
    let native, peak = 0
    for (let i = 0; i < runs; i++) {
      const fresh = path.join(scratch, 'run' + i)
      fs.mkdirSync(fresh)
      const first = worker(bin, 'read', { ...base, BS_DATA: fresh }, '{"full":true}', 120000)
      const again = worker(bin, 'read', { ...base, BS_DATA: fresh }, '{}', 120000)
      if (first.result.cached || !again.result.cached) throw new Error('cache did not behave as expected')
      cold.push(first.ms); warm.push(again.ms); peak = Math.max(peak, first.kib || 0)
      native = first.result
    }
    const report = { project: path.basename(root), projects: native.modules.length, native: native.native, needsImport: native.needsImport,
      readMs: +median(cold).toFixed(1), cachedMs: +median(warm).toFixed(1), peakMiB: +(peak / 1024).toFixed(1), reason: native.reason }
    if (gradle) {
      fs.mkdirSync(data, { recursive: true })
      const done = worker(bin, 'import', { ...base, BS_DATA: data }, '{"trust":true,"compare":true}', 1560000)
      if (!done.result.ok) throw new Error(done.result.log)
      const dir = path.join(data, 'project-model')
      const file = fs.readdirSync(dir).filter(name => name.endsWith('.gradle.json'))
        .find(name => JSON.parse(fs.readFileSync(path.join(dir, name.replace(/\.gradle\.json$/, '.json')), 'utf8')).root === root)
      const exported = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))
      const byPath = new Map(exported.modules.map(m => [m.path, m]))
      report.gradle = exported.gradle
      report.gradleMs = Math.round(done.ms)
      report.identical = 0; report.different = 0; report.importDifferent = 0
      for (const m of native.modules) {
        const other = byPath.get(m.path)
        const found = other ? differences(canonical(m), canonical(other)) : [['', 'present', undefined]]
        if (m.status === 'native') found.length ? report.different++ : report.identical++
        else if (found.length) report.importDifferent++
        if (found.length && (m.status === 'native' || verbose)) {
          console.log(`${m.path} [${m.status}] ${found.length} differences`)
          for (const [at, a, b] of found.slice(0, 12)) console.log('  ' + at, '| native:', JSON.stringify(a), '| gradle:', JSON.stringify(b))
        }
      }
      report.gradleOnly = exported.modules.filter(m => !native.modules.some(n => n.path === m.path)).map(m => m.path)
    }
    console.log(JSON.stringify(report))
    if (report.different) process.exitCode = 1
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
}

module.exports = { canonical, differences }
if (require.main === module) main()
