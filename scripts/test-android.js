const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const work = path.join(root, 'android/build');
const jdk = process.env.JAVA_HOME || (process.platform === 'win32' ? 'D:/Program Files/Android/Android Studio/jbr' : '/Applications/Android Studio.app/Contents/jbr/Contents/Home');
const jar = path.join(work, 'test-deps/json.jar');
const hash = '3ea61b2a06e31edf1c91134fe9106b0ebb16628be169f3db75bc7a2b06b45796';
const output = path.join(work, 'tests');
const win = process.platform === 'win32';
function run(tool, args) {
  const result = spawnSync(path.join(jdk, 'bin', tool + (win ? '.exe' : '')), args, { stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status) throw new Error(tool + ' failed');
}
function sources(dir) { return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? sources(path.join(dir, e.name)) : e.name.endsWith('.java') ? [path.join(dir, e.name)] : []); }
(async () => {
  fs.mkdirSync(path.dirname(jar), { recursive: true }); fs.mkdirSync(output, { recursive: true });
  if (!fs.existsSync(jar)) await new Promise((resolve, reject) => {
    https.get('https://repo.maven.apache.org/maven2/org/json/json/20250517/json-20250517.jar', (res) => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error('Test JSON dependency download failed')); return; }
      const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('error', reject);
      res.on('end', () => { fs.writeFileSync(jar, Buffer.concat(chunks)); resolve(); });
    }).on('error', reject);
  });
  if (crypto.createHash('sha256').update(fs.readFileSync(jar)).digest('hex') !== hash) throw new Error('JSON dependency checksum mismatch');
  run('javac', ['-encoding', 'UTF-8', '--release', '8', '-classpath', jar, '-d', output,
    ...['OfflineLibrary', 'ModelImporter', 'GitHubLibrary', 'GitHubHttp', 'DownloadQueue'].map((name) => path.join(root, 'android/src/com/assetviewer/android', name + '.java')), ...sources(path.join(root, 'android/tests'))]);
  run('java', ['-cp', [output, jar].join(path.delimiter), 'com.assetviewer.android.OfflineLibraryTest']);
  run('java', ['-cp', [output, jar].join(path.delimiter), 'com.assetviewer.android.GitHubLibraryTest']);
  run('java', ['-cp', [output, jar].join(path.delimiter), 'com.assetviewer.android.DownloadQueueTest']);
  if (process.argv.includes('--live')) run('java', ['-cp', [output, jar].join(path.delimiter), 'com.assetviewer.android.GitHubLiveTest']);
})().catch((error) => { console.error(error); process.exitCode = 1; });
