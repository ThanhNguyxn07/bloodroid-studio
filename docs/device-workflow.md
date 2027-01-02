# Test an app on Android

Open a project and choose **Devices**. Select one online device in the toolbar.
Studio keeps the selected serial for each request and asks you to choose again
if it disappears. Each device has its own Android app data.

## Connect a phone

- **USB** — Enable USB debugging in Developer options, unlock the phone and
  use a data cable. Verify the computer fingerprint before allowing debugging.
  Choose **Refresh devices**. If the device is offline, reconnect it. On Linux,
  check USB permissions if Studio reports “no permissions”.
- **Wireless with a QR code** — On Android 11 or later, connect both devices
  to a trusted Wi-Fi network. Choose **Devices → Wireless debugging** in
  Studio, confirm the trust prompt and choose **Show QR code**. On the phone,
  open **Developer options → Wireless debugging → Pair device with QR code**
  and scan it. ADB connects once pairing succeeds. Each code works for one
  pairing and expires after two minutes. If the phone is not found, the
  network may block discovery between devices. Use a pairing code instead.
- **Wireless with a pairing code** — Choose **Pair** in the same dialog. On
  the phone, open **Wireless debugging → Pair using pairing code**.
  Enter the private IPv4 address, pairing port and six-digit code. Confirm
  the trust prompt and choose **Pair**. Studio passes the code to ADB on stdin.
  If the device does not appear, choose **Connect** and enter the address and
  connection port from the main Wireless debugging screen. This port differs
  from the pairing port. **Disconnect** ends one connection. Choose **Forget**
  on Android to revoke pairing.
- **Emulators** — Use an [existing SDK AVD](avd.md) or the disposable Linux
  Studio guest. Stopping the Studio guest discards its changes.

## Run and inspect

Choose **Run** after checking the selected target. Trust a project only if
you know what its build scripts do. [Apply changes](deploy.md) can leave an
unchanged app running. A changed APK can require installation and a restart.
Turn on [Apply on save](deploy.md#apply-on-save) to repeat this after each save.

Use **Devices → View screen** to [control the display](mirror-ui.md).
![Android 9 guest showing the new caption after Apply](images/android-live.png)

Choose **Debug** to run the app under the built-in [debugger](debugger.md).
It works for Kotlin and Java and uses no memory or CPU until the app pauses.

Open **Profiler** after running the app or enter a running app's package
and press Enter. **Pause** stops sampling. Closing or hiding the panel stops
new requests. The two-minute charts show only counters available to ADB.

- CPU measures process tick deltas. One fully used core reads 100%.
- RAM sums process RSS, so shared pages may count more than once.
- Network rates use Android UID counters when readable. Other apps sharing
  the UID can contribute traffic. Missing values mean unavailable counters
  or a new baseline. The first sample cannot establish a rate.

![Profiler sampling the generated app on Android 9](images/android-profiler.png)

## Desktop checks

After the native build, run `npm run test:mirror` on a Linux desktop with
Electron installed. It uses an offline 720 × 1280 fixture, checks the live
and snapshot paths, and reports matched frame times including readback.
These measurements do not estimate physical USB latency.
Set `BS_MIRROR_HZ=60` to send the same encoded frames at 60 Hz. The default
is 30 Hz. The tap measurement includes the fixture process startup. Its
second timestamp includes the video response and window readback.

For the optional Android 9 check, start a disposable Studio guest first.
Set `XDG_DATA_HOME` to the directory containing `bloodroid-studio`, use
the same ADB installation and SDK as Studio, then run
`BS_TEST_GUEST_APPLY=1 npm run test:mirror`. The test creates a temporary
Java project, installs `org.example.studiocheck` on the guest, checks the
PID after unchanged Apply, edits a resource and checks the installed hash
and PID again. It also opens the profiler and device screen. Use a fresh
guest because the test replaces this package. Set `BS_SCREENSHOTS` to an
existing directory to save captures locally.
