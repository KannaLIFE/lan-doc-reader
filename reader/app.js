(function () {
  'use strict';

  /* 翻译目标语言（Google 翻译代理） */
  const TRANSLATE_TARGET_LANG = 'zh-CN';

  /* ============ DOM 引用 ============ */
  const $ = (id) => document.getElementById(id);
  const menuBtn = $('menuBtn');
  const drawer = $('drawer');
  const scrim = $('scrim');
  const docList = $('docList');
  const docView = $('docView');
  const webView = $('webView');
  const docBack = $('docBack');
  const docTitle = $('docTitle');
  const docContent = $('docContent');
  const fontDec = $('fontDec');
  const fontReset = $('fontReset');
  const fontInc = $('fontInc');
  const tabDoc = $('tabDoc');
  const tabWeb = $('tabWeb');
  const linkBadge = $('linkBadge');
  const webFrame = $('webFrame');
  const webUrl = $('webUrl');
  const webBack = $('webBack');
  const webRefresh = $('webRefresh');
  const webOpen = $('webOpen');
  const webTranslate = $('webTranslate');
  const webProxy = $('webProxy');
  const webTabs = $('webTabs');
  const uploadBtn = $('uploadBtn');
  const rescanBtn = $('rescanBtn');
  const fileInput = $('fileInput');
  const navBack = $('navBack');
  const drawerTitle = $('drawerTitle');
  const appearanceBtn = $('appearanceBtn');
  const appearanceScrim = $('appearanceScrim');
  const appearanceSheet = $('appearanceSheet');
  const appearanceClose = $('appearanceClose');
  const bgColor = $('bgColor');
  const fgColor = $('fgColor');

  /* ============ 状态 ============ */
  const docStack = [];     // 文档导航栈（id 数组）
  const docCache = {};     // id -> /api/doc 返回数据
  const links = [];        // 已打开的外部链接 URL
  let linkIndex = 0;       // 当前链接下标
  let currentWebUrl = null; // iframe 当前 src（含翻译态），避免重复加载
  let currentDoc = null;   // 当前渲染的文档数据（PDF 兜底按钮用）
  let translateOn = false; // 网页视图翻译开关状态
  let proxyOn = false;   // 网页视图代理开关状态

  /* ============ 字号 ============ */
  const FS_MIN = 12, FS_MAX = 32, FS_DEFAULT = 16;
  const FS_KEY = 'docreader.fontsize';
  let fontSize = loadFontSize();

  function loadFontSize() {
    const v = parseInt(localStorage.getItem(FS_KEY), 10);
    return Number.isFinite(v) && v >= FS_MIN && v <= FS_MAX ? v : FS_DEFAULT;
  }

  function applyFontSize() {
    fontSize = Math.min(FS_MAX, Math.max(FS_MIN, fontSize));
    docContent.style.setProperty('--fs', fontSize + 'px');
    try { localStorage.setItem(FS_KEY, String(fontSize)); } catch (e) { /* 忽略 */ }
  }

  /* ============ 工具函数 ============ */
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  function fmtSize(bytes) {
    if (!bytes) return '';
    const units = ['B', 'KB', 'MB', 'GB'];
    let i = 0, n = bytes;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return n.toFixed(n >= 10 || i === 0 ? 0 : 1) + ' ' + units[i];
  }

  function shortenUrl(u) {
    try {
      const url = new URL(u);
      let s = url.hostname + url.pathname + url.search;
      if (s.length > 42) s = s.slice(0, 40) + '…';
      return s || u;
    } catch (e) { return u; }
  }

  /* ============ 抽屉导航（项目 → 文档 两级） ============ */
  let allDocs = [];
  let docProjects = [];
  let nav = { level: 'projects', projectId: null }; // level: 'projects' | 'docs'

  async function loadDocs() {
    try {
      const res = await fetch('/api/docs');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const json = await res.json();
      allDocs = json.docs || [];
      docProjects = json.projects || [];
      renderDrawer();
    } catch (e) {
      docList.innerHTML = '<li class="doc-item doc-item-meta">加载失败</li>';
    }
  }

  function docsForNav() {
    if (nav.projectId === '__all__') return allDocs;
    if (nav.projectId === '__none__') return allDocs.filter((d) => !d.projectId);
    return allDocs.filter((d) => d.projectId === nav.projectId);
  }

  function navLabel() {
    if (nav.projectId === '__all__') return '全部文档';
    if (nav.projectId === '__none__') return '未分类';
    const p = docProjects.find((x) => x.id === nav.projectId);
    return p ? p.name : '文档';
  }

  function makeItem(title, meta, onClick) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'doc-item';
    btn.innerHTML = '<div class="doc-item-title">' + escapeHtml(title) + '</div>' +
      (meta ? '<div class="doc-item-meta">' + escapeHtml(meta) + '</div>' : '');
    btn.addEventListener('click', onClick);
    li.appendChild(btn);
    return li;
  }

  function renderDrawer() {
    docList.innerHTML = '';
    if (nav.level === 'projects') {
      drawerTitle.textContent = '项目';
      navBack.classList.add('hidden');
      const uncat = allDocs.filter((d) => !d.projectId).length;
      docList.appendChild(makeItem('📚 全部文档', allDocs.length + ' 篇', () => enterProject('__all__')));
      if (uncat > 0) docList.appendChild(makeItem('📄 未分类', uncat + ' 篇', () => enterProject('__none__')));
      docProjects.forEach((p) => {
        docList.appendChild(makeItem('📁 ' + p.name, p.count + ' 篇', () => enterProject(p.id)));
      });
      if (!allDocs.length && !docProjects.length) {
        docList.innerHTML = '<li class="doc-item doc-item-meta">暂无内容</li>';
      }
    } else {
      drawerTitle.textContent = navLabel();
      navBack.classList.remove('hidden');
      const docs = docsForNav();
      if (!docs.length) {
        docList.innerHTML = '<li class="doc-item doc-item-meta">此项目暂无文档</li>';
      } else {
        docs.forEach((d) => {
          docList.appendChild(makeItem(d.title,
            (d.ext || '').toUpperCase() + (d.size ? ' · ' + fmtSize(d.size) : ''),
            () => openDoc(d.id)));
        });
      }
    }
  }

  function enterProject(id) {
    nav = { level: 'docs', projectId: id };
    renderDrawer();
  }

  function backToProjects() {
    nav = { level: 'projects', projectId: null };
    renderDrawer();
  }

  /* ============ 打开 / 渲染文档 ============ */
  async function openDoc(id, opts) {
    const push = !opts || opts.push !== false;
    try {
      if (!docCache[id]) {
        docTitle.textContent = '加载中…';
        const res = await fetch('/api/doc?id=' + encodeURIComponent(id));
        if (!res.ok) throw new Error('HTTP ' + res.status);
        docCache[id] = await res.json();
      }
      if (push) docStack.push(id);
      renderDoc(docCache[id]);
      showDoc();
      closeDrawer();
    } catch (e) {
      docTitle.textContent = '';
      docContent.innerHTML = '<div class="empty">加载失败：' + escapeHtml(e.message) + '</div>';
      showDoc();
    }
  }

  function renderDoc(data) {
    currentDoc = data;
    docTitle.textContent = data.title || '';
    docContent.innerHTML = '';
    docContent.classList.remove('pdf');

    if (data.pdf) {
      docContent.classList.add('pdf');
      const raw = new URL(data.rawUrl, location.href).href;
      docContent.innerHTML =
        '<div class="pdf-wrap">' +
          '<div class="pdf-bar"><button id="pdfOpen" class="pill-btn">在浏览器打开</button></div>' +
          '<iframe class="pdf-frame" src="' + escapeHtml(raw) + '" title="' + escapeHtml(data.title || 'PDF') + '"></iframe>' +
        '</div>';
    } else {
      docContent.innerHTML = data.html || '';
    }
    docContent.scrollTop = 0;
    updateDocBack();
  }

  function docBackClick() {
    if (docStack.length <= 1) return;
    docStack.pop();
    renderDoc(docCache[docStack[docStack.length - 1]]);
  }

  function updateDocBack() {
    docBack.classList.toggle('invisible', docStack.length <= 1);
  }

  /* ============ 视图切换 ============ */
  function showDoc() {
    webView.classList.add('hidden');
    docView.classList.remove('hidden');
    tabDoc.classList.add('active');
    tabWeb.classList.remove('active');
    updateDocBack();
  }

  function showWeb() {
    if (!links.length) return;
    docView.classList.add('hidden');
    webView.classList.remove('hidden');
    tabWeb.classList.add('active');
    tabDoc.classList.remove('active');
  }

  /* ============ 链接拦截（事件委托） ============ */
  docContent.addEventListener('click', (e) => {
    // PDF「在浏览器打开」兜底按钮
    if (e.target.closest('#pdfOpen')) {
      e.preventDefault();
      if (currentDoc && currentDoc.pdf) {
        window.open(new URL(currentDoc.rawUrl, location.href).href, '_blank');
      }
      return;
    }

    const a = e.target.closest('a');
    if (!a) return;
    e.preventDefault();

    const href = a.getAttribute('href');
    if (!href) return;
    const url = new URL(a.href, location.href);

    if (url.pathname === '/api/doc' && url.searchParams.has('id')) {
      openDoc(url.searchParams.get('id'));          // 站内文档链接 → 压栈打开
    } else if (href.charAt(0) === '#') {
      scrollToAnchor(href.slice(1));                // 锚点 → 文档内滚动（须在 http 判断之前）
    } else if (url.protocol === 'http:' || url.protocol === 'https:') {
      openWeb(url.href);                            // 外链 → 应用内网页视图
    }
    // 其它链接：阻止默认并忽略
  });

  function scrollToAnchor(anchor) {
    const id = decodeURIComponent(anchor);
    let el = null;
    try { el = docContent.querySelector('#' + CSS.escape(id)); } catch (err) {
      el = docContent.querySelector('[id="' + id.replace(/"/g, '\\"') + '"]');
    }
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* ============ 网页视图 ============ */
  function openWeb(url) {
    const idx = links.indexOf(url);
    if (idx === -1) { links.push(url); linkIndex = links.length - 1; }
    else { linkIndex = idx; }
    updateLinkBadge();
    renderWeb();
    showWeb();
  }

  /* 构造网关 URL：外部内容统一走电脑代理（去 X-Frame-Options + 服务端翻译） */
  function buildWebSrc(url) {
    return '/api/gateway?url=' + encodeURIComponent(url) +
      '&tr=' + (translateOn ? '1' : '0') +
      '&proxy=' + ((proxyOn || translateOn) ? '1' : '0') +
      '&tl=' + encodeURIComponent(TRANSLATE_TARGET_LANG);
  }

  /* 标签 chip 显示：优先 hostname，否则截断 URL */
  function tabLabel(url) {
    try {
      const host = new URL(url).hostname;
      if (host) return host;
    } catch (e) { /* 忽略 */ }
    return shortenUrl(url);
  }

  function renderTabs() {
    webTabs.innerHTML = '';
    links.forEach((url, i) => {
      const chip = document.createElement('div');
      chip.className = 'web-chip' + (i === linkIndex ? ' active' : '');
      chip.dataset.index = String(i);

      const label = document.createElement('span');
      label.className = 'web-chip-label';
      label.textContent = tabLabel(url);
      label.title = url;

      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'web-chip-close';
      close.dataset.index = String(i);
      close.setAttribute('aria-label', '关闭标签');
      close.textContent = '×';

      chip.appendChild(label);
      chip.appendChild(close);
      webTabs.appendChild(chip);
    });

    // 当前激活 chip 滚入可见区
    const active = webTabs.querySelector('.web-chip.active');
    if (active) active.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
  }

  function renderWeb() {
    const url = links[linkIndex];
    if (!url) return;
    const src = buildWebSrc(url);
    if (currentWebUrl !== src) {
      webFrame.src = src;   // src 仅在变化时才重设
      currentWebUrl = src;
    }
    webUrl.textContent = shortenUrl(url);
    renderTabs();
  }

  function updateLinkBadge() {
    const n = links.length;
    linkBadge.textContent = n;
    linkBadge.classList.toggle('hidden', n === 0);
    tabWeb.disabled = n === 0;
  }

  function updateTranslateBtn() {
    webTranslate.textContent = translateOn ? '原文' : '翻译';
    webTranslate.classList.toggle('active', translateOn);
    webTranslate.setAttribute('aria-pressed', String(translateOn));
  }

  function updateProxyBtn() {
    webProxy.textContent = proxyOn ? '代理开' : '代理';
    webProxy.classList.toggle('active', proxyOn);
    webProxy.setAttribute('aria-pressed', String(proxyOn));
  }

  /* 关闭第 i 个标签；关闭当前标签时优先切右侧，否则左侧 */
  function closeWebTab(i) {
    links.splice(i, 1);
    updateLinkBadge();

    if (!links.length) {
      // 无标签：隐藏网页视图、回到文档视图并清空激活链接
      linkIndex = 0;
      currentWebUrl = null;
      webFrame.src = 'about:blank';
      showDoc();
      return;
    }

    if (i === linkIndex) {
      linkIndex = Math.min(i, links.length - 1);
    } else if (i < linkIndex) {
      linkIndex--;
    }
    renderWeb();
  }

  /* 标签条事件委托：点 chip 切换、点 × 关闭 */
  webTabs.addEventListener('click', (e) => {
    const close = e.target.closest('.web-chip-close');
    if (close) {
      closeWebTab(parseInt(close.dataset.index, 10));
      return;
    }
    const chip = e.target.closest('.web-chip');
    if (chip) {
      linkIndex = parseInt(chip.dataset.index, 10);
      renderWeb();
    }
  });

  /* 翻译开关：全局生效，作用于当前查看标签 */
  webTranslate.addEventListener('click', () => {
    translateOn = !translateOn;
    updateTranslateBtn();
    if (links[linkIndex]) renderWeb(); // 切换时重设 iframe src
  });

  /* 代理开关：默认直连，开启后走电脑代理（国内站建议关） */
  webProxy.addEventListener('click', () => {
    proxyOn = !proxyOn;
    updateProxyBtn();
    if (links[linkIndex]) renderWeb();
  });

  webOpen.addEventListener('click', () => { if (links[linkIndex]) window.open(links[linkIndex], '_blank'); });
  webBack.addEventListener('click', showDoc);
  webRefresh.addEventListener('click', () => {
    currentWebUrl = null;          // 强制重载当前 iframe
    if (links[linkIndex]) renderWeb();
  });

  /* ============ 抽屉 ============ */
  function openDrawer() { drawer.classList.add('open'); scrim.classList.remove('hidden'); }
  function closeDrawer() { drawer.classList.remove('open'); scrim.classList.add('hidden'); }
  menuBtn.addEventListener('click', openDrawer);
  scrim.addEventListener('click', closeDrawer);

  /* ============ 上传 / 重新扫描 ============ */
  uploadBtn.addEventListener('click', () => fileInput.click());
  navBack.addEventListener('click', backToProjects);

  fileInput.addEventListener('change', async () => {
    const files = Array.from(fileInput.files || []);
    if (!files.length) return;
    uploadBtn.disabled = true;
    const original = uploadBtn.textContent;
    let docs = null;
    try {
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        uploadBtn.textContent = '上传中 ' + (i + 1) + '/' + files.length;
        const res = await fetch('/api/upload?name=' + encodeURIComponent(f.name), {
          method: 'POST',
          body: f
        });
        if (!res.ok) throw new Error(f.name + ' 上传失败 (HTTP ' + res.status + ')');
        const json = await res.json();
        if (json && json.docs) docs = json.docs;
      }
      await loadDocs();
    } catch (e) {
      alert('上传出错：' + e.message);
    } finally {
      uploadBtn.disabled = false;
      uploadBtn.textContent = original;
      fileInput.value = '';
    }
  });

  rescanBtn.addEventListener('click', async () => {
    rescanBtn.disabled = true;
    const original = rescanBtn.textContent;
    rescanBtn.textContent = '扫描中…';
    try {
      const res = await fetch('/api/rescan', { method: 'POST' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const json = await res.json();
      await loadDocs();
    } catch (e) {
      alert('重新扫描失败：' + e.message);
    } finally {
      rescanBtn.disabled = false;
      rescanBtn.textContent = original;
    }
  });

  /* ============ 底部 tab ============ */
  tabDoc.addEventListener('click', showDoc);
  tabWeb.addEventListener('click', () => { if (links.length) showWeb(); });

  /* ============ 字号按钮 ============ */
  fontDec.addEventListener('click', () => { fontSize -= 1; applyFontSize(); });
  fontInc.addEventListener('click', () => { fontSize += 1; applyFontSize(); });
  fontReset.addEventListener('click', () => { fontSize = FS_DEFAULT; applyFontSize(); });
  docBack.addEventListener('click', docBackClick);

  /* ============ 双指捏合缩放 ============ */
  let pinchDist = 0;
  const pinchStep = 14; // 每 14px 手势换算 1px 字号

  function twoTouchDist(touches) {
    return Math.hypot(
      touches[0].clientX - touches[1].clientX,
      touches[0].clientY - touches[1].clientY
    );
  }

  docContent.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) pinchDist = twoTouchDist(e.touches);
  }, { passive: true });

  docContent.addEventListener('touchmove', (e) => {
    if (e.touches.length !== 2 || !pinchDist) return;
    const d = twoTouchDist(e.touches);
    const delta = d - pinchDist;
    if (Math.abs(delta) >= pinchStep) {
      fontSize += delta > 0 ? 1 : -1;
      applyFontSize();
      pinchDist = d;
    }
    e.preventDefault();
  }, { passive: false });

  docContent.addEventListener('touchend', () => { pinchDist = 0; });
  docContent.addEventListener('touchcancel', () => { pinchDist = 0; });

  /* ============ 阅读区外观（背景色 / 字体色） ============ */
  const READ_BG_KEY = 'docreader.readBg';
  const READ_FG_KEY = 'docreader.readFg';
  // 默认态给输入框用的中性值（对应深色主题视觉）
  const DEFAULT_BG = '#0e1116';
  const DEFAULT_FG = '#e7eaf0';
  // 预设方案
  const PRESETS = {
    dark:  { bg: '#0e1116', fg: '#e7eaf0' },
    light: { bg: '#ffffff', fg: '#1a1a1a' },
    green: { bg: '#d8e8d8', fg: '#23302a' }
  };

  // 仅接受合法 hex 字符串，否则视为未设置
  function validHex(v) {
    return (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)) ? v : null;
  }

  function store(key, val) {
    try {
      if (val) localStorage.setItem(key, val);
      else localStorage.removeItem(key);
    } catch (e) { /* 忽略隐私模式等异常 */ }
  }

  // 当前外观状态（null 表示默认）
  let readBg = validHex(localStorage.getItem(READ_BG_KEY));
  let readFg = validHex(localStorage.getItem(READ_FG_KEY));

  // 把变量写到 .doc-content 上（默认则移除，回落 :root 默认值）
  function applyAppearance() {
    if (readBg) docContent.style.setProperty('--read-bg', readBg);
    else docContent.style.removeProperty('--read-bg');
    if (readFg) docContent.style.setProperty('--read-fg', readFg);
    else docContent.style.removeProperty('--read-fg');
    syncAppearanceInputs();
  }

  // 颜色输入框同步显示当前值（默认态给中性值）
  function syncAppearanceInputs() {
    bgColor.value = readBg || DEFAULT_BG;
    fgColor.value = readFg || DEFAULT_FG;
  }

  function setAppearance(bg, fg) {
    readBg = validHex(bg);
    readFg = validHex(fg);
    store(READ_BG_KEY, readBg);
    store(READ_FG_KEY, readFg);
    applyAppearance();
  }

  function openAppearance() {
    syncAppearanceInputs();
    appearanceScrim.classList.remove('hidden');
    appearanceSheet.classList.remove('hidden');
  }
  function closeAppearance() {
    appearanceScrim.classList.add('hidden');
    appearanceSheet.classList.add('hidden');
  }

  appearanceBtn.addEventListener('click', openAppearance);
  appearanceClose.addEventListener('click', closeAppearance);
  appearanceScrim.addEventListener('click', closeAppearance);

  // 颜色输入：实时预览并持久化
  bgColor.addEventListener('input', () => setAppearance(bgColor.value, readFg));
  fgColor.addEventListener('input', () => setAppearance(readBg, fgColor.value));

  // 预设按钮（事件委托）
  appearanceSheet.querySelector('.appearance-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    const name = chip.dataset.preset;
    if (name === 'reset') setAppearance(null, null);
    else if (PRESETS[name]) setAppearance(PRESETS[name].bg, PRESETS[name].fg);
  });

  /* 网页只读模式：隐藏上传/重扫 */
  async function applyMode() {
    try {
      const r = await fetch('/api/mode');
      const m = await r.json();
      if (m && m.readOnly) {
        uploadBtn.style.display = 'none';
        rescanBtn.style.display = 'none';
      }
    } catch (e) { /* 忽略（旧后端无此接口） */ }
  }

  /* ============ 初始化 ============ */
  applyAppearance(); // 恢复上次保存的外观
  applyMode();
  applyFontSize();
  updateTranslateBtn();
  updateProxyBtn();
  docContent.innerHTML = '<div class="empty">请从左上角选择文档</div>';
  showDoc();
  loadDocs();
})();
