const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { collectModelReferences } = require('../lib/github-model-references');
const network = require('../lib/net');
const originalHttpGet = network.httpGet;
let delayedRequest;
network.httpGet = (...args) => {
  if (!delayedRequest) throw new Error('Unexpected network request in fixture test');
  return delayedRequest(...args);
};
const github = require('../lib/github');

async function main() {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'assetviewer-full-download-'));
  const requested = [];
  let failedPath = null;
  const files = {
    'models/hero/hero.model3.json': JSON.stringify({ FileReferences: { Moc: 'hero.moc3', Textures: ['textures/hero.png'], Expressions: [{ File: 'smile.exp3.json' }], Motions: { Idle: [{ File: 'motions/idle.motion3.json', Sound: '../shared/voice.wav' }] } } }),
    'models/hero/hero.moc3': 'moc', 'models/hero/textures/hero.png': 'texture',
    'models/hero/smile.exp3.json': '{}', 'models/hero/motions/idle.motion3.json': '{}', 'models/shared/voice.wav': 'audio',
    'spine/skeleton.json': '{"skeleton":{"spine":"4.2.43"}}',
    'spine/skeleton.atlas': 'page\nsize: 1,1\nregion.png\n  bounds: 0,0,1,1\n', 'spine/page': 'texture',
  };
  const original = github.fetchGitHubFileCached;
  github.fetchGitHubFileCached = async (repo, relative, cache) => {
    requested.push(relative);
    assert.equal(repo.id, 'repo-one');
    if (relative === failedPath) throw new Error('Simulated failed download');
    assert(relative in files, `Unexpected download: ${relative}`);
    const filePath = path.join(cache, repo.id, relative);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, files[relative]);
    return { filePath, fromCache: false };
  };
  let server;
  try {
    const manifest = (directory) => Object.entries(files).filter(([name]) => name.startsWith(directory + '/')).map(([name, body]) => ({ name: path.posix.basename(name), relPath: name.slice(directory.length + 1), size: Buffer.byteLength(body) }));
    const live = { id: 'live', name: 'hero', engine: 'live2d', source: 'github', githubRepoId: 'repo-one', relDir: 'models/hero', relPath: 'models/hero/hero.model3.json', filesManifest: manifest('models/hero') };
    const spine = { id: 'spine', name: 'skeleton', engine: 'spine', source: 'github', githubRepoId: 'repo-one', relDir: 'spine', relPath: 'spine/skeleton.json', atlasUrl: '/gh-raw/repo-one/spine/skeleton.atlas', filesManifest: manifest('spine') };
    assert.throws(() => collectModelReferences(live, { settings: { FileReferences: { Moc: '../../../escape' } } }), /越过/);
    fs.writeFileSync(path.join(temporary, 'state.json'), JSON.stringify({ githubRepos: [{ id: 'repo-one', owner: 'fixture', repo: 'models' }], githubModels: { 'repo-one': [live, spine] } }));
    const { startServer } = require('../server');
    const started = await startServer({ port: 0, dataDir: temporary, modelsDir: path.join(temporary, 'models'), uploadsDir: path.join(temporary, 'uploads'), samplesDir: path.join(temporary, 'samples') });
    server = started.server;
    const download = async (model, all) => {
      requested.length = 0;
      const response = await fetch(`${started.url}/api/models/${model}/prefetch${all ? '?all=1' : ''}`, { method: 'POST' });
      assert.equal(response.status, 200);
      const events = (await response.text()).trim().split('\n').map(JSON.parse);
      return events.at(-1);
    };
    let done = await download('live', true);
    assert.equal(done.type, 'done'); assert.deepEqual(done.failedFiles, []);
    for (const expected of ['models/hero/smile.exp3.json', 'models/hero/motions/idle.motion3.json', 'models/shared/voice.wav']) assert(requested.includes(expected), `Full download omitted ${expected}`);
    await download('live', false);
    assert(!requested.some((p) => /motion3|exp3|wav/.test(p)), 'Normal first-frame prefetch must stay lightweight');
    done = await download('spine', true);
    assert.deepEqual(done.failedFiles, []); assert(requested.includes('spine/page'));
    assert(!requested.includes('spine/region.png'), 'Atlas region names must not become page downloads');
    failedPath = 'models/hero/motions/idle.motion3.json';
    done = await download('live', true);
    assert.equal(done.failedFiles.length, 1, 'Failures must be reported, not marked complete');
    const imported = path.join(temporary, 'uploads', 'keep.model3.json');
    fs.mkdirSync(path.dirname(imported), { recursive: true });
    fs.writeFileSync(imported, '{"FileReferences":{"Moc":"keep.moc3"}}');
    fs.writeFileSync(path.join(path.dirname(imported), 'keep.moc3'), 'keep model');
    fs.writeFileSync(path.join(temporary, 'thumbnails', 'fixture.webp'), 'thumbnail');
    const savedState = fs.readFileSync(path.join(temporary, 'state.json'), 'utf8');
    const clear = await fetch(`${started.url}/api/cache/clear-all`, { method: 'POST' });
    const cleared = await clear.json();
    assert.equal(clear.status, 200); assert.equal(cleared.cache.fileCount, 0);
    assert.deepEqual(fs.readdirSync(path.join(temporary, 'thumbnails')), []);
    assert(fs.existsSync(imported), 'Clearing caches must retain imported models');
    assert.equal(fs.readFileSync(path.join(temporary, 'state.json'), 'utf8'), savedState, 'Clearing caches must retain repository and account configuration');
    assert(cleared.models.filter((m) => m.source === 'github').every((m) => !m.cached && !m.thumbUrl));
    let release;
    delayedRequest = () => new Promise((resolve) => { release = resolve; });
    const raceCache = path.join(temporary, 'race-cache');
    const lateDownload = original({ id: 'repo-one', owner: 'fixture', repo: 'models' }, 'late.json', raceCache);
    github.clearCache(raceCache);
    release({ ok: true, buffer: Buffer.from('{}') });
    await assert.rejects(lateDownload, /缓存已清除/);
    assert(!fs.existsSync(path.join(raceCache, 'repo-one', 'late.json')), 'In-flight downloads must not recreate cleared caches');
    console.log('Desktop full-download integration passed: all references, shared audio, atlas pages, lightweight default, failure reporting and path safety.');
  } finally {
    github.fetchGitHubFileCached = original;
    network.httpGet = originalHttpGet;
    if (server) await new Promise((resolve) => server.close(resolve));
    const resolved = path.resolve(temporary);
    if (!resolved.startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Test cleanup escaped temporary directory');
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
