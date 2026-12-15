<p align="center">
  <img src="./src/logo.png" alt="AndroBox" width="96" height="96" />
</p>

<h1 align="center">AndroBox</h1>

<p align="center">
  <a href="./README.md">简体中文</a> | English
</p>

An Android development and debugging toolbox plugin for [uTools](https://www.u-tools.cn/). It brings APK installation, package inspection, device file management, wireless ADB debugging, clipboard sync, screenshots, and screen recording together in one lightweight launcher workflow.

## Features

- **Install APK**: Drag-and-drop or trigger installation for `APK`, `APKS`, `APKM`, and `XAPK` packages, with options for uninstall-and-reinstall, launch after install, allow downgrade, allow test packages, and auto-grant permissions.
- **Analyze APK**: Inspect app icon, label, package name, version info, min/target SDK, CPU ABIs, file size, signing hashes (`MD5` / `SHA1` / `SHA256`), and permission lists across `APK`, `APKS`, `APKM`, and `XAPK`.
- **Phone Tools**:
  - **Clipboard Sync**: Send text to the phone clipboard, type directly into the focused input field, or fetch the phone clipboard back to the computer (up to 2,000 characters).
  - **Screenshot**: Preview captured screenshots inline, copy image contents directly, or save to a chosen location. Supports secure-screen capture on Android 11 and earlier when YADB is installed.
  - **Screen Record**: Record at 4 Mbps for up to 3 minutes with optional show-touches (enabled by default), continue recording when leaving the plugin window, and preview, copy the file, or save after stopping.
  - **App Debug**: Pick installed third-party or system apps for quick ADB actions (restart, force stop, clear data, clear & restart, app details, grant/revoke runtime permissions, export `.apk`/`.apks`, pull & analyze APK, uninstall, with unsafe actions locked for system apps) and live-monitor the foreground package, Activity, and visible Fragments with click-to-copy.
- **File Manager**: Browse `/sdcard` per device tab with folder/file creation, upload, download, delete, path copy, item locate, and per-device hidden-file visibility memory.
- **Devices**: Monitor USB and wireless devices in real time, inspect device details, and switch the active target device.
- **Settings & Wireless ADB**:
  - Automatic ADB discovery from `PATH` or manual executable path selection.
  - On-demand YADB installation from official releases with automatic jsDelivr fallback and SHA-256 verification (no bundled binary).
  - Android 11+ wireless debugging discovery and 6-digit pairing code support, plus one-click USB-to-ADB-Wi-Fi setup for Android 10 and earlier.

## Quick Triggers

| Trigger / Input | Feature | Behavior |
| --- | --- | --- |
| `AndroBox` / `Android 工具箱` / `安卓工具箱` | Open main window | Opens plugin UI |
| Select `.apk` / `.apks` / `.apkm` / `.xapk` | Install APK / Analyze APK | Opens matching tab and runs |
| Selected text → `发送到手机` | Copy to phone clipboard | Runs silently with notification |
| Selected text → `输入到手机` | Type into phone input | Runs silently with notification |
| `手机剪贴板` | Read phone clipboard | Runs silently with notification |
| Selected files/folders → `上传到手机` | Upload to phone `Download` folder | Runs silently with notification |
| `手机截图` | Capture phone screenshot | Opens screenshot preview |
| `手机录屏` | Record phone screen | Opens screen recorder |
| `应用调试` | Debug apps and inspect foreground page | Opens app debug tab |

## Installation & Requirements

Search for `AndroBox` in the uTools Plugin Store to install.

Runtime requirements:

- [uTools](https://www.u-tools.cn/) (8.0+ recommended)
- Android Platform Tools (`adb`)

## Development & Packaging

Node.js 18+ is required for local development and running unit tests.

### Install Dependencies & Run Tests

```bash
git clone https://github.com/altair441n/AndroBox.git
cd AndroBox
npm ci
npm test
```

### Debug in uTools

1. Open **uTools Developer Tools** inside uTools.
2. Create or import a project and point it to `plugin.json` in the repository root.
3. Start development mode to test the plugin.

### Package for Release

uTools requires a clean directory without `.git/` or test files:

```bash
# Outputs to ./dist/AndroBox by default, or pass a custom directory
npm run pack
# Example: bash scripts/pack.sh ~/Downloads/AndroBox
```

## Credits

- [YADB](https://github.com/ysbing/YADB)
- [ADB Wi-Fi](https://github.com/y-polek/ADB-Wi-Fi)

## License

Licensed under the [MIT License](./LICENSE).
