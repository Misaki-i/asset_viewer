const assert = require('assert');
const fs = require('fs');
const { parseRepoInput, maskToken } = require('../lib/github');
const { startServer } = require('../server');

async function runTests() {
  // 1. Unit tests: parseRepoInput & maskToken
  assert.deepStrictEqual(parseRepoInput('Misaki-i/my-spine'), {
    owner: 'Misaki-i', repo: 'my-spine', branch: '', subPath: '',
  });
  assert.deepStrictEqual(parseRepoInput('https://github.com/Misaki-i/my-spine.git', 'dev', 'chars/'), {
    owner: 'Misaki-i', repo: 'my-spine', branch: 'dev', subPath: 'chars',
  });
  assert.deepStrictEqual(parseRepoInput('https://github.com/EsotericSoftware/spine-runtimes/tree/4.2/examples/spineboy/export'), {
    owner: 'EsotericSoftware', repo: 'spine-runtimes', branch: '4.2', subPath: 'examples/spineboy/export',
  });
  assert.strictEqual(maskToken('ghp_1234567890abcdef'), 'ghp_12••••cdef');
  assert.strictEqual(maskToken(''), '');

  // 2. End-to-end server test against real GitHub API + cache HIT/MISS + token masking
  const tmpData = '/tmp/av-gh-test-data';
  const tmpUploads = '/tmp/av-gh-test-uploads';
  fs.rmSync(tmpData, { recursive: true, force: true });
  fs.rmSync(tmpUploads, { recursive: true, force: true });

  const { server, url } = await startServer({
    port: 0,
    dataDir: tmpData,
    uploadsDir: tmpUploads,
  });

  try {
    // Connect & scan EsotericSoftware/spine-runtimes (4.2, examples/spineboy/export)
    const addRes = await fetch(`${url}/api/github/repos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repo: 'https://github.com/EsotericSoftware/spine-runtimes/tree/4.2/examples/spineboy/export',
        token: '',
      }),
    });
    const addJson = await addRes.json();
    assert.strictEqual(addRes.status, 200, `Add repo failed: ${JSON.stringify(addJson)}`);
    assert(addJson.discoveredCount >= 1, 'Should discover Spineboy model');
    const ghModel = addJson.models.find((m) => m.source === 'github');
    assert(ghModel, 'GitHub model should appear in models list');
    assert.strictEqual(ghModel.engine, 'spine');
    assert(ghModel.entryUrl.startsWith('/gh-raw/'), 'entryUrl must route through /gh-raw proxy');

    // Verify files inspector works for GitHub models
    const filesRes = await fetch(`${url}/api/models/${encodeURIComponent(ghModel.id)}/files`);
    const filesJson = await filesRes.json();
    assert.strictEqual(filesRes.status, 200);
    assert(filesJson.files.length >= 3, 'Should list sibling files in GitHub model folder');

    // First fetch through /gh-raw -> MISS (downloads from GitHub & caches to disk)
    const raw1 = await fetch(`${url}${ghModel.atlasUrl}`);
    assert.strictEqual(raw1.status, 200);
    assert.strictEqual(raw1.headers.get('x-assetviewer-cache'), 'MISS');
    const text1 = await raw1.text();
    assert(text1.includes('spineboy'), 'Atlas content should be valid');

    // Second fetch through /gh-raw -> HIT (instant from local disk cache!)
    const raw2 = await fetch(`${url}${ghModel.atlasUrl}`);
    assert.strictEqual(raw2.status, 200);
    assert.strictEqual(raw2.headers.get('x-assetviewer-cache'), 'HIT');

    // Verify cache stats reflect cached file
    const listRes = await fetch(`${url}/api/github/repos`);
    const listJson = await listRes.json();
    assert(listJson.cache.fileCount >= 1 && listJson.cache.totalBytes > 0, 'Cache stats should be > 0');
    assert(!('token' in listJson.repos[0]), 'Raw token must NEVER be returned to client');

    // Clear cache
    const clrRes = await fetch(`${url}/api/github/cache/clear`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const clrJson = await clrRes.json();
    assert.strictEqual(clrJson.cache.fileCount, 0);

    // Delete repo
    const delRes = await fetch(`${url}/api/github/repos/${encodeURIComponent(addJson.repo.id)}`, { method: 'DELETE' });
    const delJson = await delRes.json();
    assert.strictEqual(delRes.status, 200);
    assert.strictEqual(delJson.repos.length, 0);

    console.log('ALL GITHUB PRIVATE REPO & CACHE TESTS PASSED!');
    console.log(`Discovered "${ghModel.name}" (${ghModel.entryUrl}), verified MISS -> HIT local disk cache, files manifest, cache clear, and repo removal.`);
  } finally {
    server.close();
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpUploads, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('GITHUB TEST FAILED:', err);
  process.exit(1);
});
