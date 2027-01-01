# Project model: reading Gradle build files without Gradle

Studio reads `settings.gradle(.kts)`, every `build.gradle(.kts)` and
`gradle/libs.versions.toml` itself and keeps one model per Gradle project.
The reader is written in Blood, never runs a script and starts no JVM. The
status bar shows the result for the open project:

| Status | Meaning |
| --- | --- |
| Read natively | Every project was read from the build files. Gradle was not run. |
| Needs one Gradle import because *reason* | Some build logic cannot be read. Click the status to import. |
| Imported once via Gradle because *reason* | Gradle ran once. The saved model is used until a build file changes. |

The tooltip and the dialog list each project with its own reason, for example
`app/build.gradle.kts line 12: afterEvaluate hook runs build logic`.

This stage delivers the reader, the model, its cache and the status. Direct
builds still cover the generated single-module project described in
[Android debug builds](android-build.md); they now take the namespace and the
Kotlin plugin from the model. Apps with library modules build from the
model as described in [Module builds](module-builds.md).

## What is read

- Settings: `include`, `includeBuild`, `rootProject.name`, custom
  `projectDir`, `versionCatalogs` files and feature previews.
- Plugins: `plugins {}` with `id`, `kotlin()`, `alias(libs.plugins.x)`,
  back-ticked names, `apply false`, and `apply plugin:`.
- Android: namespace, compile, minimum and target SDK, application ID,
  version code and name, build types including `initWith`, flavor dimensions
  and product flavors, `buildConfigField`, `resValue`, build features,
  compile options and source sets.
- Kotlin and Java: `jvmTarget`, `jvmToolchain`, source and target
  compatibility.
- Dependencies in every configuration: coordinates as strings, maps or named
  arguments, catalog libraries and bundles, `platform`, `enforcedPlatform`,
  `testFixtures`, `project(":x")`, type-safe `projects.x`, `files` and
  `fileTree`, with `exclude` and `isTransitive`.
- Values: `val` and `def`, `ext` and `extra`, `gradle.properties`, string
  templates, `rootProject.ext`, catalog versions and `apply from:` scripts
  inside the project.
- Root `allprojects {}` and `subprojects {}` blocks are applied to the
  projects they name.

The model lists the plugins that shape a build. Tooling plugins whose
configuration does not change what is compiled, such as checkstyle, detekt,
ktlint, spotless, publishing and signing, are accepted and left out.

## What needs Gradle

The reader marks a project for import when the scripts contain logic it
cannot follow, and records the file, line and cause:

- plugins from `buildSrc`, `build-logic` or another included build
- plugins the reader does not know and blocks that belong to them
- `afterEvaluate`, `androidComponents`, variant callbacks and task
  configuration that changes compilation
- conditions, loops, functions, environment and file reads
- values that are computed and not declared, and catalog entries that are missing
- native builds, Kotlin Multiplatform and settings scripts that compute the
  project list

Logic in the root script that can reach other projects marks all of them. A
root project that builds nothing and only registers its own tasks stays
native.

## Import once

Importing runs the project's `gradlew`, or the managed Gradle, with
`template/model.init.gradle` and the `help` task. The init script writes the
same JSON from the configured projects. It needs project trust, because
Gradle runs the build scripts. The run uses no daemon and a 1 GB heap,
whatever the project requests, so nothing stays in memory afterwards.
Projects the reader understood keep the native
model; the others take the Gradle model. A failed import changes nothing and
returns the Gradle output.

Gradle is not run again until a build file changes. Sources and resources do
not count.

## Cache

One record per project root is stored in `$BS_DATA/project-model`. Its key is
a SHA-256 over every input the reader used: settings and build scripts,
applied scripts, version catalogs, `gradle.properties`, the wrapper
properties, files of included builds and `buildSrc`, the listings of
directories named by `fileTree`, and markers for files that were looked for
and absent. A later read with the same hash returns the saved record. A
record that cannot be parsed is rebuilt.

## Model

`build/model read` takes `{"full":true}` and returns the summary and one
entry per project. Values are the declared ones; an undeclared value is
`null`.

```json
{"status":"native","reasons":[],"path":":app","dir":"app","buildFile":"app/build.gradle.kts",
 "plugins":["com.android.application","org.jetbrains.kotlin.android"],
 "android":{"namespace":"org.example.app","compileSdk":"35","minSdk":"23","targetSdk":"35",
  "applicationId":"org.example.app","versionCode":1,"versionName":"1.0",
  "buildTypes":[{"name":"debug","debuggable":true,"minifyEnabled":false,"shrinkResources":false,
   "applicationIdSuffix":null,"versionNameSuffix":null}],
  "flavorDimensions":[],"productFlavors":[],"buildConfigFields":[],"resValues":[],
  "buildFeatures":{"compose":true},
  "compileOptions":{"sourceCompatibility":"17","targetCompatibility":"17","coreLibraryDesugaringEnabled":false},
  "sourceSets":[]},
 "java":null,"kotlin":{"jvmTarget":"17"},"jvmToolchain":null,
 "dependencies":[{"configuration":"implementation","kind":"module","group":"androidx.core","name":"core-ktx","version":"1.15.0"},
  {"configuration":"implementation","kind":"project","path":":core:data"}]}
```

`status` is `native`, `import` (waiting for an import) or `imported`. Source
sets list only directories that differ from the defaults.

Router operations: `model` returns the summary and per-project status and
needs no trust. `importModel` requires `{"trust":true}`.

## Checks

```sh
node --test tests/project-model.test.cjs
node perf/model.cjs /path/to/project             # read time, peak memory, counts
node perf/model.cjs /path/to/project --gradle    # run Gradle once and diff every project
```

The second form exits with 1 when a natively read project differs from what
Gradle reports. The test file runs the same comparison when
`BS_MODEL_GRADLE=1` and `BS_MODEL_PROJECT` are set.
