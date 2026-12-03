# Antigravity Desktop Pet (`agy-pet`)

**简体中文** | [English](./README.md)

面向 **Google Antigravity** 的透明桌面陪伴宠物与右侧栏可视化 **宠物屋（Pet House）** MCP App 插件，基于 **TypeScript (Node.js)**、**React** 与 **纯 Rust 零 WebView2 原生桌宠宿主**（`packages/desktop-native`：**1.2 MB** 单文件二进制、**~21 MB** 私有内存、**<0.4%** CPU，DirectWrite / CoreText 全彩 Emoji）构建，支持 **Windows** 与 **macOS**。

---

## 核心特性

- **极致轻量纯 Rust 原生悬浮窗（零 WebView2）**：
  - 仅 **`1.21 MB`** 原生二进制（Win64 完整发行包仅 **`1.04 MB`**，零外部 DLL），借助气泡图层缓存与可复用 Win32 `UpdateLayeredWindow` GDI 表面，实测私有内存 **`~21.7 MB`**、空闲 CPU **`<0.4%`**。
  - 内核级每像素 Alpha 自动穿透、**多屏 DPI 自适应（Per-Monitor V2 + `WM_DPICHANGED`）**、单实例互斥防多开、`explorer.exe` 托管脱离 MCP Job Object，以及**按需系统托盘图标**（仅隐藏到托盘时创建，彻底杜绝幽灵残影）。
- **零干扰生命周期感知**：
  - 通过非阻塞 Hook（超时 `<160ms`）监听 `SessionStart`、`PreInvocation`、`PostToolUse`、`PostInvocation`、`Stop`，绝不挂载 `PreToolUse`，不阻塞任何权限审批。
  - 只读尾部监听 `transcript.jsonl`，长耗时编译/测试开始瞬间即可零延迟弹出气泡反馈。
- **多智能体“影分身”协作**：主会话拉起后台子智能体或 `/swarm` 多智能体时，主宠身旁动态刷出 1~3 只 `0.58x` 发光迷你分身同步忙碌，任务收工时合体并触发连击经验加成。
- **右侧栏可视化“宠物屋” MCP App**：
  - **拖拽导入 Petdex（Codex Pets）`.zip` 皮肤包**：完整兼容 `192×208` 8 列精灵图（`v1` 9 行与 `v2` 11 行 16 向眼球追踪），内置空白帧自动跳过消除闪烁。
  - **7 天编码陪伴周报与成就墙**：统计每日会话、工具分类与经验趋势，内置 6 枚可解锁成就。
  - **4 套气泡台词性格**：元气萌宠、严谨极客、毒舌社畜、极简静默，支持在宠物屋或桌宠原生右键菜单一键切换。
- **桌面微效率与原生交互**：
  - **自适应全彩 Emoji 气泡 + 双击/点击切回**：Windows DirectWrite `GetMetrics()` / macOS CoreText 按文案长度动态测算气泡宽高并自动换行；任务收工播放轻柔原生合成 8-bit 音效，点击高亮收工气泡或**双击桌宠本体**即可将 Antigravity 主窗口置顶激活。
  - **可配置番茄钟 & 持久化久坐/深夜关怀**：在宠物屋自由设置专注时长（`1~180` 分钟）与久坐提醒阈值（`5~360` 分钟），专注期间显示微型圆环与 `MM:SS` 倒计时；累计编码时长落盘持久化（MCP 重启不归零），内置 30 秒后台主动轮询、10 秒提醒防覆盖保护期与深夜（`23:30–04:30`）关怀。
  - **活动窗口标题栏巡逻模式**：可选让桌宠站在当前前台窗口顶部标题栏边缘溜达，窗口最大化时自动平滑回落至任务栏/Dock 上沿。
  - **原生右键菜单**：内置切换皮肤、切换性格、切回 Antigravity / 宠物屋、番茄钟、`0.75x/1x/1.25x` 底部锚定缩放、重力弹跳、标题栏巡逻、全屏防打扰、音效与隐藏到托盘。

---

## 一键安装（预编译发行版）

无需本地安装 Rust 或编译环境，直接运行对应平台的一键安装命令：

### Windows（PowerShell）

```powershell
irm https://raw.githubusercontent.com/devilzhang0/agy-pet/main/scripts/install.ps1 | iex
```

### macOS（Apple Silicon & Intel）

```bash
curl -fsSL https://raw.githubusercontent.com/devilzhang0/agy-pet/main/scripts/install.sh | bash
```

> 安装完成后重启 Antigravity（或刷新 MCP 服务）即可唤醒桌宠；直接在对话中说“打开宠物屋”或调用 `open_pet_house` 即可打开右侧栏可视化面板。

---

## 导入社区 Petdex 皮肤

插件自带自绘的 `cyber-bot` 与 `pixel-neko` 两套内置皮肤。如需导入 [petdex.dev](https://petdex.dev) 社区皮肤：

1. 在 Petdex 下载任意 `.zip` 皮肤压缩包。
2. 打开右侧栏 **宠物屋** 面板，直接将 `.zip` 拖入导入区域即可自动校验并切换。
3. 也可手动将包含 `pet.json` 与 `spritesheet.webp` 的目录放到 `~/.codex/pets/<pet-id>/`。

---

## 目录结构

```text
agy-pet/
├── plugin/                  # Antigravity 插件清单、hooks.json、mcp_config.json、skills
├── packages/
│   ├── daemon/              # MCP Server、本地 SSE 状态中心（127.0.0.1:19820）、transcript 监听
│   ├── desktop-native/      # 纯 Rust 零 WebView2 原生桌宠（1.2 MB 二进制，~21 MB 内存，DirectWrite / CoreText）
│   └── mcp-app/             # 单文件可视化“宠物屋” MCP App 前端
├── scripts/                 # 内置皮肤生成、本地安装、跨平台发版打包、Win/Mac 一键安装脚本
└── .github/workflows/       # CI 自动校验与 Windows/macOS 自动编译发版工作流
```

---

## 本地开发与发版

### 环境要求
- Node.js `>= 22`
- Rust 稳定版工具链（`rustup`）
- Windows：MSVC 或 MinGW-w64 GNU 工具链；macOS：Xcode Command Line Tools

### 本地构建与安装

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

### 自动构建并发布 GitHub Release

推送 `v*` 标签即可触发 `.github/workflows/release.yml`，自动构建 `agy-pet-win32-x64.zip`、`agy-pet-darwin-arm64.tar.gz` 与 `agy-pet-darwin-x64.tar.gz` 并挂载到 Release：

```bash
git tag v0.2.0
git push origin v0.2.0
```

---

## 隐私说明

所有等级经验、周报统计与偏好设置均只保存在本地 `~/.gemini/antigravity/plugin_data/agy-pet/` 目录，不上传任何遥测数据或代码内容。

## 开源协议

[MIT](./LICENSE)
