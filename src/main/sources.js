'use strict';
/** 下载源清单：集中放在这里，方便日后换源 */
const SOURCES = {
  qemu: {
    name: 'QEMU 11.2.0（Windows 64 位引擎）',
    minSize: 120 * 1024 * 1024,
    fileName: 'qemu-w64-setup.exe',
    urls: [
      'https://qemu.weilnetz.de/w64/qemu-w64-setup-20261218.exe',
      'https://qemu.weilnetz.de/w64/qemu-w64-setup-20261213.exe',
      'https://qemu.eu/w64/qemu-w64-setup-20261218.exe',
    ],
    manualHint: 'https://qemu.weilnetz.de/w64/',
  },
  adb: {
    name: 'Android 调试桥 platform-tools',
    minSize: 4 * 1024 * 1024,
    fileName: 'platform-tools-windows.zip',
    urls: [
      'https://dl.google.com/android/repository/platform-tools-latest-windows.zip',
      'https://dl-ssl.google.com/android/repository/platform-tools-latest-windows.zip',
    ],
    manualHint: 'https://developer.android.com/tools/releases/platform-tools',
  },
  images: [
    {
      id: 'bliss15',
      name: 'Bliss OS 15.9.2',
      android: 'Android 12L',
      desc: '平板 / 桌面模式最完整，7:5 大屏比例适配最好，最推荐',
      size: 2078277632,
      kind: 'iso',
      fileName: 'Bliss-v15.9.2-x86_64-OFFICIAL-gapps-20241012.iso',
      urls: [
        'https://master.dl.sourceforge.net/project/blissos-x86/Official/BlissOS15/Gapps/Generic/Bliss-v15.9.2-x86_64-OFFICIAL-gapps-20241012.iso?viasf=1',
        'https://netix.dl.sourceforge.net/project/blissos-x86/Official/BlissOS15/Gapps/Generic/Bliss-v15.9.2-x86_64-OFFICIAL-gapps-20241012.iso',
        'https://cfhcable.dl.sourceforge.net/project/blissos-x86/Official/BlissOS15/Gapps/Generic/Bliss-v15.9.2-x86_64-OFFICIAL-gapps-20241012.iso',
        'https://pilotfiber.dl.sourceforge.net/project/blissos-x86/Official/BlissOS15/Gapps/Generic/Bliss-v15.9.2-x86_64-OFFICIAL-gapps-20241012.iso',
        'https://downloads.sourceforge.net/project/blissos-x86/Official/BlissOS15/Gapps/Generic/Bliss-v15.9.2-x86_64-OFFICIAL-gapps-20241012.iso',
      ],
      manualHint: 'https://sourceforge.net/projects/blissos-x86/files/Official/BlissOS15/Gapps/Generic/',
    },
    {
      id: 'bliss16',
      name: 'Bliss OS 16.9.7',
      android: 'Android 13',
      desc: '系统更新（Android 13），兼容更多新应用，启动稍慢',
      size: 2400000000,
      kind: 'iso',
      fileName: 'Bliss-v16.9.7-x86_64-OFFICIAL-gapps-20241011.iso',
      urls: [
        'https://master.dl.sourceforge.net/project/blissos-x86/Official/BlissOS16/Gapps/Generic/Bliss-v16.9.7-x86_64-OFFICIAL-gapps-20241011.iso?viasf=1',
        'https://netix.dl.sourceforge.net/project/blissos-x86/Official/BlissOS16/Gapps/Generic/Bliss-v16.9.7-x86_64-OFFICIAL-gapps-20241011.iso',
        'https://cfhcable.dl.sourceforge.net/project/blissos-x86/Official/BlissOS16/Gapps/Generic/Bliss-v16.9.7-x86_64-OFFICIAL-gapps-20241011.iso',
        'https://pilotfiber.dl.sourceforge.net/project/blissos-x86/Official/BlissOS16/Gapps/Generic/Bliss-v16.9.7-x86_64-OFFICIAL-gapps-20241011.iso',
        'https://downloads.sourceforge.net/project/blissos-x86/Official/BlissOS16/Gapps/Generic/Bliss-v16.9.7-x86_64-OFFICIAL-gapps-20241011.iso',
      ],
      manualHint: 'https://sourceforge.net/projects/blissos-x86/files/Official/BlissOS16/Gapps/Generic/',
    },
    {
      id: 'capiva17',
      name: 'CapivaOS（LineageOS 24 PC）',
      android: 'Android 17',
      desc: '最新 Android 17 社区移植版，带 Google 服务，2026-12-30 构建；实验性，作者主要用 QEMU/KVM 调',
      size: 2925398016,
      kind: 'iso',
      fileName: 'lineage-pc-combined-20261230-1648.iso',
      urls: [
        'https://master.dl.sourceforge.net/project/capivaos/android-17/lineage-pc-combined-20261230-1648.iso?viasf=1',
        'https://netix.dl.sourceforge.net/project/capivaos/android-17/lineage-pc-combined-20261230-1648.iso',
        'https://cfhcable.dl.sourceforge.net/project/capivaos/android-17/lineage-pc-combined-20261230-1648.iso',
        'https://pilotfiber.dl.sourceforge.net/project/capivaos/android-17/lineage-pc-combined-20261230-1648.iso',
        'https://downloads.sourceforge.net/project/capivaos/android-17/lineage-pc-combined-20261230-1648.iso',
      ],
      manualHint: 'https://sourceforge.net/projects/capivaos/files/android-17/',
      experimental: true,
      minRam: 4096,
    },
  ],
};

function getImage(id) {
  return SOURCES.images.find((x) => x.id === id) || SOURCES.images[0];
}

module.exports = { SOURCES, getImage };
