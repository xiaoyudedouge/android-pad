# Android Pad 模拟器 1.7.0

在 Windows 上开一台 7:5 横置的 Android 平板。键盘鼠标直接操作、APK 拖进去就装、应用数据可以导出导入，所有文件默认放 E 盘（没有 E 盘自动退 D 盘，再退系统盘）。

![设备页](preview/device.png)

---

## 一、先把边界说清楚（很重要）

**ColorOS 是 OPPO 的闭源系统，没有 x86 版本，也不允许第三方打包分发。** 任何声称"自带 ColorOS 的模拟器"要么是改过的盗版镜像，要么根本跑不起来。

所以这个程序交付的是：

| 部分 | 实际是什么 |
| --- | --- |
| 系统内核 | 开源的 Android：**Android 17**（CapivaOS / LineageOS 24 PC）、Android 12L（Bliss 15.9.2）、Android 13（Bliss 16.9.7），三选一 |
| 画面方向 | **默认横屏**，开机自动锁定，7:5 横置比例 |
| 外观与交互 | 本程序自己实现的界面：**iOS 风格**（分组浅色底、白色卡片、发丝分隔线、系统蓝强调色），7:5 银色平板边框；不含任何厂商品牌素材 |
| 型号标识 | 「平板 11.6″ / 12.1″ / 12.1″ Pro」三档预设，只是尺寸与 DPI 的不同，不关联任何厂商机型 |
| 虚拟机 | QEMU 11.2.0（开源，GPLv2） |
| 画面与输入 | noVNC + 自研 WebSocket 代理，鼠标绝对定位、键盘全量透传 |
| 应用与数据 | adb（Android platform-tools） |

装完系统后，你得到的是一台**能真正跑 Android 应用、能装 APK、能导数据、能键鼠操作、7:5 横屏平板形态**的虚拟机，而不是一张"看起来像平板"的图片。

### 三个系统怎么选

| 镜像 | Android 版本 | 大小 | 适合谁 |
| --- | --- | --- | --- |
| **CapivaOS（LineageOS 24 PC）** | **Android 17** | 2.9 GB | 就想用最新系统、要 Play 商店；实验性项目，2026-12-30 构建 |
| Bliss OS 15.9.2 | Android 12L | 1.9 GB | **最稳**，平板/桌面模式适配最好，装得最顺 |
| Bliss OS 16.9.7 | Android 13 | 2.2 GB | 新应用兼容性要好一点，但 Bliss 官方已暂停发新版 |

![三个系统](preview/images.png)

---

## 二、系统要求

- Windows 10 1809 及以上 / Windows 11，64 位
- CPU 支持 VT-x / AMD-V（2015 年后的机器基本都有）
- 内存 8 GB 以上（给虚拟机分 4 GB 的前提）
- 磁盘：程序 300 MB + 系统镜像 2.1 GB + 虚拟硬盘 8–20 GB
- 建议在「启用或关闭 Windows 功能」里勾选 **虚拟机平台**（Windows Hypervisor Platform），否则只能用纯软件模拟，卡到没法用

---

## 三、安装

**安装版（推荐）**：双击 `Android-Pad-Setup-1.7.0.exe`

- 默认装到 `E:\AndroidPad\App`；没有 E 盘退 `D:\AndroidPad\App`，再没有就退系统盘的用户目录
- 不需要管理员权限，不写系统盘、不改注册表（除了一条卸载信息在 HKCU）
- 自动创建桌面和开始菜单快捷方式

**免安装版**：解压 `Android-Pad-1.7.0-portable.zip`，双击 `Android Pad 模拟器.exe`

> 两个版本的 exe 图标可能还是 Electron 默认图标（Linux 环境打包改不了 exe 内嵌图标），但桌面快捷方式和安装程序里都是银底蓝屏的平板图标。
>
> 名字里的「Android Pad」就是它的真实身份：一台 Android 平板虚拟机，外观是 7:5 横置平板 + iOS 风格界面。

---

## 四、第一次使用（4 步，约 2.3 GB 下载）

1. **选机型与系统**：选一档平板预设（默认 11.6″），再挑系统镜像 —— 想要 Android 17 就点 CapivaOS，想要稳就选 Bliss 15.9.2
2. **下载引擎**：QEMU 约 190 MB → adb 约 8 MB → 系统镜像约 2.1 GB
   - **内置引擎本身就是多镜像并行**：16 条连接 × 最多 5 个镜像同时分段拉（默认），断了按段续传，某个镜像掉速自动换下一个 —— 实测 2 GB 镜像能跑到 30 MB/s 级别，不用装任何下载器
   - 线程数可在「设置 → 性能」改成 8 / 16 / 32
   - **还想再快或想挂后台**：点「迅雷下载引擎 / 迅雷下载镜像」把地址交给迅雷，或「复制镜像直链」丢给 IDM / aria2；迅雷没装时程序会自动把 `thunder://` 链接复制到剪贴板
   - 手动下完的文件用「已有 QEMU 安装包 / 已有系统镜像」导入，校验和后续流程完全一样

![下载](preview/download.png)
3. **创建虚拟硬盘**：默认 32 GB（qcow2 动态分配，实际占多少算多少）
4. **安装 Android**：画面会出现在平板里，左边有 5 步中文指引（**指引会随你选的镜像自动切换**），右边是方向键/回车/Tab 虚拟键盘。跟着点完，最后点「我装好了」

![安装引导](preview/install.png)

**选了 Android 17 的话**，第 4 步是这样的：先让 live 系统自己起来（1–3 分钟，黑屏正常）→ 打开应用列表里的 `PcInstaller` → 目标磁盘选那块 **32 GB QEMU HARDDISK** → 等进度走完点 `Reboot` → 点「我装好了」。

![Android 17 安装](preview/android17.png)

![安装引导](preview/install.png)

之后每次启动都从硬盘引导，十几秒进系统。

---

## 五、横屏 / 竖屏

默认就是**横屏**（1680×1200，7:5 横置，和真平板横着拿一样），每次开机后程序会自动执行：

```
settings put system accelerometer_rotation 0   # 关掉自动旋转
settings put system user_rotation 0            # 锁 0°
```

想临时竖屏：设置 → 设备形态 → **画面方向** → 竖屏，立刻生效（会重启一次 SystemUI），下次开机也保持。
分辨率改了要重启平板才生效；方向不用，改完即锁。

---

## 六、键盘鼠标

鼠标：直接点、拖、滚轮，QEMU 用 usb-tablet 做绝对坐标，指针不漂。

| 按键 | 作用 |
| --- | --- |
| `Esc` | 返回 |
| `F2` | 主页 |
| `F3` | 最近任务 |
| `F4` / `F5` | 音量 + / − |
| `F6` | 电源键（锁屏） |
| `F8` | 截图（存到 `E:\AndroidPad\Screenshots`） |
| `F11` | 全屏画面，再按退出 |

**自定义键位**：设置 → 键位映射 → 添加键位。

- 映射成 Android 按键：比如把 `W` 映射成方向上
- 映射成"按住某个坐标"：适合触屏游戏，点「取点」后在画面上点一下就能拿到坐标，按键按下时按住该点、松开时抬起

---

## 七、应用与数据

**装应用**：把 `.apk` 拖到窗口任意位置，或「应用」页点「安装 APK」，支持多选批量。

**应用页每个应用都有**：打开 / 导出数据 / 导入数据 / 停止 / 清数据 / 卸载。

**导出数据**会打包成 `Backups\<包名>-<时间>.tar.gz`，里面是：

- `/data/data/<包名>`（应用私有数据）
- `/sdcard/Android/data/<包名>`（外部数据）

**导入数据**要在装好同名应用之后操作，程序会自动 `chown` + `restorecon` 修权限，然后强杀应用让新数据生效。

> 私有数据需要 root。Bliss OS / Android-x86 是 userdebug 版本，`adb root` 可用，程序会自动提权。

**整机备份**：数据页 → 立即备份，会停掉虚拟机并把整个虚拟硬盘复制一份。

**快照**：运行中直接 `savevm` / `loadvm`，省掉重新开机。

---

## 八、数据目录

```
E:\AndroidPad\
├─ App\                 程序本体（安装版）
├─ Data\config.json     配置
├─ Engine\qemu\         虚拟机引擎
├─ Engine\platform-tools\   adb
├─ Images\              系统镜像 + system-disk.qcow2（虚拟硬盘）
├─ Backups\             整机备份、应用数据包
├─ Downloads\           下载缓存
├─ Screenshots\         截图
└─ Logs\                每天一个日志文件
```

换盘：把整个 `AndroidPad` 文件夹剪切到别的盘即可，程序里能改路径。

---

## 九、性能调优

| 现象 | 怎么调 |
| --- | --- |
| 设置页显示「WHPX 不可用」 | 打开「启用或关闭 Windows 功能」→ 勾选「虚拟机平台」→ 重启 |
| 卡顿 | CPU 核心给 4，内存 4096；磁盘控制器换 VirtIO；分辨率降到 1200×857 |
| 启动慢 | 装完系统后不要在向导里反复重装；用「快照」 |
| 声音卡 | 设置 → 性能 → 关掉音频（程序也会在启动失败时自动重试无音频模式） |

![设置](preview/settings.png)

---

## 十、常见问题

**Q：启动后一直黑屏 / 停在 "Booting from Hard Disk"**
A：说明系统没装进硬盘。点右上「初始化向导」→ 第 4 步重新装一次。

**Q：下载为什么以前很慢（1.6.0 已修）**
A：两个原因：① 之前用的浏览器 UA 会被 SourceForge 直接 403，镜像接连失败后退回单连接；② 只用了一个镜像。现在改成独立客户端 UA + 最多 5 个镜像并行 + 16 线程，实测 2 GB 镜像峰值 30 MB/s 以上。若你的网络对 SourceForge 本身不友好，仍可用迅雷或「复制镜像直链」交给本地下载器。

**Q：下载到一半失败**
A：重新点「开始下载」，会从断点继续；连续失败就换「已有系统镜像」手动导入（页面上有官方地址）。

**Q：QEMU 安装失败**
A：程序会先静默安装，失败后自动弹一次 UAC 提权安装。仍然失败就手动下载 `qemu-w64-setup-*.exe` 自己装一遍，然后在向导里选「已有 QEMU 安装包」。

**Q：ADB 未连接**
A：系统还在开机，等 1–3 分钟；一直是灰的就看日志页，通常是虚拟机没拿到 5555 端口转发（端口被占用时程序会自动换端口，日志里会写实际端口）。

**Q：我想连真实手机 / 别的模拟器**
A：设置里把引擎模式改成 external，填 `IP:5555`，程序会接管它的画面和 adb。

**Q：安装器里按键没反应**
A：点一下平板画面让它获得焦点，再用向导右侧的虚拟方向键。

**Q：选了 Android 17，启动后一直黑屏**
A：live 版第一次启动本来就慢（1–3 分钟，还在解压系统），耐心等；超过 5 分钟没动静就看日志页，大概率是内存给少了——Android 17 至少要 4 GB，设置里改成 4096 或 6144 再启动。

**Q：Android 17 装完重启又进了 live**
A：`PcInstaller` 那一步没真正写进虚拟硬盘（选错目标盘最常见）。重新走一次，目标一定要选 32 GB 的 QEMU HARDDISK，而不是 SD 卡或 live 分区。

**Q：能玩原神吗**
A：软件虚拟的 GPU 跑不动大型 3D 游戏，日常应用、阅读、视频、轻量游戏没问题。

---

## 十一、技术实现

- **Electron 33** 主进程管引擎，界面用 `app://` 自定义协议加载（ES 模块在 `file://` 下会被 CORS 拦死，这是踩过的坑）
- **QEMU** 以 `-machine pc` + `-accel whpx` 启动，`-vnc` 出画面、`-qmp` 出控制通道（sendkey / savevm / quit）
- **自研 WebSocket 代理**：noVNC 只会说 WebSocket，QEMU 的 VNC 是裸 TCP，中间这层是自己写的（做过 5 MB 随机数据字节级校验），避免依赖 websockify
- **按键注入**双通道：安装器阶段走 QMP `sendkey`（不依赖 adb），系统起来后走 `adb shell input`
- **纯 Node 实现的 ZIP 解压**：Windows 上不保证有解压工具，platform-tools 自己解

---

## 十二、第三方组件与许可证

| 组件 | 许可证 |
| --- | --- |
| QEMU | GPLv2（程序在首次运行时从 qemu.weilnetz.de 官方地址下载安装，源码见 qemu.org） |
| noVNC | MPL-2.0 |
| Android platform-tools (adb) | Apache-2.0 |
| Bliss OS | Android/AOSP 衍生，GPL/Apache 混合 |
| CapivaOS / LineageOS 24 PC（Android 17） | LineageOS 官方许可 + 社区移植，GPL/Apache 混合，非官方构建 |
| Electron | MIT |

本程序自身代码 MIT。

---

版本 1.7.0 · 2026-12

---

## 从源码运行

```bash
git clone https://github.com/xiaoyudedouge/android-pad.git
cd android-pad
npm install
npm start                 # 开发模式直接起界面
npx electron-builder --win dir --x64   # 打 Windows 目录版
```

打包 Windows 安装包还需要 NSIS（Linux 下可解包 Ubuntu 的 `nsis_3.08` 到 `.tools/nsis`，编译时 `NSISDIR=.tools/nsis/usr/share/nsis`）；你也可以直接下 Release 里的现成安装包。

## 目录结构

```
src/main/        Electron 主进程：QEMU 引擎、adb、下载器、WebSocket→VNC 代理、QMP
src/preload/     预加载桥（只暴露白名单 API）
src/renderer/    界面：index.html + js/app.js + css/style.css + noVNC(ESM)
build/           安装脚本 installer.nsi、图标 icon.ico
assets/          应用图标
preview/         界面截图
```

## 声明

- 本项目**不含任何手机厂商的定制系统、ROM、壁纸或品牌素材**。界面的平板外观与配色由本项目自行绘制。
- 机型预设只是「11.6 英寸 / 12.1 英寸」这类尺寸与 DPI 的组合，7:5 仅为屏幕长宽比参数，不指向任何具体商业产品。
- 系统镜像由用户首次运行时从第三方开源项目官方地址下载，本项目不打包、不转存、不分发镜像文件。
- 名称与商标归各自权利人所有；本项目与其无任何关联，也未获其背书。

## 许可证

本项目代码采用 [MIT](LICENSE)。第三方组件：QEMU（GPLv2）、noVNC（MPL-2.0）、Android platform-tools（Apache-2.0）、Bliss OS / LineageOS（GPL/Apache 混合）、Electron（MIT）。
