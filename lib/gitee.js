const crypto = require('crypto');
const { httpGet } = require('./net');
const enc = encodeURIComponent;
const encodedPath = p => p.split('/').map(enc).join('/');
function safePath(p) {
  if (!p || /[\\\x00-\x1f?#]/.test(p) || p.startsWith('/') || p.split('/').some(s => !s || s === '.' || s === '..')) throw new Error('Gitee 路径无效');
  return p;
}
function parseGiteeInput(input) {
  let value = String(input.repo || '').trim();
  if (value.startsWith('https://')) {
    const u = new URL(value);
    if (u.hostname !== 'gitee.com' || u.port || u.username || u.password || u.search || u.hash) throw new Error('请输入 gitee.com 的 HTTPS 克隆地址');
    value = decodeURIComponent(u.pathname).replace(/^\/|\/$/g, '');
  }
  value = value.replace(/\.git$/, ''); safePath(value);
  if (value.split('/').length !== 2 || /[:@%]/.test(value)) throw new Error('Gitee 仓库格式应为 owner/repo 或 HTTPS 克隆地址');
  const [owner, repo] = value.split('/'), branch = String(input.branch || '').trim();
  const subPath = String(input.subPath || '').trim().replace(/^\/+|\/+$/g, ''), gitUsername = String(input.gitUsername || '').trim();
  if (/[\x00-\x1f]/.test(branch) || /[:\x00-\x1f]/.test(gitUsername)) throw new Error('Gitee 分支或 Git 用户名无效');
  if (subPath) safePath(subPath);
  return { provider:'gitee', owner, repo, branch, subPath, gitUsername };
}
function api(repo) { return `https://gitee.com/api/v5/repos/${enc(repo.owner)}/${enc(repo.repo)}`; }
async function json(repo, suffix) {
  const u = new URL(api(repo) + suffix);
  if (repo.token) u.searchParams.set('access_token', repo.token);
  let res;
  try { res = await httpGet(u.href, { headers:{Accept:'application/json'}, maxBytes:48*1024*1024, connectTimeoutMs:20000, stallTimeoutMs:45000,
    validateUrl: address => { const next = new URL(address); if (next.origin !== 'https://gitee.com' || !next.pathname.startsWith('/api/v5/')) throw new Error('Gitee API 禁止跨域跳转'); } }); }
  catch { throw new Error('Gitee API 连接失败或跳转被拒绝，请检查网络后重试'); }
  if (!res.ok) throw new Error(`Gitee 请求失败（HTTP ${res.status}），请检查仓库、分支、Token 的 projects 权限或请求限额`);
  try { return res.json(); } catch { throw new Error('Gitee 返回无效 JSON'); }
}
async function scanGitee(repo) {
  if (/[\x00-\x1f]/.test(repo.token || '')) throw new Error('Gitee Token 无效');
  const meta = await json(repo, ''), branch = repo.branch || meta.default_branch;
  if (!branch) throw new Error('Gitee 仓库没有默认分支');
  const commit = await json(repo, '/commits/' + enc(branch)), revision = commit.sha;
  if (!/^[a-f0-9]{40,64}$/i.test(revision || '')) throw new Error('Gitee 提交版本无效');
  const queue = [{sha:revision, prefix:''}], tree = []; let count = 0;
  while (queue.length) {
    if (++count > 2000) throw new Error('Gitee 目录过多，请缩小子目录或拆分仓库');
    const item = queue.shift(), data = await json(repo, '/git/trees/' + enc(item.sha));
    if (data.truncated || !Array.isArray(data.tree)) throw new Error('Gitee 目录树不完整，请缩小仓库范围');
    for (const child of data.tree) {
      safePath(child.path); if (child.path.includes('/')) throw new Error('Gitee 返回非直属目录项');
      const p = item.prefix + child.path, scope = repo.subPath || '';
      if (child.type === 'tree') {
        if (!scope || p === scope || scope.startsWith(p + '/') || p.startsWith(scope + '/')) {
          if (!/^[a-f0-9]{40,64}$/i.test(child.sha || '')) throw new Error('Gitee 目录版本无效');
          queue.push({sha:child.sha, prefix:p + '/'});
        }
      } else if (child.type === 'blob' && child.mode !== '120000') tree.push({...child,path:p});
      if (tree.length + queue.length > 100000) throw new Error('Gitee 仓库文件过多');
    }
  }
  repo.revision = revision;
  return {repoMeta:{default_branch:branch, private:Boolean(meta.private)}, treeData:{tree,truncated:false}, revision};
}
function validateDownload(address) {
  const u = new URL(address);
  if (u.protocol !== 'https:' || u.port || u.username || u.password || u.hash || !(u.hostname === 'gitee.com' || u.hostname === 'gitee.cn' || u.hostname.endsWith('.gitee.com') || u.hostname.endsWith('.gitee.cn'))) throw new Error('拒绝非 Gitee HTTPS LFS 地址');
}
async function fetchGiteeFile(repo, path, onProgress) {
  safePath(path);
  const data = await json(repo, '/contents/' + encodedPath(path) + '?ref=' + enc(repo.revision || repo.branch));
  if (typeof data.content !== 'string' || data.encoding !== 'base64') throw new Error('Gitee 文件内容无效或超出 API 限制，大文件请使用 LFS');
  let buffer = Buffer.from(data.content, 'base64');
  if (buffer.length > 32*1024*1024 || (Number.isFinite(data.size) && buffer.length !== data.size)) throw new Error('Gitee 普通文件超过 32MiB 或下载不完整');
  if (buffer.length <= 2048 && buffer.toString().startsWith('version https://git-lfs.github.com/spec/v1')) {
    const text = buffer.toString(), oid = /^oid sha256:([a-f0-9]{64})\r?$/mi.exec(text)?.[1]?.toLowerCase(), size = Number(/^size (\d+)\r?$/m.exec(text)?.[1]);
    if (!oid || !Number.isSafeInteger(size) || size < 0 || size > 1024**3) throw new Error('Gitee LFS 指针无效或超过 1GiB');
    const headers = {Accept:'application/vnd.git-lfs+json','Content-Type':'application/vnd.git-lfs+json'};
    if (repo.token) {
      if (!repo.gitUsername) throw new Error('Gitee LFS 认证需要填写 Git 用户名');
      headers.Authorization = 'Basic ' + Buffer.from(repo.gitUsername + ':' + repo.token).toString('base64');
    }
    const batch = await httpGet(`https://gitee.com/${enc(repo.owner)}/${enc(repo.repo)}.git/info/lfs/objects/batch`, {method:'POST',headers,body:JSON.stringify({operation:'download',transfers:['basic'],objects:[{oid,size}]}),maxBytes:1024*1024,
      validateUrl: address => { if (new URL(address).origin !== 'https://gitee.com') throw new Error('Gitee LFS 认证端点禁止跨域跳转'); } });
    if (!batch.ok) throw new Error(`Gitee LFS 认证失败（HTTP ${batch.status}），请检查 Git 用户名、Token、LFS 开通状态及配额`);
    const obj = batch.json()?.objects?.[0], action = obj?.actions?.download;
    if (obj?.error || obj?.oid !== oid || (obj.size != null && obj.size !== size) || !action?.href) throw new Error('Gitee LFS 对象响应无效');
    validateDownload(action.href); if (repo.token && decodeURIComponent(action.href).includes(repo.token)) throw new Error('Gitee LFS 下载地址包含仓库 Token'); const extra = {};
    for (const [key,value] of Object.entries(action.header || {})) {
      const credential = /^Basic /i.test(String(value)) ? Buffer.from(String(value).slice(6),'base64').toString() : String(value);
      if ((repo.token && credential.includes(repo.token)) || !/^(authorization|range|accept|x-[a-z0-9-]+)$/i.test(key) || /[\r\n]/.test(String(value))) throw new Error('Gitee LFS 下载头无效或包含仓库 Token');
      extra[key] = value;
    }
    const object = await httpGet(action.href,{headers:extra,expectedSize:size,maxBytes:size,onProgress,stallTimeoutMs:60000,validateUrl:validateDownload});
    if (!object.ok || object.buffer.length !== size || crypto.createHash('sha256').update(object.buffer).digest('hex') !== oid) throw new Error('Gitee LFS 长度或 SHA-256 校验失败');
    buffer = object.buffer;
  }
  onProgress?.(buffer.length,buffer.length); return buffer;
}
module.exports = {parseGiteeInput,scanGitee,fetchGiteeFile,validateDownload};
