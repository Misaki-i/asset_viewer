const net = require('net');
const dns = require('dns').promises;

function isPrivateIp(ip) {
  if (!ip) return true;
  if (ip === '::1' || ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:')) return true;
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (!net.isIPv4(v4)) return false;
  const parts = v4.split('.').map(Number);
  if (parts[0] === 10) return true;
  if (parts[0] === 127) return true;
  if (parts[0] === 0) return true;
  if (parts[0] === 169 && parts[1] === 254) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  return false;
}

async function validateRemoteUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('无效的 URL 地址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http:// 或 https:// 协议');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.local')) {
    throw new Error('出于安全限制，不允许代理本机内网地址');
  }
  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) throw new Error('出于安全限制，不允许访问私有网段地址');
  } else {
    try {
      const addrs = await dns.lookup(hostname, { all: true });
      for (const a of addrs) {
        if (isPrivateIp(a.address)) {
          throw new Error('出于安全限制，目标域名解析到私有网段地址');
        }
      }
    } catch (err) {
      if (err.message.includes('安全限制')) throw err;
      throw new Error(`域名解析失败: ${hostname}`);
    }
  }
  return parsed;
}

function toProxyUrl(targetUrl) {
  const parsed = new URL(targetUrl);
  const proto = parsed.protocol.replace(':', '');
  const hostPort = parsed.host; // includes port if present
  const pathname = parsed.pathname.startsWith('/') ? parsed.pathname.slice(1) : parsed.pathname;
  return `/proxy/${proto}/${hostPort}/${pathname}${parsed.search}`;
}

function parseLinksFromHtml(html, baseUrl) {
  const links = [];
  const regex = /href\s*=\s*["']([^"'#]+)["']/gi;
  let match;
  while ((match = regex.exec(html)) !== null) {
    const href = match[1].trim();
    if (!href || href.startsWith('?') || href.startsWith('javascript:') || href.startsWith('mailto:') || href === '../' || href === './') {
      continue;
    }
    try {
      const resolved = new URL(href, baseUrl);
      if (resolved.origin !== new URL(baseUrl).origin) continue;
      if (!resolved.href.startsWith(baseUrl)) continue;
      if (resolved.href === baseUrl) continue;
      links.push(resolved.href);
    } catch {
      // ignore
    }
  }
  return Array.from(new Set(links));
}

async function scanRemoteUrl(rawUrl) {
  const parsed = await validateRemoteUrl(rawUrl);
  const cleanUrl = parsed.href;
  const lower = parsed.pathname.toLowerCase();

  // Direct Live2D Cubism 4/3 model3.json
  if (lower.endsWith('.model3.json')) {
    const res = await fetch(cleanUrl, { redirect: 'follow' });
    if (!res.ok) throw new Error(`远程请求失败 (${res.status})`);
    const json = await res.json();
    const fileName = decodeURIComponent(parsed.pathname.split('/').pop() || 'remote');
    const name = fileName.replace(/\.model3\.json$/i, '');
    const refs = json.FileReferences || {};
    return [
      {
        id: `remote-${Buffer.from(cleanUrl).toString('base64url').slice(0, 14)}`,
        name,
        engine: 'live2d',
        format: 'Live2D Cubism 4',
        cubismVersion: 4,
        source: 'remote',
        remoteUrl: cleanUrl,
        entryUrl: toProxyUrl(cleanUrl),
        meta: {
          textures: Array.isArray(refs.Textures) ? refs.Textures.length : 0,
          motions: refs.Motions ? Object.values(refs.Motions).reduce((a, b) => a + (Array.isArray(b) ? b.length : 0), 0) : 0,
          expressions: Array.isArray(refs.Expressions) ? refs.Expressions.length : 0,
        },
      },
    ];
  }

  // Direct Live2D Cubism 2 model.json
  if (lower.endsWith('.model.json') || lower.endsWith('/model.json')) {
    const res = await fetch(cleanUrl, { redirect: 'follow' });
    if (!res.ok) throw new Error(`远程请求失败 (${res.status})`);
    const json = await res.json();
    const parts = parsed.pathname.split('/').filter(Boolean);
    const fileName = decodeURIComponent(parts[parts.length - 1] || 'remote');
    const folderName = decodeURIComponent(parts[parts.length - 2] || 'remote');
    const name = fileName.replace(/\.?model\.json$/i, '') || folderName;
    return [
      {
        id: `remote-${Buffer.from(cleanUrl).toString('base64url').slice(0, 14)}`,
        name,
        engine: 'live2d',
        format: 'Live2D Cubism 2',
        cubismVersion: 2,
        source: 'remote',
        remoteUrl: cleanUrl,
        entryUrl: toProxyUrl(cleanUrl),
        meta: {
          textures: Array.isArray(json.textures) ? json.textures.length : 0,
          motions: json.motions ? Object.values(json.motions).reduce((a, b) => a + (Array.isArray(b) ? b.length : 0), 0) : 0,
          expressions: Array.isArray(json.expressions) ? json.expressions.length : 0,
        },
      },
    ];
  }

  // Direct Spine JSON or SKEL
  if (lower.endsWith('.json') || lower.endsWith('.skel')) {
    const isBinary = lower.endsWith('.skel');
    let spineVersion = '4.2';
    if (!isBinary) {
      const res = await fetch(cleanUrl, { redirect: 'follow' });
      if (!res.ok) throw new Error(`远程请求失败 (${res.status})`);
      const json = await res.json();
      if (json.FileReferences && json.FileReferences.Moc) {
        return [
          {
            id: `remote-${Buffer.from(cleanUrl).toString('base64url').slice(0, 14)}`,
            name: decodeURIComponent(parsed.pathname.split('/').pop() || 'remote').replace(/\.json$/i, ''),
            engine: 'live2d',
            format: 'Live2D Cubism 4',
            cubismVersion: 4,
            source: 'remote',
            remoteUrl: cleanUrl,
            entryUrl: toProxyUrl(cleanUrl),
            meta: {},
          },
        ];
      }
      if (!json.skeleton) {
        throw new Error('该 JSON 文件不是有效的 Live2D 或 Spine 模型入口');
      }
      spineVersion = json.skeleton.spine || '4.2';
    }
    const base = cleanUrl.replace(/\.(json|skel)$/i, '');
    const atlasCandidate = `${base}.atlas`;
    const minor = spineVersion.split('.').slice(0, 2).join('.') || '4.2';
    const name = decodeURIComponent(parsed.pathname.split('/').pop() || 'spine').replace(/\.(json|skel)$/i, '');
    return [
      {
        id: `remote-${Buffer.from(cleanUrl).toString('base64url').slice(0, 14)}`,
        name,
        engine: 'spine',
        format: `Spine ${minor}`,
        spineVersion,
        spineMinor: minor,
        isBinary,
        source: 'remote',
        remoteUrl: cleanUrl,
        entryUrl: toProxyUrl(cleanUrl),
        atlasUrl: toProxyUrl(atlasCandidate),
        meta: { binary: isBinary },
      },
    ];
  }

  // Remote Directory Index Scan (up to depth 2)
  const dirUrl = cleanUrl.endsWith('/') ? cleanUrl : `${cleanUrl}/`;
  const visited = new Set();
  const discovered = [];

  async function scanDir(url, depth) {
    if (depth > 2 || visited.has(url) || discovered.length >= 60) return;
    visited.add(url);
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok) return;
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('text/html')) return;
    const html = await res.text();
    const links = parseLinksFromHtml(html, url);

    const atlasLinks = links.filter((l) => /\.atlas(\.txt)?$/i.test(l));
    const skelOrJsonLinks = links.filter((l) => /\.(skel|json)$/i.test(l) && !/\.model3?\.json$/i.test(l));

    for (const link of links) {
      const l = link.toLowerCase();
      if (l.endsWith('.model3.json')) {
        const name = decodeURIComponent(new URL(link).pathname.split('/').pop() || '').replace(/\.model3\.json$/i, '');
        discovered.push({
          id: `remote-${Buffer.from(link).toString('base64url').slice(0, 14)}`,
          name,
          engine: 'live2d',
          format: 'Live2D Cubism 4',
          cubismVersion: 4,
          source: 'remote',
          remoteUrl: link,
          entryUrl: toProxyUrl(link),
          meta: {},
        });
      } else if (l.endsWith('.model.json') || l.endsWith('/model.json')) {
        const segs = new URL(link).pathname.split('/').filter(Boolean);
        const name = decodeURIComponent(segs[segs.length - 1] || '').replace(/\.?model\.json$/i, '') || decodeURIComponent(segs[segs.length - 2] || 'model');
        discovered.push({
          id: `remote-${Buffer.from(link).toString('base64url').slice(0, 14)}`,
          name,
          engine: 'live2d',
          format: 'Live2D Cubism 2',
          cubismVersion: 2,
          source: 'remote',
          remoteUrl: link,
          entryUrl: toProxyUrl(link),
          meta: {},
        });
      } else if (link.endsWith('/') && depth < 2) {
        await scanDir(link, depth + 1);
      }
    }

    for (const atlas of atlasLinks) {
      const base = atlas.replace(/\.atlas(\.txt)?$/i, '').toLowerCase();
      const match = skelOrJsonLinks.find((s) => s.replace(/\.(skel|json)$/i, '').toLowerCase() === base);
      if (match) {
        const isBinary = match.toLowerCase().endsWith('.skel');
        const name = decodeURIComponent(new URL(match).pathname.split('/').pop() || '').replace(/\.(skel|json)$/i, '');
        discovered.push({
          id: `remote-${Buffer.from(match).toString('base64url').slice(0, 14)}`,
          name,
          engine: 'spine',
          format: 'Spine 4.2',
          spineVersion: '4.2',
          spineMinor: '4.2',
          isBinary,
          source: 'remote',
          remoteUrl: match,
          entryUrl: toProxyUrl(match),
          atlasUrl: toProxyUrl(atlas),
          meta: { binary: isBinary },
        });
      }
    }
  }

  await scanDir(dirUrl, 0);
  if (discovered.length === 0) {
    throw new Error('未在远程链接中发现 Live2D (.model3.json / .model.json) 或 Spine (.atlas + .json/.skel) 模型入口');
  }
  return discovered;
}

module.exports = {
  validateRemoteUrl,
  toProxyUrl,
  scanRemoteUrl,
};
