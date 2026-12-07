const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const IGNORED_DIRS = new Set(['.git', 'node_modules', '__MACOSX', '.DS_Store']);

function makeModelId(rootKey, relEntryPath) {
  return crypto
    .createHash('sha1')
    .update(`${rootKey}:${relEntryPath}`)
    .digest('hex')
    .slice(0, 12);
}

function safeReadJson(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function detectSpineVersionFromBinary(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(128);
    const bytesRead = fs.readSync(fd, buf, 0, 128, 0);
    fs.closeSync(fd);
    const text = buf.subarray(0, bytesRead).toString('latin1');
    const exact = text.match(/([34]\.\d+\.\d+)/);
    if (exact) return exact[1];
    const minor = text.match(/([34]\.\d+)/);
    return minor ? minor[1] : null;
  } catch {
    return null;
  }
}

function detectSpineInfoFromJson(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const stat = fs.fstatSync(fd);
    // Read header chunk first; if file is small enough (< 8MB), parse full JSON for metadata
    if (stat.size <= 8 * 1024 * 1024) {
      fs.closeSync(fd);
      const data = safeReadJson(filePath);
      if (!data || typeof data !== 'object' || !data.skeleton) return null;
      const version = typeof data.skeleton.spine === 'string' ? data.skeleton.spine : null;
      const animations = data.animations && typeof data.animations === 'object'
        ? Object.keys(data.animations)
        : [];
      let skins = [];
      if (Array.isArray(data.skins)) {
        skins = data.skins.map((s) => s && s.name).filter(Boolean);
      } else if (data.skins && typeof data.skins === 'object') {
        skins = Object.keys(data.skins);
      }
      return {
        version,
        width: data.skeleton.width || 0,
        height: data.skeleton.height || 0,
        animationsCount: animations.length,
        skinsCount: skins.length,
      };
    }
    const buf = Buffer.alloc(1024);
    const bytesRead = fs.readSync(fd, buf, 0, 1024, 0);
    fs.closeSync(fd);
    const head = buf.subarray(0, bytesRead).toString('utf8');
    if (!head.includes('"skeleton"')) return null;
    const match = head.match(/"spine"\s*:\s*"([^"]+)"/);
    return {
      version: match ? match[1] : null,
      width: 0,
      height: 0,
      animationsCount: 0,
      skinsCount: 0,
    };
  } catch {
    return null;
  }
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function encodeAssetPath(rootKey, relPosixPath) {
  const encoded = relPosixPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `/assets/${encodeURIComponent(rootKey)}/${encoded}`;
}

function findPreviewImage(dirPath, rootDir, rootKey, fallbackRelTexture) {
  const candidates = ['preview.png', 'preview.jpg', 'preview.webp', 'icon.png', 'thumb.png', 'thumbnail.png', 'cover.png'];
  for (const name of candidates) {
    const full = path.join(dirPath, name);
    if (fs.existsSync(full)) {
      const rel = toPosix(path.relative(rootDir, full));
      return encodeAssetPath(rootKey, rel);
    }
  }
  if (fallbackRelTexture) {
    const texFull = path.resolve(dirPath, fallbackRelTexture);
    if (fs.existsSync(texFull) && texFull.startsWith(path.resolve(rootDir))) {
      const rel = toPosix(path.relative(rootDir, texFull));
      return encodeAssetPath(rootKey, rel);
    }
  }
  return null;
}

function parseAtlasFirstImage(atlasPath) {
  try {
    const content = fs.readFileSync(atlasPath, 'utf8');
    const lines = content.split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (/\.(png|webp|jpg|jpeg)$/i.test(line)) {
        return line;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function collectDirStats(dirPath) {
  let fileCount = 0;
  let totalBytes = 0;
  function walk(cur, depth) {
    if (depth > 4) return;
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (IGNORED_DIRS.has(ent.name) || ent.name.startsWith('.')) continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        fileCount += 1;
        try {
          totalBytes += fs.statSync(full).size;
        } catch {
          // ignore
        }
      }
    }
  }
  walk(dirPath, 0);
  return { fileCount, totalBytes };
}

function scanDirectoryRoot(rootKey, rootDir, label, maxDepth = 8) {
  const models = [];
  const absRoot = path.resolve(rootDir);
  if (!fs.existsSync(absRoot)) return models;

  function walk(currentDir, depth, depthLimit) {
    if (depth > depthLimit) return;
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    const files = entries.filter((e) => e.isFile() && !e.name.startsWith('.'));
    const dirs = entries.filter((e) => e.isDirectory() && !IGNORED_DIRS.has(e.name) && !e.name.startsWith('.'));

    const usedSpineFiles = new Set();

    // 1. Live2D Cubism 3/4/5 (*.model3.json)
    for (const f of files) {
      if (f.name.toLowerCase().endsWith('.model3.json')) {
        const fullPath = path.join(currentDir, f.name);
        const json = safeReadJson(fullPath);
        if (!json || !json.FileReferences || !json.FileReferences.Moc) continue;

        const relPath = toPosix(path.relative(absRoot, fullPath));
        const relDir = toPosix(path.relative(absRoot, currentDir));
        const baseName = f.name.replace(/\.model3\.json$/i, '');
        const folderName = path.basename(currentDir);
        const name = baseName && baseName.toLowerCase() !== 'model' ? baseName : folderName;

        const refs = json.FileReferences;
        const textures = Array.isArray(refs.Textures) ? refs.Textures : [];
        const expressions = Array.isArray(refs.Expressions) ? refs.Expressions : [];
        const motionGroups = refs.Motions && typeof refs.Motions === 'object' ? refs.Motions : {};
        let motionCount = 0;
        for (const key of Object.keys(motionGroups)) {
          if (Array.isArray(motionGroups[key])) motionCount += motionGroups[key].length;
        }
        const hitAreas = Array.isArray(json.HitAreas) ? json.HitAreas.map((h) => h.Name || h.Id).filter(Boolean) : [];
        const stats = collectDirStats(currentDir);

        models.push({
          id: makeModelId(rootKey, relPath),
          name,
          engine: 'live2d',
          format: 'Live2D Cubism 4',
          cubismVersion: 4,
          rootKey,
          rootLabel: label,
          source: rootKey === 'samples' ? 'sample' : rootKey === 'uploads' ? 'upload' : 'local',
          deletable: true,
          relDir,
          relPath,
          entryUrl: encodeAssetPath(rootKey, relPath),
          previewUrl: findPreviewImage(currentDir, absRoot, rootKey, textures[0]),
          meta: {
            textures: textures.length,
            motions: motionCount,
            expressions: expressions.length,
            hitAreas,
            hasPhysics: Boolean(refs.Physics),
            hasPose: Boolean(refs.Pose),
            fileCount: stats.fileCount,
            totalBytes: stats.totalBytes,
          },
        });
      }
    }

    // 2. Live2D Cubism 2.1 (*.model.json or model.json)
    for (const f of files) {
      const lower = f.name.toLowerCase();
      if (lower.endsWith('.model.json') || lower === 'model.json') {
        const fullPath = path.join(currentDir, f.name);
        const json = safeReadJson(fullPath);
        if (!json || typeof json.model !== 'string' || !json.model.toLowerCase().endsWith('.moc')) continue;

        const relPath = toPosix(path.relative(absRoot, fullPath));
        const relDir = toPosix(path.relative(absRoot, currentDir));
        const baseName = f.name.replace(/\.?model\.json$/i, '');
        const folderName = path.basename(currentDir);
        const name = baseName || folderName;

        const textures = Array.isArray(json.textures) ? json.textures : [];
        const expressions = Array.isArray(json.expressions) ? json.expressions : [];
        const motionGroups = json.motions && typeof json.motions === 'object' ? json.motions : {};
        let motionCount = 0;
        for (const key of Object.keys(motionGroups)) {
          if (Array.isArray(motionGroups[key])) motionCount += motionGroups[key].length;
        }
        const hitAreas = Array.isArray(json.hit_areas) ? json.hit_areas.map((h) => h.name || h.id).filter(Boolean) : [];
        const stats = collectDirStats(currentDir);

        models.push({
          id: makeModelId(rootKey, relPath),
          name,
          engine: 'live2d',
          format: 'Live2D Cubism 2',
          cubismVersion: 2,
          rootKey,
          rootLabel: label,
          source: rootKey === 'samples' ? 'sample' : rootKey === 'uploads' ? 'upload' : 'local',
          deletable: true,
          relDir,
          relPath,
          entryUrl: encodeAssetPath(rootKey, relPath),
          previewUrl: findPreviewImage(currentDir, absRoot, rootKey, textures[0]),
          meta: {
            textures: textures.length,
            motions: motionCount,
            expressions: expressions.length,
            hitAreas,
            hasPhysics: Boolean(json.physics),
            hasPose: Boolean(json.pose),
            fileCount: stats.fileCount,
            totalBytes: stats.totalBytes,
          },
        });
      }
    }

    // 3. Spine (*.atlas or *.atlas.txt paired with *.skel or *.json)
    const atlasFiles = files.filter((f) => /\.(atlas|atlas\.txt)$/i.test(f.name));
    if (atlasFiles.length > 0) {
      const skelFiles = files.filter((f) => /\.skel(\.bytes)?$/i.test(f.name));
      const jsonFiles = files.filter(
        (f) =>
          f.name.toLowerCase().endsWith('.json') &&
          !f.name.toLowerCase().endsWith('.model3.json') &&
          !f.name.toLowerCase().endsWith('.model.json') &&
          !f.name.toLowerCase().endsWith('.physics3.json') &&
          !f.name.toLowerCase().endsWith('.cdi3.json') &&
          !f.name.toLowerCase().endsWith('.exp3.json') &&
          !f.name.toLowerCase().endsWith('.motion3.json')
      );

      for (const atlasFile of atlasFiles) {
        const atlasBase = atlasFile.name.replace(/\.atlas(\.txt)?$/i, '');
        const atlasBaseLower = atlasBase.toLowerCase();

        // Prefer matching prefix, fallback to single skeleton in directory
        let matchedSkel = skelFiles.find(
          (s) => s.name.replace(/\.skel(\.bytes)?$/i, '').toLowerCase() === atlasBaseLower
        );
        let matchedJson = jsonFiles.find(
          (j) => j.name.replace(/\.json$/i, '').toLowerCase() === atlasBaseLower
        );

        // Also try matching prefix variants like spineboy-pro.json + spineboy-pma.atlas
        if (!matchedSkel && !matchedJson) {
          const prefix = atlasBaseLower.replace(/[-_](pma|ess|pro|hd|sd)$/i, '');
          matchedJson = jsonFiles.find((j) => j.name.toLowerCase().startsWith(prefix));
          matchedSkel = skelFiles.find((s) => s.name.toLowerCase().startsWith(prefix));
        }

        if (!matchedSkel && !matchedJson && atlasFiles.length === 1) {
          matchedJson = jsonFiles.find((j) => detectSpineInfoFromJson(path.join(currentDir, j.name)));
          if (!matchedJson && skelFiles.length === 1) {
            matchedSkel = skelFiles[0];
          }
        }

        const primary = matchedJson || matchedSkel;
        if (!primary) continue;

        const key = `${atlasFile.name}::${primary.name}`;
        if (usedSpineFiles.has(key)) continue;
        usedSpineFiles.add(key);

        const primaryFull = path.join(currentDir, primary.name);
        const atlasFull = path.join(currentDir, atlasFile.name);
        const isBinary = Boolean(matchedSkel && !matchedJson);

        let spineVersion = '4.2';
        let animationsCount = 0;
        let skinsCount = 0;

        if (!isBinary) {
          const info = detectSpineInfoFromJson(primaryFull);
          if (!info) continue;
          if (info.version) spineVersion = info.version;
          animationsCount = info.animationsCount;
          skinsCount = info.skinsCount;
        } else {
          const v = detectSpineVersionFromBinary(primaryFull);
          if (v) spineVersion = v;
        }

        const relPath = toPosix(path.relative(absRoot, primaryFull));
        const relAtlasPath = toPosix(path.relative(absRoot, atlasFull));
        const relDir = toPosix(path.relative(absRoot, currentDir));
        const firstImg = parseAtlasFirstImage(atlasFull);
        const stats = collectDirStats(currentDir);
        const minorVersion = spineVersion.split('.').slice(0, 2).join('.') || '4.2';

        const rawBaseName = primary.name.replace(/\.(json|skel(\.bytes)?)$/i, '');
        const isGenericName = /^(skeleton|model|spine|character|char|export)$/i.test(rawBaseName);
        const relSegments = relDir ? relDir.split('/').filter(Boolean) : [];
        let displayName = rawBaseName || path.basename(currentDir);
        if (isGenericName && relSegments.length > 0) {
          displayName = relSegments.slice(-2).join(' / ');
        }

        models.push({
          id: makeModelId(rootKey, `${relPath}|${relAtlasPath}`),
          name: displayName,
          engine: 'spine',
          format: `Spine ${minorVersion}`,
          spineVersion,
          spineMinor: minorVersion,
          isBinary,
          rootKey,
          rootLabel: label,
          source: rootKey === 'samples' ? 'sample' : rootKey === 'uploads' ? 'upload' : 'local',
          deletable: true,
          relDir,
          relPath,
          entryUrl: encodeAssetPath(rootKey, relPath),
          atlasUrl: encodeAssetPath(rootKey, relAtlasPath),
          previewUrl: findPreviewImage(currentDir, absRoot, rootKey, firstImg),
          meta: {
            animations: animationsCount,
            skins: skinsCount,
            binary: isBinary,
            atlas: atlasFile.name,
            fileCount: stats.fileCount,
            totalBytes: stats.totalBytes,
          },
        });
      }
    }

    for (const d of dirs) {
      const backupRoot = rootKey === 'uploads' && depth === 0 && /^favorites-[a-f0-9]{32}$/.test(d.name);
      walk(path.join(currentDir, d.name), depth + 1, backupRoot ? 32 : depthLimit);
    }
  }

  walk(absRoot, 0, maxDepth);
  return models;
}

function listModelFiles(rootDir, rootKey, relDir) {
  const absRoot = path.resolve(rootDir);
  const absModelDir = path.resolve(absRoot, relDir || '.');
  if (!absModelDir.startsWith(absRoot) || !fs.existsSync(absModelDir)) {
    return [];
  }

  const results = [];
  function walk(cur, depth) {
    if (depth > 5) return;
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const ent of entries) {
      if (IGNORED_DIRS.has(ent.name) || ent.name.startsWith('.')) continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        let size = 0;
        try {
          size = fs.statSync(full).size;
        } catch {
          // ignore
        }
        const relToModel = toPosix(path.relative(absModelDir, full));
        const relToRoot = toPosix(path.relative(absRoot, full));
        const ext = path.extname(ent.name).toLowerCase();
        let kind = 'other';
        if (['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) kind = 'image';
        else if (ext === '.json') kind = 'json';
        else if (['.moc', '.moc3', '.skel'].includes(ext)) kind = 'binary';
        else if (['.atlas', '.txt'].includes(ext)) kind = 'text';
        else if (['.wav', '.mp3', '.ogg'].includes(ext)) kind = 'audio';

        results.push({
          name: ent.name,
          relPath: relToModel,
          size,
          ext,
          kind,
          url: encodeAssetPath(rootKey, relToRoot),
        });
      }
    }
  }
  walk(absModelDir, 0);
  return results;
}

module.exports = {
  scanDirectoryRoot,
  listModelFiles,
  encodeAssetPath,
  toPosix,
};
