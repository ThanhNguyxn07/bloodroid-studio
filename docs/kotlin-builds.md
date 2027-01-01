# Kotlin and Java compilation

The direct build compiles Kotlin, Java and DEX inside the [build
helper](build-helper.md): one small JVM per build that also merges manifests
and signs, and that exits when the build ends. An edit pays for the files it
touches and for one JVM start, not for three JVM starts and a whole-program
compile, and nothing stays in memory between builds.

On the generated Kotlin app, a code edit rebuilds the signed APK in about
4.1 s, where it took about 5.7 s, and peaks at about 245 MiB, where the
command-line compiler peaked at about 265 MiB. On two cores it is about
4.2 s against 5.9 s. Without the class archive that Setup prepares (see
[Memory](#memory)) it is about 4.9 s at about 236 MiB.

## Keeping the compiler warm

`BS_FORGE_WARM=1` in the environment Studio starts with keeps the helper
loaded between builds. A Kotlin edit then rebuilds the APK in under a second
and a Java edit in about 0.2 s. The cost is memory: the helper holds about
280 MiB until it has been idle for two minutes (`BS_FORGE_IDLE_MS`) or the
window closes. It is off unless you set it.

## What runs where

| Step | How | Repeats on an edit |
| --- | --- | --- |
| Kotlin | Kotlin's Build Tools API, in the helper, with incremental compilation | Changed files and the files that use what changed |
| Java | `javac` through `javax.tools`, in the helper | Only when a Java source or the shape of a Kotlin class changed |
| KSP | KSP's command-line tool, as its own short process | Only when a source changed, and then for the changed files |
| kapt | The kapt compiler plugin, in the helper | Whenever a source changed, for all sources |
| DEX | D8 as a library, in the helper, one DEX file per class | Changed classes and classes desugared against them |
| Library DEX | D8, once per set of jars and tools | Never, until a jar or tool changes |

Kotlin sees Java declarations from source. `javac` then compiles Java against
the Kotlin classes. A change inside a Kotlin function body leaves the shape of
its class alone, so `javac` does not run again. Shape means what Java code
can see: names, signatures, constants and inner classes of everything that is
not private.

Application classes are merged into `classes.dex`. Libraries keep their own
`classes2.dex` and up, compressed once and copied into every package. D8
records which classes it read while desugaring a class, for example an
interface with default methods, and dexes the dependent class again when the
other one changes.

Compiler errors and warnings have the form the command-line compilers print:
`/path/File.kt:3:5: error: text`.

## State

Everything kept between builds is under `$BS_DATA/forge-code`:

| Path | Content |
| --- | --- |
| `<project digest>/classes/kotlin`, `classes/java` | Compiled classes |
| `<project digest>/kotlin-ic` | Incremental caches of the Kotlin compiler |
| `<project digest>/dex` | One DEX file per class, the merged `classes.dex` and the desugaring graph |
| `<project digest>/gen` | Generated Java sources under stable paths |
| `<project digest>/ksp`, `kapt` | Generated sources and processor caches |
| `snapshots` | Class path snapshots for the Kotlin compiler, one per library, shared by all projects |
| `libraries/<digest>` | Library DEX, shared by all projects with the same jars |

A changed compiler, library, plugin or option starts the project from
nothing. So does removing `app/build`. Removing `$BS_DATA/forge-code` only
costs one full compilation. Sources are compared by content, so a file whose
time did not change is still seen.

The APK and DEX cache described in [Android debug builds](android-build.md)
sits in front of this stage. A resource-only edit or an unchanged project
never reaches the compilers.

## Memory

The helper's heap limit is a quarter of the memory that is free when it
starts, at least 256 MiB and at most 768 MiB. `BS_FORGE_HEAP_MB` sets it. The
limit is a ceiling for large modules: the heap starts at 16 MiB, grows only
as far as the live data needs and keeps a small young generation. The helper
uses the serial collector and the first JIT tier only, which starts faster,
needs less memory and leaves both cores of a small laptop to the compilers.

The build ends the helper when it is done, so its memory is back with the
system before the next edit. A helper whose builder died exits after five
seconds without a request, and every helper exits when the Studio window
closes.

A cold JVM spends about a fifth of a Kotlin build parsing and verifying
compiler classes. Setup takes that work out of the build: after it installs
or updates tools it compiles a small project once and writes the compiler
classes to a class data archive (`helper.jsa`, about 105 MB on disk, beside
the helper classes), and the helper of each Kotlin build maps it.

- A build never writes the archive. Without one it compiles the same way,
  about 0.8 s slower, at no more memory.
- Writing takes about 11 s and 660 MiB. Setup skips it when less than 2 GiB
  of memory is free, and writes it the next time it installs something. It
  still compiles the helper itself, which needs about 140 MiB, so that the
  first build does not.
- The archive belongs to one version of the JDK, the Kotlin tools and Studio.
  After any of them changes, builds run without it until Setup runs again.
  Setup removes the archives of replaced versions.
- `BS_FORGE_ARCHIVE=0` turns it off, for Setup and for builds.
- Only a helper started for a Kotlin compile maps the archive: a helper that
  only signs stays at about 45 MiB.

Setup runs `builder forge-archive` for this, with the environment it gives
build workers. It prints nothing and exits with 0 when the archive is in
place, and is the one place for class data archives of build tools:
`forge_code.archive()` in `native/forge_code.blood` stages the training
project and `forge_helper.archive()` runs the JVM that writes the file.

KSP runs in a second JVM for the seconds it needs, with a heap limit of
512 MiB or the helper's limit if that is lower (`BS_FORGE_KSP_HEAP_MB`).

When a compiler runs out of memory the build says so, the helper restarts
with the next build, and no partial output is published.

## When the command-line compilers run

The build falls back to `kotlinc`, `javac` and D8 as separate processes, with
a note in the log, when:

- `BS_FORGE_HELPER=0` or `BS_FORGE_CODE=0` is set
- the project has no Kotlin and the helper is not kept warm. A cold helper
  gains nothing over `javac` and D8 there, and the helper is not running
  beside them
- the Build Tools API jars are missing. Installing the Kotlin tools again in
  Setup adds them (about 0.4 MB)
- the project takes jars from `app/libs`. Such a jar may refer to the
  application, so everything is dexed in one pass
- D8 needs classes that exist once per application, or the application does
  not fit one DEX file
- the helper fails for a reason other than the project's own code

Errors in the project's code are reported once and never retried with the
other compilers.

## Tools

Setup installs these next to the Kotlin 2.1.21 compiler, each pinned by
SHA-256:

| Part | Artifacts | Size |
| --- | --- | --- |
| Kotlin tools | `kotlin-build-tools-api`, `kotlin-build-tools-impl`, `kotlin-compiler-runner`, `kotlin-daemon-client` | 0.4 MB |
| Kotlin tools | Compiler plugins for Compose, kotlinx.serialization and Parcelize | 1.8 MB |
| Annotation processing (optional) | KSP 2.1.21-2.0.2 and `kotlin-annotation-processing-embeddable` | 66 MB |

The helper compiles its own sources against the API jar only after checking
the digests. The compiler itself loads in a class loader of its own that sees
nothing of the helper but the API.

## Module models

`builder build` covers the generated single-module app. Projects with
modules, plugins and annotation processors use the same engine through
`builder code`, which compiles one module from a model and keeps its state in
the output directory. It reads `{"trust":true,"model":{...},"out":"/abs/dir"}`
and returns `ok`, `log`, `out` and `classes`, the two class directories.
Paths are absolute.

| Field | Meaning |
| --- | --- |
| `name` | Kotlin module name. Defaults to `app` |
| `sources` | Source directories and files, Kotlin and Java, including generated ones such as `R.java` |
| `classpath` | Jars and class directories, in order. Class directories of other modules are followed by content |
| `platform` | `android.jar`. Defaults to `BS_ANDROID_JAR` |
| `jvmTarget`, `languageVersion` | For both compilers. Defaults are `1.8` and the compiler's own |
| `plugins` | `compose`, `serialization`, `parcelize`, or the path of a plugin jar |
| `pluginOptions` | `plugin:<id>:<key>=<value>` strings |
| `kotlinArgs`, `javaArgs` | Further compiler arguments |
| `ksp` | `processors` (the processor class path) and `options`. `tool` replaces the installed KSP jars |
| `kapt` | `processors` and `options`. `tool` replaces the installed kapt jar |
| `compiler` | `api` and `jars` of another Kotlin release, for projects that pin their own |
| `dex`, `minSdk` | Also write `classes.dex` for the module's classes |
| `root` | Project directory. Defaults to the open project |
| `clean` | Start from nothing |

The runtime libraries of a plugin, such as `kotlin-parcelize-runtime` or the
Compose runtime, are ordinary class path entries. KSP writes Kotlin and Java
sources, which compile with the module. Resources and class files that a
processor writes are left in `out/ksp` and are not packaged yet.

kapt is supported for compatibility. It generates stubs for every Kotlin file
and runs all processors whenever a source changed. With the Kotlin 2.1
compiler it analyses sources as language version 1.9. Prefer KSP where a
library offers it.

## Checks

```sh
BS_FORGE_APK=1 node --test tests/forge-code.test.cjs
```

The test file lists the tools it needs. `perf/forge/code.init.gradle` and
`perf/forge/code.cjs` compare `builder code` with Gradle on a real project:
the init script writes what Gradle hands to the Kotlin compiler, KSP and
`javac`, and the second script compiles each module from that and compares
the class files.

```sh
FORGE_DUMP=/tmp/dump ./gradlew -I perf/forge/code.init.gradle :app:compileDebugKotlin :app:compileDebugJavaWithJavac
node perf/forge/code.cjs /tmp/dump /tmp/out
```
