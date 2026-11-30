/* Dependency-free Android build using the official SDK tools and a JDK. */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const win = process.platform === 'win32';
const release = process.argv.includes('--release');
function findDirectory(candidates, label) {
  const found = candidates.filter(Boolean).find((dir) => fs.existsSync(dir));
  if (!found) throw new Error(`${label} not found. See android/README.md.`);
  return found;
}
function findJdk() {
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
  const found = candidates.find((dir) => dir && fs.existsSync(path.join(dir, 'bin', 'javac' + (win ? '.exe' : ''))));
  if (found) return found;
  const probe = spawnSync('javac', ['-version'], { stdio: 'ignore', windowsHide: true });
  if (!probe.error && probe.status === 0) return '';
  throw new Error('JDK not found. See android/README.md.');
}
function findPlatform(sdkDir) {
  const preferred = path.join(sdkDir, 'platforms/android-36/android.jar');
  if (fs.existsSync(preferred)) return preferred;
  const platformsDir = path.join(sdkDir, 'platforms');
  if (fs.existsSync(platformsDir)) {
    const candidates = fs.readdirSync(platformsDir)
      .map((name) => {
        const match = /^android-(\d+)(?:\.(\d+))?$/.exec(name);
        if (!match) return null;
        const major = Number(match[1]);
        const minor = Number(match[2] || 0);
        const jarPath = path.join(platformsDir, name, 'android.jar');
        return major >= 36 && fs.existsSync(jarPath) ? { major, minor, jarPath } : null;
      })
      .filter(Boolean)
      .sort((a, b) => (b.major - a.major) || (b.minor - a.minor));
    if (candidates.length) return candidates[0].jarPath;
  }
  throw new Error('Install Android SDK Platform 36 (or newer) in Android Studio.');
}
const sdk = findDirectory([process.env.ANDROID_SDK_ROOT, process.env.ANDROID_HOME,
  win && 'D:/Android/Sdk', win && path.join(os.homedir(), 'AppData/Local/Android/Sdk'),
  !win && path.join(os.homedir(), 'Library/Android/sdk'), !win && path.join(os.homedir(), 'Android/Sdk')], 'Android SDK');
const jdk = findJdk();
const platform = findPlatform(sdk);
const versions = fs.readdirSync(path.join(sdk, 'build-tools')).filter((v) => /^\d+\.\d+\.\d+$/.test(v)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).reverse();
const tools = path.join(sdk, 'build-tools', versions[0] || '36.0.0');
const work = path.join(root, 'android/build');
const output = path.join(root, 'dist');
const bin = (tool) => (jdk ? path.join(jdk, 'bin', tool + (win ? '.exe' : '')) : tool);
const sdkBin = (tool) => path.join(tools, tool + (win ? '.exe' : ''));
function run(command, args, cwd = root, extraEnv = {}) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', env: { ...process.env, ...extraEnv }, windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${path.basename(command)} failed (${result.status})`);
}
function files(dir, extension) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory()
    ? files(path.join(dir, entry.name), extension) : entry.name.endsWith(extension) ? [path.join(dir, entry.name)] : []);
}
for (const dir of ['classes', 'dex', 'gen', 'package']) {
  const target = path.resolve(work, dir);
  if (!target.startsWith(path.resolve(root, 'android/build') + path.sep)) throw new Error('Build cleanup path escaped workspace');
  fs.rmSync(target, { recursive: true, force: true });
}
for (const dir of ['classes', 'dex', 'gen', 'package/assets/public', 'res']) fs.mkdirSync(path.join(work, dir), { recursive: true });
fs.mkdirSync(output, { recursive: true });
// Copy only self-contained web assets; no tokens, user data, Node modules or desktop process.
const assets = path.join(work, 'package/assets/public');
for (const dir of ['js', 'css', 'vendor']) fs.cpSync(path.join(root, 'public', dir), path.join(assets, dir), { recursive: true });
let html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
html = html.replace('</head>', '  <link rel="stylesheet" href="/css/android.css" />\n</head>')
  .replace('<script src="/js/app.js"></script>', '<script src="/js/native-offline.js"></script>\n  <script src="/js/app.js"></script>');
fs.writeFileSync(path.join(assets, 'index.html'), html);
const resources = path.join(work, 'resources.zip');
const unsigned = path.join(work, 'unsigned.apk');
const aligned = path.join(work, 'aligned.apk');
console.log('Compiling Android resources and offline host…');
run(sdkBin('aapt2'), ['compile', '--dir', path.join(root, 'android/res'), '-o', resources]);
run(sdkBin('aapt2'), ['link', '-o', unsigned, '-I', platform, '--manifest', path.join(root, 'android/AndroidManifest.xml'), '--java', path.join(work, 'gen'), resources]);
run(bin('javac'), ['-encoding', 'UTF-8', '--release', '8', '-classpath', platform, '-d', path.join(work, 'classes'), ...files(path.join(root, 'android/src'), '.java'), ...files(path.join(work, 'gen'), '.java')]);
run(bin('jar'), ['cf', path.join(work, 'classes.jar'), '-C', path.join(work, 'classes'), '.']);
run(bin('java'), ['-cp', path.join(tools, 'lib/d8.jar'), 'com.android.tools.r8.D8', '--lib', platform, '--min-api', '26', '--output', path.join(work, 'dex'), path.join(work, 'classes.jar')]);
run(bin('jar'), ['uf', unsigned, '-C', path.join(work, 'dex'), 'classes.dex', '-C', path.join(work, 'package'), 'assets']);
run(sdkBin('zipalign'), ['-f', '-p', '4', unsigned, aligned]);
let key = process.env.APK_KEYSTORE;
let alias = process.env.APK_KEY_ALIAS;
let storePassword = process.env.APK_STORE_PASSWORD;
let keyPassword = process.env.APK_KEY_PASSWORD || storePassword;
if (release && (!key || !alias || !storePassword || !keyPassword)) throw new Error('Release signing requires APK_KEYSTORE, APK_KEY_ALIAS, APK_STORE_PASSWORD (and optionally APK_KEY_PASSWORD).');
if (!release) {
  key = path.join(root, 'android/debug.keystore'); alias = 'androiddebugkey'; storePassword = keyPassword = 'android';
  if (!fs.existsSync(key)) run(bin('keytool'), ['-genkeypair', '-keystore', key, '-storepass', storePassword, '-keypass', keyPassword, '-alias', alias, '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000', '-dname', 'CN=AssetViewer Development,O=AssetViewer,C=CN']);
}
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const apk = path.join(output, `AssetViewer-${version}-android-offline-${release ? 'release' : 'debug'}.apk`);
const signer = ['-jar', path.join(tools, 'lib/apksigner.jar')];
run(bin('java'), [...signer, 'sign', '--ks', path.resolve(key), '--ks-key-alias', alias, '--ks-pass', 'env:AV_APK_STORE_PASS', '--key-pass', 'env:AV_APK_KEY_PASS', '--out', apk, aligned], root,
  { AV_APK_STORE_PASS: storePassword, AV_APK_KEY_PASS: keyPassword });
run(bin('java'), [...signer, 'verify', '--verbose', apk]);
run(sdkBin('zipalign'), ['-c', '4', apk]);
console.log(`APK ready: ${apk} (${(fs.statSync(apk).size / 1024 / 1024).toFixed(1)} MB)`);
