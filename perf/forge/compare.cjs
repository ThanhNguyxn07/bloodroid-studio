// Compares the output of `builder resources` with what Gradle produced for
// the same app variant. Every section prints its counts, and the process
// exits with 1 when any section differs.
//
//   node perf/forge/compare.cjs OUR_OUT GRADLE_OUT [--superset-r] [--classes]
//
// OUR_OUT    resources.ap_, R.txt, AndroidManifest.xml and gen/ from the builder
// GRADLE_OUT linked.ap_, R.txt, merged-manifest.xml and R.jar saved from Gradle
// --classes     compare only R.txt and the R classes
// --superset-r  with transitive R classes our module classes carry every
//               symbol, so Gradle's fields only have to be a subset of ours
const fs = require('node:fs')
const path = require('node:path')
const {execFileSync} = require('node:child_process')

const [ours, theirs, ...flags] = process.argv.slice(2)
const superset = flags.includes('--superset-r')
const quick = flags.includes('--classes')
const aapt2 = process.env.AAPT2 || 'aapt2'
const run = (cmd, args) => execFileSync(cmd, args, {maxBuffer:1 << 30, encoding:'utf8'})
let failed = false

function report(title, same, detail) {
  console.log((same ? 'same      ' : 'DIFFERENT ') + title + (detail ? '  ' + detail : ''))
  if (!same) failed = true
}

function sample(list, count = 5) {
  return list.slice(0, count).map(line => '\n    ' + line).join('') + (list.length > count ? '\n    …' : '')
}

function diff(a, b) {
  const left = new Set(a), right = new Set(b)
  return {missing:b.filter(x => !left.has(x)), extra:a.filter(x => !right.has(x))}
}

// 1. The symbol table with final IDs.
{
  const lines = file => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
  const a = lines(path.join(ours, 'R.txt')), b = lines(path.join(theirs, 'R.txt'))
  const d = diff(a, b)
  report('R.txt', !d.missing.length && !d.extra.length,
    `${b.length} symbols, ${d.missing.length} missing, ${d.extra.length} extra` + sample([...d.missing.map(x => '- ' + x), ...d.extra.map(x => '+ ' + x)]))
}

// 2. Every value of every configuration in resources.arsc.
function table(apk) {
  const out = new Map()
  let name = ''
  for (const line of run(aapt2, ['dump', 'resources', apk]).split('\n')) {
    const text = line.trim()
    if (!text || text.startsWith('Binary APK') || text.startsWith('Package ') || text.startsWith('type ')) continue
    const head = /^resource (0x[0-9a-f]+) (\S+)/.exec(text)
    if (head) { name = head[1] + ' ' + head[2]; out.set(name, [text.replace(head[0], '').trim()]) }
    else out.get(name).push(text)
  }
  return out
}
if (!quick) {
  const a = table(path.join(ours, 'resources.ap_')), b = table(path.join(theirs, 'linked.ap_'))
  // Gradle compiles values with its own compiler, which keeps enum and flag
  // names in source order. aapt2 sorts them. The set of names is what counts.
  const changed = []
  let reordered = 0
  for (const [name, values] of b) {
    const mine = a.get(name)
    if (!mine) changed.push('- ' + name)
    else if (mine.join('\n') !== values.join('\n')) {
      if (/ attr\//.test(name) && [...mine].sort().join('\n') === [...values].sort().join('\n')) reordered++
      else changed.push('~ ' + name)
    }
  }
  for (const name of a.keys()) if (!b.has(name)) changed.push('+ ' + name)
  report('resources.arsc values', !changed.length, `${b.size} resources, ${changed.length} differ` +
    (reordered ? `, ${reordered} attributes list the same names in another order` : '') + sample(changed))
}

// 3. The files inside the package, by name and by content checksum.
function entries(apk) {
  const out = new Map()
  for (const line of run('unzip', ['-v', apk]).split('\n')) {
    const m = /^\s*(\d+)\s+\S+\s+\d+\s+\S+\s+\S+\s+\S+\s+([0-9a-f]{8})\s+(.*)$/.exec(line)
    if (m) out.set(m[3], m[1] + ' ' + m[2])
  }
  return out
}
if (!quick) {
  const a = entries(path.join(ours, 'resources.ap_')), b = entries(path.join(theirs, 'linked.ap_'))
  // Compiled XML records source line numbers, and Gradle's compiler counts
  // them differently. Such files are compared as trees without the numbers.
  const tree = (apk, name) => run(aapt2, ['dump', 'xmltree', '--file', name, apk]).replace(/ ?\(line=\d+\)/g, '')
  const changed = []
  let lines = 0
  for (const [name, sum] of b) {
    if (name === 'resources.arsc' || name === 'AndroidManifest.xml') continue
    if (!a.has(name)) changed.push('- ' + name)
    else if (a.get(name) !== sum) {
      if (name.endsWith('.xml') && tree(path.join(ours, 'resources.ap_'), name) === tree(path.join(theirs, 'linked.ap_'), name)) lines++
      else changed.push('~ ' + name)
    }
  }
  for (const name of a.keys()) if (!b.has(name)) changed.push('+ ' + name)
  report('packaged files', !changed.length, `${b.size} files, ${changed.length} differ` +
    (lines ? `, ${lines} XML files equal apart from line numbers` : '') + sample(changed))
}

// 4. The linked binary manifest, element by element.
if (!quick) {
  const tree = apk => run(aapt2, ['dump', 'xmltree', '--file', 'AndroidManifest.xml', apk]).split('\n').map(line => line.trimEnd())
  const a = tree(path.join(ours, 'resources.ap_')), b = tree(path.join(theirs, 'linked.ap_'))
  // Element order is the merge order. Compare order first, then content alone.
  const ordered = a.join('\n') === b.join('\n')
  const strip = lines => lines.map(line => line.replace(/\(line=\d+\)/g, '').trim())
  const d = diff(strip(a), strip(b))
  report('linked manifest', ordered || (!d.missing.length && !d.extra.length),
    `${b.length} lines` + (ordered ? ', identical' : `, ${d.missing.length} missing, ${d.extra.length} extra` +
      sample([...d.missing.map(x => '- ' + x), ...d.extra.map(x => '+ ' + x)], 12)))
}

// 5. The merged manifest text, ignoring layout.
if (!quick) {
  const canon = file => fs.readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, '').replace(/\s+/g, ' ').replace(/ ?(\/?>) ?/g, '$1').replace(/ ?< ?/g, '<').trim()
  const a = canon(path.join(ours, 'AndroidManifest.xml')), b = canon(path.join(theirs, 'merged-manifest.xml'))
  report('merged manifest text', a === b, `${b.length} bytes canonical` + (a === b ? '' : ', see linked manifest above'))
}

// 6. R classes per namespace.
{
  const jar = path.join(theirs, 'R.jar')
  if (!fs.existsSync(jar)) console.log('skipped   R classes (no R.jar from Gradle)')
  else {
    const names = run('unzip', ['-Z1', jar]).split('\n').filter(name => /\/R\$[^/]+\.class$/.test(name))
      .map(name => name.replace(/\.class$/, '').replaceAll('/', '.'))
    const gradle = new Map()
    for (let i = 0; i < names.length; i += 400) {
      let owner = ''
      for (const line of run('javap', ['-constants', '-cp', jar, ...names.slice(i, i + 400)]).split('\n')) {
        const cls = /^public final class (\S+)/.exec(line)
        if (cls) { owner = cls[1]; gradle.set(owner, new Map()); continue }
        const field = /public static (?:final )?(int\[\]|int) (\S+?)(?: = (-?\d+))?;/.exec(line)
        if (field && owner) gradle.get(owner).set(field[2], field[3] === undefined ? '[]' : Number(field[3]) >>> 0)
      }
    }
    const mine = new Map()
    const walk = dir => {
      for (const item of fs.readdirSync(dir, {withFileTypes:true})) {
        const file = path.join(dir, item.name)
        if (item.isDirectory()) walk(file)
        else if (item.name === 'R.java') {
          const text = fs.readFileSync(file, 'utf8')
          const pkg = /^package (\S+);/m.exec(text)[1]
          let owner = ''
          for (const line of text.split('\n')) {
            const cls = /public static final class (\S+) \{/.exec(line)
            if (cls) { owner = pkg + '.R$' + cls[1]; mine.set(owner, new Map()); continue }
            const field = /public static final (int\[\]|int) (\S+) = (.*);/.exec(line)
            if (field) mine.get(owner).set(field[2], field[1] === 'int' ? Number(field[3]) >>> 0 : '[]')
          }
        }
      }
    }
    walk(path.join(ours, 'gen'))
    const problems = []
    let fields = 0
    for (const [cls, expected] of gradle) {
      const got = mine.get(cls)
      if (!got) { if (expected.size) problems.push('- class ' + cls); continue }
      for (const [name, value] of expected) {
        fields++
        if (!got.has(name)) problems.push(`- ${cls}.${name}`)
        else if (got.get(name) !== value) problems.push(`~ ${cls}.${name} ${got.get(name)} != ${value}`)
      }
      if (!superset) for (const name of got.keys()) if (!expected.has(name)) problems.push(`+ ${cls}.${name}`)
    }
    if (!superset) for (const [cls, got] of mine) if (!gradle.has(cls) && got.size) problems.push('+ class ' + cls)
    report('R classes', !problems.length, `${gradle.size} classes, ${fields} fields, ${problems.length} differ` + sample(problems, +(process.env.SAMPLES || 12)))
  }
}
process.exitCode = failed ? 1 : 0
