// 局域网文档服务器
// 把多种文档统一转换为 HTML 片段，供手机端网页阅读。
// 仅使用 Node 内置模块（http/fs/path/url/os）+ marked / mammoth / adm-zip。
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const os = require('os');

const { marked } = require('marked');
const mammoth = require('mammoth');
const AdmZip = require('adm-zip');
const sax = require('sax');
const dns = require('dns');
const crypto = require('crypto');
const { execSync } = require('child_process');
const { HttpsProxyAgent } = require('https-proxy-agent');
const { HttpProxyAgent } = require('http-proxy-agent');

const fsp = fs.promises;

const PROJECT_DIR = __dirname;
const READER_DIR = path.join(PROJECT_DIR, 'reader');
// 数据目录：打包后 app.asar 只读，文档/设置需放到可写目录（主进程用 DOCREADER_DATA_DIR 指定）
const DATA_DIR = process.env.DOCREADER_DATA_DIR ? path.resolve(process.env.DOCREADER_DATA_DIR) : PROJECT_DIR;

// 支持的文档扩展名（一律小写比较）
const SUPPORTED_EXTS = new Set(['.docx', '.md', '.txt', '.html', '.htm', '.epub', '.pdf']);

// ---------- 配置（settings.json，支持从旧 config.json 迁移） ----------
const SETTINGS_PATH = path.join(DATA_DIR, 'settings.json');

function normalizeConfig(cfg) {
  cfg = cfg || {};
  const app = cfg.app || {};
  const web = cfg.web || {};
  return {
    app: { enabled: app.enabled !== false, port: Number(app.port) || 8787 },
    web: { enabled: web.enabled === true, port: Number(web.port) || 8788 },
    roots: Array.isArray(cfg.roots) ? cfg.roots : ['docs'],
    gateway: {
      proxy: (cfg.gateway && cfg.gateway.proxy) ? String(cfg.gateway.proxy) : '',
      launchPath: (cfg.gateway && cfg.gateway.launchPath) ? String(cfg.gateway.launchPath) : '',
      apiKey: (cfg.gateway && cfg.gateway.apiKey) ? String(cfg.gateway.apiKey) : '',
      // 任何 OpenAI 兼容服务都可以：默认 DeepSeek，也可填其他 Base URL
      apiBase: (cfg.gateway && cfg.gateway.apiBase) ? String(cfg.gateway.apiBase) : '',
      apiModel: (cfg.gateway && cfg.gateway.apiModel) ? String(cfg.gateway.apiModel) : 'deepseek-chat',
      translateEngine: (cfg.gateway && cfg.gateway.translateEngine) ? String(cfg.gateway.translateEngine) : 'deepseek',
    },
    security: { token: (cfg.security && cfg.security.token) ? String(cfg.security.token) : '' },
  };
}

function loadSettings() {
  let cfg = null;
  try {
    cfg = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8'));
  } catch (e) {
    // 迁移旧 config.json
    try {
      const old = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'config.json'), 'utf8'));
      cfg = { app: { enabled: true, port: old.port || 8787 }, web: { enabled: false, port: 8788 }, roots: old.roots || ['docs'] };
    } catch (e2) { cfg = null; }
  }
  return normalizeConfig(cfg);
}

function saveSettings() {
  try {
    fs.writeFileSync(SETTINGS_PATH, JSON.stringify(CONFIG, null, 2), 'utf8');
  } catch (e) {
    console.error('[config] 保存 settings.json 失败：', e.message);
  }
}

let CONFIG = loadSettings();
// 首次运行自动生成访问口令（App 端口鉴权用）
if (!CONFIG.security.token) {
  CONFIG.security.token = crypto.randomBytes(12).toString('hex');
  saveSettings();
}

// ---------- 项目（分组 + 访问权限） ----------
const PROJECTS_PATH = path.join(DATA_DIR, 'projects.json');
let projectStore = { projects: [], docProject: {} }; // projects: [{id,name,app,web}]; docProject: {docId: projectId}

function loadProjects() {
  try {
    const raw = JSON.parse(fs.readFileSync(PROJECTS_PATH, 'utf8'));
    projectStore.projects = Array.isArray(raw.projects) ? raw.projects : [];
    projectStore.docProject = (raw.docProject && typeof raw.docProject === 'object') ? raw.docProject : {};
  } catch (e) {
    projectStore = { projects: [], docProject: {} };
  }
}

function saveProjects() {
  try { fs.writeFileSync(PROJECTS_PATH, JSON.stringify(projectStore, null, 2), 'utf8'); }
  catch (e) { console.error('保存 projects.json 失败：', e.message); }
}

function genId() {
  return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

// 文档的访问权限与所属项目；未归属 → 未分类（App 可见、网页不可见）
function docAccess(docId) {
  const pid = projectStore.docProject[docId];
  const p = pid ? projectStore.projects.find((x) => x.id === pid) : null;
  if (p) return { projectId: p.id, project: p.name, app: !!p.app, web: !!p.web };
  return { projectId: null, project: '未分类', app: true, web: false };
}

function listProjects() {
  const countMap = {};
  for (const pid of Object.values(projectStore.docProject)) countMap[pid] = (countMap[pid] || 0) + 1;
  return projectStore.projects.map((p) => ({
    id: p.id, name: p.name, app: !!p.app, web: !!p.web, count: countMap[p.id] || 0,
  }));
}

loadProjects();

// ---------- 内存索引 ----------
const docsById = new Map();            // id -> 文档记录
const idByAbsPathLower = new Map();    // 归一化小写绝对路径 -> 文档 id
const byTitleLower = new Map();        // 标题(小写) -> 文档 id（用于 [[wikilink]] 匹配）
const rawById = new Map();             // 原始文件 id -> 绝对路径（图片等非文档文件）
const rawIdByAbsPathLower = new Map(); // 归一化小写绝对路径 -> 原始文件 id

// 归一化绝对路径的比较键（Windows 下大小写不敏感）
function pathKey(absPath) {
  return path.resolve(absPath).toLowerCase();
}

// ---------- 扫描与建索引 ----------
function addFile(absPath, rootAbs, rootIndex, isFileRoot, seenIds) {
  const originalExt = path.extname(absPath);
  const ext = originalExt.toLowerCase();
  if (!SUPPORTED_EXTS.has(ext)) {
    // 非文档文件：仍登记到 raw 索引，供文档内相对链接（如图片）改写为 /api/raw
    indexRawFile(absPath, rootAbs, rootIndex, isFileRoot, seenIds);
    return;
  }

  const title = path.basename(absPath, originalExt);
  const base = path.basename(absPath);

  // id：目录 root -> 相对该 root 的 POSIX 相对路径；单文件 root -> basename
  let id;
  if (isFileRoot) {
    id = base;
  } else {
    id = path.relative(rootAbs, absPath).split(path.sep).join('/');
  }
  // 唯一性：冲突时在前面加 root 序号
  if (seenIds.has(id)) {
    id = rootIndex + '_' + id;
  }
  while (seenIds.has(id)) {
    id = rootIndex + '_' + id;
  }
  seenIds.add(id);

  const st = fs.statSync(absPath);
  const record = {
    id,
    title,
    ext: ext.slice(1), // 去掉点，如 "md"
    size: st.size,
    mtime: st.mtime.toISOString(),
    absPath: path.resolve(absPath),
  };

  docsById.set(id, record);
  idByAbsPathLower.set(pathKey(absPath), id);

  const tLower = title.toLowerCase();
  if (!byTitleLower.has(tLower)) {
    byTitleLower.set(tLower, id);
  }
}

function indexRawFile(absPath, rootAbs, rootIndex, isFileRoot, seenIds) {
  const base = path.basename(absPath);
  let id;
  if (isFileRoot) {
    id = base;
  } else {
    id = path.relative(rootAbs, absPath).split(path.sep).join('/');
  }
  if (seenIds.has(id)) {
    id = rootIndex + '_' + id;
  }
  while (seenIds.has(id)) {
    id = rootIndex + '_' + id;
  }
  seenIds.add(id);

  rawById.set(id, path.resolve(absPath));
  rawIdByAbsPathLower.set(pathKey(absPath), id);
}

function walkDir(dirAbs, rootAbs, rootIndex, seenIds) {
  let entries;
  try {
    entries = fs.readdirSync(dirAbs, { withFileTypes: true });
  } catch (err) {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dirAbs, entry.name);
    if (entry.isDirectory()) {
      walkDir(full, rootAbs, rootIndex, seenIds);
    } else if (entry.isFile()) {
      addFile(full, rootAbs, rootIndex, false, seenIds);
    }
  }
}

function buildIndex() {
  docsById.clear();
  idByAbsPathLower.clear();
  byTitleLower.clear();
  rawById.clear();
  rawIdByAbsPathLower.clear();

  const seenIds = new Set();
  CONFIG.roots.forEach((rootPath, i) => {
    const absRoot = path.resolve(DATA_DIR, rootPath);
    let st;
    try {
      st = fs.statSync(absRoot);
    } catch (err) {
      console.error(`[index] 忽略无法访问的 root：${rootPath}`);
      return;
    }
    if (st.isFile()) {
      addFile(absRoot, absRoot, i, true, seenIds);
    } else if (st.isDirectory()) {
      walkDir(absRoot, absRoot, i, seenIds);
    }
  });

  console.log(`[index] 已建立索引：文档 ${docsById.size} 个，原始文件 ${rawById.size} 个`);
}

// ---------- 工具函数 ----------
function sendJson(res, status, obj) {
  if (res.headersSent) {
    try { res.end(); } catch (e) { /* ignore */ }
    return;
  }
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function attrEscape(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// 静态资源（reader/ 目录下直接存在的文件）Content-Type 映射
const STATIC_MIME = {
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

function rawContentType(absPath) {
  const ext = path.extname(absPath).toLowerCase();
  if (ext === '.pdf') return 'application/pdf';
  const map = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
  };
  return map[ext] || 'application/octet-stream';
}

// ---------- 链接改写 ----------
// 处理单个 href，返回改写后的 href（无需改写时返回原值）
function rewriteHref(href, docAbsPath) {
  if (!href) return href;

  // 外链 / 邮件 / 页内锚点 / 已有 API 链接：原样保留
  if (/^(https?:|mailto:|#|\/\/|\/api\/)/i.test(href)) {
    return href;
  }

  // 本地相对/绝对路径：先剥离 query/hash（hash 保留待拼接）
  let hash = '';
  let clean = href;
  const hashIdx = clean.indexOf('#');
  if (hashIdx >= 0) {
    hash = clean.slice(hashIdx);
    clean = clean.slice(0, hashIdx);
  }
  const qIdx = clean.indexOf('?');
  if (qIdx >= 0) {
    clean = clean.slice(0, qIdx);
  }

  // URL 解码
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch (e) {
    decoded = clean;
  }

  const resolved = path.resolve(path.dirname(docAbsPath), decoded);
  const key = pathKey(resolved);

  // 命中文档索引 -> /api/doc
  if (idByAbsPathLower.has(key)) {
    return `/api/doc?id=${encodeURIComponent(idByAbsPathLower.get(key))}${hash}`;
  }

  // 磁盘上存在且不在支持列表内（如图片），且落在某个 root 内 -> /api/raw
  if (rawIdByAbsPathLower.has(key)) {
    return `/api/raw?id=${encodeURIComponent(rawIdByAbsPathLower.get(key))}${hash}`;
  }

  // 其它情况原样保留
  return href;
}

// 改写 HTML 片段中所有 <a href="...">
function rewriteLinks(html, docAbsPath) {
  const hrefRe = /href\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;
  return html.replace(/<a\b[^>]*>/gi, (tag) => {
    const m = hrefRe.exec(tag);
    if (!m) return tag;
    const rawHref = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : m[4]);
    const newHref = rewriteHref(rawHref, docAbsPath);
    if (newHref === rawHref) return tag;
    return tag.replace(m[0], `href="${attrEscape(newHref)}"`);
  });
}

// ---------- 各格式转换 ----------
// .md：预处理 [[Wikilink]]，再 marked.parse
function preprocessWikilinks(src) {
  return src.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (whole, name, alias) => {
    const display = alias || name;
    const target = byTitleLower.get(name.trim().toLowerCase());
    if (target) {
      return `[${display}](/api/doc?id=${encodeURIComponent(target)})`;
    }
    // 匹配不到退化为纯文本
    return display;
  });
}

// 去掉网址尾部的 HTML 实体（如原文里的引号 &quot;）与标点；右括号/右方括号仅在不成对时才去掉。
function cleanUrlEnd(s) {
  let t = s;
  let prev;
  do {
    prev = t;
    t = t.replace(/&(quot|apos|amp|lt|gt|nbsp|#39|#34);$/i, '')
         .replace(/[.,;:!?'"`]+$/, '');
    if (/\)$/.test(t) && (t.match(/\(/g) || []).length < (t.match(/\)/g) || []).length) t = t.slice(0, -1);
    if (/\]$/.test(t) && (t.match(/\[/g) || []).length < (t.match(/\]/g) || []).length) t = t.slice(0, -1);
  } while (t !== prev);
  return t;
}

// .txt：HTML 转义 -> 空行拆段 -> 裸网址加链接
function linkifyText(text) {
  return text.replace(/https?:\/\/[^\s<]+/gi, (u) => {
    const clean = cleanUrlEnd(u);
    const suffix = u.slice(clean.length);
    return `<a href="${clean}">${clean}</a>${suffix}`;
  });
}

// 把 HTML 片段中「纯文本的裸网址」自动变成 <a>。
// 关键：先在去掉标签的纯文本视图里找网址，再把 <a>/</a> 插回原偏移处，
// 这样即使网址被加粗/变色等内联标签切开，也能整段识别成一个链接。
function sanitizeFragment(html) {
  return String(html)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe\s*>/gi, '')
    .replace(/<(script|iframe|object|embed)\b[^>]*\/?>/gi, '')
    .replace(/\s+on\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
}

function autolinkPlainUrls(html) {
  const anchors = [];
  html = html.replace(/<a\b[^>]*>[\s\S]*?<\/a\s*>/gi, (m) => {
    anchors.push(m);
    return '\u0000DOCLINK' + (anchors.length - 1) + '\u0000';
  });

  const tokens = [];
  const tokRe = /<[^>]+>|[^<]+/g;
  let tm;
  while ((tm = tokRe.exec(html))) tokens.push(tm[0]);

  let plain = '';
  for (const t of tokens) if (t.charAt(0) !== '<') plain += t;

  const inserts = new Map(); // 纯文本偏移 -> 待插入字符串数组
  const pushIns = (key, val) => {
    const arr = inserts.get(key);
    if (arr) arr.push(val);
    else inserts.set(key, [val]);
  };

  const URL_RE = /https?:\/\/[^\s<]+/gi;
  let um;
  while ((um = URL_RE.exec(plain))) {
    const url = cleanUrlEnd(um[0]);
    if (!url) continue;
    const start = um.index;
    const end = start + url.length;
    pushIns(start, `<a href="${url}">`);
    pushIns(end, '</a>');
  }

  let out = '';
  let cursor = 0;
  for (const t of tokens) {
    if (t.charAt(0) === '<') { out += t; continue; }
    const end = cursor + t.length;
    for (let off = cursor; off < end; off++) {
      const ins = inserts.get(off);
      if (ins) out += ins.join('');
      out += t[off - cursor];
    }
    const insEnd = inserts.get(end);
    if (insEnd) out += insEnd.join('');
    cursor = end;
  }

  return out.replace(/\u0000DOCLINK(\d+)\u0000/g, (m, i) => anchors[+i] || '');
}

function convertTxt(text) {
  const escaped = escapeHtml(text);
  const paras = escaped
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  return paras
    .map((p) => {
      const withBreaks = p.replace(/\r?\n/g, '<br>');
      return `<p>${linkifyText(withBreaks)}</p>`;
    })
    .join('\n');
}

// .html / .htm：取 body，剥离 script/iframe/on*，把 head 里 style 搬到开头
function convertHtml(src) {
  const styles = [];
  const headMatch = /<head[^>]*>([\s\S]*?)<\/head>/i.exec(src);
  if (headMatch) {
    const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
    let sm;
    while ((sm = styleRe.exec(headMatch[1]))) {
      styles.push(sm[1]);
    }
  }

  const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body\s*>/i.exec(src);
  let fragment = bodyMatch ? bodyMatch[1] : src;

  fragment = fragment
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe\s*>/gi, '')
    .replace(/<(script|iframe)\b[^>]*\/?>/gi, '')
    .replace(/\s+on\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  const styleBlock = styles.length ? `<style>\n${styles.join('\n')}\n</style>\n` : '';
  return styleBlock + fragment;
}

// .epub：用 adm-zip 解析 container.xml -> OPF spine 顺序拼接 body
function resolveEpubPath(opfDir, href) {
  let h = href.split('#')[0].split('?')[0];
  const raw = h.startsWith('/') ? h.slice(1) : opfDir + h;
  const segs = raw.split('/');
  const out = [];
  for (const seg of segs) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out.join('/');
}

function concatXhtml(zip, entries, paths) {
  const parts = [];
  for (const p of paths) {
    const entry = entries.find((e) => e.entryName === p);
    if (!entry) continue;
    let xhtml;
    try {
      xhtml = zip.readAsText(entry);
    } catch (err) {
      continue;
    }
    const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body\s*>/i.exec(xhtml);
    parts.push(bodyMatch ? bodyMatch[1] : xhtml);
  }
  return parts.length ? parts.join('\n') : '';
}

async function convertEpub(absPath) {
  const zip = new AdmZip(absPath);
  const entries = zip.getEntries();

  // 主路径：container.xml -> OPF -> spine
  try {
    const containerEntry = entries.find((e) => e.entryName === 'META-INF/container.xml');
    if (!containerEntry) throw new Error('缺少 container.xml');
    const containerXml = zip.readAsText(containerEntry);
    const rm = /<rootfile[^>]*full-path\s*=\s*["']([^"']+)["']/i.exec(containerXml);
    if (!rm) throw new Error('container.xml 无 rootfile');

    let opfPath = rm[1];
    try { opfPath = decodeURIComponent(opfPath); } catch (e) { /* keep as-is */ }

    const opfEntry = entries.find((e) => e.entryName === opfPath);
    if (!opfEntry) throw new Error('找不到 OPF');
    const opfXml = zip.readAsText(opfEntry);
    const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';

    // manifest：id -> href
    const manifest = {};
    const manifestSrc = (opfXml.match(/<manifest[\s\S]*?<\/manifest>/i) || [''])[0];
    let im;
    const itemRe = /<item\b[^>]*>/gi;
    while ((im = itemRe.exec(manifestSrc))) {
      const idM = /\bid\s*=\s*["']([^"']+)["']/i.exec(im[0]);
      const hrefM = /\bhref\s*=\s*["']([^"']+)["']/i.exec(im[0]);
      if (idM && hrefM) manifest[idM[1]] = hrefM[1];
    }

    // spine：顺序
    const spineSrc = (opfXml.match(/<spine[\s\S]*?<\/spine>/i) || [''])[0];
    const spine = [];
    let is;
    const itemrefRe = /<itemref\b[^>]*>/gi;
    while ((is = itemrefRe.exec(spineSrc))) {
      const idM = /\bidref\s*=\s*["']([^"']+)["']/i.exec(is[0]);
      if (idM && manifest[idM[1]]) {
        spine.push(resolveEpubPath(opfDir, manifest[idM[1]]));
      }
    }

    if (spine.length === 0) throw new Error('spine 为空');
    const fragment = concatXhtml(zip, entries, spine);
    if (!fragment) throw new Error('spine 无内容');
    return fragment;
  } catch (err) {
    // 退回：按文件名排序拼接所有 .xhtml/.html
    const fallback = entries
      .filter((e) => /\.(xhtml|html|htm)$/i.test(e.entryName))
      .sort((a, b) => a.entryName.localeCompare(b.entryName))
      .map((e) => e.entryName);
    const fragment = concatXhtml(zip, entries, fallback);
    if (!fragment) throw new Error('epub 无 XHTML 内容');
    return fragment;
  }
}

// ---------- docx 自定义转换（保留颜色/加粗/斜体/下划线/高亮/上下标/标题/列表） ----------
function readZipText(zip, name) {
  const e = zip.getEntries().find((x) => x.entryName === name);
  return e ? zip.readAsText(e) : '';
}

function parseHeadingStyles(stylesXml) {
  const map = {};
  const re = /<w:style\b[^>]*w:type="paragraph"[^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/gi;
  let m;
  while ((m = re.exec(stylesXml))) {
    const nm = /<w:name\s+w:val="([^"]+)"/i.exec(m[2]);
    if (!nm) continue;
    const name = nm[1].trim();
    const hm = /^heading\s*(\d+)$/i.exec(name);
    if (hm) map[m[1]] = parseInt(hm[1], 10);
    else if (/^title$/i.test(name)) map[m[1]] = 1;
  }
  return map;
}

function parseNumbering(numXml) {
  const num2abs = {};
  let m;
  const numRe = /<w:num\s+w:numId="(\d+)"[^>]*>([\s\S]*?)<\/w:num>/gi;
  while ((m = numRe.exec(numXml))) {
    const am = /<w:abstractNumId\s+w:val="(\d+)"/i.exec(m[2]);
    if (am) num2abs[m[1]] = am[1];
  }
  const abs2levels = {};
  const absRe = /<w:abstractNum\s+w:abstractNumId="(\d+)"[^>]*>([\s\S]*?)<\/w:abstractNum>/gi;
  while ((m = absRe.exec(numXml))) {
    const levels = {};
    const lvlRe = /<w:lvl\s+w:ilvl="(\d+)"[^>]*>([\s\S]*?)<\/w:lvl>/gi;
    let lm;
    while ((lm = lvlRe.exec(m[2]))) {
      const fm = /<w:numFmt\s+w:val="([^"]+)"/i.exec(lm[2]);
      levels[lm[1]] = fm ? fm[1] : 'decimal';
    }
    abs2levels[m[1]] = levels;
  }
  const out = {};
  for (const [nid, aid] of Object.entries(num2abs)) out[nid] = abs2levels[aid] || { '0': 'decimal' };
  return out;
}

function fmtColor(val) {
  if (!val || val === 'auto') return '';
  if (/^[0-9A-Fa-f]{6}$/.test(val)) return '#' + val;
  const named = new Set(['yellow', 'green', 'cyan', 'magenta', 'blue', 'red', 'black', 'white', 'gray', 'grey', 'darkGray', 'lightGray', 'darkYellow', 'darkBlue', 'darkRed', 'lightGreen', 'pink', 'darkCyan', 'darkMagenta', 'darkGreen']);
  return named.has(val) ? val : '';
}

function fmtEqual(a, b) {
  const keys = ['b', 'i', 'u', 'strike', 'color', 'highlight', 'vertAlign'];
  return keys.every((k) => (a[k] || false) === (b[k] || false));
}

function buildRunHtml(fmt, text) {
  let html = text;
  if (fmt.vertAlign === 'superscript') html = `<sup>${html}</sup>`;
  else if (fmt.vertAlign === 'subscript') html = `<sub>${html}</sub>`;
  if (fmt.strike) html = `<s>${html}</s>`;
  if (fmt.u) html = `<u>${html}</u>`;
  if (fmt.b) html = `<strong>${html}</strong>`;
  if (fmt.i) html = `<em>${html}</em>`;
  let style = '';
  if (fmt.color) style += `color:${fmt.color};`;
  if (fmt.highlight) style += `background-color:${fmt.highlight};`;
  if (style) html = `<span style="${style}">${html}</span>`;
  return html;
}

function convertDocxCustom(zip, docXml) {
  const numXml = readZipText(zip, 'word/numbering.xml');
  const stylesXml = readZipText(zip, 'word/styles.xml');
  const headingByStyle = parseHeadingStyles(stylesXml);
  const numFmtByNum = parseNumbering(numXml);

  const paras = [];
  let cur = null;
  let curRun = null;
  let inR = false, inRPr = false, inT = false;

  const parser = sax.parser(true);
  let xmlError = null;
  parser.onerror = (e) => { xmlError = e; };

  parser.onopentag = (tag) => {
    const n = tag.name;
    const val = tag.attributes['w:val'];
    if (n === 'w:p') {
      cur = { level: 0, listKey: null, ilvl: '0', listFmt: null, runs: [] };
    } else if (n === 'w:pStyle' && val && cur) {
      const lv = headingByStyle[val];
      if (lv) cur.level = lv;
    } else if (n === 'w:numId' && val && cur) {
      cur.listKey = val;
    } else if (n === 'w:ilvl' && val && cur) {
      cur.ilvl = val;
    } else if (n === 'w:outlineLvl' && val && cur) {
      cur.level = parseInt(val, 10) + 1;
    } else if (n === 'w:r') {
      inR = true;
      curRun = { fmt: {}, segs: [] };
    } else if (n === 'w:rPr') {
      inRPr = true;
    } else if (n === 'w:t') {
      inT = true;
    } else if (n === 'w:br') {
      if (inR && curRun) curRun.segs.push({ br: true });
    } else if (n === 'w:tab') {
      if (inR && curRun) curRun.segs.push({ t: '\u00A0\u00A0' });
    } else if (inR && inRPr && curRun) {
      if (n === 'w:b') curRun.fmt.b = (val !== '0' && val !== 'false');
      else if (n === 'w:i') curRun.fmt.i = (val !== '0' && val !== 'false');
      else if (n === 'w:u') curRun.fmt.u = (!val || val !== 'none');
      else if (n === 'w:strike') curRun.fmt.strike = (val !== '0' && val !== 'false');
      else if (n === 'w:color') { const c = fmtColor(val); if (c) curRun.fmt.color = c; }
      else if (n === 'w:highlight') { const c = fmtColor(val); if (c) curRun.fmt.highlight = c; }
      else if (n === 'w:vertAlign') curRun.fmt.vertAlign = val;
    }
  };

  parser.ontext = (text) => {
    if (inR && inT && curRun) curRun.segs.push({ t: text });
  };

  parser.onclosetag = (n) => {
    if (n === 'w:t') inT = false;
    else if (n === 'w:rPr') inRPr = false;
    else if (n === 'w:r') {
      inR = false;
      if (curRun && cur) {
        const inner = curRun.segs.map((s) => (s.br ? '<br>' : escapeHtml(s.t))).join('');
        const prev = cur.runs.length ? cur.runs[cur.runs.length - 1] : null;
        if (prev && fmtEqual(prev.fmt, curRun.fmt)) prev.text += inner;
        else cur.runs.push({ fmt: curRun.fmt, text: inner });
      }
      curRun = null;
    } else if (n === 'w:p') {
      if (cur) {
        if (cur.listKey != null) {
          const levels = numFmtByNum[cur.listKey] || {};
          cur.listFmt = levels[cur.ilvl] || levels['0'] || 'decimal';
        }
        paras.push(cur);
      }
      cur = null;
    }
  };

  parser.write(docXml).close();
  if (xmlError) throw xmlError;

  const out = [];
  let i = 0;
  while (i < paras.length) {
    const p = paras[i];
    if (p.level) {
      const lv = Math.min(6, Math.max(1, p.level));
      out.push(`<h${lv}>${p.runs.map((r) => buildRunHtml(r.fmt, r.text)).join('')}</h${lv}>`);
      i++;
    } else if (p.listFmt) {
      const key = p.listKey + '#' + p.ilvl;
      let j = i;
      const items = [];
      while (j < paras.length && paras[j].listFmt && (paras[j].listKey + '#' + paras[j].ilvl) === key) {
        items.push(`<li>${paras[j].runs.map((r) => buildRunHtml(r.fmt, r.text)).join('')}</li>`);
        j++;
      }
      const tag = p.listFmt === 'bullet' ? 'ul' : 'ol';
      const styleAttr = p.listFmt === 'chineseCounting' ? ' style="list-style-type:cjk-ideographic"' : '';
      out.push(`<${tag}${styleAttr}>${items.join('')}</${tag}>`);
      i = j;
    } else {
      out.push(`<p>${p.runs.map((r) => buildRunHtml(r.fmt, r.text)).join('')}</p>`);
      i++;
    }
  }
  return out.join('\n');
}

async function convertDocx(absPath) {
  const zip = new AdmZip(absPath);
  const docEntry = zip.getEntries().find((e) => e.entryName === 'word/document.xml');
  if (!docEntry) throw new Error('docx 缺少 document.xml');
  const docXml = zip.readAsText(docEntry);
  if (/<w:tbl\b/i.test(docXml)) {
    const r = await mammoth.convertToHtml({ path: absPath });
    return r.value;
  }
  return convertDocxCustom(zip, docXml);
}

// ---------- HTTP 端点 ----------
function parseCookies(req) {
  const h = req.headers.cookie || '';
  const out = {};
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function authOk(req, u) {
  if (!CONFIG.security.token) return true; // 未设置口令则不鉴权
  if (parseCookies(req).dtoken === CONFIG.security.token) return true;
  if (u.searchParams.get('token') === CONFIG.security.token) return true;
  return false;
}

function sendAuthPage(res) {
  const html = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="background:#0e1116;color:#e7eaf0;font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><div style="text-align:center"><h2>需要访问口令</h2><p>请在地址后加 ?token=你的口令，或从电脑管理窗口复制完整地址</p></div></body></html>';
  res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

function serveIndex(res) {
  const p = path.join(READER_DIR, 'index.html');
  fs.readFile(p, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(data);
  });
}

function serveStatic(name, res) {
  const abs = path.resolve(READER_DIR, name);
  // 必须严格限制在 reader/ 目录内，防止路径穿越
  if (abs !== READER_DIR && !abs.startsWith(READER_DIR + path.sep)) {
    return sendJson(res, 400, { error: 'bad request' });
  }
  fs.readFile(abs, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const type = STATIC_MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    res.end(data);
  });
}

function docsList(mode) {
  const list = [...docsById.values()].map((r) => {
    const acc = docAccess(r.id);
    return { id: r.id, title: r.title, ext: r.ext, size: r.size, mtime: r.mtime, project: acc.project, projectId: acc.projectId };
  });
  let out = list;
  if (mode === 'web') out = list.filter((d) => d.ext !== 'pdf' && docAccess(d.id).web);
  else if (mode === 'app') out = list.filter((d) => docAccess(d.id).app);
  return out.sort((a, b) => a.title.localeCompare(b.title, 'zh'));
}

function projectsForMode(mode) {
  const visible = docsList(mode);
  const countMap = {};
  for (const d of visible) if (d.projectId) countMap[d.projectId] = (countMap[d.projectId] || 0) + 1;
  return projectStore.projects
    .filter((p) => (mode === 'web' ? !!p.web : !!p.app))
    .map((p) => ({ id: p.id, name: p.name, count: countMap[p.id] || 0 }));
}

function handleDocs(res, mode) {
  sendJson(res, 200, { docs: docsList(mode), projects: projectsForMode(mode) });
}

async function handleDoc(searchParams, res, mode) {
  const id = searchParams.get('id');
  if (!id) return sendJson(res, 400, { error: 'missing id' });

  const record = docsById.get(id);
  if (!record) return sendJson(res, 404, { error: 'not found' });

  const acc = docAccess(record.id);
  if (mode === 'web' && (!acc.web || record.ext === 'pdf')) return sendJson(res, 403, { error: 'forbidden' });
  if (mode === 'app' && !acc.app) return sendJson(res, 403, { error: 'forbidden' });

  try {
    // PDF：不转 HTML，直接返回 raw 信息
    if (record.ext === 'pdf') {
      return sendJson(res, 200, {
        id: record.id,
        title: record.title,
        ext: 'pdf',
        pdf: true,
        rawUrl: '/api/raw?id=' + encodeURIComponent(record.id),
      });
    }

    let fragment;
    switch (record.ext) {
      case 'md': {
        const src = await fsp.readFile(record.absPath, 'utf8');
        fragment = await marked.parse(preprocessWikilinks(src), { gfm: true, breaks: true });
        break;
      }
      case 'txt': {
        const src = await fsp.readFile(record.absPath, 'utf8');
        fragment = convertTxt(src);
        break;
      }
      case 'html':
      case 'htm': {
        const src = await fsp.readFile(record.absPath, 'utf8');
        fragment = convertHtml(src);
        break;
      }
      case 'docx': {
        fragment = await convertDocx(record.absPath);
        break;
      }
      case 'epub': {
        fragment = await convertEpub(record.absPath);
        break;
      }
      default:
        return sendJson(res, 400, { error: 'unsupported ext' });
    }

    // 统一：先消毒（去 script/iframe/on*），再自动加链接、改写本地相对链接
    fragment = sanitizeFragment(fragment);
    fragment = autolinkPlainUrls(fragment);
    fragment = rewriteLinks(fragment, record.absPath);

    return sendJson(res, 200, {
      id: record.id,
      title: record.title,
      ext: record.ext,
      html: fragment,
    });
  } catch (err) {
    console.error(`[doc] 转换失败 ${record.id}:`, err);
    return sendJson(res, 500, { error: 'conversion failed' });
  }
}

function getRawAbsPath(id) {
  if (docsById.has(id)) return docsById.get(id).absPath;
  return rawById.get(id) || null;
}

function handleRaw(searchParams, res) {
  const id = searchParams.get('id');
  if (!id) return sendJson(res, 400, { error: 'missing id' });

  const absPath = getRawAbsPath(id);
  if (!absPath) return sendJson(res, 404, { error: 'not found' });

  fs.stat(absPath, (err, st) => {
    if (err || !st.isFile()) return sendJson(res, 404, { error: 'not found' });
    res.writeHead(200, {
      'Content-Type': rawContentType(absPath),
      'Content-Length': st.size,
    });
    const stream = fs.createReadStream(absPath);
    stream.on('error', () => {
      try { res.destroy(); } catch (e) { /* ignore */ }
    });
    stream.pipe(res);
  });
}

// ---------- 上传 / 重扫 ----------
function readBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > limitBytes) {
        reject(new Error('payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function handleUpload(req, searchParams, res) {
  const rawName = searchParams.get('name');
  if (!rawName) return sendJson(res, 400, { error: 'missing name' });
  const name = path.basename(rawName);
  if (!name || name === '.' || name === '..') return sendJson(res, 400, { error: 'bad name' });
  if (!SUPPORTED_EXTS.has(path.extname(name).toLowerCase())) return sendJson(res, 400, { error: 'unsupported file type' });

  let dir = DATA_DIR;
  for (const rp of CONFIG.roots) {
    const abs = path.resolve(DATA_DIR, rp);
    try { if (fs.statSync(abs).isDirectory()) { dir = abs; break; } } catch (e) { /* ignore */ }
  }

  try {
    const body = await readBody(req, 200 * 1024 * 1024);
    const ext = path.extname(name);
    const base = path.basename(name, ext);
    let target = path.join(dir, name);
    let k = 1;
    while (fs.existsSync(target)) {
      target = path.join(dir, `${base} (${k})${ext}`);
      k++;
    }
    fs.writeFileSync(target, body);
    buildIndex();
    return sendJson(res, 200, { ok: true, docs: docsList('app') });
  } catch (err) {
    console.error('[upload] 失败：', err);
    return sendJson(res, 500, { error: 'upload failed' });
  }
}

function handleRescan(res) {
  buildIndex();
  sendJson(res, 200, { ok: true, docs: docsList('app') });
}

// ---------- 项目：核心操作 + HTTP 处理 ----------
function getProjects() { return listProjects(); }

function createProject(name) {
  name = (name || '').trim();
  if (!name) return null;
  projectStore.projects.push({ id: genId(), name, app: true, web: false });
  saveProjects();
  return listProjects();
}

function updateProject(id, patch) {
  patch = patch || {};
  const p = projectStore.projects.find((x) => x.id === id);
  if (!p) return null;
  if (patch.name !== undefined) { const n = (patch.name || '').trim(); if (n) p.name = n; }
  if (patch.app !== undefined) p.app = !!patch.app;
  if (patch.web !== undefined) p.web = !!patch.web;
  saveProjects();
  return listProjects();
}

function deleteProject(id) {
  const idx = projectStore.projects.findIndex((x) => x.id === id);
  if (idx === -1) return null;
  projectStore.projects.splice(idx, 1);
  for (const [docId, pid] of Object.entries(projectStore.docProject)) {
    if (pid === id) delete projectStore.docProject[docId];
  }
  saveProjects();
  return listProjects();
}

function assignDoc(docId, projectId) {
  if (!docsById.has(docId)) return null;
  if (projectId) {
    if (!projectStore.projects.find((x) => x.id === projectId)) return null;
    projectStore.docProject[docId] = projectId;
  } else {
    delete projectStore.docProject[docId];
  }
  saveProjects();
  return docsList('app');
}

function handleProjects(res) { sendJson(res, 200, { projects: getProjects() }); }

function handleProjectCreate(sp, res) {
  const r = createProject(sp.get('name'));
  if (!r) return sendJson(res, 400, { error: 'missing name' });
  sendJson(res, 200, { projects: r });
}

function handleProjectUpdate(sp, res) {
  const patch = {};
  if (sp.has('name')) patch.name = sp.get('name');
  if (sp.has('app')) patch.app = (sp.get('app') === '1' || sp.get('app') === 'true');
  if (sp.has('web')) patch.web = (sp.get('web') === '1' || sp.get('web') === 'true');
  const r = updateProject(sp.get('id'), patch);
  if (!r) return sendJson(res, 404, { error: 'not found' });
  sendJson(res, 200, { projects: r });
}

function handleProjectDelete(sp, res) {
  const r = deleteProject(sp.get('id'));
  if (!r) return sendJson(res, 404, { error: 'not found' });
  sendJson(res, 200, { projects: r });
}

function handleDocAssign(sp, res) {
  const r = assignDoc(sp.get('doc'), sp.get('project') || null);
  if (!r) return sendJson(res, 404, { error: 'not found' });
  sendJson(res, 200, { ok: true, docs: r });
}

// ---------- 外部内容网关（代理去 X-Frame-Options + 服务端翻译） ----------
function detectSystemProxy() {
  try {
    const out = execSync('reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings" /v ProxyServer', { encoding: 'utf8' });
    const m = /ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(out);
    if (m && m[1]) {
      const s = m[1].trim();
      if (s) return /^https?:\/\//i.test(s) ? s : 'http://' + s;
    }
  } catch (e) { /* ignore */ }
  return '';
}

function getProxy() {
  const p = CONFIG.gateway && CONFIG.gateway.proxy;
  if (p) return p;
  return detectSystemProxy();
}

function htmlToText(html) {
  return html
    .replace(/<(script|style|noscript|iframe)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function textToHtml(text) {
  return escapeHtml(text)
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
    .map((p) => `<p>${p}</p>`)
    .join('\n');
}

function cleanModelOutput(s) {
  if (!s) return '';
  return s.trim().replace(/^```[a-zA-Z]*\s*/m, '').replace(/```\s*$/m, '').trim();
}

function langName(to) {
  const t = { 'zh': '简体中文', 'zh-CN': '简体中文', 'en': 'English', 'zh-TW': '繁體中文' };
  return t[to] || '简体中文';
}

// 拼接 OpenAI 兼容的 chat/completions 地址（默认 DeepSeek）
function apiEndpoint() {
  const raw = String(CONFIG.gateway.apiBase || '').trim().replace(/\/+$/, '');
  const base = raw || 'https://api.deepseek.com';
  if (/\/chat\/completions$/i.test(base)) return base;
  return base + '/chat/completions';
}

function callDeepSeek(systemPrompt, userContent, temperature) {
  const key = String(CONFIG.gateway.apiKey || '').trim();
  if (!key) return Promise.reject(new Error('未配置 API key'));
  const model = CONFIG.gateway.apiModel || 'deepseek-chat';
  const endpoint = apiEndpoint();
  const lib = endpoint.startsWith('http:') ? http : https;
  const payload = JSON.stringify({
    model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
    temperature: temperature == null ? 0.3 : temperature,
    stream: false,
  });
  return new Promise((resolve, reject) => {
    const req = lib.request(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + key,
        'Content-Length': Buffer.byteLength(payload),
      },
      timeout: 120000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode !== 200) return reject(new Error('翻译接口 HTTP ' + res.statusCode + ' ' + body.slice(0, 200)));
        try {
          const j = JSON.parse(body);
          const content = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
          resolve(cleanModelOutput(content || ''));
        } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('翻译接口超时')); });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function translateDeepSeek(text, to) {
  return callDeepSeek('你是一个翻译助手。把用户给出的文本翻译成目标语言，只输出译文本身，不要任何解释、前言或额外内容。', `把下面这段文本翻译成${langName(to)}：\n\n${text}`);
}

function translateHtmlDeepSeek(html, to) {
  return callDeepSeek('你是一个网页翻译助手。把用户给出的 HTML 中所有可见文字翻译成目标语言，严格保留 HTML 标签、属性、图片、链接、层级结构完全不变，只翻译文字内容。只输出翻译后的 HTML，不要任何解释、前后缀或代码块标记。', `把下面这段 HTML 的可见文字翻译成${langName(to)}：\n\n${html}`, 0.2);
}

// 在标签边界附近切分 HTML，避免切断标签
function splitHtml(html, n) {
  const len = html.length;
  const target = Math.ceil(len / n);
  const chunks = [];
  let pos = 0;
  while (pos < len) {
    let end = Math.min(pos + target, len);
    if (end < len) {
      let s = end;
      while (s < len && s < end + 800 && html[s] !== '>' && html[s] !== '<') s++;
      if (s < len) end = s + (html[s] === '>' ? 1 : 0);
    }
    chunks.push(html.slice(pos, end));
    pos = end;
  }
  return chunks.filter((c) => c.trim().length > 0);
}

// 大页面分块并行翻译，缩短墙钟时间
function translateHtmlDeepSeekSmart(html, to) {
  if (html.length < 4000) return translateHtmlDeepSeek(html, to);
  const chunks = splitHtml(html, 6);
  return Promise.all(chunks.map((c) => translateHtmlDeepSeek(c, to))).then((r) => r.join(''));
}

function translateArgos(text, to) {
  const payload = JSON.stringify({ text, to });
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: 8990, path: '/translate', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }, timeout: 120000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')).translated || ''); }
        catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('Argos 超时')); });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function translateText(text, to) {
  const engine = CONFIG.gateway.translateEngine || 'deepseek';
  if (engine === 'argos') return translateArgos(text, to);
  return translateDeepSeek(text, to);
}

function isPrivateIp(ip) {
  if (ip.includes(':')) {
    const l = ip.toLowerCase();
    return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe8') || l.startsWith('fe9') || l.startsWith('fea') || l.startsWith('feb') || l.startsWith('ff');
  }
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => Number.isNaN(n))) return true;
  const a = p[0], b = p[1];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isHostPrivate(hostname) {
  const h = hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return Promise.resolve(true);
  return new Promise((resolve) => {
    dns.lookup(hostname, { all: true, verbatim: true }, (err, addrs) => {
      if (err || !addrs || addrs.length === 0) return resolve(true); // 解析失败按危险处理
      resolve(addrs.every((a) => isPrivateIp(a.address)));
    });
  });
}

const gwRate = new Map();
function gwRateOk(ip) {
  const now = Date.now();
  const r = gwRate.get(ip);
  if (!r || now > r.resetAt) { gwRate.set(ip, { count: 1, resetAt: now + 60000 }); return true; }
  r.count++;
  return r.count <= 60; // 每 IP 每分钟最多 60 次
}

function fetchUpstream(urlStr, redirects, useProxy) {
  redirects = redirects || 0;
  if (useProxy === undefined) useProxy = true;
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error('too many redirects'));
    const lib = urlStr.startsWith('https:') ? https : http;
    const opts = {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
      timeout: 20000,
    };
    if (useProxy) {
      const proxy = getProxy();
      if (proxy) {
        try { opts.agent = urlStr.startsWith('https:') ? new HttpsProxyAgent(proxy) : new HttpProxyAgent(proxy); } catch (e) { /* 代理无效则直连 */ }
      }
    }
    const req = lib.get(urlStr, opts, (res) => {
      const code = res.statusCode || 0;
      if (code >= 300 && code < 400 && res.headers.location) {
        res.resume();
        let nextUrl;
        try { nextUrl = new URL(res.headers.location, urlStr); } catch (e) { return reject(new Error('bad redirect')); }
        // 防 SSRF：每一跳都重新校验目标，公网 -> 内网的跳转一律阻断
        return isHostPrivate(nextUrl.hostname).then((bad) => {
          if (bad) return reject(new Error('blocked: redirect to private host'));
          return resolve(fetchUpstream(nextUrl.href, redirects + 1, useProxy));
        });
      }
      const chunks = [];
      let total = 0;
      res.on('data', (c) => {
        total += c.length;
        if (total > 30 * 1024 * 1024) { req.destroy(); reject(new Error('too large')); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve({ status: code, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.on('error', reject);
  });
}

function injectBase(html, target) {
  const tag = '<base href="' + target.replace(/"/g, '&quot;') + '">';
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + tag);
  return tag + html;
}

function rewriteHrefsToGateway(html, target, useProxy) {
  const px = useProxy ? '1' : '0';
  return html.replace(/<a\b([^>]*)>/gi, (m, attrs) => {
    const hm = /href\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    if (!hm) return m;
    const raw = hm[2] !== undefined ? hm[2] : (hm[3] !== undefined ? hm[3] : hm[4]);
    if (/^(#|javascript:|mailto:|data:)/i.test(raw) || raw.startsWith('/api/gateway')) return m;
    let abs;
    try { abs = new URL(raw, target).href; } catch (e) { return m; }
    if (!/^https?:/i.test(abs)) return m;
    return '<a' + attrs.replace(hm[0], 'href="/api/gateway?url=' + encodeURIComponent(abs) + '&tr=0&proxy=' + px + '"') + '>';
  });
}

function redirectTo(res, url) {
  res.writeHead(302, { 'Location': url });
  res.end();
}

async function handleGateway(searchParams, res) {
  const urlStr = searchParams.get('url');
  if (!urlStr) return sendJson(res, 400, { error: 'missing url' });
  const tr = searchParams.get('tr') === '1';
  const useProxy = searchParams.get('proxy') === '1'; // 抓取是否走代理；DeepSeek 翻译走直连
  const tl = searchParams.get('tl') || 'zh-CN';
  let u;
  try {
    u = new URL(urlStr);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return sendJson(res, 400, { error: 'bad url' });
  } catch (e) { return sendJson(res, 400, { error: 'bad url' }); }

  // 限流 + SSRF 防护（禁止抓取内网/回环/保留地址）
  const clientIp = (res.socket && res.socket.remoteAddress) || 'unknown';
  if (!gwRateOk(clientIp)) return sendJson(res, 429, { error: 'rate limited' });
  if (await isHostPrivate(u.hostname)) return sendJson(res, 403, { error: 'blocked: private address' });

  // 翻译需要 API Key：没配置时给一个明确的引导页，而不是报错
  const trEngine = CONFIG.gateway.translateEngine || 'deepseek';
  if (tr && trEngine !== 'argos' && !String(CONFIG.gateway.apiKey || '').trim()) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(Buffer.from('<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<style>body{font-family:system-ui,"Microsoft YaHei",sans-serif;max-width:680px;margin:0 auto;padding:32px 20px;line-height:1.9;background:#0e1116;color:#e7eaf0}h2{font-size:17px;margin:0 0 12px}p{color:#b9c2ce}code{background:#1b2029;padding:2px 6px;border-radius:4px;color:#e7eaf0}</style></head><body>' +
      '<h2>翻译功能未启用</h2>' +
      '<p>这个版本不内置 API Key。请在电脑端打开管理窗口，进入「翻译」页填入一个 API Key（默认走 DeepSeek，也可以填其他 OpenAI 兼容服务的地址和 Key），再回来点「翻译」。</p>' +
      '<p>不填也没关系：点右上角「原文」照常阅读，其他功能不受影响。</p>' +
      '</body></html>'));
    return;
  }

  try {
    const { status, headers, body } = await fetchUpstream(urlStr, 0, useProxy);
    if (status >= 400) return redirectTo(res, urlStr); // 抓取失败：回退手机直连原站
    const ctRaw = headers['content-type'] || 'text/html';
    const ct = ctRaw.split(';')[0].trim();

    // 翻译模式：DeepSeek 保结构翻 HTML；Argos 纯文本
    if (tr && (ct === 'text/html' || ct === 'application/xhtml+xml')) {
      const engine = CONFIG.gateway.translateEngine || 'deepseek';
      let contentHtml;
      let note;
      try {
        if (engine === 'argos') {
          const text = htmlToText(body.toString('utf8'));
          contentHtml = textToHtml(await translateArgos(text, tl));
          note = '本地翻译 (Argos)';
        } else {
          let srcHtml = body.toString('utf8')
            .replace(/<(script|style|noscript|iframe)[\s\S]*?<\/\1>/gi, '')
            .replace(/<(script|style|noscript|iframe)\b[^>]*\/?>/gi, '');
          const bm = /<body[^>]*>([\s\S]*?)<\/body\s*>/i.exec(srcHtml);
          if (bm) srcHtml = bm[1];
          const translated = await translateHtmlDeepSeekSmart(srcHtml, tl);
          contentHtml = translated;
          note = 'API 翻译 · 保留原网页结构';
        }
      } catch (e) {
        console.error('[translate] 失败：', e.message);
        contentHtml = textToHtml(htmlToText(body.toString('utf8')));
        note = '翻译失败，已显示原文：' + e.message;
      }
      const html = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><base href="' + urlStr.replace(/"/g, '&quot;') + '">' +
        '<style>body{font-family:system-ui,"Microsoft YaHei",sans-serif;max-width:820px;margin:0 auto;padding:20px;line-height:1.8;background:#0e1116;color:#e7eaf0;word-break:break-word}.note{color:#8b98a5;font-size:12px;border-bottom:1px solid #2a2f3a;padding-bottom:10px;margin-bottom:16px}img{max-width:100%;height:auto}a{color:#4c8dff}</style></head><body>' +
        '<p class="note">' + escapeHtml(note) + '</p>' + contentHtml +
        '</body></html>';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(Buffer.from(html));
      return;
    }

    // 原文模式：去 X-Frame-Options + 注入 base + 链接改写
    const safeHeaders = {};
    const skip = ['x-frame-options', 'content-security-policy', 'set-cookie', 'transfer-encoding', 'content-length', 'content-encoding', 'content-type', 'location', 'connection'];
    for (const k of Object.keys(headers)) {
      if (skip.includes(k.toLowerCase())) continue;
      safeHeaders[k] = headers[k];
    }
    safeHeaders['Content-Type'] = ctRaw;

    let outBody = body;
    if (ct === 'text/html' || ct === 'application/xhtml+xml') {
      let html = body.toString('utf8');
      html = injectBase(html, urlStr);
      html = rewriteHrefsToGateway(html, urlStr, useProxy);
      outBody = Buffer.from(html);
    }

    res.writeHead(status, safeHeaders);
    res.end(outBody);
  } catch (err) {
    console.error('[gateway] 失败：', err.message, '→ 回退直连原站');
    return redirectTo(res, urlStr);
  }
}

// ---------- 路由 ----------
async function handle(req, res, mode) {
  mode = mode || 'app';
  let u;
  try {
    u = new URL(req.url, 'http://localhost');
  } catch (err) {
    return sendJson(res, 400, { error: 'bad request' });
  }

  const pathname = u.pathname;

  if (pathname === '/api/mode') return sendJson(res, 200, { mode, readOnly: mode === 'web' });

  // 网页端口只读：禁止上传/重扫/取原文件
  if (mode === 'web' && (pathname === '/api/upload' || pathname === '/api/rescan' || pathname === '/api/raw')) {
    return sendJson(res, 403, { error: 'read-only mode' });
  }

  // App 端口访问口令鉴权
  if (mode === 'app' && CONFIG.security.token) {
    if (u.searchParams.get('token') === CONFIG.security.token) {
      res.setHeader('Set-Cookie', 'dtoken=' + CONFIG.security.token + '; Path=/; SameSite=Lax; HttpOnly');
    } else if (!authOk(req, u)) {
      if (pathname === '/') return sendAuthPage(res);
      if (pathname.startsWith('/api/')) return sendJson(res, 401, { error: 'unauthorized' });
    }
  }

  if (pathname === '/') return serveIndex(res);
  if (pathname === '/api/docs') return handleDocs(res, mode);
  if (req.method === 'POST' && pathname === '/api/upload') return await handleUpload(req, u.searchParams, res);
  if (req.method === 'POST' && pathname === '/api/rescan') return handleRescan(res);
  if (pathname === '/api/doc') return await handleDoc(u.searchParams, res, mode);
  if (pathname === '/api/raw') return handleRaw(u.searchParams, res);
  if (pathname === '/api/gateway') return await handleGateway(u.searchParams, res);

  // 项目接口（仅 App 端）
  if (mode === 'app' && pathname === '/api/projects') return handleProjects(res);
  if (mode === 'app' && req.method === 'POST' && pathname === '/api/projects/create') return handleProjectCreate(u.searchParams, res);
  if (mode === 'app' && req.method === 'POST' && pathname === '/api/projects/update') return handleProjectUpdate(u.searchParams, res);
  if (mode === 'app' && req.method === 'POST' && pathname === '/api/projects/delete') return handleProjectDelete(u.searchParams, res);
  if (mode === 'app' && req.method === 'POST' && pathname === '/api/doc/assign') return handleDocAssign(u.searchParams, res);

  if (pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'not found' });

  // GET /<name>：reader/ 目录下直接存在的静态文件
  let name;
  try {
    name = decodeURIComponent(pathname.slice(1));
  } catch (err) {
    name = pathname.slice(1);
  }
  if (name) return serveStatic(name, res);

  return sendJson(res, 404, { error: 'not found' });
}

// ---------- 生命周期 ----------
let appServer = null;
let webServer = null;
let listenErrors = { app: null, web: null };

function lanIps() {
  const ips = new Set();
  for (const ifaceList of Object.values(os.networkInterfaces())) {
    for (const iface of ifaceList || []) {
      if (!iface.internal && (iface.family === 'IPv4' || iface.family === 4)) ips.add(iface.address);
    }
  }
  return [...ips];
}

function makeHandler(mode) {
  return (req, res) => {
    res.on('finish', () => {
      console.log(`${new Date().toISOString()} [${mode}] ${req.method} ${req.url} ${res.statusCode}`);
    });
    handle(req, res, mode).catch((err) => {
      console.error(`[error] ${req.method} ${req.url}:`, err);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
      else { try { res.destroy(); } catch (e) { /* ignore */ } }
    });
  };
}

function printBanner() {
  const lines = [];
  lines.push('==============================================');
  lines.push('  文档服务器已启动，文档数量：' + docsById.size);
  lines.push('----------------------------------------------');
  if (CONFIG.app.enabled) {
    lines.push('  [App]  http://localhost:' + CONFIG.app.port);
    for (const ip of lanIps()) lines.push('         http://' + ip + ':' + CONFIG.app.port);
  }
  if (CONFIG.web.enabled) {
    lines.push('  [网页] http://localhost:' + CONFIG.web.port);
    for (const ip of lanIps()) lines.push('         http://' + ip + ':' + CONFIG.web.port);
  }
  lines.push('==============================================');
  console.log(lines.join('\n'));
}

function start() {
  buildIndex();
  stop();
  listenErrors = { app: null, web: null };
  if (CONFIG.app.enabled) {
    appServer = http.createServer(makeHandler('app'));
    appServer.on('error', (err) => { listenErrors.app = err.message; console.error('[app] 启动失败：', err.message); });
    appServer.on('listening', () => { listenErrors.app = null; });
    appServer.listen(CONFIG.app.port, '0.0.0.0');
  }
  if (CONFIG.web.enabled) {
    webServer = http.createServer(makeHandler('web'));
    webServer.on('error', (err) => { listenErrors.web = err.message; console.error('[web] 启动失败：', err.message); });
    webServer.on('listening', () => { listenErrors.web = null; });
    webServer.listen(CONFIG.web.port, '0.0.0.0');
  }
  printBanner();
}

function stop() {
  if (appServer) { try { appServer.close(); } catch (e) { /* ignore */ } appServer = null; }
  if (webServer) { try { webServer.close(); } catch (e) { /* ignore */ } webServer = null; }
}

function setConfig(patch) {
  patch = patch || {};
  CONFIG = normalizeConfig({
    app: { ...CONFIG.app, ...(patch.app || {}) },
    web: { ...CONFIG.web, ...(patch.web || {}) },
    roots: patch.roots || CONFIG.roots,
    gateway: { ...(CONFIG.gateway || {}), ...(patch.gateway || {}) },
    security: { ...(CONFIG.security || {}), ...(patch.security || {}) },
  });
  saveSettings();
  start();
  return status();
}

function rescan() {
  buildIndex();
  return status();
}

function status() {
  return {
    app: { enabled: CONFIG.app.enabled, port: CONFIG.app.port },
    web: { enabled: CONFIG.web.enabled, port: CONFIG.web.port },
    roots: CONFIG.roots,
    docs: docsById.size,
    ips: lanIps(),
    listenErrors,
    projects: listProjects(),
    gateway: CONFIG.gateway,
    security: CONFIG.security,
    docsDir: path.resolve(DATA_DIR, CONFIG.roots[0] || 'docs'),
  };
}

module.exports = { start, stop, setConfig, rescan, status, docsList, getProjects, createProject, updateProject, deleteProject, assignDoc, PROJECT_DIR, READER_DIR };

// CLI 直接运行：node server.js
if (require.main === module) {
  start();
}
