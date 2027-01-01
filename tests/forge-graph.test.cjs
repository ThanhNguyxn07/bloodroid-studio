// Module-graph builds: an app with library modules built without Gradle.
// The first test needs only the compiled workers. The others build a real
// APK: run them with BS_GRAPH_APK=1, JDK 17, BS_ANDROID_JAR, SDK build-tools
// (aapt, aapt2, apksigner, zipalign) on PATH, BS_KOTLIN_CP, BS_KOTLIN_STDLIB,
// BS_R8, the manifest merger jars (BS_MERGER_DIR, GRADLE_USER_HOME or
// GRADLE_RO_DEP_CACHE) and network access to Maven Central.
const assert = require('node:assert/strict')
const {execFileSync, spawnSync} = require('node:child_process')
const {createHash} = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {test} = require('node:test')

const app = path.resolve(__dirname, '..')
const bin = process.env.BS_BIN || path.join(app, 'build')
const real = {skip:process.env.BS_GRAPH_APK !== '1' && 'Set BS_GRAPH_APK=1 with Android and Kotlin tools'}

const android = (plugin, namespace, rest = '') => `plugins {
    id '${plugin}'
    id 'org.jetbrains.kotlin.android'
}
android {
    namespace '${namespace}'
    compileSdk 35
    defaultConfig { minSdk 23${plugin.endsWith('application') ? `\n        applicationId '${namespace}'\n        targetSdk 35\n        versionCode 1\n        versionName '1.0'` : ''} }
    compileOptions {
        sourceCompatibility JavaVersion.VERSION_17
        targetCompatibility JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = '17' }
${rest}}
`

const files = {
  'settings.gradle': "rootProject.name = 'Multi'\ninclude ':app', ':feature', ':core', ':util'\n",
  'build.gradle': "plugins {\n    id 'com.android.application' version '8.7.3' apply false\n}\n",
  'app/build.gradle': android('com.android.application', 'com.example.multi') + "dependencies {\n    implementation project(':feature')\n}\n",
  'feature/build.gradle': android('com.android.library', 'com.example.feature') +
    "dependencies {\n    api project(':util')\n    implementation project(':core')\n}\n",
  'core/build.gradle': android('com.android.library', 'com.example.core').replace("    id 'org.jetbrains.kotlin.android'\n", '').replace("    kotlinOptions { jvmTarget = '17' }\n", ''),
  'util/build.gradle': "plugins {\n    id 'org.jetbrains.kotlin.jvm'\n}\nkotlin { jvmToolchain(17) }\n",
  'app/src/main/AndroidManifest.xml': `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:label="@string/app_name">
        <activity android:name=".MainActivity" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`,
  'app/src/main/res/values/strings.xml': '<resources>\n    <string name="app_name">Multi</string>\n</resources>\n',
  'app/src/main/assets/note.txt': 'app\n',
  'app/src/main/java/com/example/multi/MainActivity.kt': `package com.example.multi

import android.app.Activity
import android.os.Bundle
import com.example.feature.Greeter
import com.example.util.Words

class MainActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        title = Words.shout(Greeter(this).greet("Resume")) + getString(com.example.feature.R.string.feature_title)
    }
}
`,
  'feature/src/main/AndroidManifest.xml': `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.VIBRATE" />
</manifest>
`,
  'feature/src/main/res/values/strings.xml': '<resources>\n    <string name="feature_title">Feature</string>\n</resources>\n',
  'feature/src/main/java/com/example/feature/Greeter.kt': `package com.example.feature

import android.content.Context
import com.example.core.Store
import com.example.util.Words

class Greeter(private val context: Context) {
    fun greet(name: String): String =
        Words.shout(context.getString(R.string.feature_title)) + " " + Store(context).label() + " " + name
}
`,
  'core/src/main/AndroidManifest.xml': '<?xml version="1.0" encoding="utf-8"?>\n<manifest xmlns:android="http://schemas.android.com/apk/res/android" />\n',
  'core/src/main/res/values/strings.xml': '<resources>\n    <string name="core_label">Core</string>\n</resources>\n',
  'core/src/main/assets/note.txt': 'core\n',
  'core/src/main/java/com/example/core/Store.java': `package com.example.core;

import android.content.Context;

public class Store {
    public static final int VERSION = 3;
    private final Context context;

    public Store(Context context) { this.context = context; }

    public String label() { return context.getString(R.string.core_label) + VERSION; }
}
`,
  'util/src/main/java/com/example/util/Words.kt': `package com.example.util

object Words {
    fun shout(text: String): String = text.uppercase() + "!"
}
`,
}

function project(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bloodroid-graph-'))
  t.after(() => fs.rmSync(home, {recursive:true, force:true}))
  const root = path.join(home, 'project')
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), {recursive:true})
    fs.writeFileSync(path.join(root, name), text)
  }
  fs.mkdirSync(path.join(home, 'session'), {mode:0o700})
  const env = {...process.env, HOME:home, BS_SESSION:path.join(home, 'session'), BS_APP:app, BS_BIN:bin,
    BS_DATA:path.join(home, 'data'), BS_PROJECT:root, BS_KEY:'graph'}
  const build = (extra = {}) => {
    const child = spawnSync(path.join(bin, 'builder'), ['build'], {input:'{"trust":true}', env:{...env, ...extra},
      encoding:'utf8', timeout:900000, maxBuffer:32 << 20})
    assert.ifError(child.error)
    assert.equal(child.status, 0, child.stderr)
    return JSON.parse(child.stdout)
  }
  const edit = (name, from, to) => {
    const file = path.join(root, name), text = fs.readFileSync(file, 'utf8')
    assert.ok(text.includes(from), from)
    fs.writeFileSync(file, text.replace(from, to))
  }
  return {root, env, build, edit}
}

test('a project the graph cannot build goes to Gradle with the reason', t => {
  const {root, build, edit} = project(t)
  fs.writeFileSync(path.join(root, 'gradlew'), 'echo "wrapper $@" >&2\nexit 7\n')
  edit('feature/build.gradle', "    kotlinOptions { jvmTarget = '17' }\n",
    "    kotlinOptions { jvmTarget = '17' }\n    flavorDimensions 'tier'\n    productFlavors { free { dimension 'tier' } }\n")
  const flavors = build()
  assert.equal(flavors.ok, false)
  assert.match(flavors.log, /wrapper --console=plain :app:assembleDebug/)
  assert.match(flavors.log, /:feature: product flavors need Gradle/)
  edit('feature/build.gradle', "    flavorDimensions 'tier'\n    productFlavors { free { dimension 'tier' } }\n", '')
  edit('core/build.gradle', "compileSdk 35", "compileSdk 35\n    buildFeatures { viewBinding true }")
  assert.match(build().log, /:core: Compose, view binding, data binding and AIDL need Gradle[^]*wrapper --console=plain/)
  edit('core/build.gradle', 'viewBinding true', 'viewBinding false')
  edit('app/build.gradle', "implementation project(':feature')", "implementation project(':feature')\n    kapt 'com.example:processor:1.0'")
  assert.match(build().log, /wrapper --console=plain/)
  // The graph is off on request, and a single app with a wrapper keeps the wrapper.
  edit('app/build.gradle', "\n    kapt 'com.example:processor:1.0'", '')
  assert.match(build({BS_FORGE_GRAPH:'0'}).log, /wrapper --console=plain/)
  assert.equal(fs.existsSync(path.join(root, 'app/build/outputs/apk/debug/app-debug.apk')), false)
})

test('modules build once, in parallel, and only again when their inputs or an ABI below them change', real, t => {
  const {root, build, edit, env} = project(t)
  const apk = path.join(root, 'app/build/outputs/apk/debug/app-debug.apk')
  const first = build()
  assert.equal(first.ok, true, first.log)
  assert.equal(first.apk, apk)
  assert.equal(first.package, 'com.example.multi')
  assert.equal(first.activity, 'com.example.multi.MainActivity')
  assert.match(first.log, /Module graph of 4 modules/)
  assert.match(first.log, /6 of 6 nodes built, 0 kept/)
  assert.equal(first.sha256, createHash('sha256').update(fs.readFileSync(apk)).digest('hex'))
  const run = (cmd, ...args) => execFileSync(cmd, args, {env, maxBuffer:64 << 20}).toString('latin1')
  const names = run('unzip', '-Z1', apk).split('\n')
  for (const name of ['AndroidManifest.xml', 'resources.arsc', 'classes.dex', 'classes5.dex', 'assets/note.txt',
    'META-INF/app_debug.kotlin_module', 'META-INF/util.kotlin_module', 'kotlin/kotlin.kotlin_builtins']) {
    assert.ok(names.includes(name), name)
  }
  assert.equal(run('unzip', '-p', apk, 'assets/note.txt'), 'app\n')
  const dex = run('unzip', '-p', apk, 'classes*.dex')
  for (const name of ['Lcom/example/multi/MainActivity;', 'Lcom/example/feature/Greeter;', 'Lcom/example/core/Store;',
    'Lcom/example/util/Words;', 'Lcom/example/feature/R$string;', 'Lcom/example/core/R$string;', 'Lkotlin/jvm/internal/Intrinsics;']) {
    assert.ok(dex.includes(name), name)
  }
  assert.match(run('aapt', 'dump', 'badging', apk), /uses-permission: name='android.permission.VIBRATE'/)
  run('apksigner', 'verify', apk)
  run('zipalign', '-c', '4', apk)

  assert.match(build().log, /^APK cache hit/)

  // A method body in a leaf module: one node, and its dependent is kept.
  edit('core/src/main/java/com/example/core/Store.java', '+ VERSION', '+ "-" + VERSION')
  const body = build()
  assert.match(body.log, /1 of 6 nodes built, 1 kept by an unchanged ABI/)
  assert.match(body.log, /:feature · not recompiled/)
  assert.match(body.log, /Resources unchanged/)

  // A constant is part of the ABI, because compilers copy it into dependents.
  edit('core/src/main/java/com/example/core/Store.java', 'VERSION = 3', 'VERSION = 4')
  assert.match(build().log, /2 of 6 nodes built, 1 kept/)

  // A new parameter changes the ABI of :util, which :feature exports to the app.
  edit('util/src/main/java/com/example/util/Words.kt', 'text: String)', 'text: String, mark: String = "!")')
  const abi = build({BS_FORGE_JOBS:'1'})
  assert.match(abi.log, /3 of 6 nodes built, 0 kept/)
  assert.match(abi.log, /at most 1 at once \(1 cores/)

  // A string value changes no class. A new name recompiles what can see it.
  edit('feature/src/main/res/values/strings.xml', '>Feature<', '>Feature two<')
  const value = build()
  assert.match(value.log, /0 of 6 nodes built/)
  assert.ok(run('aapt', 'dump', '--values', 'resources', apk).includes('Feature two'))
  edit('core/src/main/res/values/strings.xml', '</resources>', '    <string name="core_extra">Extra</string>\n</resources>')
  assert.match(build().log, /[34] of 6 nodes built/)

  // A compile error keeps the last good APK and the work of the other nodes.
  const good = fs.readFileSync(apk)
  edit('feature/src/main/java/com/example/feature/Greeter.kt', '+ " " + name', '+ " " + nam')
  edit('core/src/main/java/com/example/core/Store.java', 'VERSION = 4', 'VERSION = 5')
  const broken = build()
  assert.equal(broken.ok, false)
  assert.equal(broken.apk, '')
  assert.match(broken.log, /:feature failed\.[^]*Greeter\.kt/)
  assert.deepEqual(fs.readFileSync(apk), good)
  edit('feature/src/main/java/com/example/feature/Greeter.kt', '+ " " + nam', '+ " " + name')
  const fixed = build()
  assert.equal(fixed.ok, true, fixed.log)
  assert.doesNotMatch(fixed.log, /:core · Java/)

  // Memory for jobs bounds how many run at once.
  fs.rmSync(path.join(env.BS_DATA, 'forge-graph'), {recursive:true})
  const tight = build({BS_FORGE_MEM_MB:'800'})
  assert.equal(tight.ok, true, tight.log)
  assert.match(tight.log, /6 of 6 nodes built/)
  assert.match(tight.log, /at most [12] at once \(\d+ cores, 800 MiB/)
})
