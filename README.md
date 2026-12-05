# 文档阅读器 · lan-doc-reader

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
- **翻译**（可选）：网页视图可一键英→中，需自备 DeepSeek API Key；也支持本地 Argos 离线翻译。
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
[网页] http://localhost:8788     ← 只读分享（默认关闭）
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

翻译默认不可用，需要一把 DeepSeek API Key：

1. 到 [platform.deepseek.com](https://platform.deepseek.com) 申请 Key
2. 打开管理界面 →「翻译」→ 填入 Key → 保存
3. 手机网页视图点「翻译」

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

<sub>English: A Windows desktop tool that serves your documents to phones on the same Wi-Fi as clean, readable web pages — format-preserving docx conversion, in-app link tabs, project-based read-only sharing. No cloud, no account, no mobile app required.</sub>
