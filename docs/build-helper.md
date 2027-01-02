# Build helper

Some Android tools exist only as Java libraries. Starting a JVM for each
call costs more than the work itself, so the direct build keeps one small
JVM for them: the build helper. Signing, signature verification, manifest
merging and the whole code stage use it: Kotlin, `javac` and D8. See
[Kotlin and Java compilation](kotlin-builds.md).

## Lifetime

- A build starts the helper when it has work for it. Nothing starts it at
  launch.
- A build that runs the command-line compilers asks the helper to exit
  first and starts it again for signing. Those compilers and the helper
  never hold memory at the same time.
- A build asks the helper to exit as soon as it has signed. Nothing stays
  in memory after a build. With `BS_FORGE_WARM=1` it stays instead, for
  faster builds at the cost of the memory it holds, and exits after two
  minutes without a request (`BS_FORGE_IDLE_MS`). See [Kotlin and Java
  compilation](kotlin-builds.md).
- Setup compiles the helper classes. Where it has not, the first build signs
  with `apksigner` and compiles them once it is done, so that no two JVMs
  overlap. A Kotlin build compiles them before it starts the helper.
- A helper that no build stops exits after five seconds without a request,
  when its socket file is removed or replaced, and when the Studio window
  closes and removes the session directory.
- A helper started for a Kotlin compile maps the compiler's class data
  archive when Setup has written one. No build writes it. A helper started
  for signing alone does not map it, and makes way when a compile is asked
  of it.
- One helper serves a session. A second start finds the first one
  listening and exits.
- The heap limit is a quarter of the memory that is free at start, at least
  256 MiB and at most 768 MiB (`BS_FORGE_HEAP_MB`). Signing and merging use
  a few MiB of it, and a helper that only signs holds about 50 MiB. The
  Kotlin compiler uses more while it runs. The helper runs the serial
  collector and the first JIT tier only, with a 4 MiB start heap, a 320 MiB
  class space and a 48 MiB code cache. A helper that stays collects as soon
  as a build has no next request and returns free heap to the system. While
  idle it wakes once a second to check its socket and the clock.
- A request that runs out of memory gets its error, and the helper then
  exits. The next build starts a new one.
- `BS_FORGE_HELPER=0` turns it off. The build then runs the command-line
  tools.

The generated app never depends on the helper. When it is missing, still
starting or fails, the build uses `apksigner`, `kotlinc`, `javac` and the
D8 command. Manifest merging and `builder code` report that they need the
helper.

## Protocol

The helper listens on the Unix socket `forge.sock` in the session
directory, readable by the user only. Each connection carries one request.

```text
<identity>
<operation>
<key>=<value>
...
```

The client sends UTF-8 lines and closes its writing side. A value cannot
contain a line break. Requests are limited to 4 MiB. The reply is one of
these.

| Reply | Meaning |
| --- | --- |
| `ok` and result lines | The operation succeeded |
| `error` and a message | The operation failed. The helper keeps running |
| `stale` | The identity differs. The helper exits and the client starts a new one |

The identity names the helper sources, the JDK and the tool JARs. A Studio
update or a changed tool therefore replaces a running helper.

| Operation | Arguments | Result |
| --- | --- | --- |
| `ping` | none | empty |
| `quit` | none | Replies, then exits |
| `warm` | `ks`, `pass`, `alias` | Loads the signing classes and the key |
| `sign` | `in`, `out`, `ks`, `pass`, `alias` | Signs, verifies and returns `sha256=` of the output |
| `verify` | `apk` | Verifies the signature |
| `merge` | `main`, `out`, `overlay`, `library`, `namespace`, `property`, `placeholder`, `feature` | Writes the merged manifest and returns warnings |
| `compile` | `state`, `work`, `kt`, `java`, `gen`, `cp`, `boot`, compiler, plugin, processor and D8 jars | Compiles and dexes what changed. Returns one log line per step and the warnings |

A reply of `error` whose message starts with `helper: ` is a fault of the
helper and not of the input. The builder then uses the command-line tools.

## Adding a tool

Add a class under `forge/` that implements `ForgeHelper.Op`, and name its
operations in `ForgeHelper.TOOLS`. The class loads on first use, so a tool
whose JARs are missing only disables its own operations. Put its JARs on
the class path in `native/forge_helper.blood`, pinned by SHA-256, and call
it with `forge_helper.request`. List the source file in
`electron/package-app.cjs`.

A tool with large libraries of its own, such as the Kotlin compiler or D8,
stays off the helper class path. The launcher moves its classes into a
folder of their own (`kotlin/`, `d8/`), and `ForgeHelper.tool` loads them
on first use in a class loader that holds those classes and the jars named
in the request. Tools cannot see each other, and their libraries cost
nothing until a build needs them.
