# Contributing to Bloodroid Studio

Thank you for helping. Bloodroid Studio aims to replace Android Studio on
modest hardware, so every change is judged on three things first: idle memory
must not go up, peak memory must not go up, and builds must not get slower.

## License of contributions

Bloodroid Studio is licensed under the [Apache License, Version 2.0](LICENSE).
By opening a pull request you agree that your contribution is licensed under
the same terms, as section 5 of the license describes, and that you have the
right to submit it. There is no separate contributor agreement to sign.

Do not copy code from projects whose license does not allow it. If you add
third-party code or a new bundled tool, say so in the pull request and add it
to [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Android SDK components
must never be added to a package: their license forbids redistribution.

## Before you start

- For a bug, open an issue with the steps, what you expected and what
  happened. Include your OS and the Studio version.
- For a larger feature, open an issue first so we can agree on the approach.
- Security problems: please do not open a public issue. Contact the
  maintainer privately through GitHub.

## Build and test

You need Linux x86-64 with Git, Node.js 22.12 or newer, npm, Clang and LLVM 18.
The build fetches the pinned Blood toolchain on first run.

```sh
npm ci
npm run build:native
npm start
npm test
```

[tests/README.md](tests/README.md) lists what each suite covers and the
optional tools that turn skipped tests on.

## Pull requests

- Keep a pull request to one change. Small ones are reviewed faster.
- Add or update a test for the behavior you change. `npm test` must pass.
- If you touch builds, startup, indexing or anything that stays in memory,
  measure before and after on the same machine and put the numbers in the
  pull request. [perf/README.md](perf/README.md) describes the method. A
  change that makes Studio heavier or slower needs a very good reason.
- Helper processes start on demand, have a memory limit and exit when they
  are done. Nothing may keep running or use CPU while Studio is idle.
- Update the documentation in `docs/` when behavior changes. The README is
  translated into 21 languages: if you change it, change
  `docs/readme/*.md` in the same way or say which languages still need it.
- Write commit messages as `type(scope): summary`, for example
  `fix(build): keep the helper out of the compilers' memory`.

## Code style

Follow the code around your change. Native workers are written in Blood and
live in `native/`. The interface is plain JavaScript and CSS in `web/`, with
no framework and no bundled third-party libraries. Comments explain why, not
what.
