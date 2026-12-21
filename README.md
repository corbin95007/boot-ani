English | [简体中文](./README.zh-CN.md)

# boot-ani

[![CI Checks](https://github.com/corbin95007/boot-ani/actions/workflows/ci.yml/badge.svg)](https://github.com/corbin95007/boot-ani/actions/workflows/ci.yml)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](./LICENSE)
[![greetd](https://img.shields.io/badge/display%20manager-greetd-E95420)](https://sr.ht/~kennylevinsen/greetd/)
[![cage](https://img.shields.io/badge/compositor-cage-2C3E50)](https://github.com/cage-kiosk/cage)
[![WebKitGTK](https://img.shields.io/badge/renderer-WebKitGTK-4A90D9)](https://webkitgtk.org/)
[![Python 3](https://img.shields.io/badge/TUI-Python%203-3776AB)](https://www.python.org/)
[![GSAP](https://img.shields.io/badge/animation-GSAP-88CE02)](https://gsap.com/)

A custom Ubuntu boot login animation with a standalone terminal settings tool (`boot-ani`).
Built with `greetd` + `cage` + WebKitGTK (frontend login screen, replaces GDM and launches GNOME Wayland) and pure Python 3 TUI (`boot-ani`).

## Download & Use

1. Clone and install:
   ```bash
   git clone https://github.com/corbin95007/boot-ani.git
   cd boot-ani
   sudo ./scripts/install-greeter.sh
   ```
   *(Optional dry-run: `./scripts/install-greeter.sh --dry-run`)*

2. Open settings:
   Run `boot-ani` (or `./boot-ani` from the project directory).

3. Minimal TUI Key Guide:
   | Key | Action |
   |---|---|
   | `1` – `5` | Switch sections |
   | `↑` / `↓` or `j` / `k` | Move cursor / selection |
   | `Space` / `Enter` | Toggle or edit |
   | `p` (`P`) | Preview (fullscreen) |
   | `s` | Save configuration |
   | `a` | Apply to system |
   | `q` | Quit |
   | `z` / `v` | Zoom / filter toggle for avatar preview |

Turning off the intro animation restores Ubuntu's default GDM.

## Troubleshooting & Recovery

- **Login screen black or stuck (TTY emergency recovery)**:
  Press `Ctrl+Alt+F3`, log in, and run:
  ```bash
  sudo systemctl disable greetd && sudo systemctl enable --now --force gdm.service
  ```
  *(Use `gdm3.service` on older Ubuntu versions).*

- **Check status**:
  ```bash
  sudo /usr/local/libexec/boot-ani-ctl status
  ```

- **Disable animation and restore GDM**:
  ```bash
  sudo /usr/local/libexec/boot-ani-ctl disable
  ```

- **Uninstall completely**:
  ```bash
  sudo ./scripts/uninstall-greeter.sh
  ```
  *(Add `--stop-now` if run from TTY/SSH).*

## License

Licensed under [GPL-3.0](./LICENSE).

Third-party components:
- Fonts (`assets/fonts/`): [SIL Open Font License 1.1](./assets/fonts/OFL.txt)
- GSAP (`src/vendor/gsap/`): [GreenSock Standard License](https://greensock.com/licensing/)
