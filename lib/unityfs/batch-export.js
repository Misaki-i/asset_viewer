const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { promisify } = require('node:util');

const probe = promisify(execFile);
const pythonProbe = 'import sys; assert sys.version_info >= (3, 11); import UnityPy, PIL';

async function findPython() {
  const commands = process.platform === 'win32'
    ? [['python'], ['py', '-3'], ['python3']]
    : [['python3'], ['python']];
  for (const [command, ...args] of commands) {
    try {
      await probe(command, [...args, '-c', pythonProbe], { windowsHide: true, timeout: 10000 });
      return { command, args };
    } catch {
      // Try the other standard launchers before reporting the missing runtime.
    }
  }
  return null;
}

class BundleBatchExport {
  constructor(scriptDir = path.join(__dirname, '../../scripts'), pythonScript = path.join(scriptDir, 'export-bundle-assets.py')) {
    this.scriptDir = scriptDir;
    this.pythonScript = pythonScript;
    this.state = null;
    this.task = null;
  }

  async start(directory) {
    if (this.task) return { error: 'busy', state: this.state };
    if (typeof directory !== 'string' || !path.isAbsolute(directory)) return { error: 'selectDirectory' };
    let source;
    try {
      source = await fs.realpath(directory);
      if (!(await fs.stat(source)).isDirectory()) return { error: 'selectDirectory' };
    } catch {
      return { error: 'selectDirectory' };
    }
    if (this.task) return { error: 'busy', state: this.state };

    const output = path.join(source, 'Output');
    this.state = { phase: 'preparing', source, output, done: 0, total: 0, failed: 0, counts: {}, running: true };
    this.task = { cancelled: false };
    this.task.finished = this.run(this.task).finally(() => { this.task = null; });
    return { state: this.state };
  }

  async cancel() {
    const task = this.task;
    if (task) {
      task.cancelled = true;
      if (task.cancelFile) await fs.writeFile(task.cancelFile, '').catch((error) => {
        if (this.task === task && error.code !== 'ENOENT') throw error;
      });
      if (this.state.running) this.state = { ...this.state, phase: 'stopping' };
    }
    return this.state;
  }

  update(message, task) {
    const patch = {};
    for (const key of ['done', 'total', 'failed', 'counts', 'last', 'issues', 'validationProblems', 'unverifiedSpine']) {
      if (Object.hasOwn(message, key)) patch[key] = message[key];
    }
    if (message.lastError) patch.lastError = message.lastError;
    if (['scanning', 'exporting', 'validating'].includes(message.event) && !task.cancelled) patch.phase = message.event;
    this.state = { ...this.state, ...patch };
  }

  async run(task) {
    let temporary;
    let diagnostics = '';
    try {
      const python = await findPython();
      if (task.cancelled) {
        this.finish('cancelled');
        return;
      }
      if (!python) {
        this.finish('error', { reason: 'missingPython' });
        return;
      }
      await fs.access(this.pythonScript);
      temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'assetviewer-batch-'));
      task.cancelFile = path.join(temporary, 'cancel');
      if (task.cancelled) {
        this.finish('cancelled');
        return;
      }
      const { source } = this.state;
      const args = [...python.args, '-u', this.pythonScript, source, '--bundles-only', '--cancel-file', task.cancelFile];
      const child = spawn(python.command, args, {
        cwd: os.tmpdir(), windowsHide: true,
        env: {
          ...process.env,
          ASSETVIEWER_NODE: process.execPath,
          ASSETVIEWER_NODE_SCRIPTS: this.scriptDir,
          ASSETVIEWER_ELECTRON_NODE: process.versions.electron ? '1' : '0',
          PYTHONUTF8: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => { diagnostics = (diagnostics + chunk).slice(-4000); });
      let terminal;
      const lines = readline.createInterface({ input: child.stdout });
      lines.on('line', (line) => {
        let message;
        try { message = JSON.parse(line); } catch { return; }
        if (!message?.event) return;
        this.update(message, task);
        if (['complete', 'cancelled', 'error'].includes(message.event)) terminal = message;
      });
      const code = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', resolve);
      });
      if (terminal?.event === 'complete') {
        this.finish(code === 0 ? 'complete' : 'partial', { reports: true });
      } else if (terminal?.event === 'cancelled') {
        this.finish('cancelled');
      } else {
        this.finish('error', { reason: terminal?.reason || 'workerError', diagnostics: diagnostics.trim() });
      }
    } catch (error) {
      this.finish('error', { reason: 'workerError', diagnostics: error.message });
    } finally {
      if (temporary) {
        await fs.unlink(path.join(temporary, 'cancel')).catch(() => {});
        await fs.rmdir(temporary).catch(() => {});
      }
    }
  }

  finish(phase, details = {}) {
    this.state = { ...this.state, ...details, phase, running: false };
  }
}

module.exports = { BundleBatchExport };
