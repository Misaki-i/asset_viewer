const http = require('http');
const https = require('https');
const tls = require('tls');
const zlib = require('zlib');
const { execSync } = require('child_process');

let cachedSystemProxy = null;
let cachedSystemProxyAt = 0;

function detectSystemProxyUrl() {
  const envProxy =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    '';
  if (envProxy.trim()) {
    return envProxy.trim();
  }

  const now = Date.now();
  if (now - cachedSystemProxyAt < 10000) {
    return cachedSystemProxy;
  }
  cachedSystemProxyAt = now;

  try {
    if (process.platform === 'darwin') {
      const out = execSync('scutil --proxy', { encoding: 'utf8', timeout: 2000 });
      const httpsEnabled = /HTTPSEnable\s*:\s*1/.test(out);
      const httpEnabled = /HTTPEnable\s*:\s*1/.test(out);
      if (httpsEnabled) {
        const host = (out.match(/HTTPSProxy\s*:\s*([^\s]+)/) || [])[1];
        const port = (out.match(/HTTPSPort\s*:\s*(\d+)/) || [])[1];
        if (host && port) {
          cachedSystemProxy = `http://${host}:${port}`;
          return cachedSystemProxy;
        }
      }
      if (httpEnabled) {
        const host = (out.match(/HTTPProxy\s*:\s*([^\s]+)/) || [])[1];
        const port = (out.match(/HTTPPort\s*:\s*(\d+)/) || [])[1];
        if (host && port) {
          cachedSystemProxy = `http://${host}:${port}`;
          return cachedSystemProxy;
        }
      }
    } else if (process.platform === 'win32') {
      const out = execSync(
        'reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings" /v ProxyEnable',
        { encoding: 'utf8', timeout: 2000 }
      );
      if (/0x1/.test(out)) {
        const srvOut = execSync(
          'reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings" /v ProxyServer',
          { encoding: 'utf8', timeout: 2000 }
        );
        const m = srvOut.match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/i);
        if (m && m[1]) {
          let raw = m[1].trim();
          // Handle format like "http=127.0.0.1:7890;https=127.0.0.1:7890"
          const httpsPart = raw.match(/https=([^;]+)/i) || raw.match(/http=([^;]+)/i);
          if (httpsPart) raw = httpsPart[1].trim();
          if (raw && !/^https?:\/\//i.test(raw)) raw = `http://${raw}`;
          cachedSystemProxy = raw;
          return cachedSystemProxy;
        }
      }
    }
  } catch {
    // ignore proxy detection errors
  }

  cachedSystemProxy = null;
  return null;
}

function openConnectTunnel(proxyUrl, targetHost, targetPort, timeoutMs) {
  const p = new URL(proxyUrl);
  const proxyMod = p.protocol === 'https:' ? https : http;
  const authHeader = p.username
    ? `Basic ${Buffer.from(`${decodeURIComponent(p.username)}:${decodeURIComponent(p.password)}`).toString('base64')}`
    : null;

  return new Promise((resolve, reject) => {
    const req = proxyMod.request({
      host: p.hostname,
      port: Number(p.port) || (p.protocol === 'https:' ? 443 : 80),
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers: {
        Host: `${targetHost}:${targetPort}`,
        ...(authHeader ? { 'Proxy-Authorization': authHeader } : {}),
      },
      timeout: timeoutMs,
    });

    req.on('connect', (res, socket) => {
      req.setTimeout(0);
      socket.setTimeout(0);
      if (res.statusCode !== 200) {
        socket.destroy();
        return reject(new Error(`代理 CONNECT 失败 (HTTP ${res.statusCode})`));
      }
      return resolve(socket);
    });

    req.on('timeout', () => {
      req.destroy(new Error('连接系统代理超时'));
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Proxy-aware HTTP/HTTPS GET request using Node built-in modules.
 * Automatically respects ENV proxy and macOS/Windows system HTTP(S) proxy,
 * follows redirects, supports streaming byte progress & idle-stall timeout.
 */
async function httpGet(rawUrl, options = {}, redirectCount = 0) {
  if (options.validateUrl) options.validateUrl(rawUrl);
  if (redirectCount > 6) {
    throw new Error('重定向次数过多');
  }

  const parsed = new URL(rawUrl);
  const isHttps = parsed.protocol === 'https:';
  const proxyUrl = options.bypassProxy ? null : detectSystemProxyUrl();
  const connectTimeoutMs = options.connectTimeoutMs || 30000;
  const stallTimeoutMs = options.stallTimeoutMs || 45000;
  const method = (options.method || 'GET').toUpperCase();
  const bodyBuf = options.body == null
    ? null
    : (Buffer.isBuffer(options.body) ? options.body : Buffer.from(String(options.body), 'utf8'));
  const headers = { ...(options.headers || {}) };
  if (options.compress && !headers['Accept-Encoding'] && !headers['accept-encoding']) {
    headers['Accept-Encoding'] = 'gzip, deflate, br';
  }
  if (bodyBuf && !headers['Content-Length'] && !headers['content-length']) {
    headers['Content-Length'] = String(bodyBuf.length);
  }

  let reqOptions;
  let transportMod;

  if (proxyUrl && isHttps) {
    const targetPort = Number(parsed.port) || 443;
    let tunnelSocket;
    try {
      tunnelSocket = await openConnectTunnel(proxyUrl, parsed.hostname, targetPort, connectTimeoutMs);
    } catch (proxyErr) {
      // Fallback to direct connection once if system proxy is unreachable or returns 5xx
      try {
        return await httpGet(rawUrl, { ...options, bypassProxy: true }, redirectCount);
      } catch (directErr) {
        throw new Error(`系统代理 (${proxyUrl}) 异常: ${proxyErr.message}；直连亦失败 (${directErr.code || directErr.message})`);
      }
    }
    transportMod = https;
    reqOptions = {
      host: parsed.hostname,
      port: targetPort,
      path: `${parsed.pathname}${parsed.search}`,
      method,
      headers,
      createConnection: () =>
        tls.connect({
          socket: tunnelSocket,
          servername: parsed.hostname,
        }),
    };
  } else if (proxyUrl && !isHttps) {
    const p = new URL(proxyUrl);
    transportMod = p.protocol === 'https:' ? https : http;
    reqOptions = {
      host: p.hostname,
      port: Number(p.port) || 80,
      path: parsed.href,
      method,
      headers: {
        ...headers,
        Host: parsed.host,
      },
    };
  } else {
    transportMod = isHttps ? https : http;
    reqOptions = {
      host: parsed.hostname,
      port: Number(parsed.port) || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method,
      headers,
    };
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let stallTimer = null;

    const cleanup = () => {
      if (stallTimer) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
    };

    const finishOk = (val) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };

    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const req = transportMod.request(reqOptions, (res) => {
      // Headers arrived: disable initial connect timeout so large downloads (>30s) never abort
      req.setTimeout(0);
      if (req.socket) req.socket.setTimeout(0);

      const status = res.statusCode || 0;

      // Follow redirects (drop Authorization when redirecting to a different origin like S3/CDN)
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.resume();
        const nextUrl = new URL(res.headers.location, parsed.href).href;
        const nextParsed = new URL(nextUrl);
        const nextHeaders = { ...headers };
        if (nextParsed.origin !== parsed.origin) {
          for (const key of Object.keys(nextHeaders)) if (['authorization', 'cookie', 'x-yunxiao-token'].includes(key.toLowerCase())) delete nextHeaders[key];
        }
        httpGet(nextUrl, { ...options, headers: nextHeaders }, redirectCount + 1)
          .then(finishOk, finishErr);
        return;
      }

      const headerContentLen = Number(res.headers['content-length']) || 0;
      const contentLen = headerContentLen || options.expectedSize || 0;
      const chunks = [];
      let received = 0;
      let lastEmit = 0;

      const resetStall = () => {
        if (stallTimer) clearTimeout(stallTimer);
        stallTimer = setTimeout(() => {
          const err = new Error(`下载超时（${Math.round(stallTimeoutMs / 1000)}秒无数据返回）`);
          res.destroy(err);
          finishErr(err);
        }, stallTimeoutMs);
      };
      resetStall();

      res.on('data', (chunk) => {
        resetStall();
        received += chunk.length;
        if (options.maxBytes != null && received > options.maxBytes) { const err = new Error('远端文件超过下载容量限制；大文件请使用 Git LFS'); res.destroy(err); finishErr(err); return; }
        chunks.push(chunk);
        if (options.onProgress) {
          const now = Date.now();
          if (now - lastEmit >= 200) {
            lastEmit = now;
            try { options.onProgress(received, contentLen); } catch { /* ignore */ }
          }
        }
      });

      res.on('end', () => {
        cleanup();
        if (res.complete === false) {
          return finishErr(new Error('下载连接被中途断开（文件未传输完整）'));
        }
        const rawBuffer = Buffer.concat(chunks);
        if (headerContentLen > 0 && rawBuffer.length < headerContentLen) {
          return finishErr(
            new Error(`文件下载不完整（已收到 ${rawBuffer.length} / ${headerContentLen} 字节）`)
          );
        }
        let buffer = rawBuffer;
        const encoding = String(res.headers['content-encoding'] || '').toLowerCase().trim();
        const inflateOptions = options.maxBytes > 0 ? { maxOutputLength: options.maxBytes } : undefined;
        try {
          if (encoding === 'gzip' || encoding === 'x-gzip') {
            buffer = zlib.gunzipSync(rawBuffer, inflateOptions);
          } else if (encoding === 'deflate') {
            buffer = zlib.inflateSync(rawBuffer, inflateOptions);
          } else if (encoding === 'br' && typeof zlib.brotliDecompressSync === 'function') {
            buffer = zlib.brotliDecompressSync(rawBuffer, inflateOptions);
          }
        } catch (decErr) {
          return finishErr(new Error(`解压响应内容失败 (${encoding}): ${decErr.message}`));
        }
        if (options.onProgress) {
          try { options.onProgress(rawBuffer.length, contentLen || rawBuffer.length); } catch { /* ignore */ }
        }
        finishOk({
          status,
          ok: status >= 200 && status < 300,
          headers: res.headers,
          buffer,
          text: () => buffer.toString('utf8'),
          json: () => JSON.parse(buffer.toString('utf8')),
        });
      });

      res.on('aborted', () => {
        finishErr(new Error('远端下载连接被意外中断'));
      });

      res.on('error', finishErr);
    });

    req.setTimeout(connectTimeoutMs, () => {
      const err = new Error('连接远端服务器超时');
      req.destroy(err);
      finishErr(err);
    });

    req.on('error', finishErr);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

module.exports = {
  detectSystemProxyUrl,
  httpGet,
  httpRequest: httpGet,
};
