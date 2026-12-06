const { spawn, spawnSync } = require('node:child_process');
const { isIP } = require('node:net');
const { setTimeout: delay } = require('node:timers/promises');

const cmd = process.env.ComSpec || 'cmd.exe';

function browserUrl({ host, port }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT (${port}). Use a port between 1 and 65535.`);
  }
  if (!isIP(host) && !/^[a-z0-9.-]+$/i.test(host)) {
    throw new Error(`Invalid HOST (${host}). Use a hostname or IP address.`);
  }

  const url = new URL(`http://${isIP(host) === 6 ? `[${host}]` : host}:${port}/`);
  if (url.hostname === '0.0.0.0') url.hostname = '127.0.0.1';
  if (url.hostname === '[::]') url.hostname = '[::1]';
  return url.href;
}

async function checkService(url, workspaceId) {
  try {
    const response = await fetch(url, {
      method: 'HEAD',
      headers: { 'X-AssetViewer-Check': workspaceId },
      redirect: 'manual',
      signal: AbortSignal.timeout(1500),
    });
    return response.ok && response.headers.get('X-AssetViewer-Ready') === workspaceId
      ? 'ready'
      : 'occupied';
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') return 'available';
    if (error.name === 'TimeoutError' || error.cause?.code === 'UND_ERR_SOCKET') return 'occupied';
    if (error.cause?.message === 'bad port') {
      throw new Error(`Browsers block the port in ${url}. Set PORT to a different port.`);
    }
    throw new Error(`Could not check ${url}: ${error.cause?.message || error.message}`);
  }
}

function openBrowser(url) {
  console.log(`Opening ${url} in your default browser.`);
  const result = spawnSync(cmd, ['/d', '/c', 'start "" "%ASSET_VIEWER_URL%"'], {
    env: { ...process.env, ASSET_VIEWER_URL: url },
    stdio: 'inherit',
    windowsVerbatimArguments: true,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`Could not open the default browser. Open ${url} manually.`);
  }
}

async function main() {
  let getWebConfig;
  try {
    ({ getWebConfig } = require('../server'));
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    throw new Error(`A required module is missing. Run npm install in the project folder.\n${error.message}`);
  }

  const config = getWebConfig();
  const url = browserUrl(config);
  const probe = () => checkService(url, config.workspaceId);
  const occupied = () => new Error(`The port for ${url} is already in use by another service or checkout. Stop it or set PORT to a free port.`);
  const status = await probe();
  if (status === 'ready') {
    console.log('AssetViewer is already running from this workspace.');
    openBrowser(url);
    return;
  }
  if (status === 'occupied') throw occupied();

  console.log(`Starting AssetViewer at ${url} with npm start...`);
  const server = spawn(cmd, ['/d', '/c', 'npm.cmd', 'start'], { stdio: 'inherit' });
  let spawnError;
  const exited = new Promise((resolve) => {
    server.once('error', (error) => {
      spawnError = error;
      resolve(1);
    });
    server.once('exit', resolve);
  });
  const waitForReady = async () => {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const state = await probe();
      if (state === 'ready') return;
      if (state === 'occupied') throw occupied();
      if (spawnError) throw spawnError;
      if (server.exitCode !== null || server.signalCode !== null) {
        throw new Error(`npm start ended before AssetViewer was ready (${server.signalCode || `exit code ${server.exitCode}`}). Check the npm output above.`);
      }
      await delay(250);
    }
    throw new Error(`AssetViewer did not respond at ${url} within 30 seconds. Check the npm output above.`);
  };

  try {
    await waitForReady();
    openBrowser(url);
  } catch (error) {
    server.unref();
    throw error;
  }
  process.exitCode = (await exited) ?? 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
