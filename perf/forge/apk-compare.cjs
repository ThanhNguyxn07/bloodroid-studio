// Compares the debug APK of a module-graph build with Gradle's for the same
// sources: packaged files, classes in DEX, the merged manifest and the
// resource table. Needs aapt, aapt2, dexdump and unzip on PATH.
//
//   node perf/forge/apk-compare.cjs OUR.apk GRADLE.apk
const {execFileSync} = require('node:child_process')
const run = (cmd, ...args) => execFileSync(cmd, args, {maxBuffer:1 << 30}).toString('latin1')

function describe(apk) {
  const names = run('unzip', '-Z1', apk).split('\n').filter(Boolean)
  const classes = new Set()
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apk-compare-'))
  for (const name of names.filter(n => /^classes\d*\.dex$/.test(n))) {
    const file = path.join(dir, name)
    fs.writeFileSync(file, execFileSync('unzip', ['-p', apk, name], {maxBuffer:1 << 30}))
    for (const m of run('dexdump', file).matchAll(/Class descriptor\s+: '([^']+)'/g)) classes.add(m[1])
  }
  fs.rmSync(dir, {recursive:true})
  // Signature files and DEX names differ by design, and D8 names its own helper classes.
  const files = new Set(names.filter(n => !/^classes\d*\.dex$/.test(n) && !/^META-INF\/[^/]*\.(SF|RSA|MF)$/.test(n)))
  const manifest = run('aapt', 'dump', 'xmltree', apk, 'AndroidManifest.xml').replace(/\(line=\d+\)/g, '')
  const table = run('aapt2', 'dump', 'resources', apk).split('\n').filter(l => /^\s+resource 0x/.test(l)).map(l => l.trim()).sort()
  return {files, classes, manifest, table, dex:names.filter(n => /^classes\d*\.dex$/.test(n)).length}
}

const minus = (a, b) => [...a].filter(x => !b.has(x)).sort()
const synthetic = name => /\$\$ExternalSynthetic|\$r8\$|-\$\$Lambda/.test(name)
const [ours, gradle] = process.argv.slice(2).map(describe)
let different = 0
function report(label, left, right) {
  console.log(`${label}: ${left.length} only in ours, ${right.length} only in Gradle's`)
  for (const item of left.slice(0, 20)) console.log('  + ' + item)
  for (const item of right.slice(0, 20)) console.log('  - ' + item)
  different += left.length + right.length
}
console.log(`DEX files: ours ${ours.dex}, Gradle ${gradle.dex}. Classes: ours ${ours.classes.size}, Gradle ${gradle.classes.size}`)
report('Classes', minus(ours.classes, gradle.classes).filter(n => !synthetic(n)), minus(gradle.classes, ours.classes).filter(n => !synthetic(n)))
report('Packaged files', minus(ours.files, gradle.files), minus(gradle.files, ours.files))
report('Resources', minus(new Set(ours.table), new Set(gradle.table)), minus(new Set(gradle.table), new Set(ours.table)))
const same = ours.manifest === gradle.manifest
console.log('Merged manifest: ' + (same ? 'identical' : 'different'))
if (!same) {
  const a = ours.manifest.split('\n'), b = new Set(gradle.manifest.split('\n'))
  for (const line of a.filter(l => !b.has(l)).slice(0, 12)) console.log('  + ' + line.trim())
  const c = new Set(a)
  for (const line of gradle.manifest.split('\n').filter(l => !c.has(l)).slice(0, 12)) console.log('  - ' + line.trim())
  different++
}
process.exitCode = different ? 1 : 0
