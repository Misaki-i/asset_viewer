const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const AdmZip = require('adm-zip');
const { scanDirectoryRoot, listModelFiles } = require('./lib/scanner');
const { validateRemoteUrl, scanRemoteUrl } = require('./lib/remote');
const { parseUnityFS } = require('./lib/unityfs/parser');
const {
  detectModelsFromAssets,
  buildModelFiles,
  writeModelFilesToDir,
  buildZipBufferFromFiles,
  buildAllAssetsZip,
} = require('./lib/unityfs/assembler');

function createApp(options = {}) {
  const ROOT_DIR = options.rootDir || __dirname;
  const PUBLIC_DIR = options.publicDir || path.join(ROOT_DIR, 'public');
  const MODELS_DIR = options.modelsDir || path.join(ROOT_DIR, 'models');
  const SAMPLES_DIR = options.samplesDir || path.join(MODELS_DIR, 'samples');
  const UPLOADS_DIR = options.uploadsDir || path.join(MODELS_DIR, 'uploads');
  const DATA_DIR = options.dataDir || path.join(ROOT_DIR, 'data');
  const STATE_FILE = path.join(DATA_DIR, 'state.json');

  for (const dir of [UPLOADS_DIR, DATA_DIR]) {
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
        };
      }
    } catch {
      // ignore
    }
    return { favorites: [], customDirs: [] };
  }

  function saveState(state) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
  }

  let appState = loadState();
  let modelCache = [];
  let rootMap = new Map();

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
    modelCache = discovered;
    return discovered;
  }

  rescanAllModels();

  const app = express();
  app.use(express.json({ limit: '10mb' }));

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
      const upstream = await fetch(targetUrl, {
        redirect: 'follow',
        headers: { 'User-Agent': 'AssetViewer/1.0' },
      });
      if (!upstream.ok) {
        return res.status(upstream.status).send(`Upstream error ${upstream.status}`);
      }
      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'public, max-age=300');
      const arrayBuffer = await upstream.arrayBuffer();
      return res.send(Buffer.from(arrayBuffer));
    } catch (err) {
      return res.status(502).json({ error: err.message || 'Remote proxy failed' });
    }
  });

  // API: List all scanned models + state
  app.get('/api/models', (req, res) => {
    res.json({
      models: modelCache,
      favorites: appState.favorites,
      customDirs: appState.customDirs,
      stats: {
        total: modelCache.length,
        live2d: modelCache.filter((m) => m.engine === 'live2d').length,
        spine: modelCache.filter((m) => m.engine === 'spine').length,
      },
    });
  });

  // API: Rescan local directories
  app.post('/api/rescan', (req, res) => {
    const models = rescanAllModels();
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

  // API: Model files inspector
  app.get('/api/models/:id/files', (req, res) => {
    const model = modelCache.find((m) => m.id === req.params.id);
    if (!model) return res.status(404).json({ error: 'Model not found' });
    const root = rootMap.get(model.rootKey);
    if (!root) return res.status(404).json({ error: 'Root not found' });
    const files = listModelFiles(root.dir, model.rootKey, model.relDir);
    res.json({ modelId: model.id, relDir: model.relDir, files });
  });

  // API: Delete uploaded model
  app.delete('/api/models/:id', (req, res) => {
    const model = modelCache.find((m) => m.id === req.params.id);
    if (!model) return res.status(404).json({ error: 'Model not found' });
    if (!model.deletable || model.rootKey !== 'uploads') {
      return res.status(403).json({ error: '只能删除通过上传导入的模型' });
    }
    const topFolder = model.relDir.split('/')[0];
    if (!topFolder) return res.status(400).json({ error: '无法定位模型目录' });
    const targetDir = path.resolve(UPLOADS_DIR, topFolder);
    if (!targetDir.startsWith(path.resolve(UPLOADS_DIR) + path.sep)) {
      return res.status(403).json({ error: '非法路径' });
    }
    fs.rmSync(targetDir, { recursive: true, force: true });
    appState.favorites = appState.favorites.filter((fid) => fid !== model.id);
    saveState(appState);
    const models = rescanAllModels();
    res.json({ ok: true, models });
  });

  // API: Upload files / folder / ZIP into local library
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: 250 * 1024 * 1024,
      files: 500,
    },
  });

  function sanitizeSeg(name) {
    return String(name || 'upload')
      .replace(/[<>:"|?*\x00-\x1f]/g, '_')
      .replace(/^\.+$/, '_')
      .trim() || 'upload';
  }

  function safeExtractZip(buffer, destDir) {
    const zip = new AdmZip(buffer);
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

  app.post('/api/upload', upload.array('files'), (req, res) => {
    try {
      const files = req.files || [];
      if (files.length === 0) return res.status(400).json({ error: '未收到任何文件' });

      let relativePaths = [];
      if (req.body && req.body.relativePaths) {
        try {
          relativePaths = JSON.parse(req.body.relativePaths);
        } catch {
          relativePaths = [];
        }
      }

      const beforeIds = new Set(modelCache.map((m) => m.id));
      const stamp = Date.now().toString(36);

      const zipFiles = files.filter((f) => f.originalname.toLowerCase().endsWith('.zip'));
      const otherFiles = files.filter((f) => !f.originalname.toLowerCase().endsWith('.zip'));

      for (const zf of zipFiles) {
        const base = sanitizeSeg(zf.originalname.replace(/\.zip$/i, ''));
        const dest = path.join(UPLOADS_DIR, `${base}_${stamp}`);
        fs.mkdirSync(dest, { recursive: true });
        safeExtractZip(zf.buffer, dest);
      }

      if (otherFiles.length > 0) {
        const firstRel = relativePaths[0] || otherFiles[0].originalname;
        const rootFolder = sanitizeSeg(firstRel.split('/')[0].replace(/\.[^.]+$/, ''));
        const batchDir = path.join(UPLOADS_DIR, `${rootFolder}_${stamp}`);
        fs.mkdirSync(batchDir, { recursive: true });

        otherFiles.forEach((file) => {
          const origIdx = files.indexOf(file);
          const rel = (relativePaths[origIdx] || file.originalname).replace(/\\/g, '/');
          const safeParts = rel.split('/').filter((p) => p && p !== '.' && p !== '..').map(sanitizeSeg);
          const target = path.resolve(batchDir, ...safeParts);
          if (!target.startsWith(path.resolve(batchDir) + path.sep)) return;
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, file.buffer);
        });
      }

      const models = rescanAllModels();
      const added = models.filter((m) => !beforeIds.has(m.id));
      return res.json({ ok: true, added, models });
    } catch (err) {
      return res.status(500).json({ error: err.message || '上传解析失败' });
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

  app.post('/api/unityfs/load', upload.array('files'), async (req, res) => {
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
  const port = typeof options.port === 'number' ? options.port : (Number(process.env.PORT) || 3000);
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
  startServer({
    port: Number(process.env.PORT) || 3000,
    host: process.env.HOST || '127.0.0.1',
  })
    .then(({ url, modelCount }) => {
      console.log(`AssetViewer server running at ${url}`);
      console.log(`Discovered ${modelCount} local model(s) in ./models`);
    })
    .catch((err) => {
      console.error('Failed to start AssetViewer:', err);
      process.exit(1);
    });
}

module.exports = { createApp, startServer };
