const express = require('express');
const path = require('path');
const fs = require('fs');
const { createHash, randomUUID } = require('node:crypto');
const multer = require('multer');
const AdmZip = require('adm-zip');
const { scanDirectoryRoot, listModelFiles, encodeAssetPath } = require('./lib/scanner');
const { cleanLive2DMotionNames } = require('./lib/live2d-motion-names');
const { collectModelReferences } = require('./lib/github-model-references');
const { validateRemoteUrl, scanRemoteUrl } = require('./lib/remote');
const { httpGet, detectSystemProxyUrl } = require('./lib/net');
const { parseUnityFS } = require('./lib/unityfs/parser');
const { BundleBatchExport } = require('./lib/unityfs/batch-export');
const {
  createFavoritesBackup, readFavoritesBackup, createProjectBackup, readProjectBackup,
  isThumbnail, isModelFilePath, maxArchiveBytes, maxProjectArchiveBytes, maxThumbnailBytes, maxProjectIconBytes,
} = require('./lib/favorites-backup');
const {
  detectModelsFromAssets,
  buildModelFiles,
  writeModelFilesToDir,
  buildZipBufferFromFiles,
  buildAllAssetsZip,
} = require('./lib/unityfs/assembler');
const {
  GitHubRateLimitError,
  maskToken,
  parseRepoInput,
  scanGitHubRepo,
  fetchGitHubFileCached,
  getCacheStats,
  clearCache,
  clearModelCache,
  isGitHubModelCached,
} = require('./lib/github');

function configuredPort() {
  return Number(process.env.PORT) || 3000;
}

function getWebConfig() {
  return {
    port: configuredPort(),
    host: process.env.HOST || '127.0.0.1',
    workspaceId: createHash('sha256').update(fs.realpathSync(__dirname)).digest('hex'),
  };
}

function gitHubRateLimit(error) {
  return error instanceof GitHubRateLimitError ? { error: error.message, retryAt: error.retryAt } : null;
}

function sendGitHubError(res, error, status, fallback) {
  const limit = gitHubRateLimit(error);
  if (limit) {
    res.setHeader('Retry-After', String(Math.max(0, Math.ceil((limit.retryAt - Date.now()) / 1000))));
    return res.status(429).json(limit);
  }
  return res.status(status).json({ error: error.message || fallback });
}

function createApp(options = {}) {
  const ROOT_DIR = options.rootDir || __dirname;
  const PUBLIC_DIR = options.publicDir || path.join(ROOT_DIR, 'public');
  const MODELS_DIR = options.modelsDir || path.join(ROOT_DIR, 'models');
  const SAMPLES_DIR = options.samplesDir || path.join(MODELS_DIR, 'samples');
  const UPLOADS_DIR = options.uploadsDir || path.join(MODELS_DIR, 'uploads');
  const DATA_DIR = options.dataDir || path.join(ROOT_DIR, 'data');
  const GH_CACHE_DIR = path.join(DATA_DIR, 'github-cache');
  const THUMBS_DIR = path.join(DATA_DIR, 'thumbnails');
  const PROJECT_ICONS_DIR = path.join(DATA_DIR, 'project-icons');
  const STATE_FILE = path.join(DATA_DIR, 'state.json');

  for (const dir of [UPLOADS_DIR, DATA_DIR, GH_CACHE_DIR, THUMBS_DIR, PROJECT_ICONS_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  if (!options.samplesDir && fs.existsSync(MODELS_DIR)) {
    try {
      fs.mkdirSync(SAMPLES_DIR, { recursive: true });
    } catch {
      // read-only bundle
    }
  }

  function loadState() {
    try {
      if (fs.existsSync(STATE_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
        return {
          favorites: Array.isArray(parsed.favorites) ? parsed.favorites : [],
          customDirs: Array.isArray(parsed.customDirs) ? parsed.customDirs : [],
          githubRepos: Array.isArray(parsed.githubRepos) ? parsed.githubRepos : [],
          githubModels: parsed.githubModels && typeof parsed.githubModels === 'object' ? parsed.githubModels : {},
          hiddenModels: Array.isArray(parsed.hiddenModels) ? parsed.hiddenModels : [],
          projects: Array.isArray(parsed.projects) ? parsed.projects : [],
        };
      }
    } catch {
      // ignore
    }
    return { favorites: [], customDirs: [], githubRepos: [], githubModels: {}, hiddenModels: [], projects: [] };
  }

  function saveState(state) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
  }

  let appState = loadState();
  let localModelCache = [];
  let modelCache = [];
  let rootMap = new Map();

  function rebuildCombinedModels() {
    const ghList = [];
    for (const r of appState.githubRepos) {
      const list = appState.githubModels[r.id];
      if (Array.isArray(list)) ghList.push(...list);
    }
    modelCache = [...localModelCache, ...ghList];
    return modelCache;
  }

  function sanitizeGitHubRepoForClient(r) {
    return {
      provider: r.provider || 'github',
      apiEndpoint: r.apiEndpoint,
      organizationId: r.organizationId,
      repositoryId: r.repositoryId,
      gitUsername: r.gitUsername,
      id: r.id,
      owner: r.owner,
      repo: r.repo,
      branch: r.branch,
      subPath: r.subPath || '',
      label: r.label || `${r.owner}/${r.repo}`,
      hasToken: Boolean(r.token),
      tokenPreview: maskToken(r.token),
      isPrivate: Boolean(r.isPrivate),
      lastScannedAt: r.lastScannedAt || null,
      modelCount: Array.isArray(appState.githubModels[r.id]) ? appState.githubModels[r.id].length : 0,
    };
  }

  function safeThumbId(id) {
    return String(id || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
  }

  function findThumbFile(modelId) {
    const sid = safeThumbId(modelId);
    if (!sid) return null;
    for (const ext of ['webp', 'png', 'jpg']) {
      const filename = `${sid}.${ext}`;
      const filePath = path.join(THUMBS_DIR, filename);
      const stat = fs.statSync(filePath, { throwIfNoEntry: false });
      if (stat?.isFile()) return { filename, filePath, ext, stat };
    }
    return null;
  }

  function findThumbUrl(modelId) {
    const thumb = findThumbFile(modelId);
    return thumb ? `/thumbnails/${encodeURIComponent(thumb.filename)}?v=${Math.floor(thumb.stat.mtimeMs)}` : null;
  }

  function writeModelThumbnail(sid, ext, data) {
    const temporary = path.join(THUMBS_DIR, `.${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temporary, data);
      fs.renameSync(temporary, path.join(THUMBS_DIR, `${sid}.${ext}`));
    } finally {
      fs.rmSync(temporary, { force: true });
    }
    for (const oldExt of ['webp', 'png', 'jpg']) {
      if (oldExt !== ext) fs.rmSync(path.join(THUMBS_DIR, `${sid}.${oldExt}`), { force: true });
    }
  }

  function listPublicModels() {
    const hiddenSet = new Set(Array.isArray(appState.hiddenModels) ? appState.hiddenModels : []);
    return modelCache
      .filter((m) => !hiddenSet.has(m.id))
      .map((m) => {
        const base = m.filesManifest ? (({ filesManifest, ...rest }) => rest)(m) : { ...m };
        if (base.source === 'github') {
          base.cached = isGitHubModelCached(m, GH_CACHE_DIR);
        }
        base.thumbUrl = findThumbUrl(base.id);
        return base;
      });
  }

  function buildRoots() {
    const roots = [];
    if (fs.existsSync(SAMPLES_DIR)) {
      roots.push({ key: 'samples', dir: SAMPLES_DIR, label: '内置示例' });
    }
    roots.push({ key: 'uploads', dir: UPLOADS_DIR, label: '已导入模型' });

    appState.customDirs.forEach((d, idx) => {
      if (d && d.path && fs.existsSync(d.path)) {
        roots.push({
          key: `custom-${idx}`,
          dir: path.resolve(d.path),
          label: d.label || path.basename(d.path),
        });
      }
    });

    if (fs.existsSync(MODELS_DIR)) {
      try {
        const entries = fs.readdirSync(MODELS_DIR, { withFileTypes: true });
        for (const ent of entries) {
          if (ent.isDirectory() && ent.name !== 'samples' && ent.name !== 'uploads' && !ent.name.startsWith('.')) {
            roots.push({
              key: `local-${ent.name}`,
              dir: path.join(MODELS_DIR, ent.name),
              label: `本地目录 / ${ent.name}`,
            });
          }
        }
      } catch {
        // ignore
      }
    }
    rootMap = new Map(roots.map((r) => [r.key, r]));
    return roots;
  }

  function rescanAllModels() {
    const roots = buildRoots();
    const discovered = [];
    for (const r of roots) {
      const items = scanDirectoryRoot(r.key, r.dir, r.label);
      discovered.push(...items);
    }
    localModelCache = discovered;
    return rebuildCombinedModels();
  }

  rescanAllModels();

  const app = express();
  app.use(express.json({ limit: '10mb' }));

  if (!options.desktop) {
    const batch = new BundleBatchExport();
    const localAddresses = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
    const localHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
    app.use('/api/unityfs/batch', (req, res, next) => {
      const host = req.get('host');
      if (!localAddresses.has(req.socket.remoteAddress) || !localHosts.has(req.hostname) ||
          (req.method !== 'GET' && req.get('origin') !== `http://${host}`)) {
        return res.status(403).json({ error: 'localOnly' });
      }
      res.set('Cache-Control', 'no-store');
      return next();
    });
    app.get('/api/unityfs/batch', (req, res) => res.json(batch.state));
    app.post('/api/unityfs/batch', async (req, res) => res.json(await batch.start(req.body?.source)));
    app.post('/api/unityfs/batch/cancel', (req, res, next) => {
      batch.cancel().then((status) => res.json(status), next);
    });
  }

  // Let the launcher confirm that the frontend belongs to this checkout.
  if (options.workspaceId) {
    app.get('/', (req, res, next) => {
      if (req.get('X-AssetViewer-Check') === options.workspaceId) {
        res.set('X-AssetViewer-Ready', options.workspaceId);
      }
      next();
    });
  }
  // Serve frontend (including public/vendor/*)
  app.use(express.static(PUBLIC_DIR));

  // Fallback vendor routes for dev mode if not copied into public/vendor
  const vendorFallbacks = {
    '/vendor/pixi.min.js': path.join(ROOT_DIR, 'node_modules/pixi.js/dist/browser/pixi.min.js'),
    '/vendor/pixi-live2d-display.min.js': path.join(ROOT_DIR, 'node_modules/pixi-live2d-display/dist/index.min.js'),
    '/vendor/spine/spine-webgl-4.2.js': path.join(ROOT_DIR, 'node_modules/@esotericsoftware/spine-webgl/dist/iife/spine-webgl.js'),
    '/vendor/jszip.min.js': path.join(ROOT_DIR, 'node_modules/jszip/dist/jszip.min.js'),
  };
  for (const [route, filePath] of Object.entries(vendorFallbacks)) {
    app.get(route, (req, res, next) => {
      if (fs.existsSync(filePath)) return res.sendFile(filePath);
      return next();
    });
  }

  // Serve rendered model thumbnails safely
  app.get('/thumbnails/:fileName', (req, res) => {
    const raw = path.basename(req.params.fileName || '');
    if (!/^[A-Za-z0-9_-]+\.(webp|png|jpg)$/.test(raw)) {
      return res.status(400).json({ error: 'Invalid thumbnail name' });
    }
    const absTarget = path.resolve(THUMBS_DIR, raw);
    if (!absTarget.startsWith(path.resolve(THUMBS_DIR) + path.sep) || !fs.existsSync(absTarget)) {
      return res.status(404).json({ error: 'Thumbnail not found' });
    }
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    return res.sendFile(absTarget);
  });

  // --- Custom Projects (User-defined collections for the left navigation rail) ---
  function safeProjectId(id) {
    const raw = String(id || '').trim();
    return /^[a-z0-9_-]{4,64}$/i.test(raw) ? raw : '';
  }

  function sanitizeProjectSources(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const uniqStrings = (arr, limit = 5000) => Array.from(new Set(
      (Array.isArray(arr) ? arr : [])
        .map((v) => String(v || '').trim())
        .filter(Boolean)
    )).slice(0, limit);
    return {
      roots: uniqStrings(src.roots),
      repos: uniqStrings(src.repos),
      modelIds: uniqStrings(src.modelIds, 10000),
    };
  }

  function findProjectIconFile(id) {
    const sid = safeProjectId(id);
    if (!sid) return null;
    for (const ext of ['webp', 'png', 'jpg']) {
      const filename = `${sid}.${ext}`;
      const filePath = path.join(PROJECT_ICONS_DIR, filename);
      const stat = fs.statSync(filePath, { throwIfNoEntry: false });
      if (stat?.isFile()) return { filename, filePath, ext, stat };
    }
    return null;
  }

  function findProjectIconUrl(id) {
    const icon = findProjectIconFile(id);
    return icon ? `/project-icons/${icon.filename}?v=${Math.floor(icon.stat.mtimeMs)}` : null;
  }

  function deleteProjectIcons(id) {
    const sid = safeProjectId(id);
    if (!sid) return;
    for (const ext of ['webp', 'png', 'jpg']) {
      const file = path.join(PROJECT_ICONS_DIR, `${sid}.${ext}`);
      if (fs.existsSync(file)) {
        try { fs.unlinkSync(file); } catch { /* ignore */ }
      }
    }
  }

  function saveProjectIconDataUrl(id, dataUrl) {
    const sid = safeProjectId(id);
    const match = String(dataUrl || '').match(/^data:image\/(webp|png|jpeg);base64,([A-Za-z0-9+/=\s]+)$/);
    if (!sid || !match) throw new Error('无效的图标格式（支持 PNG / JPG / WebP）');
    const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
    const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    if (buf.length === 0 || buf.length > maxProjectIconBytes) {
      throw new Error('图标文件体积超出限制（最大 2 MB）');
    }
    deleteProjectIcons(sid);
    fs.writeFileSync(path.join(PROJECT_ICONS_DIR, `${sid}.${ext}`), buf);
    return findProjectIconUrl(sid);
  }

  function sanitizeProjectForClient(p, idx = 0) {
    return {
      id: p.id,
      name: String(p.name || '未命名项目').slice(0, 60),
      shortLabel: String(p.shortLabel || '').slice(0, 4),
      iconUrl: findProjectIconUrl(p.id),
      sources: sanitizeProjectSources(p.sources),
      order: Number.isFinite(p.order) ? p.order : idx,
    };
  }

  function listPublicProjects() {
    const list = Array.isArray(appState.projects) ? appState.projects : [];
    return [...list]
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map((p, idx) => sanitizeProjectForClient(p, idx));
  }

  app.get('/project-icons/:fileName', (req, res) => {
    const raw = path.basename(req.params.fileName || '');
    if (!/^[a-z0-9_-]+\.(webp|png|jpg)$/i.test(raw)) {
      return res.status(400).json({ error: 'Invalid icon name' });
    }
    const absTarget = path.resolve(PROJECT_ICONS_DIR, raw);
    if (!absTarget.startsWith(path.resolve(PROJECT_ICONS_DIR) + path.sep) || !fs.existsSync(absTarget)) {
      return res.status(404).json({ error: 'Icon not found' });
    }
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    return res.sendFile(absTarget);
  });

  app.get('/api/projects', (req, res) => {
    res.json({ projects: listPublicProjects() });
  });

  app.post('/api/projects/reorder', (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    const byId = new Map((appState.projects || []).map((p) => [p.id, p]));
    const next = [];
    for (const id of ids) {
      if (byId.has(id)) {
        next.push(byId.get(id));
        byId.delete(id);
      }
    }
    for (const rest of byId.values()) next.push(rest);
    appState.projects = next.map((p, idx) => ({ ...p, order: idx }));
    saveState(appState);
    res.json({ projects: listPublicProjects() });
  });

  app.post('/api/projects', (req, res) => {
    try {
      const name = String(req.body?.name || '').trim().slice(0, 60);
      if (!name) return res.status(400).json({ error: '请输入项目名称' });
      const shortLabel = String(req.body?.shortLabel || '').trim().slice(0, 4);
      const id = `proj-${randomUUID().slice(0, 12)}`;
      const sources = sanitizeProjectSources(req.body?.sources);
      if (req.body?.iconDataUrl) {
        saveProjectIconDataUrl(id, req.body.iconDataUrl);
      }
      const order = Array.isArray(appState.projects) ? appState.projects.length : 0;
      const project = { id, name, shortLabel, sources, order };
      appState.projects = [...(appState.projects || []), project];
      saveState(appState);
      return res.json({ project: sanitizeProjectForClient(project, order), projects: listPublicProjects() });
    } catch (err) {
      return res.status(400).json({ error: err.message || '创建项目失败' });
    }
  });

  app.put('/api/projects/:id', (req, res) => {
    try {
      const id = safeProjectId(req.params.id);
      const idx = (appState.projects || []).findIndex((p) => p.id === id);
      if (!id || idx === -1) return res.status(404).json({ error: '项目不存在' });
      const cur = appState.projects[idx];
      const next = { ...cur };
      if (req.body?.name !== undefined) {
        const name = String(req.body.name || '').trim().slice(0, 60);
        if (!name) return res.status(400).json({ error: '项目名称不能为空' });
        next.name = name;
      }
      if (req.body?.shortLabel !== undefined) {
        next.shortLabel = String(req.body.shortLabel || '').trim().slice(0, 4);
      }
      if (req.body?.sources !== undefined) {
        next.sources = sanitizeProjectSources(req.body.sources);
      }
      if (req.body?.clearIcon) {
        deleteProjectIcons(id);
      } else if (req.body?.iconDataUrl) {
        saveProjectIconDataUrl(id, req.body.iconDataUrl);
      }
      appState.projects = appState.projects.map((p, i) => (i === idx ? next : p));
      saveState(appState);
      return res.json({ project: sanitizeProjectForClient(next, idx), projects: listPublicProjects() });
    } catch (err) {
      return res.status(400).json({ error: err.message || '更新项目失败' });
    }
  });

  app.delete('/api/projects/:id', (req, res) => {
    const id = safeProjectId(req.params.id);
    const exists = (appState.projects || []).some((p) => p.id === id);
    if (!id || !exists) return res.status(404).json({ error: '项目不存在' });
    appState.projects = appState.projects.filter((p) => p.id !== id);
    appState.projects = appState.projects.map((p, idx) => ({ ...p, order: idx }));
    deleteProjectIcons(id);
    saveState(appState);
    return res.json({ ok: true, projects: listPublicProjects() });
  });

  // Save rendered model thumbnail (128x128 WebP/PNG data URL)
  app.post('/api/models/:id/thumbnail', (req, res) => {
    try {
      const sid = safeThumbId(req.params.id);
      const dataUrl = req.body && typeof req.body.dataUrl === 'string' ? req.body.dataUrl : '';
      const match = dataUrl.match(/^data:image\/(webp|png|jpeg);base64,([A-Za-z0-9+/=]+)$/);
      if (!sid || !match) {
        return res.status(400).json({ error: '无效的缩略图数据' });
      }
      const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
      const buf = Buffer.from(match[2], 'base64');
      if (buf.length === 0 || buf.length > maxThumbnailBytes) {
        return res.status(400).json({ error: '缩略图体积超出限制' });
      }
      writeModelThumbnail(sid, ext, buf);
      return res.json({ ok: true, thumbUrl: findThumbUrl(req.params.id) });
    } catch (err) {
      return res.status(500).json({ error: err.message || '保存缩略图失败' });
    }
  });

  // Serve local model assets safely
  app.get('/assets/:rootKey/*', (req, res) => {
    const root = rootMap.get(req.params.rootKey);
    if (!root) return res.status(404).json({ error: 'Asset root not found' });

    const relPath = req.params[0] || '';
    const absRoot = path.resolve(root.dir);
    const absTarget = path.resolve(absRoot, relPath);
    if (!absTarget.startsWith(absRoot + path.sep) && absTarget !== absRoot) {
      return res.status(403).json({ error: 'Forbidden path' });
    }
    if (!fs.existsSync(absTarget) || fs.statSync(absTarget).isDirectory()) {
      return res.status(404).json({ error: 'File not found' });
    }

    res.setHeader('Access-Control-Allow-Origin', '*');
    if (absTarget.endsWith('.moc3') || absTarget.endsWith('.moc') || absTarget.endsWith('.skel')) {
      res.type('application/octet-stream');
    } else if (absTarget.endsWith('.atlas') || absTarget.endsWith('.atlas.txt')) {
      res.type('text/plain; charset=utf-8');
    }
    return res.sendFile(absTarget);
  });

  // CORS-free remote asset proxy preserving relative path resolution
  app.get('/proxy/:protocol/:host/*', async (req, res) => {
    const { protocol, host } = req.params;
    if (protocol !== 'http' && protocol !== 'https') {
      return res.status(400).json({ error: 'Invalid protocol' });
    }
    const restPath = req.params[0] || '';
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    const targetUrl = `${protocol}://${host}/${restPath}${qs}`;

    try {
      await validateRemoteUrl(targetUrl);
      const upstream = await httpGet(targetUrl, {
        headers: { 'User-Agent': 'AssetViewer/1.0' },
        connectTimeoutMs: 30000,
        stallTimeoutMs: 45000,
      });
      if (!upstream.ok) {
        return res.status(upstream.status).send(`Upstream error ${upstream.status}`);
      }
      const contentType = upstream.headers['content-type'] || 'application/octet-stream';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.send(upstream.buffer);
    } catch (err) {
      return res.status(502).json({ error: err.message || 'Remote proxy failed' });
    }
  });

  // Authenticated GitHub Raw Proxy with Local Disk Cache
  // Supports both /gh-raw/:repoId/* and cache-busted /gh-raw-v/:rev/:repoId/*
  const handleGhRaw = async (req, res) => {
    let repoConfig = appState.githubRepos.find((r) => r.id === req.params.repoId);
    if (!repoConfig) return res.status(404).json({ error: 'GitHub 仓库配置不存在' });
    if (['codeup','gitee'].includes(repoConfig.provider) && req.params.rev) {
      if (!/^[a-f0-9]{40,64}$/i.test(req.params.rev)) return res.status(400).json({ error: '仓库提交版本无效' });
      repoConfig = { ...repoConfig, revision: req.params.rev };
    }

    const relPath = req.params[0] || '';
    const bypassCache = req.query.nocache === '1';
    try {
      const { filePath, fromCache } = await fetchGitHubFileCached(repoConfig, relPath, GH_CACHE_DIR, bypassCache);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('X-AssetViewer-Cache', fromCache ? 'HIT' : 'MISS');
      // Always revalidate with local server (local disk cache + ETag makes 304 instant and prevents stale browser cache)
      res.setHeader('Cache-Control', 'no-cache');
      if (filePath.endsWith('.moc3') || filePath.endsWith('.moc') || filePath.endsWith('.skel')) {
        res.type('application/octet-stream');
      } else if (filePath.endsWith('.atlas') || filePath.endsWith('.atlas.txt')) {
        res.type('text/plain; charset=utf-8');
      }
      return res.sendFile(filePath);
    } catch (err) {
      console.warn(`[gh-raw] ${relPath} failed: ${err.message}`);
      return sendGitHubError(res, err, 502, 'GitHub 文件代理失败');
    }
  };
  app.get('/gh-raw/:repoId/*', handleGhRaw);
  app.get('/gh-raw-v/:rev/:repoId/*', handleGhRaw);

  // Parallel prefetch ONLY essential first-frame files of a GitHub model into local disk cache
  // (Skips bulky on-demand motions/*.motion3.json and audio so textures + moc3/skel load immediately!)
  app.post('/api/models/:id/prefetch', async (req, res) => {
    const model = modelCache.find((m) => m.id === req.params.id);
    if (!model || model.source !== 'github') {
      return res.json({ ok: true, skipped: true });
    }
    const repoConfig = appState.githubRepos.find((r) => r.id === model.githubRepoId);
    if (!repoConfig) return res.status(404).json({ error: 'GitHub 仓库配置不存在' });

    const dirPrefix = model.relDir && model.relDir !== repoConfig.repo ? `${model.relDir}/` : '';
    let candidateItems = [];

    if (Array.isArray(model.filesManifest) && model.filesManifest.length > 0) {
      candidateItems = model.filesManifest
        .filter((f) => {
          if (req.query.all === '1') return true;
          const lower = f.name.toLowerCase();
          if (model.engine === 'live2d') {
            // Skip motions, expressions, and audio during initial prefetch (loaded lazily on demand)
            if (/\.(motion3\.json|mtn|exp3\.json|wav|mp3|ogg)$/i.test(lower)) return false;
            return /\.(model3?\.json|moc3?|physics3?\.json|pose3?\.json|cdi3\.json|png|jpg|jpeg|webp)$/i.test(lower);
          }
          // Spine: skip config json, prefetch atlas + skel/json + texture pages
          if (/\.cfg\.json$/i.test(lower)) return false;
          return /\.(skel(\.bytes)?|atlas(\.txt)?|json|png|jpg|jpeg|webp)$/i.test(lower);
        })
        .map((f) => ({ rel: `${dirPrefix}${f.relPath}`, name: f.name, size: f.size || 0 }));
    } else if (model.relPath) {
      candidateItems = [{ rel: model.relPath, name: model.relPath.split('/').pop(), size: 0 }];
    }

    if (req.query.all === '1') {
      try {
        let references;
        if (model.engine === 'live2d') {
          const { filePath } = await fetchGitHubFileCached(repoConfig, model.relPath, GH_CACHE_DIR);
          references = collectModelReferences(model, { settings: JSON.parse(fs.readFileSync(filePath, 'utf8')) });
        } else {
          const atlasPath = model.relAtlasPath || decodeURIComponent(model.atlasUrl.split(`/gh-raw/${encodeURIComponent(model.githubRepoId)}/`)[1] || '');
          const { filePath } = await fetchGitHubFileCached(repoConfig, atlasPath, GH_CACHE_DIR);
          references = collectModelReferences(model, { atlasText: fs.readFileSync(filePath, 'utf8') });
        }
        const items = new Map(candidateItems.map((item) => [item.rel, item]));
        for (const rel of references) if (!items.has(rel)) items.set(rel, { rel, name: rel.split('/').pop(), size: 0 });
        candidateItems = [...items.values()];
      } catch (error) {
        return sendGitHubError(res, error, 400, '读取完整模型资源清单失败');
      }
    }

    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');

    let done = 0;
    let succeeded = 0;
    let cacheHits = 0;
    const failedFiles = [];
    let rateLimit = null;
    const total = candidateItems.length;
    const totalBytes = candidateItems.reduce((sum, it) => sum + (it.size || 0), 0);
    const fileLoadedMap = new Map();
    const fileTotalMap = new Map();
    for (const it of candidateItems) {
      fileLoadedMap.set(it.rel, 0);
      fileTotalMap.set(it.rel, it.size || 0);
    }
    const getOverallProgress = () => {
      let overallLoaded = 0;
      let overallTotal = 0;
      for (const it of candidateItems) {
        const l = fileLoadedMap.get(it.rel) || 0;
        const t = Math.max(fileTotalMap.get(it.rel) || 0, l);
        overallLoaded += l;
        overallTotal += t;
      }
      return { overallLoaded, overallTotal: Math.max(overallTotal, totalBytes) };
    };

    const writeEvent = (obj) => {
      if (!res.writableEnded) {
        res.write(`${JSON.stringify(obj)}\n`);
      }
    };
    writeEvent({ type: 'start', done, total, overallLoaded: 0, overallTotal: totalBytes });

    const queue = [...candidateItems];
    const concurrency = Math.min(4, Math.max(1, queue.length));
    const workers = Array.from({ length: concurrency }, async () => {
      while (!rateLimit && queue.length > 0) {
        const item = queue.shift();
        let fileOk = false;
        let fileErr = '';
        try {
          const { fromCache } = await fetchGitHubFileCached(repoConfig, item.rel, GH_CACHE_DIR, false, {
            expectedSize: item.size,
            onProgress: (received, fileTotal) => {
              const effectiveTotal = fileTotal || item.size || 0;
              if (effectiveTotal > (fileTotalMap.get(item.rel) || 0)) {
                fileTotalMap.set(item.rel, effectiveTotal);
              }
              fileLoadedMap.set(item.rel, received);
              const { overallLoaded, overallTotal } = getOverallProgress();
              writeEvent({
                type: 'chunk',
                done,
                total,
                file: item.name,
                received,
                fileTotal: effectiveTotal,
                overallLoaded,
                overallTotal,
              });
            },
          });
          if (fromCache) cacheHits += 1;
          succeeded += 1;
          fileOk = true;
          const finalSize = Math.max(fileTotalMap.get(item.rel) || 0, fileLoadedMap.get(item.rel) || 0, item.size || 0);
          fileLoadedMap.set(item.rel, finalSize);
          fileTotalMap.set(item.rel, finalSize);
        } catch (err) {
          fileErr = err.message || '拉取失败';
          rateLimit ??= gitHubRateLimit(err);
          console.warn(`[prefetch] ${item.rel} failed: ${fileErr}`);
          failedFiles.push(`${item.name}: ${fileErr}`);
        } finally {
          done += 1;
          const { overallLoaded, overallTotal } = getOverallProgress();
          writeEvent({
            type: 'progress',
            done,
            total,
            succeeded,
            failed: failedFiles.length,
            file: item.name,
            size: item.size,
            cacheHits,
            ok: fileOk,
            overallLoaded,
            overallTotal,
            ...(fileErr ? { error: fileErr } : {}),
          });
        }
      }
    });

    await Promise.all(workers);
    const finalStats = getOverallProgress();
    writeEvent({
      type: 'done',
      done,
      total,
      succeeded,
      cacheHits,
      failedFiles,
      ...(rateLimit ? { rateLimit } : {}),
      overallLoaded: finalStats.overallLoaded,
      overallTotal: finalStats.overallTotal,
    });
    return res.end();
  });

  // Silent background prefetch for Live2D motions & expressions after first frame renders
  // Prioritizes touch/tap/idle/home/main motions first, uses gzip + 6-way concurrency, and cancels on client disconnect
  app.post('/api/models/:id/prefetch-motions', async (req, res) => {
    const model = modelCache.find((m) => m.id === req.params.id);
    if (!model || model.source !== 'github' || model.engine !== 'live2d') {
      return res.json({ ok: true, skipped: true });
    }
    const repoConfig = appState.githubRepos.find((r) => r.id === model.githubRepoId);
    if (!repoConfig) return res.status(404).json({ error: 'GitHub 仓库配置不存在' });

    const dirPrefix = model.relDir && model.relDir !== repoConfig.repo ? `${model.relDir}/` : '';
    const motionPriority = (name) => {
      const l = name.toLowerCase();
      if (/^(touch_head|touch_body|touch_special|tap|flick)/i.test(l)) return 0;
      if (/^(touch_drag|idle\.|login|home|main_|wedding)/i.test(l)) return 1;
      if (/^(touch_idle|complete|mission|effect|mail)/i.test(l)) return 2;
      return 3;
    };

    const items = (Array.isArray(model.filesManifest) ? model.filesManifest : [])
      .filter((f) => /\.(motion3\.json|mtn|exp3\.json)$/i.test(f.name))
      .sort((a, b) => motionPriority(a.name) - motionPriority(b.name) || a.name.localeCompare(b.name, undefined, { numeric: true }))
      .map((f) => ({ rel: `${dirPrefix}${f.relPath}`, name: f.name, size: f.size || 0 }));

    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');

    let aborted = false;
    res.on('close', () => {
      aborted = true;
    });

    const total = items.length;
    let done = 0;
    let cacheHits = 0;
    let rateLimit = null;
    const writeEvent = (obj) => {
      if (!aborted && !res.writableEnded) {
        res.write(`${JSON.stringify(obj)}\n`);
      }
    };
    writeEvent({ type: 'start', done: 0, total });
    if (total === 0) {
      writeEvent({ type: 'done', done: 0, total: 0, cacheHits: 0 });
      return res.end();
    }

    const queue = [...items];
    const concurrency = Math.min(6, Math.max(1, queue.length));
    const workers = Array.from({ length: concurrency }, async () => {
      while (!aborted && !rateLimit && queue.length > 0) {
        const item = queue.shift();
        try {
          const { fromCache } = await fetchGitHubFileCached(repoConfig, item.rel, GH_CACHE_DIR, false, {
            expectedSize: item.size,
          });
          if (fromCache) cacheHits += 1;
        } catch (error) {
          rateLimit ??= gitHubRateLimit(error);
        } finally {
          done += 1;
          writeEvent({ type: 'progress', done, total, cacheHits, file: item.name });
        }
      }
    });

    await Promise.all(workers);
    writeEvent({ type: 'done', done, total, cacheHits, aborted, ...(rateLimit ? { rateLimit } : {}) });
    if (!res.writableEnded) res.end();
    return undefined;
  });

  // API: List all scanned models + state
  app.get('/api/models', (req, res) => {
    const models = listPublicModels();
    res.json({
      models,
      favorites: appState.favorites,
      customDirs: appState.customDirs,
      projects: listPublicProjects(),
      githubRepos: appState.githubRepos.map(sanitizeGitHubRepoForClient),
      githubCache: getCacheStats(GH_CACHE_DIR),
      hiddenCount: Array.isArray(appState.hiddenModels) ? appState.hiddenModels.length : 0,
      stats: {
        total: models.length,
        live2d: models.filter((m) => m.engine === 'live2d').length,
        spine: models.filter((m) => m.engine === 'spine').length,
        github: models.filter((m) => m.source === 'github').length,
      },
    });
  });

  // API: Rescan local directories
  app.post('/api/rescan', (req, res) => {
    rescanAllModels();
    const models = listPublicModels();
    res.json({
      ok: true,
      models,
      stats: {
        total: models.length,
        live2d: models.filter((m) => m.engine === 'live2d').length,
        spine: models.filter((m) => m.engine === 'spine').length,
      },
    });
  });

  // API: Model files inspector (supports both local and GitHub models)
  app.get('/api/models/:id/files', (req, res) => {
    const model = modelCache.find((m) => m.id === req.params.id);
    if (!model) return res.status(404).json({ error: 'Model not found' });
    if (model.source === 'github' && Array.isArray(model.filesManifest)) {
      return res.json({ modelId: model.id, relDir: model.relDir, files: model.filesManifest });
    }
    const root = rootMap.get(model.rootKey);
    if (!root) return res.status(404).json({ error: 'Root not found' });
    const files = listModelFiles(root.dir, model.rootKey, model.relDir);
    return res.json({ modelId: model.id, relDir: model.relDir, files });
  });

  app.post('/api/models/:id/clean-motion-names', (req, res) => {
    if (!req.is('application/json')) return res.status(415).json({ error: 'Expected JSON request' });
    const model = localModelCache.find((item) => item.id === req.params.id);
    if (!model) return res.status(404).json({ error: 'Model not found' });
    if (!['local', 'upload'].includes(model.source) || model.cubismVersion !== 4) {
      return res.status(400).json({ error: '仅本地 Cubism 3+ 模型支持整理动作文件名' });
    }
    const root = rootMap.get(model.rootKey);
    if (!root) return res.status(404).json({ error: 'Root not found' });
    try {
      const otherPaths = localModelCache
        .filter((item) => item.id !== model.id && item.engine === 'live2d' && rootMap.has(item.rootKey))
        .map((item) => path.join(rootMap.get(item.rootKey).dir, item.relPath));
      const result = cleanLive2DMotionNames(root.dir, model.relPath, otherPaths);
      if (result.renamed) rescanAllModels();
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  // --- GitHub Private Repo Credentials & Cache APIs ---
  app.get('/api/github/repos', (req, res) => {
    res.json({
      ok: true,
      repos: appState.githubRepos.map(sanitizeGitHubRepoForClient),
      cache: getCacheStats(GH_CACHE_DIR),
    });
  });

  app.post('/api/github/repos', async (req, res) => {
    try {
      const { repo: rawRepo, branch: rawBranch, subPath: rawSubPath, token: rawToken, label: rawLabel } = req.body || {};
      if (req.body.provider && !['github','codeup','gitee'].includes(req.body.provider)) throw new Error('不支持的仓库平台');
      const parsed = req.body.provider === 'codeup' ? require('./lib/codeup').parseCodeupInput(req.body) : req.body.provider === 'gitee' ? require('./lib/gitee').parseGiteeInput(req.body) : parseRepoInput(rawRepo, rawBranch, rawSubPath);
      const token = String(rawToken || '').trim();

      // Reuse existing entry if same owner/repo/subPath
      let entry = appState.githubRepos.find(
        (r) =>
          (r.provider || 'github') === (parsed.provider || 'github') &&
          (parsed.provider !== 'codeup' || (r.apiEndpoint === parsed.apiEndpoint && r.organizationId === parsed.organizationId && r.repositoryId === parsed.repositoryId)) &&
          r.owner.toLowerCase() === parsed.owner.toLowerCase() &&
          r.repo.toLowerCase() === parsed.repo.toLowerCase() &&
          (r.subPath || '') === (parsed.subPath || '')
      );

      const isNew = !entry;
      const effectiveToken = token || (entry ? entry.token : '');
      const candidate = {
        ...parsed,
        id: entry ? entry.id : `gh_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        owner: parsed.owner,
        repo: parsed.repo,
        branch: parsed.branch || (entry ? entry.branch : ''),
        subPath: parsed.subPath || '',
        token: effectiveToken,
        label: String(rawLabel || '').trim() || `${parsed.owner}/${parsed.repo}`,
        isPrivate: false,
        lastScannedAt: null,
      };

      const scanResult = await scanGitHubRepo(candidate);
      candidate.branch = scanResult.resolvedBranch;
      candidate.isPrivate = scanResult.isPrivate;
      candidate.lastScannedAt = new Date().toISOString();

      if (isNew) {
        appState.githubRepos.push(candidate);
      } else {
        Object.assign(entry, candidate);
      }
      appState.githubModels[candidate.id] = scanResult.models;
      saveState(appState);
      rebuildCombinedModels();

      return res.json({
        ok: true,
        repo: sanitizeGitHubRepoForClient(candidate),
        discoveredCount: scanResult.models.length,
        repos: appState.githubRepos.map(sanitizeGitHubRepoForClient),
        cache: getCacheStats(GH_CACHE_DIR),
        models: listPublicModels(),
      });
    } catch (err) {
      return sendGitHubError(res, err, 400, '连接或扫描 GitHub 仓库失败');
    }
  });

  app.post('/api/github/repos/:id/scan', async (req, res) => {
    try {
      const entry = appState.githubRepos.find((r) => r.id === req.params.id);
      if (!entry) return res.status(404).json({ error: '未找到该 GitHub 仓库配置' });

      const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
      const scanResult = await scanGitHubRepo({ ...entry, token: token || entry.token });
      if (token) entry.token = token;
      entry.branch = scanResult.resolvedBranch;
      entry.isPrivate = scanResult.isPrivate;
      entry.lastScannedAt = new Date().toISOString();
      appState.githubModels[entry.id] = scanResult.models;
      saveState(appState);
      rebuildCombinedModels();

      return res.json({
        ok: true,
        repo: sanitizeGitHubRepoForClient(entry),
        discoveredCount: scanResult.models.length,
        repos: appState.githubRepos.map(sanitizeGitHubRepoForClient),
        cache: getCacheStats(GH_CACHE_DIR),
        models: listPublicModels(),
      });
    } catch (err) {
      return sendGitHubError(res, err, 400, '重新扫描 GitHub 仓库失败');
    }
  });

  app.delete('/api/github/repos/:id', (req, res) => {
    const id = req.params.id;
    appState.githubRepos = appState.githubRepos.filter((r) => r.id !== id);
    delete appState.githubModels[id];
    clearCache(GH_CACHE_DIR, id);
    saveState(appState);
    rebuildCombinedModels();
    res.json({
      ok: true,
      repos: appState.githubRepos.map(sanitizeGitHubRepoForClient),
      cache: getCacheStats(GH_CACHE_DIR),
      models: listPublicModels(),
    });
  });

  app.post('/api/github/cache/clear', (req, res) => {
    const repoId = req.body && req.body.repoId ? String(req.body.repoId) : null;
    clearCache(GH_CACHE_DIR, repoId);
    res.json({
      ok: true,
      cache: getCacheStats(GH_CACHE_DIR),
    });
  });

  app.post('/api/cache/clear-all', (req, res) => {
    try {
      clearCache(GH_CACHE_DIR);
      fs.rmSync(THUMBS_DIR, { recursive: true, force: true });
      fs.mkdirSync(THUMBS_DIR, { recursive: true });
      unitySession.bundles = [];
      unitySession.assets = [];
      unitySession.assetById.clear();
      unitySession.hierarchy = [];
      unitySession.detectedModels = [];
      return res.json({ ok: true, models: listPublicModels(), cache: getCacheStats(GH_CACHE_DIR) });
    } catch (error) {
      return res.status(500).json({ error: error.message || '清除缓存失败，请重试' });
    }
  });

  // API: Clear local disk cache for a single GitHub model
  app.delete('/api/models/:id/cache', (req, res) => {
    const model = modelCache.find((m) => m.id === req.params.id);
    if (!model) return res.status(404).json({ error: 'Model not found' });
    if (model.source !== 'github' || !model.githubRepoId) {
      return res.status(400).json({ error: '仅支持清除 GitHub 模型的本地缓存' });
    }
    const repoModels = appState.githubModels[model.githubRepoId] || [];
    const { removedFiles, freedBytes } = clearModelCache(model, repoModels, GH_CACHE_DIR);
    return res.json({
      ok: true,
      modelId: model.id,
      removedFiles,
      freedBytes,
      cached: isGitHubModelCached(model, GH_CACHE_DIR),
      cache: getCacheStats(GH_CACHE_DIR),
    });
  });

  function deleteLocalModelDiskFiles(model, excludedIds = new Set([model.id]), attemptedDirs = new Set()) {
    const root = rootMap.get(model.rootKey);
    if (!root) return { removedFiles: 0, freedBytes: 0, error: '无法定位模型所属本地根目录' };

    const absRoot = path.resolve(root.dir);
    const realRoot = fs.realpathSync(absRoot);
    let removedFiles = 0;
    let freedBytes = 0;
    let failedPaths = 0;

    const removeFileSafe = (absPath) => {
      const resolved = path.resolve(absPath);
      if (!resolved.startsWith(absRoot + path.sep) || !fs.existsSync(resolved)) return;
      try {
        const st = fs.lstatSync(resolved);
        if (!st.isFile() || !fs.realpathSync(resolved).startsWith(realRoot + path.sep)) {
          failedPaths++;
          return;
        }
        fs.unlinkSync(resolved);
        if (fs.existsSync(resolved)) {
          failedPaths++;
          return;
        }
        removedFiles += 1;
        freedBytes += st.size;
      } catch {
        failedPaths++;
      }
    };

    const removeDirSafe = (dirPath) => {
      const resolved = path.resolve(dirPath);
      if (!resolved.startsWith(absRoot + path.sep) || !fs.existsSync(resolved) || attemptedDirs.has(resolved)) return;
      attemptedDirs.add(resolved);
      const removeContents = (d) => {
        try {
          if (fs.lstatSync(d).isSymbolicLink() || !fs.realpathSync(d).startsWith(realRoot + path.sep)) {
            failedPaths++;
            return;
          }
          for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
            const full = path.join(d, ent.name);
            if (ent.isDirectory()) removeContents(full);
            else if (ent.isFile()) removeFileSafe(full);
            else failedPaths++;
          }
          if (fs.readdirSync(d).length === 0) {
            fs.rmdirSync(d);
            if (fs.existsSync(d)) failedPaths++;
          }
        } catch {
          failedPaths++;
        }
      };
      removeContents(resolved);
    };

    const pruneEmptyParents = (startDir) => {
      let cur = path.resolve(startDir);
      while (cur.startsWith(absRoot + path.sep) && cur !== absRoot) {
        try {
          if (fs.existsSync(cur) && !fs.lstatSync(cur).isSymbolicLink() &&
              fs.realpathSync(cur).startsWith(realRoot + path.sep) && fs.readdirSync(cur).length === 0) {
            fs.rmdirSync(cur);
            cur = path.dirname(cur);
          } else {
            break;
          }
        } catch {
          break;
        }
      }
    };

    const sameRootRemaining = localModelCache.filter((m) => m.rootKey === model.rootKey && !excludedIds.has(m.id));
    const siblingsInSameDir = sameRootRemaining.filter((m) => (m.relDir || '') === (model.relDir || ''));

    if (siblingsInSameDir.length === 0 && model.relDir &&
        !sameRootRemaining.some((m) => (m.relDir || '').startsWith(`${model.relDir}/`))) {
      let targetDir = path.resolve(absRoot, model.relDir);
      if (model.rootKey === 'uploads') {
        const topSeg = model.relDir.split('/')[0];
        if (topSeg) {
          const otherInBatch = sameRootRemaining.some((m) => m.relDir === topSeg || m.relDir.startsWith(`${topSeg}/`));
          if (!otherInBatch) {
            targetDir = path.resolve(absRoot, topSeg);
          }
        }
      }
      removeDirSafe(targetDir);
      pruneEmptyParents(path.dirname(targetDir));
    } else {
      const dirAbs = model.relDir ? path.resolve(absRoot, model.relDir) : absRoot;
      const siblingProtected = new Set();
      for (const sib of siblingsInSameDir) {
        if (sib.relPath) siblingProtected.add(path.resolve(absRoot, sib.relPath));
        if (sib.meta && sib.meta.atlas) {
          siblingProtected.add(path.resolve(dirAbs, sib.meta.atlas));
        }
      }

      const entryAbs = model.relPath ? path.resolve(absRoot, model.relPath) : null;
      if (entryAbs) removeFileSafe(entryAbs);
      if (model.meta && model.meta.atlas) {
        const atlasAbs = path.resolve(dirAbs, model.meta.atlas);
        if (!siblingProtected.has(atlasAbs)) removeFileSafe(atlasAbs);
      }

      const entryStem = model.relPath
        ? path.basename(model.relPath).replace(/\.(model3?\.json|skel(\.bytes)?|json)$/i, '').toLowerCase()
        : '';
      if (entryStem && fs.existsSync(dirAbs)) {
        try {
          for (const ent of fs.readdirSync(dirAbs, { withFileTypes: true })) {
            if (!ent.isFile()) continue;
            const full = path.resolve(dirAbs, ent.name);
            if (siblingProtected.has(full)) continue;
            const lower = ent.name.toLowerCase();
            if (lower.startsWith(`${entryStem}.`) || lower.startsWith(`${entryStem}_`) || lower.startsWith(`${entryStem}-`)) {
              removeFileSafe(full);
            }
          }
        } catch {
          // ignore
        }
      }
      if (dirAbs !== absRoot) pruneEmptyParents(dirAbs);
    }

    // Remove associated thumbnail if present
    const sid = safeThumbId(model.id);
    for (const ext of ['webp', 'png', 'jpg']) {
      const tp = path.join(THUMBS_DIR, `${sid}.${ext}`);
      try { if (fs.existsSync(tp)) fs.unlinkSync(tp); } catch { /* ignore */ }
    }

    return { removedFiles, freedBytes, failedPaths };
  }

  // API: Batch remove local models (e.g. removing an entire folder in the library tree)
  app.post('/api/models/remove-batch', (req, res) => {
    const rawIds = Array.isArray(req.body && req.body.modelIds) ? req.body.modelIds : [];
    const deleteFiles = req.body?.deleteFiles === true;
    const idSet = new Set(rawIds.map(String));
    const targets = localModelCache.filter((m) => idSet.has(m.id));
    if (targets.length === 0) {
      return res.status(404).json({ error: '未找到匹配的本地模型' });
    }

    if (!deleteFiles) {
      if (!Array.isArray(appState.hiddenModels)) appState.hiddenModels = [];
      for (const m of targets) {
        if (!appState.hiddenModels.includes(m.id)) {
          appState.hiddenModels.push(m.id);
        }
      }
      appState.favorites = appState.favorites.filter((fid) => !idSet.has(fid));
      saveState(appState);
      return res.json({
        ok: true,
        mode: 'hide',
        count: targets.length,
        removedFiles: 0,
        freedBytes: 0,
        hiddenCount: appState.hiddenModels.length,
        models: listPublicModels(),
      });
    }

    let removedFiles = 0;
    let freedBytes = 0;
    const targetIdSet = new Set(targets.map((m) => m.id));
    const attemptedDirs = new Set();
    for (const m of targets) {
      const r = deleteLocalModelDiskFiles(m, targetIdSet, attemptedDirs);
      removedFiles += r.removedFiles;
      freedBytes += r.freedBytes;
    }

    appState.favorites = appState.favorites.filter((fid) => !targetIdSet.has(fid));
    if (Array.isArray(appState.hiddenModels)) {
      appState.hiddenModels = appState.hiddenModels.filter((hid) => !targetIdSet.has(hid));
    }
    saveState(appState);
    rescanAllModels();
    return res.json({
      ok: true,
      mode: 'delete',
      count: targets.length,
      removedFiles,
      freedBytes,
      hiddenCount: (appState.hiddenModels || []).length,
      models: listPublicModels(),
    });
  });

  // API: Batch clear GitHub local disk cache for a folder of models
  app.post('/api/models/clear-cache-batch', (req, res) => {
    const rawIds = Array.isArray(req.body && req.body.modelIds) ? req.body.modelIds : [];
    const idSet = new Set(rawIds.map(String));
    const imported = localModelCache.filter((m) => m.source === 'upload' && m.rootKey === 'uploads' && idSet.has(m.id));
    const targets = modelCache.filter((m) => m.source === 'github' && idSet.has(m.id));
    let removedFiles = 0;
    let freedBytes = 0;
    for (const m of targets) {
      const repoModels = appState.githubModels[m.githubRepoId] || [];
      const r = clearModelCache(m, repoModels, GH_CACHE_DIR);
      removedFiles += r.removedFiles;
      freedBytes += r.freedBytes;
    }
    const importedIds = new Set(imported.map((model) => model.id));
    const attemptedDirs = new Set();
    let failedPaths = 0;
    if (imported.length && fs.lstatSync(UPLOADS_DIR).isSymbolicLink()) {
      return res.status(409).json({ error: '导入缓存目录是链接，无法安全清理' });
    }
    for (const model of imported) {
      try {
        const result = deleteLocalModelDiskFiles(model, importedIds, attemptedDirs);
        removedFiles += result.removedFiles;
        freedBytes += result.freedBytes;
        failedPaths += result.failedPaths || 0;
      } catch (error) {
        failedPaths++;
        console.warn('导入缓存清理失败', error.message);
      }
    }
    if (imported.length) rescanAllModels();
    const remainingIds = localModelCache.filter((model) => importedIds.has(model.id)).map((model) => model.id);
    const remainingSet = new Set(remainingIds);
    const deletedImportedIds = new Set([...importedIds].filter((id) => !remainingSet.has(id)));
    if (deletedImportedIds.size > 0) {
      const prevFavLen = appState.favorites.length;
      const prevHiddenLen = Array.isArray(appState.hiddenModels) ? appState.hiddenModels.length : 0;
      appState.favorites = appState.favorites.filter((fid) => !deletedImportedIds.has(fid));
      if (Array.isArray(appState.hiddenModels)) {
        appState.hiddenModels = appState.hiddenModels.filter((hid) => !deletedImportedIds.has(hid));
      }
      if (appState.favorites.length !== prevFavLen || (appState.hiddenModels || []).length !== prevHiddenLen) {
        saveState(appState);
      }
    }
    return res.json({
      ok: true,
      count: targets.length + imported.length,
      removedFiles,
      freedBytes,
      failedPaths,
      remainingIds,
      models: listPublicModels(),
      cache: getCacheStats(GH_CACHE_DIR),
    });
  });

  // API: Remove local model (either delete local disk files safely, or hide from library only)
  app.delete('/api/models/:id', (req, res) => {
    const model = modelCache.find((m) => m.id === req.params.id);
    if (!model) return res.status(404).json({ error: 'Model not found' });
    if (model.source === 'github') {
      return res.status(400).json({ error: 'GitHub 模型请使用清除缓存或移除仓库功能' });
    }

    const deleteFilesParam = req.query.deleteFiles !== undefined
      ? req.query.deleteFiles !== '0' && req.query.deleteFiles !== 'false'
      : req.body?.deleteFiles === true;

    if (!deleteFilesParam) {
      if (!Array.isArray(appState.hiddenModels)) appState.hiddenModels = [];
      if (!appState.hiddenModels.includes(model.id)) {
        appState.hiddenModels.push(model.id);
      }
      appState.favorites = appState.favorites.filter((fid) => fid !== model.id);
      saveState(appState);
      return res.json({
        ok: true,
        mode: 'hide',
        removedFiles: 0,
        freedBytes: 0,
        hiddenCount: appState.hiddenModels.length,
        models: listPublicModels(),
      });
    }

    const r = deleteLocalModelDiskFiles(model, new Set([model.id]));
    if (r.error) return res.status(404).json({ error: r.error });

    appState.favorites = appState.favorites.filter((fid) => fid !== model.id);
    if (Array.isArray(appState.hiddenModels)) {
      appState.hiddenModels = appState.hiddenModels.filter((hid) => hid !== model.id);
    }
    saveState(appState);
    rescanAllModels();
    return res.json({
      ok: true,
      mode: 'delete',
      removedFiles: r.removedFiles,
      freedBytes: r.freedBytes,
      hiddenCount: (appState.hiddenModels || []).length,
      models: listPublicModels(),
    });
  });

  // API: Restore all hidden local models back to library list
  app.post('/api/models/restore-hidden', (req, res) => {
    appState.hiddenModels = [];
    saveState(appState);
    res.json({
      ok: true,
      hiddenCount: 0,
      models: listPublicModels(),
    });
  });

  // API: Upload files / folder / ZIP into local library
  const uploadLimits = { files: 500, fileSize: 250 * 1024 * 1024 };
  const receiveBundleFiles = multer({
    storage: multer.memoryStorage(),
    limits: uploadLimits,
  }).array('files');
  const receiveModelFiles = multer({
    storage: multer.diskStorage({ destination: (req, file, done) => done(null, req.modelUploadDir) }),
    limits: { fileSize: uploadLimits.fileSize },
  }).array('files');

  app.get('/api/upload/limits', (req, res) => res.json(uploadLimits));

  function reportUploadError(error, res, next) {
    if (!(error instanceof multer.MulterError)) return next(error);
    if (error.code === 'LIMIT_FILE_COUNT') {
      return res.status(413).json({ code: error.code, limit: uploadLimits.files, error: `单次上传最多 ${uploadLimits.files} 个文件` });
    }
    if (error.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ code: error.code, limit: uploadLimits.fileSize, error: `单个上传文件最多 ${uploadLimits.fileSize / (1024 * 1024)} MB` });
    }
    return res.status(400).json({ code: error.code, error: '上传表单格式无效' });
  }

  function sanitizeSeg(name) {
    return String(name || 'upload')
      .replace(/[<>:"|?*\x00-\x1f]/g, '_')
      .replace(/^\.+$/, '_')
      .trim() || 'upload';
  }

  function safeExtractZip(zipPath, destDir) {
    const zip = new AdmZip(zipPath);
    const entries = zip.getEntries();
    const absDest = path.resolve(destDir);
    for (const entry of entries) {
      const rawName = entry.entryName.replace(/\\/g, '/');
      if (rawName.includes('__MACOSX/') || path.basename(rawName).startsWith('._')) continue;
      const targetPath = path.resolve(absDest, rawName);
      if (!targetPath.startsWith(absDest + path.sep) && targetPath !== absDest) continue;
      if (entry.isDirectory) {
        fs.mkdirSync(targetPath, { recursive: true });
      } else {
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        fs.writeFileSync(targetPath, entry.getData());
      }
    }
  }

  function uploadPathParts(relativePath) {
    return relativePath.replace(/\\/g, '/').split('/')
      .filter((part) => part && part !== '.' && part !== '..').map(sanitizeSeg);
  }

  async function prepareUploadedModels(files, relativePaths, stagingDir) {
    const archives = [];
    const loose = [];
    for (const [index, file] of files.entries()) {
      if (file.originalname.toLowerCase().endsWith('.zip')) {
        archives.push({ file, name: sanitizeSeg(file.originalname.slice(0, -4)) });
      } else {
        const relative = typeof relativePaths[index] === 'string' && relativePaths[index] || file.originalname;
        const parts = uploadPathParts(relative);
        if (parts.length) loose.push({ file, parts });
      }
    }
    const looseName = loose.length ? sanitizeSeg(loose[0].parts[0].replace(/\.[^.]+$/, '')) : null;
    const grouped = archives.length + Number(loose.length > 0) > 1;
    const groups = new Set();
    function groupDirectory(name) {
      if (!grouped) return stagingDir;
      let unique = name;
      for (let suffix = 2; groups.has(unique.toLowerCase()); suffix++) unique = `${name}_${suffix}`;
      groups.add(unique.toLowerCase());
      return path.join(stagingDir, unique);
    }

    for (const { file, name } of archives) {
      const dest = groupDirectory(name);
      await fs.promises.mkdir(dest, { recursive: true });
      safeExtractZip(file.path, dest);
    }
    if (loose.length) {
      const dest = groupDirectory(looseName);
      for (const { file, parts } of loose) {
        const target = path.resolve(dest, ...parts);
        if (!target.startsWith(path.resolve(dest) + path.sep)) continue;
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        await fs.promises.rename(file.path, target);
      }
    }
    return looseName || archives[0]?.name || 'upload';
  }

  app.post('/api/upload', async (req, res) => {
    let staging;
    try {
      staging = await fs.promises.mkdtemp(path.join(path.resolve(UPLOADS_DIR), '.model-import-'));
      req.modelUploadDir = path.join(staging, 'incoming');
      await fs.promises.mkdir(req.modelUploadDir);
      if (res.destroyed) return;
      await new Promise((resolve, reject) => {
        receiveModelFiles(req, res, (error) => error ? reject(error) : resolve());
      });
      const files = req.files || [];
      if (files.length === 0) return res.status(400).json({ error: '未收到任何文件' });

      const submittedPaths = req.body?.relativePath;
      let relativePaths = Array.isArray(submittedPaths) ? submittedPaths :
        typeof submittedPaths === 'string' ? [submittedPaths] : [];
      if (relativePaths.length === 0 && req.body?.relativePaths) {
        try {
          const supplied = JSON.parse(req.body.relativePaths);
          if (Array.isArray(supplied)) relativePaths = supplied;
        } catch {
          relativePaths = [];
        }
      }

      const stagedModels = path.join(staging, 'models');
      await fs.promises.mkdir(stagedModels);
      const folderName = await prepareUploadedModels(files, relativePaths, stagedModels);
      if (res.destroyed) return;
      const beforeIds = new Set(modelCache.map((m) => m.id));
      const suffix = path.basename(staging).slice('.model-import-'.length);
      fs.renameSync(stagedModels, path.join(UPLOADS_DIR, `${folderName}_${suffix}`));
      rescanAllModels();
      const publicModels = listPublicModels();
      const added = publicModels.filter((m) => !beforeIds.has(m.id));
      return res.json({ ok: true, added, models: publicModels });
    } catch (err) {
      if (!res.destroyed) return reportUploadError(err, res, (error) => {
        res.status(500).json({ error: error.message || '上传解析失败' });
      });
    } finally {
      if (staging && path.dirname(staging) === path.resolve(UPLOADS_DIR)) {
        await fs.promises.rm(staging, { recursive: true, force: true }).catch((error) => console.warn(error.message));
      }
    }
  });

  // API: Scan remote model or directory URL
  app.post('/api/remote/scan', async (req, res) => {
    const url = req.body && typeof req.body.url === 'string' ? req.body.url.trim() : '';
    if (!url) return res.status(400).json({ error: '请输入有效的远程 URL' });
    try {
      const discovered = await scanRemoteUrl(url);
      res.json({ ok: true, models: discovered });
    } catch (err) {
      res.status(400).json({ error: err.message || '远程扫描失败' });
    }
  });

  function favoriteCatalog() {
    const hidden = new Set(appState.hiddenModels);
    const repos = new Map(appState.githubRepos.map((repo) => [repo.id, repo]));
    const hash = (parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
    return modelCache.flatMap((model) => {
      if (hidden.has(model.id) || !model.relPath || !safeThumbId(model.id)) return [];
      const encodedEntry = model.relPath.split('/').map(encodeURIComponent).join('/');
      const urlPrefix = model.entryUrl?.endsWith(encodedEntry) ? model.entryUrl.slice(0, -encodedEntry.length) : '';
      const atlas = urlPrefix && model.atlasUrl?.startsWith(urlPrefix) ? model.atlasUrl.slice(urlPrefix.length) : '';
      const root = rootMap.get(model.rootKey);
      if (root) {
        const absolutePath = path.resolve(root.dir, model.relPath);
        const stripUploadFolder = (relative) => model.source === 'upload' ?
          relative.replace(/^[^/]*_[A-Za-z0-9]{6}\//, '') : relative;
        return [{
          model,
          root,
          atlasPath: atlas ? decodeURIComponent(atlas) : undefined,
          key: hash(['local', absolutePath, atlas ? path.resolve(root.dir, decodeURIComponent(atlas)) : '']),
          portableKey: hash(['local', model.engine, model.name, stripUploadFolder(model.relPath), stripUploadFolder(atlas)]),
          absolutePath,
        }];
      }
      const repo = repos.get(model.githubRepoId);
      if (!repo) return [];
      const provider = repo.provider || 'github';
      const repository = provider === 'codeup' ? repo.cloneUrl || [repo.apiEndpoint, repo.organizationId, repo.repositoryId] : [repo.owner, repo.repo];
      const ref = model.revision || repo.revision || repo.branch || 'HEAD';
      const key = hash([provider, repository, repo.branch, model.relPath, atlas]);
      if (provider === 'codeup') {
        return [{ model, repo, key, atlasPath: atlas ? decodeURIComponent(atlas) : undefined, absolutePath: repo.cloneUrl ? `${repo.cloneUrl}#${ref}:${model.relPath}` : null }];
      }
      const host = provider === 'gitee' ? 'gitee.com' : 'github.com';
      const repoPath = [repo.owner, repo.repo].map(encodeURIComponent).join('/');
      return [{ model, repo, key, atlasPath: atlas ? decodeURIComponent(atlas) : undefined, absolutePath: `https://${host}/${repoPath}/blob/${encodeURIComponent(ref)}/${encodedEntry}` }];
    });
  }

  function favoriteModelReferences(model, atlasPath, files) {
    return collectModelReferences(
      { ...model, relAtlasPath: atlasPath },
      model.engine === 'live2d'
        ? { settings: JSON.parse(files.get(model.relPath).toString('utf8').replace(/^\uFEFF/, '')) }
        : { atlasText: files.get(atlasPath).toString('utf8') }
    );
  }

  async function collectFavoriteAssets({ model, root, repo, atlasPath }, consumeBytes) {
    const rootPath = root ? fs.realpathSync(root.dir) : null;
    const files = new Map();
    const foldedNames = new Set();
    async function load(relative) {
      if (files.has(relative)) return;
      if (!isModelFilePath(relative) || foldedNames.has(relative.toLowerCase())) throw new Error(`模型资源路径无效或重复：${relative}`);
      let filePath;
      if (rootPath) {
        filePath = fs.realpathSync(path.resolve(rootPath, relative));
        const withinRoot = path.relative(rootPath, filePath);
        if (!isModelFilePath(withinRoot.split(path.sep).join('/'))) throw new Error(`模型资源位于资源库目录之外：${relative}`);
      } else {
        ({ filePath } = await fetchGitHubFileCached(repo, relative, GH_CACHE_DIR));
      }
      const stat = fs.statSync(filePath);
      if (!stat.isFile()) throw new Error(`模型资源不是文件：${relative}`);
      consumeBytes(stat.size);
      files.set(relative, fs.readFileSync(filePath));
      foldedNames.add(relative.toLowerCase());
    }
    await load(model.relPath);
    if (model.engine === 'spine') await load(atlasPath);
    for (const relative of favoriteModelReferences(model, atlasPath, files)) await load(relative);

    return { entryPath: model.relPath, atlasPath, files };
  }

  function importFavoriteAssets(entries, report) {
    const packaged = entries.filter((entry) => entry.files);
    if (!packaged.length) return new Map();
    const uploadRoot = path.resolve(UPLOADS_DIR);
    const staging = fs.mkdtempSync(path.join(uploadRoot, '.favorites-import-'));
    const pending = new Set();
    const restoredPaths = new Map();
    try {
      report?.('正在恢复模型文件', 0, packaged.length);
      for (const { key, entryPath, atlasPath, files } of packaged) {
        const digest = createHash('sha256').update(JSON.stringify([entryPath, atlasPath]));
        for (const filename of [...files.keys()].sort()) {
          digest.update(JSON.stringify([filename, files.get(filename).length])).update(files.get(filename));
        }
        const directory = `favorites-${digest.digest('hex').slice(0, 32)}`;
        const destination = path.join(uploadRoot, directory);
        if (!fs.existsSync(destination) && !pending.has(directory)) {
          const prepared = path.join(staging, directory);
          for (const [name, data] of files) {
            const filename = path.join(prepared, name);
            fs.mkdirSync(path.dirname(filename), { recursive: true });
            fs.writeFileSync(filename, data, { flag: 'wx' });
          }
          const candidates = scanDirectoryRoot('uploads', prepared, '已导入模型', 31);
          const model = candidates.find((candidate) => candidate.relPath === entryPath &&
            (!atlasPath || candidate.atlasUrl === encodeAssetPath('uploads', atlasPath)));
          if (!model) throw new Error(`备份中没有可识别的模型入口：${entryPath}`);
          const missing = favoriteModelReferences(model, atlasPath, files).find((relative) => !files.has(relative));
          if (missing) throw new Error(`模型缺少资源：${missing}`);
          pending.add(directory);
        }
        restoredPaths.set(key, {
          entryPath: `${directory}/${entryPath}`,
          atlasUrl: atlasPath ? encodeAssetPath('uploads', `${directory}/${atlasPath}`) : undefined,
        });
        report?.('正在恢复模型文件', restoredPaths.size, packaged.length);
      }
      report?.('正在更新资源库');
      for (const directory of pending) {
        fs.renameSync(path.join(staging, directory), path.join(uploadRoot, directory));
      }
      if (pending.size) rescanAllModels();
      return restoredPaths;
    } finally {
      if (path.dirname(staging) === uploadRoot) fs.rmSync(staging, { recursive: true, force: true });
    }
  }

  app.get('/api/favorites/paths', (req, res) => {
    const favorites = new Set(appState.favorites);
    const paths = favoriteCatalog().filter(({ model, absolutePath }) => favorites.has(model.id) && absolutePath)
      .map(({ model, absolutePath }) => ({ id: model.id, path: absolutePath }));
    res.set('Cache-Control', 'no-store').json({ paths });
  });

  async function collectBackupEntries(catalog, selected, byteLimit, extraBytes = 0, report) {
    const portableCounts = new Map();
    const entries = new Map();
    for (const { key, portableKey } of catalog) {
      if (!portableKey) continue;
      if (!portableCounts.has(portableKey)) portableCounts.set(portableKey, new Set());
      portableCounts.get(portableKey).add(key);
    }
    let totalBytes = extraBytes;
    const consumeBytes = (size) => {
      totalBytes += size;
      if (totalBytes > byteLimit) throw new Error(`备份内容超过 ${byteLimit / (1024 * 1024)} MiB`);
    };
    let processed = 0;
    for (const item of selected) {
      report?.('正在收集模型和缩略图', processed++, selected.length);
      const { model, key, portableKey } = item;
      const existing = entries.get(key);
      if (existing?.thumbnail) continue;
      const thumb = findThumbFile(model.id);
      let thumbnail;
      if (thumb && thumb.stat.size <= maxThumbnailBytes) {
        const data = fs.readFileSync(thumb.filePath);
        if (isThumbnail(data, thumb.ext)) {
          consumeBytes(data.length);
          thumbnail = { data, ext: thumb.ext };
        }
      }
      let assets;
      try {
        assets = existing || await collectFavoriteAssets(item, consumeBytes);
      } catch (error) {
        throw new Error(`${model.name}：${error.message}`);
      }
      const importPrefix = model.rootKey === 'uploads' && assets.entryPath.match(/^favorites-[a-f0-9]{32}\//)?.[0];
      entries.set(key, { ...assets, name: model.name, importPrefix, key, portableKey: portableCounts.get(portableKey)?.size === 1 ? portableKey : undefined, thumbnail });
    }
    return [...entries.values()];
  }

  function findRestoredModel(restoredPath) {
    return modelCache.find((item) => item.rootKey === 'uploads' && item.relPath === restoredPath.entryPath &&
      (!restoredPath.atlasUrl || item.atlasUrl === restoredPath.atlasUrl));
  }

  // One short-lived event stream per transfer. ZIP and JSON responses stay unchanged.
  const projectProgress = new Map();
  app.get('/api/projects/progress', (req, res) => {
    const token = randomUUID();
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    let last = 0;
    projectProgress.set(token, (stage, done = 0, total = 0) => {
      if (res.destroyed || res.writableEnded || res.writableNeedDrain) return;
      if (done && done < total && Date.now() - last < 80) return;
      last = Date.now();
      res.write('data: ' + JSON.stringify({ stage, done, total }) + '\n\n');
    });
    const timeout = setTimeout(() => res.end(), 30 * 60 * 1000);
    res.on('close', () => {
      clearTimeout(timeout);
      projectProgress.delete(token);
    });
    res.write('data: ' + JSON.stringify({ token }) + '\n\n');
  });

  app.get('/api/projects/:id/export', async (req, res) => {
    const report = projectProgress.get(req.query.progress);
    const project = appState.projects.find((item) => item.id === req.params.id);
    if (!project) return res.status(404).json({ error: '项目不存在' });
    const { roots, repos, modelIds } = sanitizeProjectSources(project.sources);
    const rootKeys = new Set(roots);
    const repoIds = new Set(repos);
    const directIds = new Set(modelIds);
    try {
      const catalog = favoriteCatalog();
      const selected = catalog.filter(({ model }) => {
        if (directIds.has(model.id)) return true;
        if (model.source === 'github' && model.githubRepoId) return repoIds.has(model.githubRepoId);
        const firstFolder = model.relDir?.split('/').find(Boolean);
        const rootKey = firstFolder && ['models', 'uploads'].includes(model.rootKey)
          ? `${model.rootKey}/${firstFolder}` : model.rootKey;
        return rootKeys.has(rootKey);
      });
      const iconFile = findProjectIconFile(project.id);
      let icon;
      if (iconFile) {
        if (iconFile.stat.size > maxProjectIconBytes) throw new Error('项目图标超过 2 MB');
        const data = fs.readFileSync(iconFile.filePath);
        if (!isThumbnail(data, iconFile.ext)) throw new Error('项目图标格式无效');
        icon = { data, ext: iconFile.ext };
      }
      const entries = await collectBackupEntries(catalog, selected, maxProjectArchiveBytes, icon?.data.length, report);
      // Re-export restored projects without the internal upload storage directory.
      for (const entry of entries) {
        const prefix = entry.importPrefix;
        if (!prefix || ![...entry.files.keys()].every(name => name.startsWith(prefix))) continue;
        entry.entryPath = entry.entryPath.slice(prefix.length);
        entry.atlasPath = entry.atlasPath?.slice(prefix.length);
        entry.files = new Map([...entry.files].map(([name, data]) => [name.slice(prefix.length), data]));
      }
      const { archive, thumbnailCount } = await createProjectBackup(entries, { name: project.name, shortLabel: project.shortLabel, icon }, report);
      res.set({
        'Cache-Control': 'no-store',
        'X-Project-Model-Count': entries.length,
        'X-Project-Thumbnails': thumbnailCount,
      });
      return res.attachment('AssetViewer-project.zip').send(archive);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
  });

  app.post('/api/projects/import', express.raw({ type: 'application/zip', limit: maxProjectArchiveBytes }), (req, res) => {
    const id = `proj-${randomUUID().slice(0, 12)}`;
    try {
      const report = projectProgress.get(req.query.progress);
      const { entries, project: { name, shortLabel, icon } } = readProjectBackup(req.body, report);
      const restoredPaths = importFavoriteAssets(entries, report);
      report?.('正在恢复缩略图和项目图标');
      const restored = new Set();
      for (const { key, thumbnail } of entries) {
        const model = findRestoredModel(restoredPaths.get(key));
        if (!model) throw new Error('无法找到导入的模型');
        restored.add(model.id);
        if (thumbnail && !findThumbFile(model.id)) writeModelThumbnail(safeThumbId(model.id), thumbnail.ext, thumbnail.data);
      }
      if (icon) fs.writeFileSync(path.join(PROJECT_ICONS_DIR, `${id}.${icon.ext}`), icon.data, { flag: 'wx' });
      const project = {
        id, name, shortLabel, order: appState.projects.length,
        sources: { roots: [], repos: [], modelIds: [...restored] },
      };
      const nextState = {
        ...appState,
        projects: [...appState.projects, project],
        hiddenModels: appState.hiddenModels.filter((modelId) => !restored.has(modelId)),
      };
      saveState(nextState);
      appState = nextState;
      return res.json({ project: sanitizeProjectForClient(project), projects: listPublicProjects(), models: listPublicModels() });
    } catch (error) {
      deleteProjectIcons(id);
      return res.status(400).json({ error: error.message });
    }
  });

  app.get('/api/favorites/export', async (req, res) => {
    const format = req.query.format;
    if (format !== 'filenames' && format !== 'paths') return res.status(400).json({ error: '无效的收藏导出格式' });
    const favorites = new Set(appState.favorites);
    try {
      const catalog = favoriteCatalog();
      const entries = await collectBackupEntries(catalog, catalog.filter(({ model }) => favorites.has(model.id)), maxArchiveBytes);
      if (!entries.length) return res.status(404).json({ error: 'exportFavoritesEmpty' });
      const { archive, thumbnailCount } = createFavoritesBackup(entries, format);
      res.set({ 'Cache-Control': 'no-store', 'X-Favorites-Count': entries.length, 'X-Favorites-Thumbnails': thumbnailCount });
      return res.attachment(`AssetViewer-favorites-${format}.zip`).send(archive);
    } catch (error) {
      return res.status(500).json({ error: error.message });
    }
  });

  app.post('/api/favorites/import', express.raw({ type: 'application/zip', limit: maxArchiveBytes }), (req, res) => {
    let entries;
    let restoredPaths;
    try {
      entries = readFavoritesBackup(req.body);
      restoredPaths = importFavoriteAssets(entries);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    const exact = new Map();
    const portable = new Map();
    for (const item of favoriteCatalog()) {
      exact.set(item.key, item.model);
      if (!item.portableKey) continue;
      if (!portable.has(item.portableKey)) portable.set(item.portableKey, new Map());
      portable.get(item.portableKey).set(item.key, item.model);
    }
    const favorites = new Set(appState.favorites);
    const restored = new Set();
    let thumbnailCount = 0;
    let unmatched = 0;
    try {
      const ordered = [...entries.filter(({ key }) => exact.has(key)), ...entries.filter(({ key }) => !exact.has(key))];
      for (const { key, portableKey, thumbnail } of ordered) {
        const candidates = portable.get(portableKey);
        const restoredPath = restoredPaths.get(key);
        const model = restoredPath
          ? findRestoredModel(restoredPath)
          : exact.get(key) || (candidates?.size === 1 ? candidates.values().next().value : null);
        if (!model || restored.has(model.id)) {
          unmatched++;
          continue;
        }
        if (thumbnail) {
          writeModelThumbnail(safeThumbId(model.id), thumbnail.ext, thumbnail.data);
          thumbnailCount++;
        }
        favorites.add(model.id);
        restored.add(model.id);
      }
      if (restored.size) {
        const nextState = {
          ...appState,
          favorites: [...favorites],
          hiddenModels: appState.hiddenModels.filter((id) => !restored.has(id)),
        };
        saveState(nextState);
        appState = nextState;
      }
      return res.json({ restored: restored.size, thumbnailCount, unmatched, favorites: appState.favorites, models: listPublicModels() });
    } catch (error) {
      return res.status(500).json({ error: error.message });
    }
  });

  // API: Favorites toggle
  app.post('/api/favorites', (req, res) => {
    const { id } = req.body || {};
    if (!id) return res.status(400).json({ error: 'Missing model id' });
    const idx = appState.favorites.indexOf(id);
    let favorited;
    if (idx >= 0) {
      appState.favorites.splice(idx, 1);
      favorited = false;
    } else {
      appState.favorites.push(id);
      favorited = true;
    }
    saveState(appState);
    res.json({ ok: true, favorited, favorites: appState.favorites });
  });

  // API: Mount / unmount custom local directory
  app.post('/api/library-dirs', (req, res) => {
    const dirPath = req.body && typeof req.body.path === 'string' ? req.body.path.trim() : '';
    const label = req.body && typeof req.body.label === 'string' ? req.body.label.trim() : '';
    if (!dirPath) return res.status(400).json({ error: '请输入本地目录绝对路径' });
    const abs = path.resolve(dirPath);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
      return res.status(400).json({ error: `目录不存在或不可访问: ${abs}` });
    }
    if (!appState.customDirs.some((d) => path.resolve(d.path) === abs)) {
      appState.customDirs.push({ path: abs, label: label || path.basename(abs) });
      saveState(appState);
    }
    const models = rescanAllModels();
    res.json({ ok: true, customDirs: appState.customDirs, models });
  });

  app.delete('/api/library-dirs', (req, res) => {
    const dirPath = req.body && typeof req.body.path === 'string' ? req.body.path.trim() : '';
    const abs = path.resolve(dirPath);
    appState.customDirs = appState.customDirs.filter((d) => path.resolve(d.path) !== abs);
    saveState(appState);
    const models = rescanAllModels();
    res.json({ ok: true, customDirs: appState.customDirs, models });
  });

  // --- UnityFS (AssetsStudio) Session & APIs ---
  const unitySession = {
    bundles: [],
    assets: [],
    assetById: new Map(),
    hierarchy: [],
    detectedModels: [],
    nextBundleSeq: 1,
    nextAssetSeq: 1,
  };

  function serializeUnityState() {
    return {
      bundles: unitySession.bundles.map((b) => ({
        id: b.id,
        fileName: b.fileName,
        signature: b.signature,
        formatVersion: b.formatVersion,
        unityRevision: b.unityRevision || b.unityVersion,
        compression: b.compression,
        totalSize: b.totalSize,
        entryCount: b.entries.length,
        assetCount: b.assetCount,
      })),
      assets: unitySession.assets.map((a) => ({
        id: a.id,
        bundleId: a.bundleId,
        bundleName: a.bundleName,
        cabName: a.cabName,
        pathID: a.pathID,
        classID: a.classID,
        className: a.className,
        name: a.name,
        containerPath: a.containerPath,
        subType: a.subType,
        ext: a.ext,
        size: a.size,
        width: a.width || 0,
        height: a.height || 0,
        formatName: a.formatName || null,
        meta: a.meta || null,
      })),
      hierarchy: unitySession.hierarchy,
      detectedModels: unitySession.detectedModels,
    };
  }

  app.get('/api/unityfs/state', (req, res) => {
    res.json({ ok: true, ...serializeUnityState() });
  });

  app.post('/api/unityfs/reset', (req, res) => {
    unitySession.bundles = [];
    unitySession.assets = [];
    unitySession.assetById.clear();
    unitySession.hierarchy = [];
    unitySession.detectedModels = [];
    res.json({ ok: true, ...serializeUnityState() });
  });

  app.post('/api/unityfs/load', (req, res, next) => {
    receiveBundleFiles(req, res, (error) => error ? reportUploadError(error, res, next) : next());
  }, async (req, res) => {
    try {
      const files = req.files || [];
      if (files.length === 0) return res.status(400).json({ error: '未收到任何 Bundle 文件' });

      const errors = [];
      let loadedCount = 0;

      for (const f of files) {
        if (!f.buffer || f.buffer.length < 32) continue;
        try {
          const parsed = await parseUnityFS(f.buffer, f.originalname);
          const bundleId = `b${unitySession.nextBundleSeq++}`;
          const bundleAssets = [];

          for (const a of parsed.assets) {
            const assetId = `a${unitySession.nextAssetSeq++}`;
            const enriched = {
              ...a,
              id: assetId,
              bundleId,
              bundleName: f.originalname,
            };
            unitySession.assets.push(enriched);
            unitySession.assetById.set(assetId, enriched);
            bundleAssets.push(enriched);
          }

          unitySession.bundles.push({
            id: bundleId,
            fileName: f.originalname,
            signature: parsed.signature,
            formatVersion: parsed.formatVersion,
            unityVersion: parsed.unityVersion,
            unityRevision: parsed.unityRevision,
            compression: parsed.compression,
            totalSize: parsed.totalSize,
            entries: parsed.entries,
            assetCount: bundleAssets.length,
          });

          if (parsed.hierarchy && parsed.hierarchy.length > 0) {
            unitySession.hierarchy.push({
              id: `root-${bundleId}`,
              name: f.originalname,
              isBundleRoot: true,
              children: parsed.hierarchy,
            });
          }
          loadedCount += 1;
        } catch (err) {
          errors.push(`${f.originalname}: ${err.message}`);
        }
      }

      if (loadedCount === 0 && errors.length > 0) {
        return res.status(400).json({ error: errors[0], errors });
      }

      unitySession.detectedModels = detectModelsFromAssets(unitySession.assets);
      return res.json({
        ok: true,
        loadedCount,
        errors,
        ...serializeUnityState(),
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'UnityFS 解析失败' });
    }
  });

  app.get('/api/unityfs/asset/:id/preview', (req, res) => {
    const asset = unitySession.assetById.get(req.params.id);
    if (!asset) return res.status(404).json({ error: '资产不存在' });

    if (asset.className === 'Texture2D') {
      const png = asset.getPng();
      if (!png) {
        return res.status(422).json({
          error: `暂不支持解码该贴图格式: ${asset.formatName} (${asset.width}x${asset.height})`,
          formatName: asset.formatName,
          width: asset.width,
          height: asset.height,
        });
      }
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(png);
    }

    if (asset.className === 'TextAsset') {
      const isText = !['live2d-moc3', 'spine-skel', 'binary'].includes(asset.subType);
      if (isText) {
        return res.json({
          kind: asset.subType.includes('json') ? 'json' : 'text',
          name: asset.name,
          subType: asset.subType,
          size: asset.size,
          text: asset.rawBytes.toString('utf8').slice(0, 200000),
        });
      }
      const hexPreview = asset.rawBytes.subarray(0, 256).toString('hex').replace(/(.{2})/g, '$1 ').trim();
      return res.json({
        kind: 'binary',
        name: asset.name,
        subType: asset.subType,
        size: asset.size,
        hexPreview,
      });
    }

    return res.json({
      kind: 'meta',
      name: asset.name,
      className: asset.className,
      pathID: asset.pathID,
      containerPath: asset.containerPath,
      size: asset.size,
      meta: asset.meta || null,
    });
  });

  app.get('/api/unityfs/asset/:id/download', (req, res) => {
    const asset = unitySession.assetById.get(req.params.id);
    if (!asset) return res.status(404).json({ error: '资产不存在' });

    let buf = asset.rawBytes;
    let fileName = sanitizeSeg(asset.name);
    if (asset.className === 'Texture2D') {
      const png = asset.getPng();
      if (png) {
        buf = png;
        if (!fileName.toLowerCase().endsWith('.png')) fileName += '.png';
        res.setHeader('Content-Type', 'image/png');
      } else {
        buf = asset.imageData || asset.rawBytes;
        fileName += `.${asset.formatName || 'bin'}`;
        res.setHeader('Content-Type', 'application/octet-stream');
      }
    } else {
      if (!fileName.includes('.') && asset.ext) fileName += asset.ext;
      res.setHeader('Content-Type', 'application/octet-stream');
    }

    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    return res.send(buf);
  });

  app.post('/api/unityfs/import', (req, res) => {
    try {
      const { detectedId } = req.body || {};
      const detected = unitySession.detectedModels.find((d) => d.id === detectedId);
      if (!detected) return res.status(404).json({ error: '未找到对应的模型识别结果' });

      const beforeIds = new Set(modelCache.map((m) => m.id));
      const files = buildModelFiles(detected, unitySession.assetById);
      const stamp = Date.now().toString(36);
      const folderName = `${sanitizeSeg(detected.name)}_ufs_${stamp}`;
      const targetDir = path.join(UPLOADS_DIR, folderName);
      writeModelFilesToDir(files, targetDir);

      const models = rescanAllModels();
      const added = models.filter((m) => !beforeIds.has(m.id));
      return res.json({
        ok: true,
        added,
        models,
        exportedFiles: files.map((f) => f.relPath),
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || '模型组装导入失败' });
    }
  });

  app.get('/api/unityfs/export-zip', (req, res) => {
    try {
      const detectedId = req.query.detectedId;
      let zipBuf;
      let fileName;

      if (detectedId) {
        const detected = unitySession.detectedModels.find((d) => d.id === detectedId);
        if (!detected) return res.status(404).json({ error: '未找到指定模型' });
        const files = buildModelFiles(detected, unitySession.assetById);
        zipBuf = buildZipBufferFromFiles(files);
        fileName = `${sanitizeSeg(detected.name)}.zip`;
      } else {
        if (unitySession.assets.length === 0) {
          return res.status(400).json({ error: '当前没有已解析的 UnityFS 资源' });
        }
        zipBuf = buildAllAssetsZip(unitySession.assets);
        fileName = `unityfs_extracted_${Date.now()}.zip`;
      }

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`);
      return res.send(zipBuf);
    } catch (err) {
      return res.status(500).json({ error: err.message || 'ZIP 导出失败' });
    }
  });

  return { app, rescanAllModels, getModelCount: () => modelCache.length };
}

function startServer(options = {}) {
  const port = typeof options.port === 'number' ? options.port : configuredPort();
  const host = options.host || '127.0.0.1';
  const instance = createApp(options);

  return new Promise((resolve, reject) => {
    const server = instance.app.listen(port, host, () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      resolve({
        server,
        port: actualPort,
        url: `http://${host}:${actualPort}`,
        modelCount: instance.getModelCount(),
      });
    });
    server.on('error', reject);
  });
}

if (require.main === module) {
  startServer(getWebConfig())
    .then(({ url, modelCount }) => {
      console.log(`AssetViewer server running at ${url}`);
      console.log(`Discovered ${modelCount} local model(s) in ./models`);
    })
    .catch((err) => {
      console.error('Failed to start AssetViewer:', err);
      process.exit(1);
    });
}

module.exports = { createApp, getWebConfig, startServer };
