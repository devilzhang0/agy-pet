# Antigravity Desktop Pet (`agy-pet`)

[简体中文](./README.zh-CN.md) | **English**

A Codex-style transparent desktop companion & visual **Pet House** MCP App plugin for **Google Antigravity**, built with **TypeScript (Node.js)**, **React**, and a **pure-Rust zero-WebView2 native desktop host** (`packages/desktop-native`: **1.2 MB** single binary, **~21 MB** private RAM, **<0.4%** CPU, DirectWrite/CoreText full-color Emoji). Supports **Windows** and **macOS**.

---

## Features

- **Ultra-Light Pure-Rust Native Overlay (Zero WebView2)**:
  - **1.21 MB** release executable (`1.04 MB` Windows zip archive, zero external DLLs), **~21.7 MB** private RAM, and **<0.4%** idle CPU via cached overlay layers and reusable Win32 `UpdateLayeredWindow` GDI surfaces.
  - Kernel-level per-pixel alpha click-through, **Per-Monitor DPI Aware V2 (`WM_DPICHANGED`)** multi-monitor crisp scaling, single-instance locking, Job-Object-detached launch (`explorer.exe`), and **lazy tray icons** (shown only while hidden to tray—zero ghost icons).
- **Zero-Interference Lifecycle Observation**:
  - Observes `SessionStart`, `PreInvocation`, `PostToolUse`, `PostInvocation`, and `Stop` via non-blocking hooks (`<160ms` timeout).
  - Never hooks `PreToolUse`, so permission prompts are never delayed or blocked.
  - Tails `transcript.jsonl` read-only for zero-latency feedback on long-running tools.
- **Multi-Agent Shadow Clones**: Automatically spawns up to 3 glowing `0.58x` mini-clones beside your pet when subagents or `/swarm` workers run, merging back with combo EXP when they finish.
- **Visual Pet House Side-Pane MCP App**:
  - Drag-and-drop **Petdex (Codex Pets)** `.zip` skin installer (`192×208` 8-column `v1` 9-row & `v2` 11-row 16-way cursor-gaze sprites, with automatic blank-frame skipping).
  - 7-day coding companion analytics report & 6 unlockable achievements.
  - 4 speech personas (`Kawaii`, `Geek`, `Snarky`, `Silent`), switchable from Pet House or directly from the native right-click menu.
- **Desktop Micro-Productivity & Native Interactions**:
  - **Adaptive Full-Color Emoji Bubble + Click-to-Focus**: DirectWrite `GetMetrics()` / CoreText auto-sizes and wraps short and long messages cleanly; plays an optional native 8-bit chiptune alert on `Stop`; click the glowing completion bubble (or **double-click the pet**) to bring Antigravity back to the foreground.
  - **Configurable Pomodoro & Persistent Wellness Reminders**: Customize focus duration (`1–180m`) and sedentary threshold (`5–360m`) in Pet House; displays a live circular progress ring next to the pet; coding streaks persist across restarts with 30s background checks, 10s alert bubble protection, and late-night (`23:30–04:30`) care prompts.
  - **Active Window Title-Bar Patrol**: Optional mode that perches the pet along the top edge of your active application window, automatically falling back to the taskbar/Dock when maximized.
  - **Native Context Menu**: Switch skins, switch personas, jump back to Antigravity / Pet House, toggle Pomodoro, `0.75x/1x/1.25x` scaling, gravity, title-bar patrol, fullscreen DND, sound, and hide-to-tray.

---

## Quick Install (Prebuilt Release)

No Rust or Node build toolchain required—run the one-line installer for your OS:

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/devilzhang0/agy-pet/main/scripts/install.ps1 | iex
```

### macOS (Apple Silicon & Intel)

```bash
curl -fsSL https://raw.githubusercontent.com/devilzhang0/agy-pet/main/scripts/install.sh | bash
```

> Restart Antigravity (or refresh MCP servers) after installation. Your desktop pet will wake up automatically, and you can open the **Pet House** panel via the `open_pet_house` tool or by asking Antigravity to *"open the Pet House"*.

---

## Importing Community Petdex Skins

Built-in skins (`cyber-bot` and `pixel-neko`) are generated locally and included out of the box. To install community skins from [petdex.dev](https://petdex.dev):

1. Download any Codex pet `.zip` pack from Petdex.
2. Open the **Pet House** side-pane panel in Antigravity and drag-and-drop the `.zip` file onto the import zone.
3. Alternatively, extract any folder containing `pet.json` and `spritesheet.webp` into `~/.codex/pets/<pet-id>/`.

---

## Project Structure

```text
agy-pet/
├── plugin/                  # Antigravity plugin manifest, hooks.json, mcp_config.json, skills
├── packages/
│   ├── daemon/              # MCP server, local SSE state hub (127.0.0.1:19820), transcript watcher
│   ├── desktop-native/      # Pure-Rust zero-WebView2 native pet (1.2 MB exe, ~21 MB RAM, DirectWrite / CoreText)
│   └── mcp-app/             # Single-file visual Pet House MCP App UI
├── scripts/                 # Pet generator, local installer, release packager, one-click scripts
└── .github/workflows/       # CI (Win/Mac checks) & Release (win32-x64, darwin-arm64, darwin-x64)
```

---

## Local Development & Release

### Prerequisites
- Node.js `>= 22`
- Rust stable toolchain (`rustup`)
- Windows: MSVC or MinGW-w64 GNU toolchain; macOS: Xcode Command Line Tools

### Build & Install Locally

```bash
npm install
npm run generate:pets
npm run typecheck
npm run build:mcp-app
npm run build:daemon
npm run build:desktop
npm run test
npm run install:plugin
```

### Publishing a New Release

Push a semver tag (`v*`) to trigger `.github/workflows/release.yml`, which builds and attaches `agy-pet-win32-x64.zip`, `agy-pet-darwin-arm64.tar.gz`, and `agy-pet-darwin-x64.tar.gz` to the GitHub Release automatically:

```bash
git tag v0.2.0
git push origin v0.2.0
```

---

## Privacy

All state, EXP/level progression, weekly coding statistics, and preferences are stored strictly locally under `~/.gemini/antigravity/plugin_data/agy-pet/`. No telemetry or code content is ever transmitted externally.

## License

[MIT](./LICENSE)
