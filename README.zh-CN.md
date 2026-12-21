[English](./README.md) | 简体中文

# boot-ani

[![CI Checks](https://github.com/corbin95007/boot-ani/actions/workflows/ci.yml/badge.svg)](https://github.com/corbin95007/boot-ani/actions/workflows/ci.yml)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](./LICENSE)
[![greetd](https://img.shields.io/badge/display%20manager-greetd-E95420)](https://sr.ht/~kennylevinsen/greetd/)
[![cage](https://img.shields.io/badge/compositor-cage-2C3E50)](https://github.com/cage-kiosk/cage)
[![WebKitGTK](https://img.shields.io/badge/renderer-WebKitGTK-4A90D9)](https://webkitgtk.org/)
[![Python 3](https://img.shields.io/badge/TUI-Python%203-3776AB)](https://www.python.org/)
[![GSAP](https://img.shields.io/badge/animation-GSAP-88CE02)](https://gsap.com/)

一个定制的 Ubuntu 启动登录动画，配有独立的终端设置工具（`boot-ani`）。
基于 `greetd` + `cage` + WebKitGTK（前端登录界面，替代 GDM 并启动 GNOME Wayland）与纯 Python 3 终端界面（`boot-ani`）构建。

## 下载与使用

1. 克隆并安装：
   ```bash
   git clone https://github.com/corbin95007/boot-ani.git
   cd boot-ani
   sudo ./scripts/install-greeter.sh
   ```
   *(可选预演：`./scripts/install-greeter.sh --dry-run`)*

2. 打开设置：
   运行 `boot-ani`（或在项目目录中运行 `./boot-ani`）。

3. 简要键盘导航指南：
   | 按键 | 动作 |
   |---|---|
   | `1` – `5` | 切换分区 |
   | `↑` / `↓` 或 `j` / `k` | 移动光标 / 选择 |
   | `Space` / `Enter` | 切换或编辑 |
   | `p` (`P`) | 预览（全屏） |
   | `s` | 保存配置 |
   | `a` | 应用到系统 |
   | `q` | 退出 |
   | `z` / `v` | 头像预览的缩放 / 滤镜切换 |

关闭引导动画将恢复 Ubuntu 默认的 GDM。

## 故障排除与恢复

- **登录屏幕黑屏或卡死（TTY 紧急恢复）**：
  按下 `Ctrl+Alt+F3`，登录并运行：
  ```bash
  sudo systemctl disable greetd && sudo systemctl enable --now --force gdm.service
  ```
  *(在较旧的 Ubuntu 版本上使用 `gdm3.service`)*。

- **检查状态**：
  ```bash
  sudo /usr/local/libexec/boot-ani-ctl status
  ```

- **禁用动画并恢复 GDM**：
  ```bash
  sudo /usr/local/libexec/boot-ani-ctl disable
  ```

- **完全卸载**：
  ```bash
  sudo ./scripts/uninstall-greeter.sh
  ```
  *(若从 TTY/SSH 运行，请添加 `--stop-now`)*。

## 许可证

本项目采用 [GPL-3.0](./LICENSE) 许可证。

第三方组件：
- 字体（`assets/fonts/`）：[SIL Open Font License 1.1](./assets/fonts/OFL.txt)
- GSAP（`src/vendor/gsap/`）：[GreenSock 标准许可证](https://greensock.com/licensing/)
