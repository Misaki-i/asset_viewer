const crypto = require('crypto');
const { httpGet } = require('./net');
const enc = encodeURIComponent;
function endpoint(value = '') {
  let u; try { u = new URL(value || 'https://openapi-rdc.aliyuncs.com'); } catch { throw new Error('Codeup 接入点必须是 HTTPS 地址'); }
  if (u.protocol !== 'https:' || u.port || u.username || u.password || u.search || u.hash || !['','/'].includes(u.pathname) || !(u.hostname === 'openapi-rdc.aliyuncs.com' || /^[a-z0-9-]+\.devops\.aliyuncs\.com$/.test(u.hostname))) throw new Error('Codeup 接入点仅支持官方中心版或 Region 实例域名');
  return u.origin;
}
function safePath(value) {
  if (!value || /[\\\x00-\x1f?#]/.test(value) || value.startsWith('/') || value.split('/').some(p => !p || p === '.' || p === '..')) throw new Error('Codeup 仓库路径无效');
  return value;
}
function parseCodeupInput(input) {
  let repo = String(input.repo || '').trim().replace(/\.git\/?$/, ''), apiEndpoint = endpoint(input.apiEndpoint);
  if (repo.startsWith('https://')) {
    const u = new URL(repo);
    if (u.username || u.password || u.search || u.hash || u.port || !(u.hostname === 'codeup.aliyun.com' || /^[a-z0-9-]+\.devops\.aliyuncs\.com$/.test(u.hostname))) throw new Error('请输入官方 Codeup HTTPS 克隆地址或仓库 ID');
    repo = decodeURIComponent(u.pathname).replace(/^\/|\/$/g, '').replace(/\.git$/, '');
    if (u.hostname.endsWith('.devops.aliyuncs.com') && !input.apiEndpoint) apiEndpoint = endpoint(u.origin);
  }
  safePath(repo);
  const organizationId = String(input.organizationId || '').trim();
  if (apiEndpoint === 'https://openapi-rdc.aliyuncs.com' && !/^[a-zA-Z0-9_-]+$/.test(organizationId)) throw new Error('Codeup 中心版必须填写组织 ID；Region 版请填写实例接入点');
  const branch = String(input.branch || '').trim(), subPath = String(input.subPath || '').trim().replace(/^\/+|\/+$/g, '');
  if (/[\x00-\x1f]/.test(branch)) throw new Error('分支无效');
  if (subPath) safePath(subPath);
  const gitUsername = String(input.gitUsername || '').trim();
  if (/[:\x00-\x1f]/.test(gitUsername)) throw new Error('Codeup Git 用户名无效');
  return { provider: 'codeup', apiEndpoint, organizationId, repositoryId: repo, owner: repo.includes('/') ? repo.slice(0, repo.lastIndexOf('/')) : organizationId || 'Codeup', repo: repo.split('/').pop(), branch, subPath, gitUsername };
}
function apiBase(repo) {
  const base = endpoint(repo.apiEndpoint), central = base === 'https://openapi-rdc.aliyuncs.com';
  return base + '/oapi/v1/codeup/' + (central ? 'organizations/' + enc(repo.organizationId) + '/' : '') + 'repositories';
}
function api(repo) {
  return apiBase(repo) + '/' + enc(repo.repositoryId);
}
function validateClone(repo, address) {
  const u = new URL(address);
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.search || u.hash || !(u.origin === endpoint(repo.apiEndpoint) || (endpoint(repo.apiEndpoint) === 'https://openapi-rdc.aliyuncs.com' && u.hostname === 'codeup.aliyun.com'))) throw new Error('Codeup 克隆地址不可信');
  safePath(decodeURIComponent(u.pathname).replace(/^\//, '').replace(/\/$/, ''));
  return u.href.replace(/\/$/, '').replace(/\.git$/, '') + '.git';
}
function validateDownload(address) {
  const u = new URL(address);
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !(u.hostname === 'codeup.aliyun.com' || /^[a-z0-9-]+\.devops\.aliyuncs\.com$/.test(u.hostname) || /^[a-z0-9.-]+\.oss(?:-[a-z0-9-]+)?\.aliyuncs\.com$/.test(u.hostname))) throw new Error('拒绝非 Codeup / OSS HTTPS 下载地址');
}
async function jsonUrl(repo, fullUrl, options = {}) {
  const origin = endpoint(repo.apiEndpoint);
  const res = await httpGet(fullUrl, { bypassProxy: true, connectTimeoutMs: 20000, stallTimeoutMs: 45000, maxBytes: 48 * 1024 * 1024, ...options, headers: { Accept: 'application/json', 'x-yunxiao-token': repo.token }, validateUrl: address => { if (new URL(address).origin !== origin) throw new Error('Codeup API 不允许跨域跳转'); } });
  if (!res.ok) {
    let detail = '';
    try {
      const body = res.json();
      detail = [body?.errorCode, body?.errorMessage || body?.message].filter(Boolean).join(': ');
    } catch { /* non-JSON error body */ }
    const reqPath = new URL(fullUrl).pathname;
    const err = new Error(`Codeup 请求失败（HTTP ${res.status} · ${reqPath}${detail ? ' · ' + detail : ''}），请检查接入点、仓库 ID、Token 有效期及读取权限`);
    err.status = res.status;
    throw err;
  }
  let data; try { data = res.json(); } catch { throw new Error('Codeup 返回无效 JSON'); }
  if (data?.success === false) throw new Error('Codeup 请求未成功，请检查仓库访问权限');
  return data?.result ?? data;
}
async function json(repo, suffix, options = {}) {
  return jsonUrl(repo, api(repo) + suffix, options);
}
function normRepoPath(value) {
  return String(value || '').trim().replace(/^https?:\/\/[^/]+\//i, '').replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '').toLowerCase();
}
async function listRepos(repo, query) {
  const qs = new URLSearchParams(query).toString();
  const rawList = await jsonUrl(repo, apiBase(repo) + (qs ? '?' + qs : ''));
  return Array.isArray(rawList)
    ? rawList
    : (Array.isArray(rawList?.repositories) ? rawList.repositories : Array.isArray(rawList?.items) ? rawList.items : null);
}
async function fetchRepoMeta(repo) {
  try {
    return await json(repo, '');
  } catch (err) {
    if (err.status !== 404 || /^\d+$/.test(String(repo.repositoryId))) throw err;
    const rawId = String(repo.repositoryId);
    const shortName = rawId.split('/').pop();
    const candidates = new Set([normRepoPath(rawId), normRepoPath(rawId.replace(/^codeup\//i, ''))].filter(Boolean));
    // Fallback 1: strip leading /codeup/ web/instance prefix if present
    if (/^codeup\//i.test(rawId) && shortName) {
      const stripped = rawId.replace(/^codeup\//i, '');
      try {
        const meta = await jsonUrl(repo, apiBase(repo) + '/' + enc(stripped));
        repo.repositoryId = meta?.id != null ? String(meta.id) : stripped;
        return meta;
      } catch (inner) {
        if (inner.status !== 404) throw inner;
      }
    }
    // Fallback 2: query ListRepositories (try with search first, then plain perPage=100)
    let list = null;
    try {
      list = await listRepos(repo, { search: shortName, perPage: '100' });
    } catch (searchErr) {
      if (searchErr.status !== 404) throw searchErr;
    }
    if (!Array.isArray(list) || list.length === 0) {
      list = await listRepos(repo, { perPage: '100' });
    }
    if (!Array.isArray(list)) throw err;
    const exact = list.find((item) => {
      const pwn = normRepoPath(item?.pathWithNamespace || item?.path_with_namespace);
      const httpPath = normRepoPath(item?.httpUrlToRepo || item?.http_url_to_repo);
      const webPath = normRepoPath(item?.webUrl || item?.web_url);
      return (pwn && candidates.has(pwn)) || (httpPath && candidates.has(httpPath)) || (webPath && candidates.has(webPath));
    }) || list.find((item) => {
      const p = String(item?.path || '').trim().toLowerCase();
      const n = String(item?.name || '').trim().toLowerCase();
      const target = shortName.toLowerCase();
      return p === target || n === target;
    });
    if (!exact || exact.id == null) throw err;
    repo.repositoryId = String(exact.id);
    if (exact.defaultBranch && exact.httpUrlToRepo) return exact;
    return json(repo, '');
  }
}
async function scanCodeup(repo) {
  if (!repo.token || /[\x00-\x1f]/.test(repo.token)) throw new Error('Codeup 必须填写有效的个人访问令牌');
  const meta = await fetchRepoMeta(repo), branch = repo.branch || meta.defaultBranch;
  if (!branch) throw new Error('Codeup 仓库没有默认分支，请填写分支');
  const commit = await json(repo, '/branches/' + enc(branch));
  const revision = commit.commit?.id;
  if (!/^[a-f0-9]{40,64}$/i.test(revision || '')) throw new Error('无法获取 Codeup 分支提交，请检查分支读取权限');
  repo.cloneUrl = validateClone(repo, meta.httpUrlToRepo);
  const queue = [repo.subPath || ''], tree = [], seen = new Set();
  // DIRECT traversal avoids relying on potentially truncated recursive responses.
  while (queue.length) {
    const dir = queue.shift(); if (seen.has(dir)) throw new Error('Codeup 目录树重复'); seen.add(dir);
    if (seen.size > 2000) throw new Error('Codeup 目录过多，请拆分仓库');
    const items = await json(repo, '/files/tree?' + new URLSearchParams({ ref: revision, type: 'DIRECT', path: dir }));
    if (!Array.isArray(items)) throw new Error('Codeup 文件树格式无效');
    for (const item of items) {
      const p = safePath(item.path);
      if ((dir && !p.startsWith(dir + '/')) || p.slice(dir ? dir.length + 1 : 0).includes('/')) throw new Error('Codeup 返回非直属目录项');
      if (item.type === 'tree') queue.push(p);
      else if (item.type === 'blob' && item.mode !== '120000') tree.push({ path: p, type: 'blob', size: Number(item.size) || 0, mode: item.mode });
      if (tree.length + queue.length > 100000) throw new Error('Codeup 仓库文件过多');
    }
  }
  repo.revision = revision;
  return { repoMeta: { default_branch: branch, private: true }, treeData: { tree, truncated: false }, revision };
}
async function fetchCodeupFile(repo, path, onProgress) {
  safePath(path);
  const data = await json(repo, '/files/' + enc(path) + '?ref=' + enc(repo.revision || repo.branch));
  if (typeof data.content !== 'string' || !['base64','text'].includes(data.encoding || 'base64')) throw new Error('Codeup 文件内容无效；大文件请使用 Git LFS');
  let buffer = Buffer.from(data.content, data.encoding === 'text' ? 'utf8' : 'base64');
  if (buffer.length > 32 * 1024 * 1024) throw new Error('Codeup 普通文件超过 32MiB，请改用 Git LFS');
  if (Number.isFinite(data.size) && buffer.length !== data.size) throw new Error('Codeup 文件下载不完整');
  if (buffer.length <= 2048 && buffer.toString('utf8').startsWith('version https://git-lfs.github.com/spec/v1')) {
    const text = buffer.toString('utf8'), oid = /^oid sha256:([a-f0-9]{64})\r?$/mi.exec(text)?.[1]?.toLowerCase(), size = Number(/^size (\d+)\r?$/m.exec(text)?.[1]);
    if (!oid || !Number.isSafeInteger(size) || size < 0 || size > 1024 ** 3) throw new Error('Codeup LFS 指针无效或超过 1GB 限制');
    if (!repo.gitUsername) throw new Error('Codeup LFS 下载需要填写 Git 用户名，并授予令牌仓库读取权限');
    const batchUrl = validateClone(repo, repo.cloneUrl) + '/info/lfs/objects/batch';
    const res = await httpGet(batchUrl, { bypassProxy: true, method: 'POST', headers: { Accept: 'application/vnd.git-lfs+json', 'Content-Type': 'application/vnd.git-lfs+json', Authorization: 'Basic ' + Buffer.from(repo.gitUsername + ':' + repo.token).toString('base64') }, body: JSON.stringify({ operation: 'download', transfers: ['basic'], objects: [{ oid, size }] }), maxBytes: 1024 * 1024, validateUrl: address => { if (new URL(address).origin !== new URL(batchUrl).origin) throw new Error('Codeup LFS 认证端点不允许跨域跳转'); } });
    if (!res.ok) throw new Error('Codeup LFS 认证失败，请检查 Git 用户名、令牌读取权限和 LFS 配额');
    const obj = res.json()?.objects?.[0], action = obj?.actions?.download;
    if (obj?.error || obj?.oid !== oid || !action?.href || (obj.size != null && obj.size !== size)) throw new Error('Codeup LFS 对象响应无效');
    validateDownload(action.href);
    const headers = {};
    for (const [key,value] of Object.entries(action.header || {})) {
      const credentialText = /^Basic /i.test(String(value)) ? Buffer.from(String(value).slice(6), 'base64').toString('utf8') : String(value);
      if (key.toLowerCase() === 'x-yunxiao-token' || credentialText.includes(repo.token)) throw new Error('拒绝将仓库 Token 转发到 LFS 下载地址');
      if (!/^(authorization|range|accept|x-oss-[a-z-]+)$/i.test(key) || /[\r\n]/.test(String(value))) throw new Error('Codeup LFS 下载头无效');
      headers[key] = value;
    }
    const download = await httpGet(action.href, { bypassProxy: true, headers, expectedSize: size, maxBytes: size, onProgress, stallTimeoutMs: 60000, validateUrl: validateDownload });
    if (!download.ok || download.buffer.length !== size || crypto.createHash('sha256').update(download.buffer).digest('hex') !== oid) throw new Error('Codeup LFS 文件长度或 SHA-256 校验失败');
    buffer = download.buffer;
  }
  onProgress?.(buffer.length, buffer.length);
  return buffer;
}
module.exports = { parseCodeupInput, scanCodeup, fetchCodeupFile, endpoint, validateClone, validateDownload };
