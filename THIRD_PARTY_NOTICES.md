# Third-party notices

Bloodroid Studio is licensed under the [Apache License, Version 2.0](LICENSE).
Copyright 2026-2027 Mohak Chakraborty.

The packages we publish also contain the third-party software below. Each
keeps its own license. Inside a package the license texts are in the
`Notices` folder (`resources/Notices` on Linux and Windows,
`Contents/Resources/Notices` on macOS) unless another place is named.

## Included in the packages

### Blood runtime

The native workers are written in [Blood](https://github.com/jkindrix/blood)
and link its runtime statically (revision
`3ceccbd2d0a57d43bf6d45a197fdc90d553eddf2`).

- Copyright (c) 2026 Justin Kindrix
- License: MIT OR Apache-2.0
- Texts: `Notices/Blood-MIT`, `Notices/Blood-APACHE`

### libmprompt

Part of the Blood runtime. Linked into the Linux workers.
<https://github.com/koka-lang/libmprompt>

```
MIT License

Copyright (c) 2021 Microsoft Research, Daan Leijen

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Electron

The desktop shell is an unmodified [Electron](https://www.electronjs.org)
45.8.3 runtime.

- Copyright (c) Electron contributors. Copyright (c) 2013-2020 GitHub Inc.
- License: MIT
- Text: `LICENSE` next to the executable on Linux and Windows,
  `Notices/Electron-LICENSE` on macOS

### Chromium, V8, Node.js and the other components of Electron

Electron contains Chromium, V8, Node.js and several hundred other components
under BSD, MIT, Apache-2.0, MPL, LGPL and other licenses. Their notices are in
`LICENSES.chromium.html`, next to the executable on Linux and Windows and in
`Notices` on macOS.

### FFmpeg

Electron ships FFmpeg as a separate shared library (`libffmpeg.so`,
`libffmpeg.dylib`, `ffmpeg.dll`). It is unmodified, linked dynamically and can
be replaced.

- License: LGPL-2.1-or-later. The text is in `LICENSES.chromium.html`.
- Source: <https://github.com/electron/electron> and
  <https://chromium.googlesource.com/chromium/third_party/ffmpeg>

## Not included: downloaded on your computer

Studio setup downloads the tools below from their publishers when you ask for
them. They are not part of our packages and are not covered by our license.
You receive each one under its own terms.

| Tool | License |
| --- | --- |
| Eclipse Temurin JDK 17 | GPL-2.0 with the Classpath Exception |
| Android SDK Platform, Build Tools and Platform Tools | Android Software Development Kit License Agreement. Setup shows it for your review before any download |
| Kotlin 2.1.21 compiler, standard library, build tools and compiler plugins | Apache-2.0 |
| kotlinx.coroutines 1.8.0, JetBrains annotations 13.0 | Apache-2.0 |
| trove4j 1.0.20200330 | LGPL-2.1 |
| R8 and D8 8.7.18 | BSD-3-Clause, with Apache-2.0 components |
| KSP 2.1.21-2.0.2 and the Kotlin annotation processing tool (optional) | Apache-2.0 |
| Gradle 8.9 (optional) | Apache-2.0 |
| Android-x86 9.0 image for the Linux virtual device (optional) | Apache-2.0 and GPL components, from android-x86.org |

Libraries that your own projects declare are fetched from Google Maven and
Maven Central under their own licenses.

The Ubuntu package depends on system packages such as OpenJDK 17, the Android
build tools, ADB and QEMU. APT installs them separately under their own
licenses.
