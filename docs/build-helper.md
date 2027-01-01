# Build helper

Some Android tools exist only as Java libraries. Starting a JVM for each
call costs more than the work itself, so the direct build keeps one small
JVM for them: the build helper. Signing, signature verification and
manifest merging use it today. It is the place for later tools that need
a warm JVM.

## Lifetime

- A build starts the helper when it has work for it. Nothing starts it at
  launch.
- A build that has to compile code asks the helper to exit first and
  starts it again for signing. Compilers and the helper never hold memory
  at the same time.
- A build asks the helper to exit as soon as it has signed. Nothing stays
  in memory after a build.
- The first build on a machine signs with `apksigner` and compiles the
  helper classes once it is done, so that no two JVMs overlap.
- The helper classes live in one jar. The JVM writes a class archive next
  to it on its first exit and maps it on later starts, which roughly halves
  the start and lowers its memory.
- A helper that no build stops exits after five seconds without a request
  (`BS_FORGE_IDLE_MS`), when
  its socket file is removed or replaced, and when the Studio window
  closes and removes the session directory.
- One helper serves a session. A second start finds the first one
  listening and exits.
- The heap is capped at 96 MiB (`BS_FORGE_HEAP_MB`), with the serial
  collector, the light JIT compiler, a 96 MiB class space and a 32 MiB
  code cache. It holds about 50 MiB while it runs. After two quiet
  seconds it collects once and returns free heap to the system. While idle
  it wakes once a second to check its socket and the clock.
- `BS_FORGE_HELPER=0` turns it off. The build then runs the command-line
  tools.

The builder never depends on the helper. When it is missing, still
starting or fails, the build uses `apksigner` or reports that merging
needs the helper.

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

## Adding a tool

Add a class under `forge/` that implements `ForgeHelper.Op`, and name its
operations in `ForgeHelper.TOOLS`. The class loads on first use, so a tool
whose JARs are missing only disables its own operations. Put its JARs on
the class path in `native/forge_helper.blood`, pinned by SHA-256, and call
it with `forge_helper.request`. List the source file in
`electron/package-app.cjs`.
