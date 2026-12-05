(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const refreshBtn = $('refreshBtn');
  const launchProxyBtn = $('launchProxyBtn');
  const projectNav = $('projectNav');
  const newProjectName = $('newProjectName');
  const newProjectBtn = $('newProjectBtn');
  const content = $('content');

  let status = null;
  // 当前视图：{type:'settings'|'translate'} 或 {type:'project', id:'__all__'|'__none__'|<项目id>}
  let view = { type: 'settings' };

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  function fmtSize(bytes) {
    if (!bytes) return '';
    const u = ['B', 'KB', 'MB', 'GB'];
    let i = 0, n = bytes;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return n.toFixed(n >= 10 || i === 0 ? 0 : 1) + ' ' + u[i];
  }

  function docsAll() { return (status && status.docs) || []; }
  function projectsAll() { return (status && status.projects) || []; }

  function authSuffix() {
    return (status && status.security && status.security.token) ? ('?token=' + status.security.token) : '';
  }

  /* ================= 侧边栏 ================= */
  function countFor(id) {
    if (id === '__all__') return docsAll().length;
    if (id === '__none__') return docsAll().filter((d) => !d.projectId).length;
    const p = projectsAll().find((x) => x.id === id);
    return p ? p.count : 0;
  }

  function renderSidebar() {
    let html = '';
    html += '<li><button class="nav-item" data-id="__all__"><span class="nav-label">📚 全部文档</span><span class="nav-count">' + countFor('__all__') + '</span></button></li>';
    html += '<li><button class="nav-item" data-id="__none__"><span class="nav-label">📄 未分类</span><span class="nav-count">' + countFor('__none__') + '</span></button></li>';
    for (const p of projectsAll()) {
      html += '<li><button class="nav-item" data-id="' + escapeHtml(p.id) + '"><span class="nav-label">📁 ' + escapeHtml(p.name) + '</span><span class="nav-count">' + p.count + '</span></button></li>';
    }
    projectNav.innerHTML = html;

    projectNav.querySelectorAll('.nav-item').forEach((el) => {
      el.classList.toggle('active', view.type === 'project' && el.dataset.id === view.id);
    });
    document.querySelectorAll('.nav > .nav-item').forEach((el) => {
      el.classList.toggle('active', view.type === el.dataset.view);
    });
  }

  /* ================= 通用渲染 ================= */
  function renderUrls(el, ips, port, suffix) {
    if (!el) return;
    el.innerHTML = '';
    const hosts = ['localhost'].concat(Array.isArray(ips) ? ips : []);
    hosts.forEach((h) => {
      const url = 'http://' + h + ':' + port + (suffix || '');
      const div = document.createElement('div');
      div.className = 'url';
      div.textContent = url;
      div.title = '点击复制';
      div.addEventListener('click', () => {
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).catch(() => {});
      });
      el.appendChild(div);
    });
  }

  function renderErr(el, err) {
    if (!el) return;
    if (err) { el.textContent = '⚠ ' + err; el.hidden = false; }
    else { el.textContent = ''; el.hidden = true; }
  }

  /* ================= 主区域 ================= */
  function renderContent() {
    if (view.type === 'settings') return renderSettings();
    if (view.type === 'translate') return renderTranslate();
    return renderProjectView();
  }

  function renderSettings() {
    const s = status || {};
    const sfx = authSuffix();
    content.innerHTML =
      '<h2>访问设置</h2>' +
      '<div class="cards" style="margin-top:14px">' +
        '<div class="card">' +
          '<div class="card-head"><span class="card-title">📱 App · 手机阅读器</span>' +
            '<label class="switch"><input type="checkbox" id="appEnabled"' + (s.app && s.app.enabled ? ' checked' : '') + '><span class="slider"></span></label></div>' +
          '<div class="card-body">' +
            '<div class="field"><label>端口</label><input type="number" id="appPort" min="1" max="65535" value="' + ((s.app && s.app.port) || '') + '"></div>' +
            '<div class="urls" id="appUrls"></div>' +
            '<div class="err" id="appErr" hidden></div>' +
            '<button id="openAppBtn" class="btn primary">打开 App</button>' +
          '</div>' +
        '</div>' +
        '<div class="card">' +
          '<div class="card-head"><span class="card-title">🌐 网页 · 分享只读</span>' +
            '<label class="switch"><input type="checkbox" id="webEnabled"' + (s.web && s.web.enabled ? ' checked' : '') + '><span class="slider"></span></label></div>' +
          '<div class="card-body">' +
            '<div class="field"><label>端口</label><input type="number" id="webPort" min="1" max="65535" value="' + ((s.web && s.web.port) || '') + '"></div>' +
            '<div class="urls" id="webUrls"></div>' +
            '<div class="err" id="webErr" hidden></div>' +
            '<button id="openWebBtn" class="btn primary">打开网页</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="note">App 地址带访问口令（<code>?token=...</code>）：手机用它打开一次即可，之后浏览器会记住。网页端口用于分享、只读、无需口令。</div>';

    renderUrls($('appUrls'), s.ips, s.app && s.app.port, sfx);
    renderUrls($('webUrls'), s.ips, s.web && s.web.port, '');
    renderErr($('appErr'), s.listenErrors && s.listenErrors.app);
    renderErr($('webErr'), s.listenErrors && s.listenErrors.web);
    if ($('openAppBtn')) { $('openAppBtn').disabled = !(s.app && s.app.enabled); $('openAppBtn').onclick = () => window.electronAPI.openApp(); }
    if ($('openWebBtn')) { $('openWebBtn').disabled = !(s.web && s.web.enabled); $('openWebBtn').onclick = () => window.electronAPI.openWeb(); }
    if ($('appEnabled')) $('appEnabled').onchange = applyConfig;
    if ($('webEnabled')) $('webEnabled').onchange = applyConfig;
    if ($('appPort')) $('appPort').onchange = applyConfig;
    if ($('webPort')) $('webPort').onchange = applyConfig;
  }

  function renderTranslate() {
    const g = (status && status.gateway) || {};
    const hasKey = !!(g.apiKey && String(g.apiKey).trim());
    content.innerHTML =
      '<h2>翻译</h2>' +
      '<div class="card" style="margin-top:14px;max-width:560px"><div class="card-body">' +
        '<div class="field"><label>引擎</label><select id="translateEngine" class="select">' +
          '<option value="deepseek"' + (g.translateEngine !== 'argos' ? ' selected' : '') + '>在线 API（质量好）</option>' +
          '<option value="argos"' + (g.translateEngine === 'argos' ? ' selected' : '') + '>本地 Argos（离线）</option>' +
        '</select></div>' +
        '<div class="field"><label>API Key</label>' +
          '<input id="apiKeyInput" type="text" spellcheck="false" autocomplete="off" placeholder="sk-..." value="' + escapeHtml(g.apiKey || '') + '" style="flex:1">' +
        '</div>' +
        '<div class="field"><label>接口地址</label>' +
          '<input id="apiBaseInput" type="text" spellcheck="false" autocomplete="off" placeholder="https://api.deepseek.com（留空即默认）" value="' + escapeHtml(g.apiBase || '') + '" style="flex:1">' +
        '</div>' +
        '<div class="field"><label>模型</label>' +
          '<input id="apiModelInput" type="text" spellcheck="false" autocomplete="off" placeholder="deepseek-chat" value="' + escapeHtml(g.apiModel || '') + '" style="flex:1">' +
        '</div>' +
        '<div class="note" style="margin:0">' +
          (hasKey
            ? '已配置：网页视图的「翻译」可以使用。Key 只保存在本机 settings.json，不会上传。'
            : '未配置：点「翻译」会提示先填 Key，阅读不受影响。') +
          '支持任意 OpenAI 兼容接口：只填 Key 时默认走 DeepSeek；用别的服务就同时改接口地址和模型。' +
        '</div>' +
        '<div style="display:flex;gap:8px">' +
          '<button id="saveKeyBtn" class="btn primary">保存</button>' +
          (hasKey ? '<button id="clearKeyBtn" class="btn danger">清空</button>' : '') +
        '</div>' +
      '</div></div>';
    if ($('translateEngine')) $('translateEngine').onchange = applyGatewayConfig;
    if ($('saveKeyBtn')) $('saveKeyBtn').onclick = saveApiSettings;
    if ($('clearKeyBtn')) $('clearKeyBtn').onclick = () => {
      if (!confirm('清空 API Key？清空后在线翻译将不可用。')) return;
      $('apiKeyInput').value = '';
      saveApiSettings();
    };
  }

  function saveApiSettings() {
    window.electronAPI.setConfig({
      gateway: {
        apiKey: $('apiKeyInput').value.trim(),
        apiBase: $('apiBaseInput').value.trim(),
        apiModel: $('apiModelInput').value.trim(),
      },
    })
      .then(refresh)
      .catch((e) => alert('保存失败：' + e.message));
  }

  function currentProject() {
    if (view.type !== 'project' || view.id === '__all__' || view.id === '__none__') return null;
    return projectsAll().find((p) => p.id === view.id) || null;
  }

  function docsForView() {
    if (view.id === '__all__') return docsAll();
    if (view.id === '__none__') return docsAll().filter((d) => !d.projectId);
    return docsAll().filter((d) => d.projectId === view.id);
  }

  function projectOptions(selectedId) {
    let html = '<option value="">未分类</option>';
    for (const p of projectsAll()) {
      html += '<option value="' + escapeHtml(p.id) + '"' + (p.id === selectedId ? ' selected' : '') + '>' + escapeHtml(p.name) + '</option>';
    }
    return html;
  }

  function docRow(d) {
    const li = document.createElement('li');
    li.className = 'doc-row';
    const info = document.createElement('div');
    info.className = 'doc-info';
    const t = document.createElement('div');
    t.className = 'doc-title'; t.textContent = d.title; t.title = d.id;
    const meta = document.createElement('div');
    meta.className = 'doc-meta';
    meta.textContent = (d.ext || '').toUpperCase() + (d.size ? ' · ' + fmtSize(d.size) : '');
    info.appendChild(t); info.appendChild(meta);
    const sel = document.createElement('select');
    sel.className = 'select doc-project';
    sel.dataset.doc = d.id;
    sel.innerHTML = projectOptions(d.projectId || '');
    li.appendChild(info); li.appendChild(sel);
    return li;
  }

  function renderProjectView() {
    const isAll = view.id === '__all__';
    const isNone = view.id === '__none__';
    const proj = currentProject();
    const title = isAll ? '全部文档' : (isNone ? '未分类' : (proj ? proj.name : '项目'));
    const docs = docsForView();

    let html = '<div class="content-head"><h2>' + escapeHtml(title) +
      ' <span class="muted">(' + docs.length + ')</span></h2><div class="proj-actions">';
    if (proj) {
      html += '<label class="switch small"><input type="checkbox" id="projApp"' + (proj.app ? ' checked' : '') + '><span class="slider"></span></label><span class="switch-label">App</span>';
      html += '<label class="switch small"><input type="checkbox" id="projWeb"' + (proj.web ? ' checked' : '') + '><span class="slider"></span></label><span class="switch-label">网页</span>';
    }
    html += '<button id="importBtn" class="btn primary">导入文档</button>';
    if (proj) html += '<button id="delProjectBtn" class="btn danger">删除项目</button>';
    html += '</div></div>';

    if (proj) {
      html += '<div class="note">「网页」打开后，同一网络的人可用网页端口查看此项目文档（只读、拿不到原文件）。默认关闭。</div>';
    } else if (isNone) {
      html += '<div class="note">未分类文档：App 可见、网页不可见。用右侧下拉可归入某个项目。</div>';
    } else {
      html += '<div class="note">全部文档。用每行右侧下拉可调整所属项目。</div>';
    }

    html += '<ul class="doc-list" id="docList"></ul>';
    content.innerHTML = html;

    const list = $('docList');
    if (!docs.length) {
      list.innerHTML = '<li class="doc-row dim">这里还没有文档，点右上角「导入文档」加入</li>';
    } else {
      for (const d of docs) list.appendChild(docRow(d));
    }

    $('importBtn').onclick = () => doImport(proj ? proj.id : null);
    if (proj) {
      $('projApp').onchange = (e) => updateProject(proj.id, { app: e.target.checked });
      $('projWeb').onchange = (e) => updateProject(proj.id, { web: e.target.checked });
      $('delProjectBtn').onclick = () => delProject(proj.id, proj.name);
    }
  }

  /* ================= 操作 ================= */
  async function refresh() {
    try {
      status = await window.electronAPI.getStatus();
      if (view.type === 'project' && view.id !== '__all__' && view.id !== '__none__' &&
          !projectsAll().find((p) => p.id === view.id)) {
        view = { type: 'project', id: '__all__' }; // 当前项目被删则回退
      }
      renderSidebar();
      renderContent();
    } catch (e) { alert('获取状态失败：' + e.message); }
  }

  function parsePort(v) {
    const n = parseInt(v, 10);
    return (v !== '' && Number.isInteger(n) && n >= 1 && n <= 65535) ? n : null;
  }

  function applyConfig() {
    const pApp = parsePort($('appPort').value);
    const pWeb = parsePort($('webPort').value);
    $('appPort').classList.toggle('invalid', pApp === null);
    $('webPort').classList.toggle('invalid', pWeb === null);
    if (pApp === null || pWeb === null) return;
    window.electronAPI.setConfig({
      app: { enabled: $('appEnabled').checked, port: pApp },
      web: { enabled: $('webEnabled').checked, port: pWeb },
    }).then(refresh).catch((e) => alert('应用设置失败：' + e.message));
  }

  function applyGatewayConfig() {
    window.electronAPI.setConfig({ gateway: { translateEngine: $('translateEngine').value } })
      .then(refresh).catch((e) => alert('保存失败：' + e.message));
  }

  async function updateProject(id, patch) {
    try { await window.electronAPI.updateProject(id, patch); await refresh(); }
    catch (e) { alert('更新失败：' + e.message); }
  }

  async function delProject(id, name) {
    if (!confirm('删除项目「' + name + '」？其中的文档会回到「未分类」。')) return;
    try { await window.electronAPI.deleteProject(id); await refresh(); }
    catch (e) { alert('删除失败：' + e.message); }
  }

  async function doImport(projectId) {
    const btn = $('importBtn');
    if (btn) { btn.disabled = true; btn.textContent = '导入中…'; }
    try {
      const r = await window.electronAPI.importFiles(projectId || null);
      if (r && !r.canceled) await refresh();
    } catch (e) { alert('导入失败：' + e.message); }
    finally { if (btn) { btn.disabled = false; btn.textContent = '导入文档'; } }
  }

  /* ================= 事件 ================= */
  document.querySelector('.nav').addEventListener('click', (e) => {
    const b = e.target.closest('.nav-item');
    if (!b) return;
    view = { type: b.dataset.view };
    renderSidebar(); renderContent();
  });

  projectNav.addEventListener('click', (e) => {
    const b = e.target.closest('.nav-item');
    if (!b) return;
    view = { type: 'project', id: b.dataset.id };
    renderSidebar(); renderContent();
  });

  content.addEventListener('change', async (e) => {
    const sel = e.target.closest('select.doc-project');
    if (!sel) return;
    try { await window.electronAPI.assignDoc(sel.dataset.doc, sel.value || null); await refresh(); }
    catch (err) { alert('分配失败：' + err.message); }
  });

  newProjectBtn.addEventListener('click', async () => {
    const name = newProjectName.value.trim();
    if (!name) { alert('请输入项目名'); return; }
    try {
      await window.electronAPI.createProject(name);
      newProjectName.value = '';
      await refresh();
    } catch (e) { alert('新建项目失败：' + e.message); }
  });
  newProjectName.addEventListener('keydown', (e) => { if (e.key === 'Enter') newProjectBtn.click(); });

  refreshBtn.addEventListener('click', refresh);
  launchProxyBtn.addEventListener('click', async () => {
    launchProxyBtn.disabled = true;
    launchProxyBtn.textContent = '启动中…';
    try {
      const r = await window.electronAPI.launchProxy();
      if (!r || !r.ok) alert((r && r.error) ? '启动失败：' + r.error : '启动失败');
    } catch (e) { alert('启动失败：' + e.message); }
    finally { launchProxyBtn.disabled = false; launchProxyBtn.textContent = '启动代理'; }
  });

  refresh();
})();
