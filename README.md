# 文档阅读器 · lan-doc-reader

**中文** | [English](#english)

> 把电脑上的文档变成手机浏览器里能读的网页。同一个 WiFi，零安装、零账号、数据不出局域网。

一个 Windows 桌面程序：选中文档 → 自动转成排版干净的网页 → 手机用浏览器打开，像 App 一样读。

**不用装 App、不用传网盘、不用登录。** 手机浏览器「添加到主屏幕」即可获得近似原生 App 的体验。

---

## 特性

- **格式保真**：docx 转网页保留文字颜色、加粗、斜体、下划线、高亮、标题、列表——不是扒成纯文本。
- **手机优先的阅读器**：字号缩放（按钮 + 双指捏合，记住大小）、深浅色、目录抽屉。
- **链接在应用内打开**：点击文档里的外链不跳浏览器，以标签页形式在同一个界面打开，底部「📄 文档 / 🔗 网页」一键来回切。
- **项目分组 + 权限分级**：文档可以归到项目里；每个项目单独开关「App 可见 / 网页可见」。
- **双端口，读和写分开**：
  - **App 端口**：完整功能（上传、重扫、项目设置），带访问口令。
  - **网页端口**：只读，适合分享给家人/同事——对方只能看，拿不到你的原始文件。
- **翻译**（可选）：网页视图可一键英→中。填任意 OpenAI 兼容服务的 API Key 即可（默认 DeepSeek），也支持本地 Argos 离线翻译。
- **无云**：所有文档都在你自己的电脑上，只有你主动点「翻译」时才会把正文发送到翻译服务。

## 支持的格式

`.docx` `.md` `.txt` `.html` `.htm` `.epub` `.pdf`

其中 pdf 直接交给手机浏览器内置阅读器显示。

---

## 快速开始

需要 Node.js 18+。

```bash
npm install
npm start          # 只启动服务（命令行模式）
npm run start:app  # 启动带界面的桌面版（Electron）
```

启动后终端会打印两个地址：

```
[App]  http://localhost:8787     ← 完整功能，需要口令
[网页] http://localhost:8788     ← 只读分享（默认关闭，开启后才会打印）
```

把 `localhost` 换成电脑的局域网 IP（程序会打印出来），手机连同一个 WiFi 打开即可。

### 手机端

1. 手机浏览器打开 `http://<电脑IP>:8787`
2. 菜单里选「**添加到主屏幕**」
3. 之后从桌面图标进入，全屏、无地址栏

> 第一次访问 App 端口需要口令。口令在首次运行时自动生成，写在 `settings.json` 的 `security.token` 里，也可以在管理界面查看。

### 打包成 EXE

```bash
npm run dist
```

产物在 `dist/`（portable 单文件，双击即用，无需安装）。注意：**`dist/` 已在 `.gitignore` 中，不要把打包产物提交进仓库。**

---

## 使用流程

1. 点左侧 **＋ 导入文档**，选择一个或多个文件
2. （可选）新建项目，把文档归进去
3. 想让别人只看某几个项目？在项目设置里打开「网页可见」
4. 手机打开对应端口即可阅读

文档默认放在 `docs/`（开发模式）或 Electron 用户数据目录下（打包版，路径可在管理界面看到）。

---

## 翻译怎么开

翻译默认不可用，需要填一把 API Key。任何 **OpenAI 兼容**的接口都能用：

| 服务 | 接口地址 | 模型示例 |
|---|---|---|
| DeepSeek（默认） | 留空，或 `https://api.deepseek.com` | `deepseek-chat` |
| OpenAI | `https://api.openai.com` | `gpt-4o-mini` |
| 本地 Ollama | `http://127.0.0.1:11434/v1` | `qwen2.5` |
| 其他兼容网关 | 服务商给的 Base URL | 服务商给的模型名 |

操作：管理界面 →「翻译」→ 填 Key（用非 DeepSeek 服务时同时改接口地址和模型）→ 保存 → 手机网页视图点「翻译」。

Key 只保存在本机的 `settings.json`，不会上传。**仓库里不内置任何 Key。**

想完全离线？把引擎切到「本地 Argos」，需要自行安装 Python 与 `argostranslate`（见 `translate_server.py`）。

---

## 安全说明

- **默认只监听局域网**，不对公网开放。若要用路由器端口映射暴露到公网，请自行评估风险。
- App 端口带访问口令（首次运行随机生成）；网页端口设计为只读且无口令，**同一网络内的人都能访问**，请只把可分享的项目设为「网页可见」。
- 网页内打开链接的功能会由电脑代为抓取网页，已对**内网地址、跳转目标、请求频率**做限制（防 SSRF）。
- 上传只接受白名单扩展名。

## 已知限制

- 只读，不支持手机端编辑。
- 部分网站用 `X-Frame-Options` / CSP 禁止被内嵌，会显示空白，此时点「在浏览器打开」。
- 新增/删除文件后需要点「重新扫描」（上传的文件会自动刷新）。
- 首次运行若手机打不开，多半是 Windows 防火墙拦了 Node.js，放行对应端口即可。

---

## 技术栈

Node.js 原生 `http`（无 Web 框架）+ Electron + electron-builder。
docx 解析走自写的 sax 解析器，md 用 marked，epub 用 adm-zip 解析 OPF spine。

## License

[MIT](LICENSE)

---
---

<a id="english"></a>

# English

> Turn documents on your PC into clean web pages your phone can read — same Wi-Fi, zero install, zero account, nothing leaves your LAN.

A small Windows desktop app: pick documents → they are converted to well-formatted web pages → open them on your phone in any browser, like an app.

**No mobile app to install, no cloud upload, no login.** On your phone, use the browser's *Add to Home Screen* and it behaves like a native app.

## Features

- **Format-preserving conversion** — docx keeps text color, bold, italic, underline, highlight, headings and lists instead of being flattened into plain text.
- **Mobile-first reader** — font scaling (buttons + pinch, remembered), dark/light theme, table-of-contents drawer.
- **In-app links** — external links open as tabs inside the reader, with a one-tap toggle between the document (📄) and the web page (🔗).
- **Projects with visibility control** — group documents into projects; each project can be exposed to the App port, the Web port, both, or neither.
- **Two ports, read and write separated**:
  - **App port** — full features (upload, rescan, project settings), protected by an access token.
  - **Web port** — read-only, meant for sharing: viewers can read but never get your original files.
- **Optional translation** — one-tap English→Chinese in the web view. Bring your own API key from any OpenAI-compatible provider (DeepSeek by default), or run fully offline with local Argos.
- **No cloud** — documents stay on your machine. Text is sent to the translation provider only when you explicitly press Translate.

## Supported formats

`.docx` `.md` `.txt` `.html` `.htm` `.epub` `.pdf`

PDFs are rendered by the phone's built-in PDF viewer.

## Quick start

Requires Node.js 18+.

```bash
npm install
npm start          # server only (CLI mode)
npm run start:app  # desktop app with window (Electron)
```

The terminal prints two addresses:

```
[App]  http://localhost:8787     ← full features, token required
[网页] http://localhost:8788     ← read-only sharing port (only printed when enabled)
```

Replace `localhost` with your PC's LAN IP (also printed), connect your phone to the same Wi-Fi, and open it.

### On the phone

1. Open `http://<PC-IP>:8787` in the phone browser
2. Choose **Add to Home Screen** from the menu
3. Launch it from the home screen — full screen, no address bar

> The App port asks for an access token on first visit. It is generated automatically on first run and stored as `security.token` in `settings.json`.

### Build a portable EXE

```bash
npm run dist
```

Output goes to `dist/` (single portable file, double-click to run). Note: `dist/` is **git-ignored** — never commit build artifacts.

## Usage

1. Click **＋ Import documents** in the sidebar and pick one or more files
2. (Optional) Create a project and move documents into it
3. Want to share only some of them? Enable **Visible on web** for those projects
4. Read them on your phone

Documents live in `docs/` (dev mode) or under the Electron user-data directory (packaged build; the path is shown in the admin window).

## Enabling translation

Translation is off by default and needs an API key. Any **OpenAI-compatible** endpoint works:

| Provider | Base URL | Model example |
|---|---|---|
| DeepSeek (default) | empty, or `https://api.deepseek.com` | `deepseek-chat` |
| OpenAI | `https://api.openai.com` | `gpt-4o-mini` |
| Local Ollama | `http://127.0.0.1:11434/v1` | `qwen2.5` |
| Any compatible gateway | the vendor's base URL | the vendor's model name |

Then: admin window → **Translation** → enter the key (and base URL + model if not DeepSeek) → Save. Press **Translate** in the phone's web view.

The key is stored only in the local `settings.json` and is never uploaded. **No key is bundled in this repository.**

Prefer fully offline? Switch the engine to **local Argos** — requires Python and `argostranslate` (see `translate_server.py`).

## Security notes

- Binds to your **LAN only**. Exposing it to the internet via port forwarding is your own risk.
- The App port is protected by a random token generated on first run. The Web port is intentionally read-only and token-free — **anyone on the same network can open it**, so only mark shareable projects as web-visible.
- The in-app browser fetches pages on your behalf; private addresses, redirect targets and request rate are all restricted (SSRF protection).
- Uploads are restricted to a whitelist of extensions.

## Known limitations

- Read-only; no editing on the phone.
- Some sites disallow embedding via `X-Frame-Options` / CSP and show blank — use **Open in browser**.
- After adding or removing files manually, hit **Rescan** (uploaded files refresh automatically).
- If the phone can't connect, the Windows firewall is usually blocking Node.js — allow the port.

## Tech stack

Node.js built-in `http` (no web framework) + Electron + electron-builder.
docx parsing uses a hand-written sax-based converter; markdown via marked; epub via adm-zip reading the OPF spine.

## License

[MIT](LICENSE)
