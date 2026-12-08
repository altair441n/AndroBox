# AndroBox

简体中文 | [English](./README.en.md)

面向 Android 开发与日常调试的 [uTools](https://www.u-tools.cn/) 工具箱插件，将装包、解析安装包、设备文件互传、无线调试、剪贴板同步、截图与录屏整合到同一套快捷入口中，开箱即用。

## 功能概览

- **安装 APK**：支持拖放或文件指令安装 `APK`、`APKS`、`APKM`、`XAPK`，提供「卸载重装」「安装后启动」「允许降级」「允许测试包」「自动授予权限」五项安装选项，并显示当前目标设备。
- **分析 APK**：支持解析 `APK`、`APKS`、`APKM`、`XAPK` 的应用图标、应用名称、包名、版本信息、最低/目标 SDK 版本、CPU 架构、文件大小、签名哈希（MD5 / SHA1 / SHA256）及权限列表。
- **手机工具**：
  - **剪贴板同步**：支持「发送到手机」「输入到手机」及读取「手机剪贴板」，单次支持最多 2000 字。
  - **手机截图**：截取后在页内居中预览，支持直接复制图片或按需选择保存位置；Android 11 及更早设备在安装 YADB 后支持防截屏界面截图。
  - **手机录屏**：默认 4 Mbps 码率、最长 3 分钟，停止后可在页内回放并选择保存位置，离开插件窗口后录屏不中断。
- **文件管理**：按设备分页浏览手机 `/sdcard`，支持新建文件与文件夹、上传、下载到电脑、删除、复制路径、定位选中项，并按设备独立记忆是否显示隐藏项。
- **设备信息**：实时监听 USB 与无线连接状态，查看设备详情，多设备环境下可手动指定默认操作设备。
- **设置与无线连接**：
  - **ADB 环境**：自动从系统 `PATH` 识别 ADB，也支持手动选择可执行文件路径。
  - **YADB 管理**：在设置页按需从官方 Release 下载安装（GitHub 不可达时自动切换 jsDelivr 镜像，安装前校验 SHA-256），插件本身不携带二进制文件。
  - **无线设备与 ADB Wi-Fi**：支持 Android 11+ 无线调试自动扫描与六位配对码配对，同时支持 Android 10 及更早设备通过 USB 一键启用并连接 ADB Wi-Fi。

## 快捷触发方式

| 触发词 / 选中内容 | 对应功能 | 执行方式 |
| --- | --- | --- |
| `AndroBox` / `Android 工具箱` / `安卓工具箱` | 打开插件主界面 | 打开窗口 |
| 选中 `.apk` / `.apks` / `.apkm` / `.xapk` | 安装 APK / 分析 APK | 打开对应页面并自动执行 |
| 选中文字 → `发送到手机` | 写入手机剪贴板 | 后台静默执行并通知 |
| 选中文字 → `输入到手机` | 直接输入到手机当前输入框 | 后台静默执行并通知 |
| `手机剪贴板` | 读取手机剪贴板到电脑 | 后台静默执行并通知 |
| 选中文件或文件夹 → `上传到手机` | 上传至手机下载目录（同名自动存为副本） | 后台静默执行并通知 |
| `手机截图` | 截取手机屏幕 | 打开截图预览页 |
| `手机录屏` | 录制手机屏幕 | 打开录屏页 |

## 环境要求

- [uTools](https://www.u-tools.cn/)（推荐 8.0 及以上）
- Android Platform Tools（`adb`）
- Node.js 18+（仅本地开发与运行测试需要）

## 本地开发与打包

### 1. 安装依赖并运行测试

```bash
git clone https://github.com/altair441n/AndroBox.git
cd AndroBox
npm ci
npm test
```

### 2. 在 uTools 中调试

1. 在 uTools 中打开 **uTools 开发者工具**。
2. 新建或导入项目，选择仓库根目录下的 `plugin.json`。
3. 点击「接入开发」即可启动调试。

### 3. 生成打包目录

uTools 发布目录不能包含 `.git/` 与测试文件，执行以下命令即可生成干净的打包目录：

```bash
# 默认输出到 ./dist/AndroBox，也可通过参数指定目标路径
npm run pack
# 示例：bash scripts/pack.sh ~/Downloads/AndroBox
```

在 uTools 开发者工具中选择生成的目录即可打包发布。

## 目录结构

```text
AndroBox/
├── plugin.json             # uTools 插件配置与触发入口
├── package.json            # 依赖与脚本配置
├── scripts/
│   └── pack.sh             # 生成干净的 uTools 打包目录
├── src/
│   ├── index.html          # 插件主界面
│   ├── preload.js          # Node 侧桥接入口
│   ├── res/                # 图标资源
│   ├── style/              # 样式文件
│   └── script/             # 核心功能模块
└── test/                   # 单元测试（node --test）
```

## 鸣谢

- [YADB](https://github.com/ysbing/YADB)
- [ADB Wi-Fi](https://github.com/y-polek/ADB-Wi-Fi)

## License

本项目基于 [MIT License](./LICENSE) 开源。
