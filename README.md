# AndroBox - Android 工具箱

AndroBox 是一个基于 uTools 的 Android 开发和调试工具箱。

## 插件描述

Android 工具箱

功能：
1. 安装 APK 文件，支持多种安装选项，支持 APK、APKS、APKM 和 XAPK
2. 分析 APK 信息，包括基本信息、签名哈希、权限列表、架构等，支持 APK、APKS、APKM 和 XAPK
3. 文件管理：浏览 `/sdcard`，上传、下载、新建、删除。多台设备用子标签切换。每个设备单独记住隐藏项显示状态（`~/.androbox/config.json` 的 `fileHidden`）
4. 查看设备信息，支持多设备，可手动选择安装目标设备
5. 无线连接：支持 Android 11+ 无线调试（扫描 / 配对码），以及 USB 一键启用 ADB Wi-Fi
6. 手机工具：剪贴板互传 / 输入到手机（YADB）、上传到手机下载目录、手机截图、手机录屏
7. 支持从系统 PATH 自动发现 ADB，也可手动配置 ADB 路径

## 鸣谢

- [YADB](https://github.com/ysbing/YADB)
- [ADB Wi-Fi](https://github.com/y-polek/ADB-Wi-Fi)
