const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { httpGet } = require('./net');
const { scanCodeup, fetchCodeupFile } = require('./codeup');
const { scanGitee, fetchGiteeFile } = require('./gitee');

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

class GitHubRateLimitError extends Error {
  constructor(status, retryAt) {
    const localTime = new Date(retryAt).toLocaleString('zh-CN', { hour12: false });
    super(`GitHub 请求已限流（${status}）。请在 ${localTime} 后重试。`);
    this.retryAt = retryAt;
  }
}

const githubCooldowns = new Map();

async function githubGet(url, options) {
  const origin = new URL(url).origin;
  const auth = Object.entries(options.headers).find(([name]) => name.toLowerCase() === 'authorization');
  const credential = auth ? crypto.createHash('sha256').update(auth[1]).digest('hex') : '';
  const key = `${origin}:${credential}`;
  const now = Date.now();
  for (const [scope, limit] of githubCooldowns) {
    if (limit.retryAt <= now) githubCooldowns.delete(scope);
  }
  const cooldown = githubCooldowns.get(key);
  if (cooldown) throw cooldown;

  const response = await httpGet(url, options);
  if (response.status !== 403 && response.status !== 429) return response;
  const remaining = response.headers?.['x-ratelimit-remaining'];
  const retryAfter = response.headers?.['retry-after'];
  const message = response.buffer?.toString('utf8', 0, 4096) || '';
  if (response.status === 403 && remaining !== '0' && retryAfter == null && !/rate[\s-]+limit/i.test(message)) return response;

  const receivedAt = Date.now();
  const resetAt = remaining === '0' ? Number(response.headers?.['x-ratelimit-reset']) * 1000 : 0;
  const retryAfterAt = /^\d+$/.test(retryAfter) ? receivedAt + Number(retryAfter) * 1000 : Date.parse(retryAfter);
  const validTimes = [resetAt, retryAfterAt].filter((time) => time > receivedAt && time <= 8.64e15);
  const retryAt = validTimes.length ? Math.max(...validTimes) : receivedAt + 60000;
  const rateLimit = new GitHubRateLimitError(response.status, Math.max(retryAt, githubCooldowns.get(key)?.retryAt || 0));
  githubCooldowns.set(key, rateLimit);
  throw rateLimit;
}

function githubAccessError(status) {
  const message = status === 401
    ? 'GitHub Token 无效或已过期（401），请重新填写。'
    : 'GitHub 拒绝访问（403）。请检查 Token 的仓库访问范围、Contents 读取权限和组织授权。';
  return Object.assign(new Error(message), { status });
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
  const remote = repoConfig.provider === 'codeup' ? await scanCodeup(repoConfig) : repoConfig.provider === 'gitee' ? await scanGitee(repoConfig) : null;
  const repoMetaRes = remote ? {ok:true, json:()=>remote.repoMeta} : await githubGet(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
    headers: ghHeaders(token),
    connectTimeoutMs: 20000,
  });

  if (repoMetaRes.status === 401 || repoMetaRes.status === 403) throw githubAccessError(repoMetaRes.status);
  if (repoMetaRes.status === 404) {
    throw new Error(`找不到仓库 ${owner}/${repo}，请确认仓库名正确且 Token 具备该私有仓库的只读权限`);
  }
  if (!repoMetaRes.ok) {
    throw new Error(`GitHub API 请求失败 (HTTP ${repoMetaRes.status})`);
  }

  const repoMeta = repoMetaRes.json();
  if (!branch) {
    branch = repoMeta.default_branch || 'main';
  }

  // 2. Fetch recursive git tree
  const treeUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`;
  const treeRes = remote ? {ok:true, json:()=>remote.treeData} : await githubGet(treeUrl, {
    headers: ghHeaders(token),
    connectTimeoutMs: 30000,
    stallTimeoutMs: 45000,
  });
  if (treeRes.status === 401 || treeRes.status === 403) throw githubAccessError(treeRes.status);
  if (!treeRes.ok) {
    throw new Error(`无法读取分支 "${branch}" 的目录树 (HTTP ${treeRes.status})`);
  }
  const treeData = treeRes.json();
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

  const rawBase = remote ? `/gh-raw-v/${remote.revision}` : '/gh-raw';
  const toGhUrl = (relPath) => `${rawBase}/${encodeURIComponent(id)}/${encodePathSegments(relPath)}`;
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
          relAtlasPath: atlasFile.path,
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
  for (const model of models) {
    model.provider = repoConfig.provider || 'github';
    if (remote) { model.rootLabel = `${repoConfig.provider === 'gitee' ? 'Gitee' : 'Codeup'} · ${repoLabel}`; model.previewUrl = null; model.revision = remote.revision; }
  }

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
const cacheGenerations = new Map();

function parseGitLfsPointer(buffer) {
  if (!buffer || buffer.length === 0 || buffer.length > 512) return null;
  const text = buffer.toString('utf8');
  if (!text.startsWith('version https://git-lfs.github.com/spec/v1')) return null;
  const oidMatch = text.match(/oid sha256:([a-f0-9]{64})/i);
  const sizeMatch = text.match(/size (\d+)/i);
  if (!oidMatch || !sizeMatch) return null;
  return {
    oid: oidMatch[1].toLowerCase(),
    size: Number(sizeMatch[1]) || 0,
  };
}

function isCachedFileLfsPointer(absFile) {
  try {
    const st = fs.statSync(absFile);
    if (!st.isFile() || st.size === 0 || st.size > 512) return false;
    return Boolean(parseGitLfsPointer(fs.readFileSync(absFile)));
  } catch {
    return false;
  }
}

async function resolveGitHubLfsBuffer(repoConfig, cleanRel, lfsInfo, emitProgress) {
  const branch = repoConfig.branch || 'main';
  const encodedPath = encodePathSegments(cleanRel);
  const batchUrl = `https://github.com/${encodeURIComponent(repoConfig.owner)}/${encodeURIComponent(repoConfig.repo)}.git/info/lfs/objects/batch`;
  const mediaUrl = `https://media.githubusercontent.com/media/${encodeURIComponent(repoConfig.owner)}/${encodeURIComponent(repoConfig.repo)}/${encodeURIComponent(branch)}/${encodedPath}`;

  let batchErrorMsg = '';

  // 1. Official Git LFS Batch API (supports both public & private repos with PAT)
  try {
    const batchHeaders = {
      Accept: 'application/vnd.git-lfs+json',
      'Content-Type': 'application/vnd.git-lfs+json',
      'User-Agent': 'AssetViewer/1.0',
    };
    if (repoConfig.token) {
      batchHeaders.Authorization = `Basic ${Buffer.from(`x-access-token:${repoConfig.token}`).toString('base64')}`;
    }
    const batchRes = await githubGet(batchUrl, {
      method: 'POST',
      headers: batchHeaders,
      body: JSON.stringify({
        operation: 'download',
        transfers: ['basic'],
        objects: [{ oid: lfsInfo.oid, size: lfsInfo.size }],
      }),
      connectTimeoutMs: 30000,
      stallTimeoutMs: 30000,
    });

    if (batchRes.ok) {
      const payload = batchRes.json();
      const obj = payload && Array.isArray(payload.objects) ? payload.objects[0] : null;
      if (obj && obj.error) {
        batchErrorMsg = obj.error.message || `LFS 错误 (${obj.error.code || 'unknown'})`;
      } else if (obj && obj.actions && obj.actions.download && obj.actions.download.href) {
        const dl = obj.actions.download;
        const dlRes = await githubGet(dl.href, {
          headers: {
            'User-Agent': 'AssetViewer/1.0',
            ...(dl.header || {}),
          },
          connectTimeoutMs: 30000,
          stallTimeoutMs: 60000,
          expectedSize: lfsInfo.size,
          onProgress: emitProgress,
        });
        if (dlRes.ok && !parseGitLfsPointer(dlRes.buffer)) {
          return dlRes.buffer;
        }
        batchErrorMsg = `LFS 对象下载失败 (${dlRes.status})`;
      }
    } else {
      batchErrorMsg = `Git LFS Batch API 返回 ${batchRes.status}`;
    }
  } catch (err) {
    if (err instanceof GitHubRateLimitError) throw err;
    batchErrorMsg = err.message || 'Git LFS Batch API 请求失败';
  }

  // 2. Fallback: media.githubusercontent.com (direct LFS CDN for public repos)
  const mediaHeaders = { 'User-Agent': 'AssetViewer/1.0' };
  if (repoConfig.token && repoConfig.isPrivate !== false) {
    mediaHeaders.Authorization = `Bearer ${repoConfig.token}`;
  }
  const mediaRes = await githubGet(mediaUrl, {
    headers: mediaHeaders,
    connectTimeoutMs: 30000,
    stallTimeoutMs: 60000,
    expectedSize: lfsInfo.size,
    onProgress: emitProgress,
  });
  if (mediaRes.ok && !parseGitLfsPointer(mediaRes.buffer)) {
    return mediaRes.buffer;
  }

  throw new Error(
    `Git LFS 资源拉取失败 (${cleanRel})${batchErrorMsg ? `：${batchErrorMsg}` : ` (HTTP ${mediaRes.status})`}`
  );
}

async function fetchGitHubBlob(repo, encodedPath, options) {
  const slug = `${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`;
  const branch = encodeURIComponent(repo.branch || 'main');
  const rawUrl = `https://raw.githubusercontent.com/${slug}/${branch}/${encodedPath}`;
  const apiUrl = `https://api.github.com/repos/${slug}/contents/${encodedPath}?ref=${branch}`;
  try {
    const raw = await githubGet(rawUrl, { ...options, headers: ghHeaders(repo.isPrivate === false ? '' : repo.token, '*/*') });
    if (raw.ok) return raw.buffer;
  } catch (error) {
    if (error instanceof GitHubRateLimitError) throw error;
  }

  const response = await githubGet(apiUrl, { ...options, headers: ghHeaders(repo.token, 'application/vnd.github.raw+json') });
  if (response.status === 401 || response.status === 403) throw githubAccessError(response.status);
  if (!response.ok) throw new Error(`拉取 GitHub 文件失败 (${response.status}): ${decodeURIComponent(encodedPath)}`);
  return response.buffer;
}

/**
 * Fetch a single file from a GitHub repo with local disk caching, in-flight deduplication,
 * transparent Git LFS pointer resolution, streaming byte progress, and idle-stall timeout protection.
 */
async function fetchGitHubFileCached(repoConfig, relFilePath, cacheRootDir, bypassCache = false, opts = {}) {
  const cacheKey = path.resolve(cacheRootDir);
  const generation = cacheGenerations.get(cacheKey) || 0;
  const ensureCacheCurrent = () => {
    if ((cacheGenerations.get(cacheKey) || 0) !== generation) throw new Error('缓存已清除，本次后台下载已取消');
  };
  const cleanRel = String(relFilePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleanRel || cleanRel.includes('..')) {
    throw new Error('非法的 GitHub 文件路径');
  }

  const repoCacheDir = path.resolve(cacheRootDir, repoConfig.id, ['codeup','gitee'].includes(repoConfig.provider) ? repoConfig.revision : '');
  const absCacheFile = path.resolve(repoCacheDir, cleanRel);
  if (!absCacheFile.startsWith(repoCacheDir + path.sep)) {
    throw new Error('非法的缓存路径');
  }

  if (
    !bypassCache &&
    fs.existsSync(absCacheFile) &&
    fs.statSync(absCacheFile).isFile() &&
    !isCachedFileLfsPointer(absCacheFile)
  ) {
    return {
      filePath: absCacheFile,
      fromCache: true,
    };
  }

  const flightKey = `${repoConfig.id}:${['codeup','gitee'].includes(repoConfig.provider) ? repoConfig.revision : ''}:${cleanRel}`;
  if (!bypassCache && inFlightDownloads.has(flightKey)) {
    const entry = inFlightDownloads.get(flightKey);
    if (opts.onProgress) entry.listeners.add(opts.onProgress);
    try {
      return await entry.promise;
    } finally {
      if (opts.onProgress) entry.listeners.delete(opts.onProgress);
    }
  }

  const listeners = new Set();
  if (opts.onProgress) listeners.add(opts.onProgress);
  const emitProgress = (received, total) => {
    for (const fn of listeners) {
      try { fn(received, total); } catch { /* ignore */ }
    }
  };

  const downloadPromise = (async () => {
    const encodedPath = encodePathSegments(cleanRel);
    const isTextLike = /\.(json|atlas|txt|mtn|xml|csv)$/i.test(cleanRel);
    for (let attempt = 0; attempt < 2; attempt++) {
      ensureCacheCurrent();
      try {
        let buf;
        if (repoConfig.provider === 'codeup') buf = await fetchCodeupFile(repoConfig, cleanRel, emitProgress);
        else if (repoConfig.provider === 'gitee') buf = await fetchGiteeFile(repoConfig, cleanRel, emitProgress);
        else buf = await fetchGitHubBlob(repoConfig, encodedPath, {
          compress: isTextLike,
          connectTimeoutMs: 30000,
          stallTimeoutMs: 45000,
          expectedSize: opts.expectedSize || 0,
          onProgress: emitProgress,
        });

        const lfsInfo = parseGitLfsPointer(buf);
        if (lfsInfo) {
          buf = await resolveGitHubLfsBuffer(repoConfig, cleanRel, lfsInfo, emitProgress);
        }

        ensureCacheCurrent();
        fs.mkdirSync(path.dirname(absCacheFile), { recursive: true });
        const tmpFile = `${absCacheFile}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmpFile, buf);
        fs.renameSync(tmpFile, absCacheFile);

        return {
          filePath: absCacheFile,
          fromCache: false,
        };
      } catch (err) {
        if (attempt > 0 || err instanceof GitHubRateLimitError || err.status === 401 || err.status === 403) throw err;
        await new Promise((r) => setTimeout(r, 400));
      }
    }
  })();

  inFlightDownloads.set(flightKey, { promise: downloadPromise, listeners });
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
  if (!repoId) {
    const key = path.resolve(cacheRootDir);
    cacheGenerations.set(key, (cacheGenerations.get(key) || 0) + 1);
  }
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

function clearModelCache(model, repoModels, cacheRootDir) {
  let removedFiles = 0;
  let freedBytes = 0;
  if (!model || model.source !== 'github' || !model.githubRepoId) {
    return { removedFiles, freedBytes };
  }

  const repoDir = path.resolve(cacheRootDir, model.githubRepoId, ['codeup','gitee'].includes(model.provider) ? model.revision : '');
  if (!fs.existsSync(repoDir)) {
    return { removedFiles, freedBytes };
  }

  const removeFile = (absPath) => {
    const resolved = path.resolve(absPath);
    if (!resolved.startsWith(repoDir + path.sep)) return;
    if (!fs.existsSync(resolved)) return;
    try {
      const st = fs.statSync(resolved);
      if (!st.isFile()) return;
      fs.unlinkSync(resolved);
      removedFiles += 1;
      freedBytes += st.size;
    } catch {
      // ignore
    }
  };

  const removeDirRecursive = (dirPath) => {
    const resolved = path.resolve(dirPath);
    if (!resolved.startsWith(repoDir + path.sep) || !fs.existsSync(resolved)) return;
    const walkCount = (d) => {
      let entries = [];
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const ent of entries) {
        const full = path.join(d, ent.name);
        if (ent.isDirectory()) walkCount(full);
        else if (ent.isFile()) {
          removedFiles += 1;
          try { freedBytes += fs.statSync(full).size; } catch { /* ignore */ }
        }
      }
    };
    walkCount(resolved);
    fs.rmSync(resolved, { recursive: true, force: true });
  };

  const pruneEmptyParents = (startDir) => {
    let cur = path.resolve(startDir);
    while (cur.startsWith(repoDir + path.sep) && cur !== repoDir) {
      try {
        if (fs.existsSync(cur) && fs.readdirSync(cur).length === 0) {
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

  const siblingsInSameDir = (repoModels || []).filter(
    (m) => m.id !== model.id && (m.relDir || '') === (model.relDir || '')
  );

  const dirPrefix = model.relDir && model.relDir !== model.githubRepoId ? `${model.relDir}/` : '';

  if (siblingsInSameDir.length === 0 && model.relDir && model.relDir !== model.githubRepoId) {
    // Dedicated directory for this single model: remove entire cached model folder (including lazy motions)
    const modelDirAbs = path.resolve(repoDir, model.relDir);
    if (modelDirAbs.startsWith(repoDir + path.sep) && fs.existsSync(modelDirAbs)) {
      removeDirRecursive(modelDirAbs);
      pruneEmptyParents(path.dirname(modelDirAbs));
      return { removedFiles, freedBytes };
    }
  }

  // Shared directory (e.g. multiple Spine models in one folder): remove only this model's own files
  const siblingProtected = new Set();
  for (const sib of siblingsInSameDir) {
    if (sib.relPath) siblingProtected.add(path.resolve(repoDir, sib.relPath));
    if (sib.meta && sib.meta.atlas) {
      siblingProtected.add(path.resolve(repoDir, `${dirPrefix}${sib.meta.atlas}`.replace(/^\/+/, '')));
    }
  }

  const entryAbs = model.relPath ? path.resolve(repoDir, model.relPath) : null;
  if (entryAbs) removeFile(entryAbs);

  if (model.meta && model.meta.atlas) {
    const atlasAbs = path.resolve(repoDir, `${dirPrefix}${model.meta.atlas}`.replace(/^\/+/, ''));
    if (!siblingProtected.has(atlasAbs)) removeFile(atlasAbs);
  }

  const entryFileName = model.relPath ? path.basename(model.relPath) : '';
  const entryStem = entryFileName
    .replace(/\.(model3?\.json|skel(\.bytes)?|json)$/i, '')
    .toLowerCase();

  if (Array.isArray(model.filesManifest)) {
    for (const f of model.filesManifest) {
      const fAbs = path.resolve(repoDir, `${dirPrefix}${f.relPath}`.replace(/^\/+/, ''));
      if (siblingProtected.has(fAbs)) continue;
      const baseLower = path.basename(f.name || f.relPath).toLowerCase();
      if (
        siblingsInSameDir.length === 0 ||
        (entryStem && (baseLower.startsWith(`${entryStem}.`) || baseLower.startsWith(`${entryStem}_`) || baseLower.startsWith(`${entryStem}-`)))
      ) {
        removeFile(fAbs);
      }
    }
  }

  if (entryAbs) pruneEmptyParents(path.dirname(entryAbs));
  return { removedFiles, freedBytes };
}

function isGitHubModelCached(model, cacheRootDir) {
  if (!model || model.source !== 'github' || !model.githubRepoId || !model.relPath) return false;
  const repoDir = path.resolve(cacheRootDir, model.githubRepoId, ['codeup','gitee'].includes(model.provider) ? model.revision : '');
  const entryAbs = path.resolve(repoDir, model.relPath);
  if (!entryAbs.startsWith(repoDir + path.sep)) return false;
  if (!fs.existsSync(entryAbs) || isCachedFileLfsPointer(entryAbs)) return false;

  const dirPrefix = model.relDir && model.relDir !== model.githubRepoId ? `${model.relDir}/` : '';

  if (model.engine === 'spine' && model.meta && model.meta.atlas) {
    const atlasRel = `${dirPrefix}${model.meta.atlas}`.replace(/^\/+/, '');
    const atlasAbs = path.resolve(repoDir, atlasRel);
    if (atlasAbs.startsWith(repoDir + path.sep) && (!fs.existsSync(atlasAbs) || isCachedFileLfsPointer(atlasAbs))) {
      return false;
    }
  } else if (model.engine === 'live2d' && Array.isArray(model.filesManifest)) {
    // Ensure core .moc3 and texture PNGs are all present in cache (and not raw Git LFS pointers)
    for (const f of model.filesManifest) {
      if (/\.(moc3?|png|webp|jpg|jpeg)$/i.test(f.name)) {
        const fAbs = path.resolve(repoDir, `${dirPrefix}${f.relPath}`.replace(/^\/+/, ''));
        if (fAbs.startsWith(repoDir + path.sep) && (!fs.existsSync(fAbs) || isCachedFileLfsPointer(fAbs))) {
          return false;
        }
      }
    }
  }
  return true;
}

module.exports = {
  GitHubRateLimitError,
  maskToken,
  parseRepoInput,
  scanGitHubRepo,
  fetchGitHubFileCached,
  getCacheStats,
  clearCache,
  clearModelCache,
  isGitHubModelCached,
};
