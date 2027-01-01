// Compiles every module Gradle dumped with `code.init.gradle` through
// `builder code` and compares the class files with Gradle's own.
//
//   node perf/forge/code.cjs DUMP_DIR OUT_DIR [module ...]
//
// The environment is the one `builder` needs: BS_APP, BS_BIN, BS_DATA,
// BS_SESSION, BS_PROJECT, BS_KOTLIN_CP, BS_KOTLIN_STDLIB and a JDK on PATH.
// Each module compiles against the class path Gradle used, so a difference
// belongs to that module alone. Exits with 1 when a class is missing, extra
// or has another shape.
const fs = require('node:fs')
const path = require('node:path')
const {spawnSync, execFileSync} = require('node:child_process')

const [dump, out, ...only] = process.argv.slice(2)
const builder = path.join(process.env.BS_BIN, 'builder')
const read = file => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
const list = value => Array.isArray(value) ? value : []
const generated = file => /\/build\/generated\/ksp\//.test(file)
let failed = false

function classes(dir) {
  if (!dir || !fs.existsSync(dir)) return new Map()
  return new Map(fs.readdirSync(dir, {recursive:true}).map(String).filter(name => name.endsWith('.class')).map(name => [name, path.join(dir, name)]))
}

// What other code can see of a class. Private members and code are left out.
function shape(files) {
  const result = new Map()
  for (let i = 0; i < files.length; i += 200) {
    const text = execFileSync('javap', ['-protected', '-s', '-constants', ...files.slice(i, i + 200)], {encoding:'utf8', maxBuffer:1 << 30})
    const parts = text.split(/^Compiled from .*$/m).slice(1)
    // Member order is not part of a class's shape: the compiler orders
    // generated collection stubs by the class path.
    const ordered = part => {
      const [head, ...lines] = part.trim().split('\n')
      const members = []
      for (const line of lines) { if (/^    /.test(line) && members.length) members[members.length - 1] += '\n' + line; else members.push(line) }
      return [head, ...members.filter(member => member !== '}').sort(), '}'].join('\n')
    }
    parts.forEach((part, index) => result.set(files[i + index], ordered(part)))
  }
  return result
}

function call(model, target) {
  const started = Date.now()
  const child = spawnSync(builder, ['code'], {input:JSON.stringify({trust:true, model, out:target}), encoding:'utf8', maxBuffer:64 << 20, timeout:1800000})
  let reply
  try { reply = JSON.parse(child.stdout) } catch { reply = {ok:false, log:child.stdout + child.stderr} }
  reply.ms = Date.now() - started
  return reply
}

const modules = fs.readdirSync(dump).filter(name => name.endsWith('.kotlin.json')).map(name => name.slice(0, -12)).filter(name => !only.length || only.includes(name)).sort()
for (const name of modules) {
  const kotlin = read(path.join(dump, name + '.kotlin.json'))
  const java = read(path.join(dump, name + '.java.json'))
  const ksp = read(path.join(dump, name + '.ksp.json'))
  const sources = [...new Set([...list(kotlin.sources), ...list(kotlin.javaSources), ...list(java?.sources)])].filter(file => !generated(file) && fs.existsSync(file))
  const model = {
    name:kotlin.moduleName, root:kotlin.dir, sources, classpath:list(kotlin.libraries).filter(file => fs.existsSync(file)),
    jvmTarget:kotlin.jvmTarget, kotlinArgs:list(kotlin.freeCompilerArgs), plugins:list(kotlin.pluginClasspath),
    pluginOptions:list(kotlin.pluginOptions), javaArgs:list(java?.args).filter(arg => !arg.startsWith('-A')),
  }
  if (kotlin.languageVersion) model.languageVersion = kotlin.languageVersion
  if (ksp && list(ksp.processors).length) model.ksp = {processors:ksp.processors, options:ksp.options && typeof ksp.options === 'object' ? ksp.options : {}}
  const target = path.join(out, name)
  const full = call({...model, clean:true}, target)
  if (!full.ok) { console.log(`FAILED    ${name}\n${String(full.log).slice(-3000)}`); failed = true; continue }
  const again = call(model, target)
  // An edit inside one function body of the largest Kotlin file.
  const biggest = sources.filter(file => file.endsWith('.kt')).sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0]
  let edit = null
  if (biggest) {
    const original = fs.readFileSync(biggest, 'utf8')
    fs.writeFileSync(biggest, original + '\nprivate fun forgeProbe' + Date.now() + '() = ' + Date.now() + '\n')
    try { edit = call(model, target) } finally { fs.writeFileSync(biggest, original) }
    call(model, target)
  }

  const ours = new Map([...classes(path.join(target, 'classes/kotlin')), ...classes(path.join(target, 'classes/java'))])
  const theirs = new Map([...classes(kotlin.destination), ...classes(java?.destination)])
  const missing = [...theirs.keys()].filter(key => !ours.has(key)), extra = [...ours.keys()].filter(key => !theirs.has(key))
  const both = [...theirs.keys()].filter(key => ours.has(key))
  const differing = both.filter(key => !fs.readFileSync(ours.get(key)).equals(fs.readFileSync(theirs.get(key))))
  const a = shape(differing.map(key => ours.get(key))), b = shape(differing.map(key => theirs.get(key)))
  const reshaped = differing.filter(key => a.get(ours.get(key)) !== b.get(theirs.get(key)))
  const same = !missing.length && !extra.length && !reshaped.length
  if (!same) failed = true
  const stage = log => String(log).split('\n').filter(line => / · /.test(line) && !/total/.test(line)).join(', ')
  console.log(`${same ? 'same     ' : 'DIFFERENT'} ${name}: ${theirs.size} classes, ${both.length - differing.length} identical bytes, ${differing.length - reshaped.length} same shape, ` +
    `${reshaped.length} other shape, ${missing.length} missing, ${extra.length} extra`)
  console.log(`          full ${full.ms} ms (${stage(full.log)})`)
  console.log(`          unchanged ${again.ms} ms${edit ? `, one edit ${edit.ms} ms (${edit.ok ? stage(edit.log) : 'FAILED ' + String(edit.log).slice(-500)})` : ''}`)
  for (const [title, names] of [['missing', missing], ['extra', extra], ['other shape', reshaped]]) {
    if (names.length) console.log(`          ${title}: ${names.slice(0, 8).join(' ')}${names.length > 8 ? ' …' : ''}`)
  }
}
if (!modules.length) { console.log('No module dumps found in ' + dump); failed = true }
process.exit(failed ? 1 : 0)
