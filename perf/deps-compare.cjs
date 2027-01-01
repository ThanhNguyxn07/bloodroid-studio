// Compare `build/deps graph` output with Gradle's resolved classpaths from
// perf/deps-dump.init.gradle. Usage:
//   node perf/deps-compare.cjs result.json runtime.txt compile.txt
const fs = require('node:fs')

function compare(result, runtimeText, compileText) {
  const read = text => new Map(text.split('\n').filter(Boolean).map(line => {
    const [id, variants = '', files = ''] = line.split('\t')
    return [id, { variants, files }]
  }))
  const report = {}
  for (const [name, text, key] of [['runtime', runtimeText, 'runtime'], ['compile', compileText, 'compile']]) {
    const gradle = read(text)
    const ours = new Map(result.components.filter(c => c[key]).map(c => [c.id, c]))
    const versions = map => new Map([...map.keys()].map(id => [id.split(':').slice(0, 2).join(':'), id.split(':')[2]]))
    const g = versions(gradle), o = versions(ours)
    const missing = [...g.keys()].filter(ga => !o.has(ga)).map(ga => `${ga}:${g.get(ga)}`)
    const extra = [...o.keys()].filter(ga => !g.has(ga)).map(ga => `${ga}:${o.get(ga)}`)
    const different = [...g.keys()].filter(ga => o.has(ga) && o.get(ga) !== g.get(ga))
      .map(ga => `${ga} gradle ${g.get(ga)} ours ${o.get(ga)}`)
    // Same component: did both pick the same kind of artifact?
    const artifacts = []
    for (const [id, entry] of gradle) {
      const mine = ours.get(id)
      if (!mine || !entry.files) continue
      // A variant published in another module has no file of its own here.
      if (mine.kind === 'none' && /-published$/.test(entry.variants)) continue
      const kind = entry.files.split(',').some(f => f.endsWith('.aar')) ? 'aar' : entry.files.split(',').some(f => f.endsWith('.jar')) ? 'jar' : 'none'
      if (mine.kind !== kind) artifacts.push(`${id} gradle ${kind} (${entry.files}) ours ${mine.kind}`)
    }
    report[name] = { gradle: gradle.size, ours: ours.size, same: [...g.keys()].filter(ga => o.get(ga) === g.get(ga)).length,
      missing, extra, different, artifacts }
  }
  return report
}

if (require.main === module) {
  const [result, runtime, compile] = process.argv.slice(2, 5).map(file => fs.readFileSync(file, 'utf8'))
  const parsed = JSON.parse(result)
  if (!parsed.ok) { console.error(parsed.error); process.exit(1) }
  const report = compare(parsed, runtime, compile)
  for (const [name, r] of Object.entries(report)) {
    console.log(`${name}: gradle ${r.gradle}, ours ${r.ours}, identical ${r.same}, missing ${r.missing.length}, extra ${r.extra.length}, version differs ${r.different.length}, artifact differs ${r.artifacts.length}`)
    for (const key of ['missing', 'extra', 'different', 'artifacts']) for (const line of r[key]) console.log(`  ${key}: ${line}`)
  }
  console.log('stats', JSON.stringify(parsed.stats))
}
module.exports = { compare }
