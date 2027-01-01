// Turn a Gradle dump (perf/deps-dump.init.gradle) into a request for
// `build/deps graph`. The dump holds what each module declares. Nothing in
// it is resolved. Usage: node perf/deps-request.cjs model.json [options-json]
const fs = require('node:fs')

function request(model, options = {}) {
  const variant = model.variant
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1)
  // The configuration a consumer of this module selects for the variant.
  const pick = (module, suffix) => {
    const names = Object.keys(module.hierarchy || {})
    const wanted = [variant.name + suffix, variant.buildType + suffix,
      'android' + cap(variant.buildType) + suffix, suffix.charAt(0).toLowerCase() + suffix.slice(1),
      'jvm' + suffix, 'android' + suffix]
    for (const name of wanted) if (names.includes(name)) return name
    return names.find(name => name.endsWith(cap(variant.buildType) + suffix)) || ''
  }
  const scopes = { 7: 'api', 5: 'api', 3: 'implementation', 1: 'runtimeOnly', 2: 'compileOnly', 6: 'compileOnlyApi', 4: 'compileOnlyApi' }
  const modules = {}
  const skipped = []
  let force = []
  for (const [path, module] of Object.entries(model.modules)) {
    const root = path === model.app
    const runtimeName = pick(module, root ? 'RuntimeClasspath' : 'RuntimeElements')
    const compileName = root ? pick(module, 'CompileClasspath') : ''
    const apiName = root ? '' : pick(module, 'ApiElements')
    const sets = [runtimeName, compileName, apiName].map(name => new Set([name, ...((module.hierarchy || {})[name] || [])]))
    const flags = configuration => (sets[0].has(configuration) ? 1 : 0) | (sets[1].has(configuration) ? 2 : 0) |
      (sets[2].has(configuration) ? 4 : 0)
    const exclude = []
    for (const [configuration, rules] of Object.entries(module.excludes || {})) {
      if (flags(configuration)) exclude.push(...rules.map(rule => ({ group: rule.group || '', module: rule.module || '' })))
    }
    if (root) force = [...new Set(Object.values(module.forced || {}).flat())]
    const dependencies = []
    const add = (entry, constraint) => {
      const scope = scopes[flags(entry.configuration)]
      if (!scope) return
      if (entry.files) { skipped.push(`${path}: local files in ${entry.configuration}`); return }
      if ((entry.capabilities || []).length) { skipped.push(`${path}: capability ${entry.capabilities}`); return }
      const out = { scope }
      // Gradle substitutes a library published by an included build with
      // that build's project. The dump has no group for it: match the name.
      const included = !entry.project && !entry.version && Object.keys(model.modules).find(other =>
        model.modules[other].includedBuild && other.endsWith(':' + entry.name) && entry.group.endsWith('.' + entry.name))
      if (included) out.project = included
      else if (entry.project) out.project = entry.project
      else { out.group = entry.group; out.name = entry.name; out.version = entry.version || '' }
      if (entry.strictly) out.strictly = entry.strictly
      if (entry.platform) out.platform = entry.platform === 'enforced' ? 'enforced' : true
      if (entry.transitive === false) out.transitive = false
      if ((entry.exclude || []).length) out.exclude = entry.exclude.map(rule => ({ group: rule.group || '', module: rule.module || '' }))
      if (constraint) out.constraint = true
      dependencies.push(out)
    }
    for (const entry of module.dependencies || []) add(entry, false)
    for (const entry of module.constraints || []) add(entry, true)
    modules[path] = { dependencies }
    if (exclude.length) modules[path].exclude = exclude
  }
  // A module without the Kotlin plugin does not ask libraries for a Kotlin
  // platform, which changes the variant Gradle selects for some of them.
  // The dump records the attributes of the resolved classpath when it can.
  // Otherwise any applied Kotlin plugin id means the Kotlin plugin is active
  // (the Android plugin alone only loads Kotlin's base API class).
  const app = model.modules[model.app]
  const requested = (app.resolvableAttributes || {})[(model.resolvedConfigurations || {}).runtime]
  const kotlin = requested ? 'org.jetbrains.kotlin.platform.type' in requested
    : (app.plugins || []).some(id => /^org\.jetbrains\.kotlin\.|^kotlin-android$|^com\.android\.built-in-kotlin$/.test(id))
  return { request: { schema: 1, root: model.app, minSdk: model.minSdk || 24, kotlin, force, ...options, modules }, skipped }
}

if (require.main === module) {
  const model = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
  const { request: body, skipped } = request(model, JSON.parse(process.argv[3] || '{}'))
  for (const line of skipped) console.error('skipped ' + line)
  process.stdout.write(JSON.stringify(body))
}
module.exports = { request }
