// Run with node --test tests/project-model.test.cjs. The Gradle comparison is opt-in.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { session } = require('./session.cjs')

const app = path.resolve(__dirname, '..')
const bin = process.env.BS_BIN || path.join(app, 'build')

function fixture(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'Model Test ')))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const root = path.join(home, 'Sample App')
  const data = path.join(home, 'Studio データ')
  fs.mkdirSync(root)
  const env = { PATH: process.env.PATH, HOME: home, BS_BIN: bin, BS_APP: app, BS_PROJECT: root, BS_DATA: data, BS_SESSION: home }
  function write(name, text) {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
    return file
  }
  function call(op = 'read', req = { full: true }, extra = {}) {
    const run = spawnSync(path.join(bin, 'model'), [op], { env: { ...env, ...extra }, encoding: 'utf8', input: JSON.stringify(req), timeout: 60000 })
    assert.equal(run.status, 0, run.stderr)
    return JSON.parse(run.stdout)
  }
  const module = (result, name) => result.modules.find(m => m.path === name)
  return { home, root, data, env, write, call, module }
}

const settings = modules => `pluginManagement { repositories { google(); mavenCentral() } }
dependencyResolutionManagement { repositories { google(); mavenCentral() } }
rootProject.name = "Sample"
${modules.map(m => `include("${m}")`).join('\n')}
`

const catalog = `[versions]
agp = "8.7.3"
kotlin = "2.1.21"
compileSdk = "35"
core = { strictly = "1.15.0" }
[libraries]
androidx-core-ktx = { group = "androidx.core", name = "core-ktx", version.ref = "core" }
compose-bom = { module = "androidx.compose:compose-bom", version = "2025.01.00" }
compose-ui = { module = "androidx.compose.ui:ui" }
junit = "junit:junit:4.13.2"
okhttp = { module = "com.squareup.okhttp3:okhttp", version = { require = "4.12.0" } }
[bundles]
network = ["okhttp", "androidx-core-ktx"]
[plugins]
android-application = { id = "com.android.application", version.ref = "agp" }
android-library = { id = "com.android.library", version.ref = "agp" }
kotlin-android = { id = "org.jetbrains.kotlin.android", version.ref = "kotlin" }
conventions-library = { id = "sample.android.library" }
`

test('Kotlin scripts, a version catalog and every modelled field', t => {
  const { write, call, module } = fixture(t)
  write('settings.gradle.kts', settings([':app', ':core:data-store']) + 'enableFeaturePreview("TYPESAFE_PROJECT_ACCESSORS")\n')
  write('gradle/libs.versions.toml', catalog)
  write('gradle.properties', '# comment\nappVersion=2.3\norg.gradle.jvmargs=-Xmx1g\n')
  write('build.gradle.kts', `plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.kotlin.android) apply false
}
tasks.register("clean", Delete::class) { delete(rootProject.layout.buildDirectory) }
`)
  write('app/libs/local.jar', 'jar')
  write('app/libs/notes.txt', 'text')
  write('app/build.gradle.kts', `import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    id("com.google.devtools.ksp") version "2.1.21-1.0.30"
    kotlin("plugin.serialization")
}

val appName = "Sample"
val composeBom = platform(libs.compose.bom)

@Suppress("UnstableApiUsage")
android {
    namespace = "org.example.sample"
    compileSdk = libs.versions.compileSdk.get().toInt()

    defaultConfig {
        applicationId = "org.example.sample"
        minSdk = 23
        targetSdk = 35
        versionCode = 1_002
        versionName = providers.gradleProperty("appVersion").get()
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "API", "\\"https://example.org/$appName\\"")
        resValue("string", "app_label", "\${appName} app")
    }
    flavorDimensions += listOf("store", "tier")
    productFlavors {
        create("play") { dimension = "store"; applicationIdSuffix = ".play" }
        create("free") {
            dimension = "tier"
            versionNameSuffix = "-free"
            buildConfigField("boolean", "PAID", "false")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
        getByName("debug") { applicationIdSuffix = ".debug" }
        create("staging") {
            initWith(getByName("release"))
            isDebuggable = true
            versionNameSuffix = "-staging"
        }
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        isCoreLibraryDesugaringEnabled = true
    }
    sourceSets {
        getByName("main") {
            java.srcDirs("src/main/gen")
            res.setSrcDirs(listOf("src/main/res", "src/main/res-extra"))
            manifest.srcFile("src/main/Manifest.xml")
        }
    }
    packaging { resources.excludes += "/META-INF/{AL2.0,LGPL2.1}" }
    lint { abortOnError = false }
}

kotlin {
    jvmToolchain(17)
    compilerOptions { jvmTarget = JvmTarget.JVM_17 }
}

dependencies {
    implementation(projects.core.dataStore)
    implementation(composeBom)
    implementation(libs.compose.ui)
    implementation(libs.bundles.network)
    api("com.google.code.gson:gson:2.11.0")
    implementation("org.example:tagged:1.0:sources@jar")
    implementation(libs.okhttp) { exclude(group = "org.jetbrains.kotlin", module = "kotlin-stdlib"); isTransitive = false }
    implementation(fileTree(mapOf("dir" to "libs", "include" to listOf("*.jar"))))
    implementation(kotlin("stdlib"))
    "playImplementation"(project(":core:data-store", configuration = "default"))
    ksp("androidx.room:room-compiler:2.6.1")
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.4")
    testImplementation(libs.junit)
    androidTestImplementation(testFixtures(project(":core:data-store")))
    debugImplementation(enforcedPlatform("org.example:bom:1.0"))
}
`)
  write('core/data-store/build.gradle.kts', `plugins {
    \`java-library\`
    id("org.jetbrains.kotlin.jvm")
}
java {
    sourceCompatibility = JavaVersion.VERSION_11
    targetCompatibility = JavaVersion.toVersion("11")
}
dependencies { api(libs.okhttp) }
`)
  const result = call()
  assert.equal(result.state, 'native', JSON.stringify(result.projects))
  assert.equal(result.summary, 'Read natively')
  assert.deepEqual([result.native, result.imported, result.needsImport], [3, 0, 0])
  const m = module(result, ':app')
  assert.deepEqual(m.reasons, [])
  assert.equal(m.dir, 'app')
  assert.equal(m.buildFile, 'app/build.gradle.kts')
  assert.deepEqual(m.plugins, ['com.android.application', 'com.google.devtools.ksp', 'org.jetbrains.kotlin.android', 'org.jetbrains.kotlin.plugin.serialization'])
  const a = m.android
  assert.deepEqual([a.namespace, a.compileSdk, a.minSdk, a.targetSdk, a.applicationId, a.versionCode, a.versionName],
    ['org.example.sample', '35', '23', '35', 'org.example.sample', 1002, '2.3'])
  assert.deepEqual(a.buildTypes, [
    { name: 'debug', debuggable: true, minifyEnabled: false, shrinkResources: false, applicationIdSuffix: '.debug', versionNameSuffix: null },
    { name: 'release', debuggable: false, minifyEnabled: true, shrinkResources: true, applicationIdSuffix: null, versionNameSuffix: null },
    { name: 'staging', debuggable: true, minifyEnabled: true, shrinkResources: true, applicationIdSuffix: null, versionNameSuffix: '-staging' },
  ])
  assert.deepEqual(a.flavorDimensions, ['store', 'tier'])
  assert.deepEqual(a.productFlavors.map(f => [f.name, f.dimension, f.applicationIdSuffix, f.versionNameSuffix]),
    [['free', 'tier', null, '-free'], ['play', 'store', '.play', null]])
  assert.deepEqual(a.buildConfigFields, [
    { scope: 'defaultConfig', name: 'API', type: 'String', value: '"https://example.org/Sample"' },
    { scope: 'flavor:free', name: 'PAID', type: 'boolean', value: 'false' },
  ])
  assert.deepEqual(a.resValues, [{ scope: 'defaultConfig', name: 'app_label', type: 'string', value: 'Sample app' }])
  assert.deepEqual(a.buildFeatures, { buildConfig: true, compose: true })
  assert.deepEqual(a.compileOptions, { sourceCompatibility: '17', targetCompatibility: '17', coreLibraryDesugaringEnabled: true })
  assert.deepEqual(a.sourceSets, [
    { name: 'main', type: 'java', dirs: ['src/main/gen', 'src/main/java'] },
    { name: 'main', type: 'manifest', dirs: ['src/main/Manifest.xml'] },
    { name: 'main', type: 'res', dirs: ['src/main/res', 'src/main/res-extra'] },
  ])
  assert.deepEqual(m.kotlin, { jvmTarget: '17' })
  assert.equal(m.jvmToolchain, '17')
  const deps = Object.fromEntries(m.dependencies.map(d => [d.configuration + ' ' + (d.name || d.path || 'files'), d]))
  assert.equal(m.dependencies.length, 16)
  assert.deepEqual(deps['implementation :core:data-store'], { configuration: 'implementation', kind: 'project', path: ':core:data-store' })
  assert.deepEqual(deps['implementation compose-bom'], { configuration: 'implementation', kind: 'module', group: 'androidx.compose', name: 'compose-bom', version: '2025.01.00', platform: 'platform' })
  assert.equal(deps['implementation ui'].version, null)
  assert.equal(deps['implementation core-ktx'].version, '1.15.0')
  assert.deepEqual(m.dependencies.find(d => d.name === 'okhttp' && !d.excludes), { configuration: 'implementation', kind: 'module', group: 'com.squareup.okhttp3', name: 'okhttp', version: '4.12.0' })
  assert.deepEqual(deps['implementation tagged'], { configuration: 'implementation', kind: 'module', group: 'org.example', name: 'tagged', version: '1.0', classifier: 'sources', ext: 'jar' })
  assert.deepEqual(m.dependencies.find(d => d.excludes), { configuration: 'implementation', kind: 'module', group: 'com.squareup.okhttp3', name: 'okhttp', version: '4.12.0', excludes: ['org.jetbrains.kotlin:kotlin-stdlib'], transitive: false })
  assert.deepEqual(deps['implementation files'], { configuration: 'implementation', kind: 'files', files: ['app/libs/local.jar'] })
  assert.deepEqual(deps['implementation kotlin-stdlib'], { configuration: 'implementation', kind: 'module', group: 'org.jetbrains.kotlin', name: 'kotlin-stdlib', version: null })
  assert.deepEqual(deps['playImplementation :core:data-store'], { configuration: 'playImplementation', kind: 'project', path: ':core:data-store', targetConfiguration: 'default' })
  assert.deepEqual(deps['androidTestImplementation :core:data-store'], { configuration: 'androidTestImplementation', kind: 'project', path: ':core:data-store', testFixtures: true })
  assert.equal(deps['debugImplementation bom'].platform, 'enforcedPlatform')
  assert.equal(deps['ksp room-compiler'].version, '2.6.1')
  assert.equal(deps['testImplementation junit'].version, '4.13.2')
  const lib = module(result, ':core:data-store')
  assert.equal(lib.android, null)
  assert.deepEqual(lib.plugins, ['java', 'java-library', 'org.jetbrains.kotlin.jvm'])
  assert.deepEqual(lib.java, { sourceCompatibility: '11', targetCompatibility: '11' })
  assert.deepEqual(lib.kotlin, { jvmTarget: null })
  assert.equal(module(result, ':').android, null)
})

test('Groovy scripts, applied scripts, shared root values and old plugin syntax', t => {
  const { write, call, module } = fixture(t)
  write('settings.gradle', `rootProject.name = 'Legacy'
include ':app', ':lib'
include ':tools:lint-rules'
project(':tools:lint-rules').projectDir = new File(rootDir, 'support/lint')
`)
  write('build.gradle', `buildscript {
    ext.kotlin_version = '1.9.24'
    ext {
        minSdkLevel = 21
        versions = [appcompat: '1.7.0', material: "1.12.0"]
    }
    repositories { google() }
    dependencies { classpath 'com.android.tools.build:gradle:8.5.0' }
}
allprojects {
    repositories { google(); mavenCentral() }
}
subprojects {
    apply plugin: 'checkstyle'
    checkstyle { toolVersion = '10.12.0' }
}
task clean(type: Delete) { delete rootProject.buildDir }
`)
  write('common.gradle', `android {
    compileSdkVersion 34
    defaultConfig {
        minSdkVersion rootProject.ext.minSdkLevel
        targetSdkVersion 34
    }
    compileOptions {
        sourceCompatibility JavaVersion.VERSION_1_8
        targetCompatibility = '1.8'
    }
}
dependencies {
    implementation "androidx.appcompat:appcompat:$versions.appcompat"
}
`)
  write('app/build.gradle', `apply plugin: 'com.android.application'
apply plugin: 'kotlin-android'
apply plugin: 'kotlin-kapt'
apply from: '../common.gradle'

def suffix = 'dev'

android {
    namespace 'org.example.legacy'
    defaultConfig {
        applicationId "org.example.legacy"
        versionCode 7
        versionName "1.0-\${suffix}"
        resValue "string", "flavor", suffix
    }
    buildTypes {
        release {
            minifyEnabled true
            proguardFiles getDefaultProguardFile('proguard-android.txt'), 'proguard-rules.pro'
        }
        qa {
            initWith debug
            applicationIdSuffix '.qa'
        }
    }
    flavorDimensions "mode"
    productFlavors {
        demo { dimension "mode" }
        full { dimension "mode"; minSdkVersion 24 }
    }
    sourceSets {
        main.java.srcDirs += 'src/main/kotlin-gen'
        main { res.srcDirs = ['res'] }
    }
    viewBinding { enabled = true }
    dataBinding.enabled = true
    kotlinOptions { jvmTarget = '1.8' }
}

dependencies {
    implementation fileTree(dir: 'libs', include: ['*.jar'])
    implementation project(':lib')
    implementation "org.jetbrains.kotlin:kotlin-stdlib:$kotlin_version"
    implementation group: 'com.google.android.material', name: 'material', version: versions.material
    implementation('com.squareup.retrofit2:retrofit:2.11.0') {
        exclude group: 'com.squareup.okhttp3'
    }
    kapt 'com.google.dagger:dagger-compiler:2.51'
    lintChecks project(path: ':tools:lint-rules')
    debugImplementation 'com.squareup.leakcanary:leakcanary-android:2.14', 'org.example:two:2'
}
`)
  write('lib/build.gradle', `plugins {
    id 'com.android.library'
    id 'kotlin-parcelize' apply false
}
apply from: rootProject.file('common.gradle')
android { namespace 'org.example.lib' }
`)
  write('support/lint/build.gradle', `plugins { id 'java-library' }
java { toolchain { languageVersion = JavaLanguageVersion.of(17) } }
dependencies { compileOnly 'com.android.tools.lint:lint-api:31.5.0' }
`)
  const result = call()
  assert.equal(result.state, 'native', JSON.stringify(result.projects))
  assert.equal(result.native, 4)
  const m = module(result, ':app')
  assert.deepEqual(m.plugins, ['com.android.application', 'org.jetbrains.kotlin.android', 'org.jetbrains.kotlin.kapt'])
  const a = m.android
  assert.deepEqual([a.namespace, a.compileSdk, a.minSdk, a.targetSdk, a.versionCode, a.versionName], ['org.example.legacy', '34', '21', '34', 7, '1.0-dev'])
  assert.deepEqual(a.compileOptions, { sourceCompatibility: '1.8', targetCompatibility: '1.8', coreLibraryDesugaringEnabled: false })
  assert.deepEqual(a.buildTypes.map(b => [b.name, b.debuggable, b.minifyEnabled, b.applicationIdSuffix]),
    [['debug', true, false, null], ['qa', true, false, '.qa'], ['release', false, true, null]])
  assert.deepEqual(a.productFlavors.map(f => [f.name, f.dimension, f.minSdk]), [['demo', 'mode', null], ['full', 'mode', '24']])
  assert.deepEqual(a.resValues, [{ scope: 'defaultConfig', name: 'flavor', type: 'string', value: 'dev' }])
  assert.deepEqual(a.buildFeatures, { dataBinding: true, viewBinding: true })
  assert.deepEqual(a.sourceSets, [
    { name: 'main', type: 'java', dirs: ['src/main/java', 'src/main/kotlin-gen'] },
    { name: 'main', type: 'res', dirs: ['res'] },
  ])
  assert.deepEqual(m.kotlin, { jvmTarget: '1.8' })
  const names = m.dependencies.map(d => d.configuration + ' ' + (d.name || d.path || 'files') + ' ' + (d.version ?? ''))
  assert.deepEqual(names, [
    'debugImplementation leakcanary-android 2.14', 'debugImplementation two 2', 'implementation appcompat 1.7.0',
    'implementation files ', 'implementation kotlin-stdlib 1.9.24', 'implementation material 1.12.0',
    'implementation :lib ', 'implementation retrofit 2.11.0', 'kapt dagger-compiler 2.51', 'lintChecks :tools:lint-rules ',
  ].sort((x, y) => names.indexOf(x) - names.indexOf(y)))
  assert.deepEqual(m.dependencies.find(d => d.name === 'retrofit').excludes, ['com.squareup.okhttp3:'])
  assert.deepEqual(m.dependencies.find(d => d.kind === 'files').files, [])
  const lib = module(result, ':lib')
  assert.deepEqual(lib.plugins, ['com.android.library'])
  assert.equal(lib.android.minSdk, '21')
  const lint = module(result, ':tools:lint-rules')
  assert.equal(lint.dir, 'support/lint')
  assert.equal(lint.jvmToolchain, '17')
  assert.deepEqual(lint.dependencies, [{ configuration: 'compileOnly', kind: 'module', group: 'com.android.tools.lint', name: 'lint-api', version: '31.5.0' }])
})

test('root tooling setup seen in real samples stays native', t => {
  const { write, call, module } = fixture(t)
  write('settings.gradle.kts', settings([':app', ':lib']))
  write('gradle/libs.versions.toml', catalog + 'spotless = { id = "com.diffplug.spotless", version = "6.25.0" }\nversions-check = { id = "com.github.ben-manes.versions", version = "0.51.0" }\n')
  write('build.gradle.kts', `plugins {
    alias(libs.plugins.versions.check)
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.spotless) apply false
}
apply("\${project.rootDir}/buildscripts/updates.gradle")
subprojects {
    apply(plugin = "com.diffplug.spotless")
    configure<com.diffplug.gradle.spotless.SpotlessExtension> {
        kotlin { target("**/*.kt"); ktlint() }
    }
}
`)
  write('buildscripts/updates.gradle', `def isNonStable = { String version -> !(version ==~ /^[0-9,.v-]+(-r)?$/) }
tasks.named("dependencyUpdates").configure {
    resolutionStrategy { componentSelection { all { if (isNonStable(it.candidate.version)) { reject('Release candidate') } } } }
}
`)
  write('app/build.gradle.kts', `plugins { alias(libs.plugins.android.application) }
android {
    namespace = "org.example.app"
    compileSdk { version = release(36) { minorApiLevel = 1 } }
    buildFeatures { androidResources = true }
}
dependencies { implementation(files("$rootDir/libs/a.jar", "local/b.jar")) }
`)
  write('lib/build.gradle.kts', `plugins { alias(libs.plugins.android.library) }
android {
    namespace = "org.example.lib"
    compileSdk = 35
    buildFeatures { androidResources = false }
}
`)
  const result = call()
  assert.equal(result.state, 'native', JSON.stringify(result.projects))
  assert.deepEqual(module(result, ':').plugins, [])
  assert.deepEqual(module(result, ':app').plugins, ['com.android.application'])
  // Resources are on by default, so only switching them off is part of the model.
  assert.deepEqual(module(result, ':app').android.buildFeatures, {})
  assert.deepEqual(module(result, ':lib').android.buildFeatures, { androidResources: false })
  assert.deepEqual(module(result, ':app').dependencies, [{ configuration: 'implementation', kind: 'files', files: ['app/local/b.jar', 'libs/a.jar'] }])
  // The applied script is an input: changing it invalidates the cached model.
  write('buildscripts/updates.gradle', 'afterEvaluate { }\n')
  const changed = call()
  assert.equal(changed.cached, false)
  assert.match(changed.reason, /^buildscripts\/updates\.gradle line 1: afterEvaluate hook/)
})

test('logic the reader cannot read is reported with its exact reason', t => {
  const { write, call, module } = fixture(t)
  write('settings.gradle.kts', `pluginManagement { includeBuild("build-logic") }
${settings([':plain', ':convention', ':hooks', ':computed', ':unknown', ':constants', ':tasks', ':native'])}`)
  write('gradle/libs.versions.toml', catalog)
  write('build-logic/convention/build.gradle.kts', `plugins { \`kotlin-dsl\` }
gradlePlugin { plugins { register("lib") { id = libs.plugins.conventions.library.get().pluginId; implementationClass = "LibraryPlugin" } } }
`)
  write('build-logic/convention/src/main/kotlin/sample.android.feature.gradle.kts', 'plugins { id("com.android.library") }\n')
  write('buildSrc/src/main/kotlin/Versions.kt', 'object Versions { const val core = "1.0" }\n')
  const android = 'android { namespace = "org.example.m"; compileSdk = 35 }\n'
  write('plain/build.gradle.kts', 'plugins { id("com.android.library") }\n' + android)
  write('convention/build.gradle.kts', 'plugins {\n    alias(libs.plugins.conventions.library)\n    id("sample.android.feature")\n}\n')
  write('hooks/build.gradle.kts', `plugins { id("com.android.library") }
${android}afterEvaluate { tasks.named("preBuild") { dependsOn("generate") } }
androidComponents { onVariants { it.packaging.resources.excludes.add("x") } }
configurations.all { resolutionStrategy.force("a:b:1") }
`)
  write('computed/build.gradle.kts', `plugins { id("com.android.application") }
fun gitCount(): Int = Runtime.getRuntime().exec("git rev-list --count HEAD").inputStream.reader().readText().trim().toInt()
val keystore = java.util.Properties()
if (rootProject.file("key.properties").exists()) { keystore.load(rootProject.file("key.properties").inputStream()) }
android {
    namespace = "org.example.computed"
    compileSdk = 35
    defaultConfig {
        versionCode = gitCount()
        versionName = System.getenv("VERSION") ?: "dev"
        buildConfigField("String", "KEY", keystore.getProperty("key"))
    }
    buildTypes.all { isMinifyEnabled = name == "release" }
}
dependencies {
    if (project.hasProperty("paid")) { implementation("org.example:paid:1") }
    implementation(libs.missing.library)
}
`)
  write('unknown/build.gradle.kts', `plugins {
    id("com.android.library")
    id("com.google.protobuf") version "0.9.4"
    id("org.jetbrains.kotlin.multiplatform")
}
${android}protobuf { protoc { artifact = "com.google.protobuf:protoc:3.25.1" } }
`)
  write('constants/build.gradle.kts', 'plugins { id("com.android.library") }\n' + android + 'dependencies { implementation("androidx.core:core:${Versions.core}") }\n')
  write('tasks/build.gradle.kts', `plugins { id("com.android.library") }
${android}tasks.withType<org.jetbrains.kotlin.gradle.tasks.KotlinCompile>().configureEach { kotlinOptions.jvmTarget = "17" }
tasks.register("generate") { doLast { println("x") } }
tasks.withType<Test> { useJUnitPlatform() }
`)
  write('native/build.gradle.kts', `plugins { id("com.android.library") }
android {
    namespace = "org.example.jni"
    compileSdk = 35
    externalNativeBuild { cmake { path = file("CMakeLists.txt") } }
}
`)
  const result = call()
  assert.equal(result.state, 'needsImport')
  assert.deepEqual([result.native, result.imported, result.needsImport], [2, 0, 7])
  const reasons = name => module(result, name).reasons
  assert.deepEqual(reasons(':plain'), [])
  assert.equal(module(result, ':plain').status, 'native')
  assert.equal(module(result, ':hooks').status, 'import')
  assert.deepEqual(reasons(':convention'), [
    "convention/build.gradle.kts line 2: convention plugin 'sample.android.library' from build-logic is build logic",
    "convention/build.gradle.kts line 3: convention plugin 'sample.android.feature' from build-logic is build logic",
  ])
  assert.deepEqual(reasons(':hooks'), [
    'hooks/build.gradle.kts line 3: afterEvaluate hook runs build logic: `afterEvaluate { tasks.named("preBuild") { dependsOn("generate") } }`',
    'hooks/build.gradle.kts line 4: androidComponents variant logic: `androidComponents { onVariants { it.packaging.resources.excludes.add("x") } }`',
    'hooks/build.gradle.kts line 5: configurations are changed by build logic: `configurations.all { resolutionStrategy.force("a:b:1") }`',
  ])
  const computed = reasons(':computed')
  assert.match(computed[0], /line 4: conditional logic: `if \(rootProject\.file\("key\.properties"\)\.exists\(\)\)/)
  assert.match(computed[1], /line 9: defaultConfig\.versionCode is computed by `versionCode = gitCount\(\)`/)
  assert.match(computed[2], /line 10: conditional logic|line 10: .*versionName/)
  assert.match(computed[3], /line 11: buildConfigField KEY is computed by/)
  assert.match(computed[4], /line 13: build logic is not understood: `buildTypes\.all/)
  assert.match(computed[5], /line 16: dependencies are chosen by conditional logic/)
  assert.match(computed[6], /line 17: implementation dependency needs Gradle: the version catalog has no library 'missing\.library'/)
  assert.deepEqual(reasons(':unknown'), [
    "unknown/build.gradle.kts line 3: plugin 'com.google.protobuf' is not understood by the native reader",
    'unknown/build.gradle.kts line 4: Kotlin Multiplatform plugin is not read natively',
    "unknown/build.gradle.kts line 7: block 'protobuf' does not belong to an understood plugin",
  ])
  assert.match(reasons(':constants')[0], /line 3: implementation dependency needs Gradle: 'Versions\.core' is not defined in the build scripts/)
  assert.deepEqual(reasons(':tasks'), [
    'tasks/build.gradle.kts line 3: build logic configures KotlinCompile tasks: `tasks.withType<org.jetbrains.kotlin.gradle.tasks.KotlinCompile>().configureEach`',
    'tasks/build.gradle.kts line 4: custom task logic: `tasks.register("generate") { doLast { println("x") } }`',
  ])
  assert.deepEqual(reasons(':native'), ['native/build.gradle.kts line 5: native code is built with CMake or ndk-build'])
  assert.match(result.summary, /^Needs one Gradle import because convention\/build\.gradle\.kts line 2: convention plugin/)
})

test('settings and root logic that reaches every project', t => {
  const { write, call } = fixture(t)
  write('settings.gradle.kts', `rootProject.name = "Dynamic"
include(":app")
rootDir.resolve("features").listFiles()?.forEach { include(":features:\${it.name}") }
`)
  write('app/build.gradle.kts', 'plugins { id("com.android.application") }\nandroid { namespace = "a.b"; compileSdk = 35 }\n')
  let result = call()
  assert.equal(result.state, 'needsImport')
  assert.match(result.reason, /settings\.gradle\.kts line 3: settings script is not declarative: `rootDir\.resolve\("features"\)/)
  assert.equal(result.projects.find(p => p.path === ':app').status, 'import')

  write('settings.gradle.kts', 'include(":app")\n')
  assert.equal(call().state, 'native')
  // Root task logic stays in a root that builds nothing; logic naming other projects does not.
  write('build.gradle.kts', 'tasks.register("report") { doLast { println("done") } }\n')
  assert.equal(call().state, 'native')
  write('build.gradle.kts', 'subprojects { afterEvaluate { extensions.findByName("android") } }\n')
  result = call()
  assert.equal(result.state, 'needsImport')
  assert.match(result.projects.find(p => p.path === ':app').reason, /build\.gradle\.kts line 1: afterEvaluate hook/)
  write('build.gradle.kts', 'plugins { id("com.example.everything") version "1" }\n')
  assert.match(call().projects.find(p => p.path === ':app').reason, /plugin 'com\.example\.everything' is not understood/)
})

test('scripts are never executed', t => {
  const { write, call, root } = fixture(t)
  const marker = path.join(root, 'executed')
  write('settings.gradle', `include ':app'
new File('${marker}').text = 'settings'
"touch ${marker}".execute()
`)
  write('app/build.gradle', `plugins { id 'com.android.application' }
android { namespace "a.b"; compileSdk 35; defaultConfig { versionName "touch ${marker}".execute().text } }
Runtime.runtime.exec('touch ${marker}')
`)
  assert.equal(call().state, 'needsImport')
  assert.ok(!fs.existsSync(marker))
})

test('the model is cached by a hash of every build file', t => {
  const { write, call, data, root } = fixture(t)
  write('settings.gradle.kts', 'pluginManagement { includeBuild("build-logic") }\n' + settings([':app']))
  write('gradle/libs.versions.toml', catalog)
  write('build-logic/build.gradle.kts', 'plugins { `kotlin-dsl` }\n')
  write('build-logic/src/main/kotlin/Shared.kt', 'object Shared\n')
  write('app/build.gradle.kts', 'plugins { alias(libs.plugins.android.application) }\nandroid { namespace = "a.b"; compileSdk = 35 }\ndependencies { implementation(fileTree("libs") { include("*.jar") }) }\n')
  write('app/src/main/java/A.java', 'class A {}\n')
  const first = call()
  assert.equal(first.cached, false)
  assert.match(first.hash, /^[0-9a-f]{64}$/)
  const records = fs.readdirSync(path.join(data, 'project-model'))
  assert.equal(records.length, 1)
  const second = call()
  assert.equal(second.cached, true)
  assert.equal(second.hash, first.hash)
  assert.deepEqual(second.modules, first.modules)
  // Sources are not build files.
  write('app/src/main/java/A.java', 'class A { int x; }\n')
  assert.equal(call().cached, true)
  const changed = (name, text) => {
    write(name, text)
    const next = call()
    assert.equal(next.cached, false, name)
    assert.equal(call().cached, true, name)
    return next
  }
  let last = changed('app/build.gradle.kts', 'plugins { alias(libs.plugins.android.application) }\nandroid { namespace = "a.c"; compileSdk = 35 }\ndependencies { implementation(fileTree("libs") { include("*.jar") }) }\n')
  assert.notEqual(last.hash, first.hash)
  assert.equal(last.modules[1].android.namespace, 'a.c')
  changed('gradle/libs.versions.toml', catalog + '\n# edited\n')
  changed('gradle.properties', 'a=b\n')
  changed('settings.gradle.kts', 'pluginManagement { includeBuild("build-logic") }\n' + settings([':app']) + '// edited\n')
  changed('build-logic/src/main/kotlin/Shared.kt', 'object Shared { val x = 1 }\n')
  changed('build-logic/src/main/kotlin/New.kt', 'object New\n')
  last = changed('app/libs/added.jar', 'jar')
  assert.deepEqual(last.modules[1].dependencies[0].files, ['app/libs/added.jar'])
  changed('build.gradle.kts', '// a root script appears\n')
  fs.rmSync(path.join(root, 'build.gradle.kts'))
  assert.equal(call().cached, false)
  // A damaged record is rebuilt, not trusted.
  fs.writeFileSync(path.join(data, 'project-model', records[0]), '{"version":2')
  assert.equal(call().cached, false)
  assert.equal(call().cached, true)
})

// Stands in for Gradle: counts runs and writes the model the init script would write.
function fakeGradle(f, model, code = 0) {
  const count = path.join(f.home, 'gradle-runs')
  fs.writeFileSync(path.join(f.home, 'export.json'), JSON.stringify(model))
  const script = `#!/bin/sh
echo run >> '${count}'
for arg in "$@"; do
  case "$arg" in -Dbloodroid.model.out=*) out="\${arg#-Dbloodroid.model.out=}" ;; esac
  printf '%s\\n' "$arg" >> '${f.home}/gradle-args'
done
echo "configuring"
[ ${code} -eq 0 ] && cp '${f.home}/export.json' "$out"
exit ${code}
`
  fs.writeFileSync(path.join(f.root, 'gradlew'), script, { mode: 0o755 })
  return () => fs.existsSync(count) ? fs.readFileSync(count, 'utf8').trim().split('\n').length : 0
}

test('Gradle import runs once and again only after a build file changes', t => {
  const f = fixture(t)
  const { write, call, module } = f
  write('settings.gradle.kts', settings([':app', ':lib']))
  write('app/build.gradle.kts', 'plugins { id("com.android.application") }\nandroid { namespace = "a.b"; compileSdk = 35 }\nafterEvaluate { println("x") }\n')
  write('lib/build.gradle.kts', 'plugins { id("com.android.library") }\nandroid { namespace = "a.lib"; compileSdk = 35 }\n')
  const exported = { gradle: '8.9', modules: [
    { path: ':', dir: '', buildFile: null, plugins: [], android: null, java: null, kotlin: null, jvmToolchain: null, dependencies: [] },
    { path: ':app', dir: 'app', buildFile: 'app/build.gradle.kts', plugins: ['com.android.application'], android: { namespace: 'from.gradle' }, java: null, kotlin: null, jvmToolchain: null, dependencies: [] },
    { path: ':lib', dir: 'lib', buildFile: 'lib/build.gradle.kts', plugins: ['com.android.library'], android: { namespace: 'gradle.lib' }, java: null, kotlin: null, jvmToolchain: null, dependencies: [] },
    { path: ':generated', dir: 'generated', buildFile: 'generated/build.gradle', plugins: ['java'], android: null, java: {}, kotlin: null, jvmToolchain: null, dependencies: [] },
  ] }
  const runs = fakeGradle(f, exported)
  const before = call()
  assert.equal(before.state, 'needsImport')
  assert.match(before.summary, /^Needs one Gradle import because app\/build\.gradle\.kts line 3: afterEvaluate hook/)
  assert.deepEqual(call('import', {}), { error: 'Importing with Gradle requires project trust' })
  assert.equal(runs(), 0)

  const imported = call('import', { trust: true })
  assert.equal(imported.ok, true, imported.log)
  assert.equal(runs(), 1)
  assert.equal(imported.state, 'imported')
  assert.match(imported.summary, /^Imported once via Gradle because app\/build\.gradle\.kts line 3: afterEvaluate hook/)
  assert.deepEqual([imported.native, imported.imported, imported.needsImport], [2, 2, 0])
  const args = fs.readFileSync(path.join(f.home, 'gradle-args'), 'utf8').split('\n')
  assert.ok(args.includes('--init-script') && args.includes(path.join(app, 'template/model.init.gradle')) && args.includes('help'))
  assert.ok(args.some(a => a.startsWith('-Dbloodroid.model.plugins=com.android.application ')))
  // The import is one short run on a bounded heap and never reuses a stale configuration.
  assert.ok(args.includes('--no-daemon') && args.some(a => a.startsWith('-Dorg.gradle.jvmargs=-Xmx1g')) && args.includes('-Dorg.gradle.configuration-cache=false'))

  // The cached model answers from now on. Gradle never runs again for these files.
  const after = call()
  assert.equal(after.cached, true)
  assert.equal(after.state, 'imported')
  assert.equal(module(after, ':app').status, 'imported')
  assert.equal(module(after, ':app').android.namespace, 'from.gradle')
  assert.match(module(after, ':app').reasons[0], /afterEvaluate hook/)
  // Projects the reader understood keep the native model.
  assert.equal(module(after, ':lib').status, 'native')
  assert.equal(module(after, ':lib').android.namespace, 'a.lib')
  assert.equal(module(after, ':generated').status, 'imported')
  assert.equal(call('import', { trust: true }).state, 'imported')
  assert.equal(runs(), 1)

  // Sources do not matter. A build file change asks for one more import.
  write('app/src/main/java/A.java', 'class A {}\n')
  assert.equal(call().state, 'imported')
  write('app/build.gradle.kts', 'plugins { id("com.android.application") }\nandroid { namespace = "a.b"; compileSdk = 36 }\nafterEvaluate { println("x") }\n')
  assert.equal(call().state, 'needsImport')
  assert.equal(call('import', { trust: true }).state, 'imported')
  assert.equal(runs(), 2)
  // Once the logic is gone no Gradle run is needed at all.
  write('app/build.gradle.kts', 'plugins { id("com.android.application") }\nandroid { namespace = "a.b"; compileSdk = 36 }\n')
  const native = call()
  assert.equal(native.state, 'native')
  assert.equal(call('import', { trust: true }).state, 'native')
  assert.equal(runs(), 2)
})

test('a failed or missing Gradle leaves the project waiting for import', t => {
  const f = fixture(t)
  f.write('settings.gradle', "include ':app'\n")
  f.write('app/build.gradle', "plugins { id 'com.android.application' }\nandroid { namespace 'a.b' }\nafterEvaluate { }\n")
  const missing = f.call('import', { trust: true })
  assert.equal(missing.ok, false)
  assert.match(missing.log, /Provide gradlew or install Gradle in Studio/)
  const runs = fakeGradle(f, {}, 3)
  const failed = f.call('import', { trust: true })
  assert.equal(failed.ok, false)
  assert.match(failed.log, /Gradle import exited with 3\n[\s\S]*configuring/)
  fakeGradle(f, { nothing: true })
  assert.match(f.call('import', { trust: true }).log, /Gradle did not write a project model/)
  assert.equal(f.call().state, 'needsImport')
  assert.equal(runs(), 2)
})

test('router: reading needs no trust, importing does', t => {
  const { call, denied, create, project, env } = session(t)
  create({ language: 'kotlin' })
  const model = call('model')
  assert.equal(model.ok, true)
  assert.equal(model.summary, 'Read natively')
  assert.deepEqual(model.projects, [{ path: ':', status: 'native', reason: '' }, { path: ':app', status: 'native', reason: '' }])
  assert.equal(model.modules, undefined)
  assert.equal(call('model').cached, true)
  denied('importModel', {})
  // Nothing to import: no Gradle run even with trust.
  assert.equal(call('importModel', { trust: true }).state, 'native')
  fs.appendFileSync(path.join(project, 'app/build.gradle'), '\nafterEvaluate { }\n')
  const changed = call('model')
  assert.equal(changed.state, 'needsImport')
  assert.match(changed.summary, /^Needs one Gradle import because app\/build\.gradle line \d+: afterEvaluate hook/)
  assert.ok(fs.readdirSync(path.join(env.BS_DATA, 'project-model')).length >= 1)
})

test('the direct builder takes plugins and identity from the model', t => {
  const f = fixture(t)
  const run = (op, req) => {
    const out = spawnSync(path.join(bin, 'builder'), [op], { env: { ...f.env, BS_PROJECT: path.join(f.home, 'Timer') }, encoding: 'utf8', input: JSON.stringify(req), timeout: 120000 })
    assert.equal(out.status, 0, out.stderr)
    return JSON.parse(out.stdout)
  }
  const root = path.join(f.home, 'Timer')
  assert.equal(run('create', { root, name: 'Timer', package: 'org.example.timer', language: 'java' }).ok, true)
  const model = f.call('read', { full: true }, { BS_PROJECT: root })
  assert.equal(model.state, 'native')
  const m = model.modules[1]
  assert.deepEqual(m.plugins, ['com.android.application'])
  assert.deepEqual([m.android.namespace, m.android.applicationId, m.android.compileSdk, m.android.minSdk, m.android.targetSdk, m.android.versionCode, m.android.versionName],
    ['org.example.timer', 'org.example.timer', '35', '23', '35', 1, '1.0'])
  // Without Android tools the build stops after the model was read, never in Gradle.
  const built = run('build', { trust: true })
  if (!built.ok) assert.doesNotMatch(built.log, /Custom Android build requires Gradle/)
  else assert.match(built.log, /Project model read natively\./)
  // A script the template check rejects still goes to Gradle exactly as before.
  fs.appendFileSync(path.join(root, 'app/build.gradle'), '\nandroid { buildFeatures { viewBinding true } }\n')
  assert.equal(f.call('read', {}, { BS_PROJECT: root }).state, 'native')
  assert.match(run('build', { trust: true }).log, /Custom Android build requires Gradle\.[^\n]*\nProvide gradlew or install Gradle in Studio\./)
})

test('real Gradle writes the model the reader produces', { skip: process.env.BS_MODEL_GRADLE ? false : 'set BS_MODEL_GRADLE=1 with BS_GRADLE or a gradlew in BS_MODEL_PROJECT' }, t => {
  const f = fixture(t)
  const root = fs.realpathSync(process.env.BS_MODEL_PROJECT)
  const env = { BS_PROJECT: root, PATH: process.env.PATH, JAVA_HOME: process.env.JAVA_HOME || '', BS_GRADLE: process.env.BS_GRADLE || '',
    ANDROID_HOME: process.env.ANDROID_HOME || '', GRADLE_USER_HOME: process.env.GRADLE_USER_HOME || path.join(f.home, 'gradle') }
  const native = f.call('read', { full: true }, env)
  const done = spawnSync(path.join(bin, 'model'), ['import'], { env: { ...f.env, ...env }, encoding: 'utf8', input: '{"trust":true,"compare":true}', timeout: 1500000 })
  assert.equal(JSON.parse(done.stdout).ok, true, done.stdout)
  const file = fs.readdirSync(path.join(f.data, 'project-model')).find(name => name.endsWith('.gradle.json'))
  const gradle = JSON.parse(fs.readFileSync(path.join(f.data, 'project-model', file), 'utf8'))
  const { canonical } = require('../perf/model.cjs')
  for (const m of native.modules.filter(m => m.status === 'native')) {
    assert.deepEqual(canonical(m), canonical(gradle.modules.find(g => g.path === m.path)), m.path)
  }
})
