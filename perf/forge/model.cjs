// Turns the Gradle dump written by dump.init.gradle into the resource model
// that `builder resources` reads. Module sets use their source directories,
// as a build without Gradle would. Library sets use the unpacked AAR.
//
//   node perf/forge/model.cjs dump.json > model.json
const fs = require('node:fs')

// Directories that Gradle plugins generate, such as the Google Services
// values, are inputs here. The resValue directory is not: the builder writes
// those values itself.
function existing(list) {
  return (list || []).filter(item => item.exists && !/\/generated\/res\/resValues\//.test(item.path + '/')).map(item => item.path)
}

function convert(dump) {
  const sets = []
  // Gradle lists the runtime classpath highest priority first.
  for (const dep of [...dump.deps].reverse()) {
    const set = {name:dep.id, kind:dep.kind === 'module' ? 'module' : 'aar', namespace:dep.namespace || ''}
    if (set.kind === 'aar') {
      if (dep.resExists) set.res = [dep.res]
      if (dep.manifestExists) set.manifest = dep.manifest
      if (dep.symbolsExists) set.symbols = dep.symbols
      set.key = dep.id
    } else {
      set.res = existing(dep.moduleResDirs)
      const manifests = existing(dep.moduleManifests)
      const manifest = manifests[0] || dep.moduleManifest
      if (manifest && fs.existsSync(manifest)) set.manifest = manifest
      if (manifests.length > 1) set.manifestOverlays = manifests.slice(1)
      if (dep.moduleMinSdk) set.minSdk = dep.moduleMinSdk
      if (dep.moduleResValues?.length) set.resValues = dep.moduleResValues.map(({type, name, value}) => ({type, name, value}))
    }
    // A module without resources still gets its R class.
    if (set.kind === 'module' || set.res?.length || set.manifest) sets.push(set)
  }
  const manifests = existing(dump.appManifests)
  sets.push({
    name:'project ' + dump.project, kind:'app', namespace:dump.namespace,
    res:existing(dump.appResDirs), manifest:manifests[0], manifestOverlays:manifests.slice(1),
    resValues:(dump.resValues || []).map(({type, name, value}) => ({type, name, value})),
    buildConfig:{buildType:dump.buildType, flavor:(dump.flavors || []).join(''),
      fields:(dump.buildConfigFields || []).map(({type, name, value}) => ({type, name, value}))},
  })
  const model = {
    namespace:dump.namespace, applicationId:dump.applicationId,
    minSdk:dump.minSdk, targetSdk:dump.targetSdk,
    versionCode:dump.versionCode, versionName:String(dump.versionName ?? ''),
    debuggable:dump.debuggable !== false, platform:dump.bootClasspath[0],
    transitiveR:dump.nonTransitiveRClass === false,
    placeholders:dump.manifestPlaceholders || {},
    // Gradle keeps native libraries uncompressed from Android 6.
    ...(dump.minSdk >= 23 ? {extractNativeLibs:false} : {}),
    resConfigs:[...new Set([...(dump.resourceConfigurations || []), ...(dump.localeFilters || [])])],
    noCompress:dump.androidResources?.noCompress || [],
    linkOptions:[...new Set(dump.aaptAdditionalParameters || [])],
    sets,
  }
  if (model.versionCode == null) delete model.versionCode
  return model
}

if (require.main === module) {
  const dump = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
  process.stdout.write(JSON.stringify(convert(dump), null, 1) + '\n')
}

module.exports = {convert}
