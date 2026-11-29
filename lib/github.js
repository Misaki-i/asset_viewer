const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function maskToken(token) {
  if (!token || typeof token !== 'string') return '';
  if (token.length <= 10) return '••••••';
  return `${token.slice(0, 6)}••••${token.slice(-4)}`;
}

/**
 * Parse owner, repo, optional branch & subPath from either:
 *  - "owner/repo"
 *  - "https://github.com/owner/repo"
 *  - "https://github.com/owner/repo.git"
 *  - "https://github.com/owner/repo/tree/main/some/subdir"
 */
function parseRepoInput(rawRepo, branchInput = '', subPathInput = '') {
  const input = String(rawRepo || '').trim();
  if (!input) throw new Error('请输入 GitHub 仓库名（如 owner/repo）或完整 URL');

  let owner = '';
  let repo = '';
  let branch = String(branchInput || '').trim();
  let subPath = String(subPathInput || '').trim().replace(/^\/+|\/+$/g, '');

  const treeMatch = input.match(/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/tree\/([^/\s]+)(?:\/(.*))?$/i);
  const urlMatch = input.match(/github\.com[:/]([^/\s]+)\/([^/\s#?]+?)(?:\.git)?\/?$/i);
  const shortMatch = input.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/);

  if (treeMatch) {
    owner = treeMatch[1];
    repo = treeMatch[2];
    if (!branch) branch = decodeURIComponent(treeMatch[3]);
    if (!subPath && treeMatch[4]) subPath = decodeURIComponent(treeMatch[4]).replace(/^\/+|\/+$/g, '');
  } else if (urlMatch) {
    owner = urlMatch[1];
    repo = urlMatch[2];
  } else if (shortMatch) {
    owner = shortMatch[1];
    repo = shortMatch[2];
  } else {
    throw new Error('仓库格式无效，请输入 "owner/repo" 或 GitHub 仓库 URL');
  }

  return { owner, repo, branch, subPath };
}

function encodePathSegments(relPosixPath) {
  return relPosixPath
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/');
}

function makeGhModelId(repoId, relEntryPath) {
  return 'gh-' + crypto.createHash('sha1').update(`${repoId}:${relEntryPath}`).digest('hex').slice(0, 10);
}

function ghHeaders(token, accept = 'application/vnd.github+json') {
  const headers = {
    'User-Agent': 'AssetViewer/1.0',
    Accept: accept,
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

/**
 * Scan a GitHub (private or public) repo recursively via Git Trees API
 * and discover Live2D and Spine models.
 */
async function scanGitHubRepo(repoConfig) {
  const { id, owner, repo, token } = repoConfig;
  let branch = (repoConfig.branch || '').trim();
  const subPath = (repoConfig.subPath || '').trim().replace(/^\/+|\/+$/g, '');

  // 1. Validate access & resolve default branch if omitted
  const repoMetaRes = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
    headers: ghHeaders(token),
    signal: AbortSignal.timeout(20000),
  });

  if (repoMetaRes.status === 401) {
    throw new Error('GitHub Token 无效或已过期（401 Unauthorized）');
  }
  if (repoMetaRes.status === 403) {
    throw new Error('GitHub Token 权限不足或触发速率限制（403 Forbidden）');
  }
  if (repoMetaRes.status === 404) {
    throw new Error(`找不到仓库 ${owner}/${repo}，请确认仓库名正确且 Token 具备该私有仓库的只读权限`);
  }
  if (!repoMetaRes.ok) {
    throw new Error(`GitHub API 请求失败 (HTTP ${repoMetaRes.status})`);
  }

  const repoMeta = await repoMetaRes.json();
  if (!branch) {
    branch = repoMeta.default_branch || 'main';
  }

  // 2. Fetch recursive git tree
  const treeUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`;
  const treeRes = await fetch(treeUrl, {
    headers: ghHeaders(token),
    signal: AbortSignal.timeout(30000),
  });
  if (!treeRes.ok) {
    throw new Error(`无法读取分支 "${branch}" 的目录树 (HTTP ${treeRes.status})`);
  }
  const treeData = await treeRes.json();
  const blobs = Array.isArray(treeData.tree)
    ? treeData.tree.filter((item) => item && item.type === 'blob' && typeof item.path === 'string')
    : [];

  // Group files by directory
  const dirMap = new Map(); // dirPath -> [{ name, path, size }]
  const prefixWithSlash = subPath ? `${subPath}/` : '';

  for (const item of blobs) {
    const p = item.path;
    if (subPath && p !== subPath && !p.startsWith(prefixWithSlash)) continue;
    const slashIdx = p.lastIndexOf('/');
    const dir = slashIdx >= 0 ? p.slice(0, slashIdx) : '';
    const name = slashIdx >= 0 ? p.slice(slashIdx + 1) : p;
    if (name.startsWith('.')) continue;
    if (!dirMap.has(dir)) dirMap.set(dir, []);
    dirMap.get(dir).push({ name, path: p, size: item.size || 0 });
  }

  const toGhUrl = (relPath) => `/gh-raw/${encodeURIComponent(id)}/${encodePathSegments(relPath)}`;
  const models = [];
  const repoLabel = repoConfig.label || `${owner}/${repo}`;

  for (const [dir, files] of dirMap.entries()) {
    const dirParts = dir ? dir.split('/').filter(Boolean) : [];
    const folderName = dirParts[dirParts.length - 1] || repo;
    const pngFiles = files.filter((f) => /\.(png|webp|jpg|jpeg)$/i.test(f.name));
    const pickThumb = () => {
      // Only use small preview/icon images (< 180 KB) for GitHub thumbnails to avoid downloading multi-MB texture atlases for list rows
      const smallPreferred = pngFiles.find((f) => /^(preview|icon|thumb|thumbnail|cover)\./i.test(f.name) && (f.size || 0) <= 180 * 1024);
      return smallPreferred ? toGhUrl(smallPreferred.path) : null;
    };

    // Build sibling file tree metadata for "模型文件结构" inspector
    const allDirFiles = [];
    const dirPrefix = dir ? `${dir}/` : '';
    for (const item of blobs) {
      if (dirPrefix && !item.path.startsWith(dirPrefix)) continue;
      if (!dirPrefix && item.path.includes('/')) continue;
      const relToModel = dirPrefix ? item.path.slice(dirPrefix.length) : item.path;
      const fName = relToModel.split('/').pop();
      if (fName.startsWith('.')) continue;
      const ext = path.extname(fName).toLowerCase();
      let kind = 'other';
      if (['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) kind = 'image';
      else if (ext === '.json') kind = 'json';
      else if (['.moc', '.moc3', '.skel'].includes(ext)) kind = 'binary';
      else if (['.atlas', '.txt'].includes(ext)) kind = 'text';
      else if (['.wav', '.mp3', '.ogg'].includes(ext)) kind = 'audio';
      allDirFiles.push({
        name: fName,
        relPath: relToModel,
        size: item.size || 0,
        ext,
        kind,
        url: toGhUrl(item.path),
      });
    }

    // 1. Live2D Cubism 3/4/5 (*.model3.json)
    for (const f of files) {
      if (f.name.toLowerCase().endsWith('.model3.json')) {
        const base = f.name.replace(/\.model3\.json$/i, '');
        const isGeneric = /^(model|character|char|live2d)$/i.test(base);
        const displayName = (isGeneric || !base) && dirParts.length > 0
          ? dirParts.slice(-2).join(' / ')
          : (base || folderName);

        models.push({
          id: makeGhModelId(id, f.path),
          name: displayName,
          engine: 'live2d',
          format: 'Live2D Cubism 4',
          cubismVersion: 4,
          source: 'github',
          githubRepoId: id,
          rootLabel: `GitHub · ${repoLabel}`,
          deletable: false,
          relDir: dir || repo,
          relPath: f.path,
          entryUrl: toGhUrl(f.path),
          previewUrl: pickThumb(),
          filesManifest: allDirFiles,
          meta: { fileCount: allDirFiles.length },
        });
      }
    }

    // 2. Live2D Cubism 2.1 (*.model.json)
    for (const f of files) {
      const lower = f.name.toLowerCase();
      if (lower.endsWith('.model.json') || lower === 'model.json') {
        const hasMoc = files.some((x) => x.name.toLowerCase().endsWith('.moc'));
        if (!hasMoc) continue;
        const base = f.name.replace(/\.?model\.json$/i, '');
        const displayName = (!base || /^model$/i.test(base)) && dirParts.length > 0
          ? dirParts.slice(-2).join(' / ')
          : (base || folderName);

        models.push({
          id: makeGhModelId(id, f.path),
          name: displayName,
          engine: 'live2d',
          format: 'Live2D Cubism 2',
          cubismVersion: 2,
          source: 'github',
          githubRepoId: id,
          rootLabel: `GitHub · ${repoLabel}`,
          deletable: false,
          relDir: dir || repo,
          relPath: f.path,
          entryUrl: toGhUrl(f.path),
          previewUrl: pickThumb(),
          filesManifest: allDirFiles,
          meta: { fileCount: allDirFiles.length },
        });
      }
    }

    // 3. Spine (*.atlas / *.atlas.txt paired with *.skel or *.json)
    const atlasFiles = files.filter((f) => /\.atlas(\.txt)?$/i.test(f.name));
    if (atlasFiles.length > 0) {
      const skelFiles = files.filter((f) => /\.skel(\.bytes)?$/i.test(f.name));
      const jsonFiles = files.filter(
        (f) =>
          f.name.toLowerCase().endsWith('.json') &&
          !/\.(model3?|physics3|pose3|cdi3|exp3|motion3|cfg)\.json$/i.test(f.name)
      );
      const usedPairs = new Set();

      for (const atlasFile of atlasFiles) {
        const atlasBase = atlasFile.name.replace(/\.atlas(\.txt)?$/i, '').toLowerCase();
        let matchedSkel = skelFiles.find((s) => s.name.replace(/\.skel(\.bytes)?$/i, '').toLowerCase() === atlasBase);
        let matchedJson = jsonFiles.find((j) => j.name.replace(/\.json$/i, '').toLowerCase() === atlasBase);

        if (!matchedSkel && !matchedJson) {
          const prefix = atlasBase.replace(/[-_](pma|ess|pro|hd|sd)$/i, '');
          matchedSkel = skelFiles.find((s) => s.name.toLowerCase().startsWith(prefix));
          matchedJson = jsonFiles.find((j) => j.name.toLowerCase().startsWith(prefix));
        }
        if (!matchedSkel && !matchedJson && atlasFiles.length === 1) {
          if (skelFiles.length === 1) matchedSkel = skelFiles[0];
          else if (jsonFiles.length === 1) matchedJson = jsonFiles[0];
        }

        const primary = matchedSkel || matchedJson;
        if (!primary) continue;
        const pairKey = `${atlasFile.path}|${primary.path}`;
        if (usedPairs.has(pairKey)) continue;
        usedPairs.add(pairKey);

        const isBinary = Boolean(matchedSkel && primary === matchedSkel);
        const rawBase = primary.name.replace(/\.(json|skel(\.bytes)?)$/i, '');
        const isGeneric = /^(skeleton|model|spine|character|char|export)$/i.test(rawBase);
        const displayName = isGeneric && dirParts.length > 0
          ? dirParts.slice(-2).join(' / ')
          : (rawBase || folderName);

        models.push({
          id: makeGhModelId(id, pairKey),
          name: displayName,
          engine: 'spine',
          format: isBinary ? 'Spine (GitHub)' : 'Spine JSON (GitHub)',
          spineVersion: 'auto',
          spineMinor: '4.2',
          spineVersionAuto: true,
          isBinary,
          source: 'github',
          githubRepoId: id,
          rootLabel: `GitHub · ${repoLabel}`,
          deletable: false,
          relDir: dir || repo,
          relPath: primary.path,
          entryUrl: toGhUrl(primary.path),
          atlasUrl: toGhUrl(atlasFile.path),
          previewUrl: pickThumb(),
          filesManifest: allDirFiles,
          meta: {
            binary: isBinary,
            atlas: atlasFile.name,
            fileCount: allDirFiles.length,
          },
        });
      }
    }
  }

  models.sort((a, b) => a.name.localeCompare(b.name));

  return {
    resolvedBranch: branch,
    isPrivate: Boolean(repoMeta.private),
    truncated: Boolean(treeData.truncated),
    totalFiles: blobs.length,
    models,
  };
}

// Deduplicate concurrent upstream downloads for the exact same file
const inFlightDownloads = new Map();

/**
 * Fetch a single file from a GitHub repo with local disk caching & in-flight deduplication.
 */
async function fetchGitHubFileCached(repoConfig, relFilePath, cacheRootDir, bypassCache = false) {
  const cleanRel = String(relFilePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleanRel || cleanRel.includes('..')) {
    throw new Error('非法的 GitHub 文件路径');
  }

  const repoCacheDir = path.resolve(cacheRootDir, repoConfig.id);
  const absCacheFile = path.resolve(repoCacheDir, cleanRel);
  if (!absCacheFile.startsWith(repoCacheDir + path.sep)) {
    throw new Error('非法的缓存路径');
  }

  if (!bypassCache && fs.existsSync(absCacheFile) && fs.statSync(absCacheFile).isFile()) {
    return {
      filePath: absCacheFile,
      fromCache: true,
    };
  }

  const flightKey = `${repoConfig.id}:${cleanRel}`;
  if (!bypassCache && inFlightDownloads.has(flightKey)) {
    return inFlightDownloads.get(flightKey);
  }

  const downloadPromise = (async () => {
    const branch = repoConfig.branch || 'main';
    const encodedPath = encodePathSegments(cleanRel);
    const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(repoConfig.owner)}/${encodeURIComponent(repoConfig.repo)}/${encodeURIComponent(branch)}/${encodedPath}`;

    let res = await fetch(rawUrl, {
      headers: ghHeaders(repoConfig.token, '*/*'),
      redirect: 'follow',
      signal: AbortSignal.timeout(60000),
    });

    // Fallback to GitHub Contents API raw media type if raw.githubusercontent fails
    if (!res.ok) {
      const apiUrl = `https://api.github.com/repos/${encodeURIComponent(repoConfig.owner)}/${encodeURIComponent(repoConfig.repo)}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`;
      res = await fetch(apiUrl, {
        headers: ghHeaders(repoConfig.token, 'application/vnd.github.raw+json'),
        redirect: 'follow',
        signal: AbortSignal.timeout(60000),
      });
    }

    if (!res.ok) {
      throw new Error(`拉取 GitHub 文件失败 (${res.status}): ${cleanRel}`);
    }

    const buf = Buffer.from(await res.arrayBuffer());
    fs.mkdirSync(path.dirname(absCacheFile), { recursive: true });
    const tmpFile = `${absCacheFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpFile, buf);
    fs.renameSync(tmpFile, absCacheFile);

    return {
      filePath: absCacheFile,
      fromCache: false,
    };
  })();

  inFlightDownloads.set(flightKey, downloadPromise);
  try {
    return await downloadPromise;
  } finally {
    inFlightDownloads.delete(flightKey);
  }
}

function getCacheStats(cacheRootDir) {
  let fileCount = 0;
  let totalBytes = 0;
  if (!fs.existsSync(cacheRootDir)) return { fileCount, totalBytes };

  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && !ent.name.endsWith('.tmp')) {
        fileCount += 1;
        try { totalBytes += fs.statSync(full).size; } catch { /* ignore */ }
      }
    }
  }
  walk(cacheRootDir);
  return { fileCount, totalBytes };
}

function clearCache(cacheRootDir, repoId = null) {
  if (!fs.existsSync(cacheRootDir)) return;
  if (repoId) {
    const target = path.resolve(cacheRootDir, repoId);
    if (target.startsWith(path.resolve(cacheRootDir) + path.sep)) {
      fs.rmSync(target, { recursive: true, force: true });
    }
    return;
  }
  fs.rmSync(cacheRootDir, { recursive: true, force: true });
  fs.mkdirSync(cacheRootDir, { recursive: true });
}

function isGitHubModelCached(model, cacheRootDir) {
  if (!model || model.source !== 'github' || !model.githubRepoId || !model.relPath) return false;
  const repoDir = path.resolve(cacheRootDir, model.githubRepoId);
  const entryAbs = path.resolve(repoDir, model.relPath);
  if (!entryAbs.startsWith(repoDir + path.sep)) return false;
  if (!fs.existsSync(entryAbs)) return false;
  if (model.engine === 'spine' && model.meta && model.meta.atlas) {
    const dirPrefix = model.relDir && model.relDir !== model.githubRepoId ? `${model.relDir}/` : '';
    const atlasRel = `${dirPrefix}${model.meta.atlas}`.replace(/^\/+/, '');
    const atlasAbs = path.resolve(repoDir, atlasRel);
    if (atlasAbs.startsWith(repoDir + path.sep) && !fs.existsSync(atlasAbs)) {
      return false;
    }
  }
  return true;
}

module.exports = {
  maskToken,
  parseRepoInput,
  scanGitHubRepo,
  fetchGitHubFileCached,
  getCacheStats,
  clearCache,
  isGitHubModelCached,
};
