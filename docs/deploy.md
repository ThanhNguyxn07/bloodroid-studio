# Deploying changes

Run, Debug and Apply all require a trusted project and a successful build.
The device worker uses the APK, application ID and launcher from that build.
A failed build stops before deployment.

| Situation | What happens |
| --- | --- |
| First deployment, different device or unverified installation | Studio installs the APK once, checks the installed file, then launches the app. |
| Same verified APK, Apply, one running app process | Studio leaves the process and activity alone. |
| Same verified APK, Run or Debug | Studio starts the launcher with Android's single-top flag. A launcher that is already on top can receive the intent without a new instance. |
| Same verified APK, Apply, app stopped | Studio starts the app without reinstalling. |
| Changed APK | Studio installs the APK once without probing the device first. Android stops the old process. Studio checks the installed file and launches the app. |
| Same verified APK after quitting and reopening Studio | Studio checks the installed file on the device again and skips the install. |

A source edit can produce an identical APK. Apply can preserve the running
app in that case. An edit that produces new code or resources can lose
in-memory state. Save any important state before applying changes.

## Apply on save

Turn on **Apply on save** beside the Apply button to run Apply after each
successful save in Studio. It is off by default, needs a selected device and
asks for build trust if you have not granted it. It turns off when you switch
projects or close Studio.

- Each Apply builds the files on disk. Saving one tab leaves other edited tabs
  unsaved. Use **Save all** for a change that spans several files.
- Saves made during a build or another device task share one Apply afterward.
- A failed build opens the Build panel. Otherwise the open panel stays put.
- Apply closes the debugger, so saves made while debugging share one Apply when
  the session ends. Choosing **Stop** leaves the app closed and skips it.
- If the selected device disconnects, Studio saves the file and asks you to
  choose a device again.

This is not hot reload. The table above still decides whether the app keeps
running, and an edit that changes the APK can restart it. Files changed by
other editors do not trigger Apply.

![Build log after quitting and reopening Studio: verified unchanged APK, no installation](images/deploy/run-after-restart.png)

## How Studio checks an installation

The builder fingerprints the APK before and after signature verification and
package inspection. A build cache hit must match the private cache record's
signed APK digest. The device worker independently hashes the local APK
against this build receipt and checks again before launching.

Studio keeps the last successful deployment for each device and application
ID in its user data, under `deploy/` next to the build cache. One small file
per ADB server, serial and package holds the project, output path, launcher
component, the device identity and the APK's SHA-256. The record outlives the
private session, so quitting Studio does not force a reinstall.

A record is never proof by itself. Studio reuses it only for the same
project, output path, launcher, serial, ADB server and APK digest, and only
after the device answers one request with its boot ID, current user, single
base APK path and that file's SHA-256, all matching the record. Apply reads
the running PID in the same request. A PID alone cannot permit reuse. A
reboot, changed user, split APK, uninstall, replaced or inaccessible file or
unsupported probe leads to a regular install. If Android confirms
installation but cannot report the checksum, Studio writes no record and the
next request installs again. A reported checksum mismatch after installation
blocks launch.

The worker removes the record before it installs or launches anything. A
failed install, changed local file or missing launch confirmation leaves no
record. ADB commands use the selected serial and Studio's guest retains its
own private ADB server and its own records. Changing projects keeps the
records, because each one names its project. Once more than 64 records
exist, the next successful installation clears all the others. A linked
`deploy` directory is never used.

## How Studio installs

Studio runs one `adb install -r` per deployment. ADB streams the APK into
Package Manager when the device supports it and pushes the file first on
older devices. A refused install is reported once. Studio does not retry it
in another mode.

The verification request is one fixed shell line. Studio adds only the
validated application ID. The device expands its own answers inside double
quotes, and Studio never sends anything the device reported back to it.

## Compatibility and limits

* [ADB fast deploy](https://android.googlesource.com/platform/packages/modules/adb/+/refs/heads/main/client/adb_install.cpp)
  is deprecated. Platform Tools 37 refuses `--fastdeploy`, which used to cost
  a second install. Studio no longer requests it.
* [Android incremental installation](https://source.android.com/docs/security/features/apksigning/v4)
  needs Android 11, a v4 signature file beside the APK and a live ADB
  connection while blocks arrive. Studio hashes the whole installed file
  before launch, which reads every block anyway. On the API 35 emulator a
  100 MB APK took about 1.4 s to install and hash this way against 1.1 s
  streamed, so Studio sets `ADB_INSTALL_DEFAULT_INCREMENTAL=false` for its
  install. Without it, recent ADB clients ask the device for a default and
  pick incremental whenever such a signature file exists.
* Partial installs with `adb install-multiple -p` reuse unchanged split APKs
  on the device. Studio builds one APK, so there is nothing to keep.
* Android 7.1 and older ship no `sha256sum`. Studio cannot check the
  installed file there, writes no record and installs on every request.
* [Android Studio's live Apply Changes](https://developer.android.com/studio/run#apply-changes)
  uses Android runtime tooling for debuggable apps on API 26 or newer.
  This worker does not ship a JVMTI agent, redefine classes or patch
  resources inside a running process. It reports installation and relaunch
  when the APK changes.

## Checks

After building the native workers, run
`node --test tests/p23-deploy.test.cjs tests/native-device.test.cjs tests/native-deploy.test.cjs`.
With Playwright Core and Chromium installed, `node --test tests/apply-on-save.test.cjs`
checks when a save starts an Apply.
Set `BS_APK=1` with Android build tools and a JDK installed to include the real
signature, cache and damaged-output checks. For a guest smoke test, run a
timer app, tap Start and select Apply without edits. Check that the timer
continues on the same PID. Change a visible string, apply again and confirm
the new text after launch. Quit Studio, open the project again and run it:
the log reports a verified unchanged APK and no installation.

`perf/deploy.cjs` times these cases against a connected emulator or test
phone through the router. See [Native performance](../perf/README.md#deployment).
