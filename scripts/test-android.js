const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { httpGet } = require('../lib/net');
const root = path.resolve(__dirname, '..');
const work = path.join(root, 'android/build');
const win = process.platform === 'win32';
function detectJdk() {
  const candidates = [
    process.env.JAVA_HOME,
    win && 'D:/Program Files/Android/Android Studio/jbr',
    win && 'C:/Program Files/Android/Android Studio/jbr',
    !win && '/Applications/Android Studio.app/Contents/jbr/Contents/Home',
  ];
  if (process.platform === 'darwin') {
    const out = spawnSync('/usr/libexec/java_home', { encoding: 'utf8' });
    if (out.status === 0 && out.stdout.trim()) candidates.push(out.stdout.trim());
  }
  return candidates.find((dir) => dir && fs.existsSync(path.join(dir, 'bin', 'javac' + (win ? '.exe' : '')))) || '';
}
const jdk = detectJdk();
const jar = path.join(work, 'test-deps/json.jar');
const hash = '3ea61b2a06e31edf1c91134fe9106b0ebb16628be169f3db75bc7a2b06b45796';
const output = path.join(work, 'tests');
function run(tool, args) {
  const binary = jdk ? path.join(jdk, 'bin', tool + (win ? '.exe' : '')) : tool;
  const result = spawnSync(binary, args, { stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status) throw new Error(tool + ' failed');
}
function sources(dir) { return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? sources(path.join(dir, e.name)) : e.name.endsWith('.java') ? [path.join(dir, e.name)] : []); }
(async () => {
  fs.mkdirSync(path.dirname(jar), { recursive: true }); fs.mkdirSync(output, { recursive: true });
  if (!fs.existsSync(jar)) {
    const res = await httpGet('https://repo.maven.apache.org/maven2/org/json/json/20250517/json-20250517.jar');
    if (!res.ok) throw new Error(`Test JSON dependency download failed (HTTP ${res.status})`);
    fs.writeFileSync(jar, res.buffer);
  }
  if (crypto.createHash('sha256').update(fs.readFileSync(jar)).digest('hex') !== hash) throw new Error('JSON dependency checksum mismatch');
  run('javac', ['-encoding', 'UTF-8', '--release', '8', '-classpath', jar, '-d', output,
    ...['OfflineLibrary', 'ModelImporter', 'GitHubLibrary', 'GitHubHttp', 'DownloadQueue', 'CodeupProvider', 'GiteeProvider'].map((name) => path.join(root, 'android/src/com/assetviewer/android', name + '.java')), ...sources(path.join(root, 'android/tests'))]);
  run('java', ['-cp', [output, jar].join(path.delimiter), 'com.assetviewer.android.OfflineLibraryTest']);
  run('java', ['-cp', [output, jar].join(path.delimiter), 'com.assetviewer.android.GitHubLibraryTest']);
  run('java', ['-cp', [output, jar].join(path.delimiter), 'com.assetviewer.android.DownloadQueueTest']);
  run('java', ['-cp', [output, jar].join(path.delimiter), 'com.assetviewer.android.CodeupProviderTest']);
  run('java', ['-cp', [output, jar].join(path.delimiter), 'com.assetviewer.android.GiteeProviderTest']);
  if (process.argv.includes('--live')) run('java', ['-cp', [output, jar].join(path.delimiter), 'com.assetviewer.android.GitHubLiveTest']);
})().catch((error) => { console.error(error); process.exitCode = 1; });
