// Real SDK, compiled builder and deps. Run with BS_FORGE_APK=1, BS_ANDROID_JAR,
// Build Tools on PATH and optionally BS_KOTLIN_{CP,STDLIB} and BS_R8.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {execFileSync} = require('node:child_process')
const {test} = require('node:test')
const enabled = process.env.BS_FORGE_APK === '1'
const app = path.resolve(__dirname, '..')
const bin = process.env.BS_BIN || path.join(app, 'build')

function fixture(t, language) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'D8 test '))
  t.after(() => fs.rmSync(home, {recursive:true, force:true}))
  const root = path.join(home, 'Project ; $ 日本')
  const data = path.join(home, 'data')
  // These tests cover the command-line DEX path. The helper path has its own.
  const env = {...process.env, BS_FORGE_CODE:'0', HOME:home, BS_SESSION:home, BS_DATA:data, BS_PROJECT:root,
    BS_BIN:bin, BS_APP:app}
  if (language === 'java') delete env.BS_R8
  function call(op, request) {
    const result = JSON.parse(execFileSync(path.join(bin, 'builder'), [op], {
      input:JSON.stringify(request), env, timeout:180000
    }))
    assert.equal(result.ok, true, result.log || result.error)
    return result
  }
  call('create', {root, name:'Dex', package:'com.demo.timer', language})
  const source = path.join(root, 'app/src/main/java/com/demo/timer')
  const activity = path.join(source, 'MainActivity.' + (language === 'java' ? 'java' : 'kt'))
  const original = fs.readFileSync(activity, 'utf8')
  assert.ok(original.includes('"Resume"'))
  function edit(label, expected) {
    fs.writeFileSync(activity, original.replace('"Resume"', JSON.stringify(label)))
    const result = call('build', {trust:true})
    assert.match(result.log, expected)
    execFileSync('apksigner', ['verify', result.apk])
    const dex = execFileSync('unzip', ['-p', result.apk, 'classes.dex'], {maxBuffer:16 << 20})
    assert.ok(dex.includes('Lcom/demo/timer/MainActivity;'))
    assert.ok(dex.includes(label + '\0'))
    assert.ok(!dex.includes('\x06Resume\0'))
    return dex
  }
  function cache() {
    const dir = path.join(data, 'forge-dex')
    const files = fs.readdirSync(dir).filter(p => p.endsWith('.cache'))
    assert.equal(files.length, 1)
    return path.join(dir, files[0])
  }
  return {home, root, source, edit, cache}
}

test('D8 desugars calls against original interfaces and invalidates the library archive',
  {skip: !enabled}, t => {
    const {home, root, source, edit, cache} = fixture(t, 'java')
    const libs = path.join(root, 'app/libs')
    const file = path.join(home, 'Stable.java')
    const classes = path.join(home, 'classes')
    fs.mkdirSync(libs)
    fs.mkdirSync(classes)
    fs.appendFileSync(path.join(root, 'app/build.gradle'),
      "\ndependencies { implementation fileTree(dir: 'libs', include: ['*.jar']) }\n")
    fs.writeFileSync(path.join(source, 'Caller.java'), `package com.demo.timer;
      public class Caller implements lib.Stable {
        public String value() { System.out.println(run());
          return lib.Stable.label(); }
      }`)
    // Cross the split threshold without a large checked-in jar or thousands of methods.
    const constants = Array.from({length:18}, (_, i) =>
      'String s' + i + '="' + i + 'x'.repeat(60000) + '";').join('\n')
    function library(version) {
      fs.writeFileSync(file, `package lib;
        public interface Stable {
          default String run() { Runnable r = () -> System.out.println(label()); r.run(); return label(); }
          static String label() { return "${version}"; }
          ${constants}
        }`)
      execFileSync('javac', ['--release', '8', '-proc:none', '-d', classes, file])
      execFileSync('jar', ['cf', path.join(libs, 'local demo.jar'), '-C', classes, '.'])
    }
    library('jar-v1')
    assert.ok(edit('first-body', /D8 libraries built/).includes('jar-v1'))
    const dex = edit('second-body', /D8 libraries reused/)
    assert.ok(!dex.includes('first-body'))
    const saved = path.join(home, 'classes.dex')
    fs.writeFileSync(saved, dex)
    const dump = execFileSync('dexdump', ['-d', saved], {encoding:'utf8', maxBuffer:16 << 20})
    assert.match(dump, /invoke-static .*Llib\/Stable\$-CC;\.label:/)
    assert.match(dump, /invoke-static .*Llib\/Stable\$-CC;\.\$default\$run:/)
    assert.match(dump, /Stable\$\$ExternalSyntheticLambda/)
    assert.doesNotMatch(dump, /ExternalSyntheticThrowNSME/)
    const archive = cache()
    const corrupt = fs.readFileSync(archive)
    corrupt[corrupt.length - 1] ^= 1
    fs.writeFileSync(archive, corrupt)
    assert.ok(edit('after-corruption', /D8 libraries built/).includes('jar-v1'))
    library('jar-v2')
    const changed = edit('after-dependency', /D8 libraries built/)
    assert.ok(changed.includes('jar-v2') && !changed.includes('jar-v1'))
  })

test('Kotlin body edits keep stdlib in final dex across independent builder runs',
  {skip: !enabled || !process.env.BS_KOTLIN_CP}, t => {
    const {edit, cache} = fixture(t, 'kotlin')
    const first = edit('kotlin-before', /D8 libraries built/)
    const archive = fs.statSync(cache())
    const second = edit('kotlin-after', /D8 libraries reused/)
    assert.equal(fs.statSync(cache()).ino, archive.ino)
    assert.ok(first.includes('Lkotlin/jvm/internal/Intrinsics;'))
    assert.ok(second.includes('Lkotlin/jvm/internal/Intrinsics;'))
    assert.ok(!second.includes('kotlin-before'))
  })
