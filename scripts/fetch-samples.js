const fs = require('fs');
const path = require('path');

const SAMPLES_DIR = path.resolve(__dirname, '..', 'models', 'samples');

async function downloadFile(urls, destPath) {
  if (fs.existsSync(destPath) && fs.statSync(destPath).size > 0) {
    return fs.readFileSync(destPath);
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    for (const url of urls) {
      try {
        const res = await fetch(url, {
          signal: AbortSignal.timeout(45000),
          redirect: 'follow',
        });
        if (!res.ok) {
          lastErr = new Error(`HTTP ${res.status} for ${url}`);
          continue;
        }
        const buf = Buffer.from(await res.arrayBuffer());
        fs.writeFileSync(destPath, buf);
        return buf;
      } catch (err) {
        lastErr = err;
      }
    }
  }
  throw lastErr || new Error(`Failed to download ${destPath}`);
}

async function runPool(items, concurrency, fn) {
  const queue = [...items];
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (queue.length > 0) {
      const item = queue.shift();
      await fn(item);
    }
  });
  await Promise.all(workers);
}

async function fetchLive2DModel(name, baseUrls, entryFile) {
  console.log(`Downloading Live2D sample: ${name}...`);
  const outDir = path.join(SAMPLES_DIR, name);
  const entryUrls = baseUrls.map((b) => `${b}/${entryFile}`);
  const raw = await downloadFile(entryUrls, path.join(outDir, entryFile));
  const json = JSON.parse(raw.toString('utf8'));
  const refs = json.FileReferences || {};

  const relFiles = new Set();
  if (refs.Moc) relFiles.add(refs.Moc);
  if (refs.Physics) relFiles.add(refs.Physics);
  if (refs.Pose) relFiles.add(refs.Pose);
  if (refs.DisplayInfo) relFiles.add(refs.DisplayInfo);
  if (Array.isArray(refs.Textures)) refs.Textures.forEach((t) => relFiles.add(t));
  if (Array.isArray(refs.Expressions)) {
    refs.Expressions.forEach((e) => {
      if (e && e.File) relFiles.add(e.File);
    });
  }
  if (refs.Motions && typeof refs.Motions === 'object') {
    Object.values(refs.Motions).forEach((arr) => {
      if (!Array.isArray(arr)) return;
      arr.forEach((m) => {
        if (m && m.File) relFiles.add(m.File);
        if (m && m.Sound) relFiles.add(m.Sound);
      });
    });
  }

  const list = Array.from(relFiles);
  await runPool(list, 5, async (rel) => {
    const urls = baseUrls.map((b) => `${b}/${rel}`);
    await downloadFile(urls, path.join(outDir, rel));
  });
  console.log(`✓ ${name}: ready (${list.length + 1} files).`);
}

async function fetchSpineModel(name, baseUrls, files) {
  console.log(`Downloading Spine sample: ${name}...`);
  const outDir = path.join(SAMPLES_DIR, name);
  await runPool(files, 3, async (f) => {
    const urls = baseUrls.map((b) => `${b}/${f}`);
    await downloadFile(urls, path.join(outDir, f));
  });
  console.log(`✓ ${name}: ready (${files.length} files).`);
}

async function main() {
  // 1. Live2D Cubism 4: Hiyori
  await fetchLive2DModel(
    'Hiyori',
    [
      'https://cdn.jsdelivr.net/gh/Live2D/CubismWebSamples@develop/Samples/Resources/Hiyori',
      'https://raw.githubusercontent.com/Live2D/CubismWebSamples/develop/Samples/Resources/Hiyori',
    ],
    'Hiyori.model3.json'
  );

  // 2. Live2D Cubism 4: Haru (includes Expressions, Motions, HitAreas)
  await fetchLive2DModel(
    'Haru',
    [
      'https://cdn.jsdelivr.net/gh/Live2D/CubismWebSamples@develop/Samples/Resources/Haru',
      'https://raw.githubusercontent.com/Live2D/CubismWebSamples/develop/Samples/Resources/Haru',
    ],
    'Haru.model3.json'
  );

  // 3. Spine 4.2: spineboy-pro
  await fetchSpineModel(
    'Spineboy',
    [
      'https://cdn.jsdelivr.net/gh/EsotericSoftware/spine-runtimes@4.2/examples/spineboy/export',
      'https://raw.githubusercontent.com/EsotericSoftware/spine-runtimes/4.2/examples/spineboy/export',
    ],
    ['spineboy-pro.json', 'spineboy-pma.atlas', 'spineboy-pma.png']
  );

  // 4. Spine 3.8: raptor-pro
  await fetchSpineModel(
    'Raptor38',
    [
      'https://cdn.jsdelivr.net/gh/EsotericSoftware/spine-runtimes@3.8/examples/raptor/export',
      'https://raw.githubusercontent.com/EsotericSoftware/spine-runtimes/3.8/examples/raptor/export',
    ],
    ['raptor-pro.json', 'raptor-pma.atlas', 'raptor-pma.png']
  );

  console.log('All sample models ready!');
}

main().catch((err) => {
  console.error('Sample download failed:', err.message);
  process.exit(1);
});
