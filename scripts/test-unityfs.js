const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { parseUnityFS } = require('../lib/unityfs/parser');
const { detectModelsFromAssets, buildModelFiles, buildZipBufferFromFiles } = require('../lib/unityfs/assembler');
const { decompressLZ4Block, decodeTexture2D, encodePNG } = require('../lib/unityfs/compress');
const { startServer } = require('../server');

// Simple literal-only LZ4 block encoder (valid LZ4 block format for testing)
function encodeLZ4Literals(src) {
  const chunks = [];
  let offset = 0;
  while (offset < src.length) {
    const chunkLen = Math.min(src.length - offset, 65000);
    const tokHi = Math.min(chunkLen, 15);
    chunks.push(Buffer.from([tokHi << 4]));
    if (chunkLen >= 15) {
      let rem = chunkLen - 15;
      while (rem >= 255) {
        chunks.push(Buffer.from([255]));
        rem -= 255;
      }
      chunks.push(Buffer.from([rem]));
    }
    chunks.push(src.subarray(offset, offset + chunkLen));
    offset += chunkLen;
  }
  return Buffer.concat(chunks);
}

function writeAlignedString(str) {
  const b = Buffer.from(str, 'utf8');
  const pad = (4 - (b.length % 4)) % 4;
  const len = Buffer.alloc(4);
  len.writeInt32LE(b.length, 0);
  return Buffer.concat([len, b, Buffer.alloc(pad)]);
}

function writeAlignedBytes(buf) {
  const pad = (4 - (buf.length % 4)) % 4;
  const len = Buffer.alloc(4);
  len.writeInt32LE(buf.length, 0);
  return Buffer.concat([len, buf, Buffer.alloc(pad)]);
}

function buildTypeTreeBlob(nodesSpec) {
  const strParts = [];
  const strOffsets = new Map();
  let curOff = 0;
  function intern(s) {
    if (strOffsets.has(s)) return strOffsets.get(s);
    const b = Buffer.from(s + '\0', 'utf8');
    strOffsets.set(s, curOff);
    strParts.push(b);
    curOff += b.length;
    return strOffsets.get(s);
  }

  const nodeBufs = nodesSpec.map(([level, type, name, metaFlag = 0], idx) => {
    const nb = Buffer.alloc(32); // v19+ node = 32 bytes
    nb.writeUInt16LE(1, 0); // version
    nb.writeUInt8(level, 2);
    nb.writeUInt8(type === 'Array' ? 1 : 0, 3);
    nb.writeUInt32LE(intern(type), 4);
    nb.writeUInt32LE(intern(name), 8);
    nb.writeInt32LE(-1, 12);
    nb.writeInt32LE(idx, 16);
    nb.writeInt32LE(metaFlag, 20);
    return nb;
  });

  const strBuf = Buffer.concat(strParts);
  const hdr = Buffer.alloc(8);
  hdr.writeInt32LE(nodesSpec.length, 0);
  hdr.writeInt32LE(strBuf.length, 4);
  return Buffer.concat([hdr, ...nodeBufs, strBuf]);
}

function buildSyntheticUnityFSBundle() {
  // 1. Build streaming .resS with 16x16 RGBA32 gradient texture
  const texW = 16;
  const texH = 16;
  const rgba = Buffer.alloc(texW * texH * 4);
  for (let y = 0; y < texH; y++) {
    for (let x = 0; x < texW; x++) {
      const i = (y * texW + x) * 4;
      rgba[i] = x * 16;
      rgba[i + 1] = y * 16;
      rgba[i + 2] = 220;
      rgba[i + 3] = 255;
    }
  }
  const resSBuf = rgba;
  const resSName = 'CAB-test_live2d.resS';

  // 2. Build real-ish objects for SerializedFile v21
  const haruMocPath = path.join(__dirname, '..', 'models', 'samples', 'Haru', 'Haru.moc3');
  const mocBytes = fs.existsSync(haruMocPath)
    ? fs.readFileSync(haruMocPath).subarray(0, 2048)
    : Buffer.concat([Buffer.from('MOC3', 'ascii'), Buffer.alloc(128)]);

  const physicsJson = Buffer.from(JSON.stringify({ Version: 3, PhysicsSettings: [] }), 'utf8');

  // Object 1: TextAsset (Haru.moc3)
  const objMoc = Buffer.concat([writeAlignedString('TestChar.moc3'), writeAlignedBytes(mocBytes)]);
  // Object 2: TextAsset (TestChar.physics3.json)
  const objPhy = Buffer.concat([writeAlignedString('TestChar.physics3.json'), writeAlignedBytes(physicsJson)]);
  // Object 3: Texture2D (texture_00) using m_StreamData -> CAB-test_live2d.resS
  const texHead = Buffer.alloc(12);
  texHead.writeInt32LE(texW, 0);
  texHead.writeInt32LE(texH, 4);
  texHead.writeInt32LE(4, 8); // RGBA32
  const emptyImg = Buffer.alloc(4); // len = 0
  const streamMeta = Buffer.alloc(12);
  streamMeta.writeBigUInt64LE(0n, 0); // offset
  streamMeta.writeUInt32LE(resSBuf.length, 8); // size
  const objTex = Buffer.concat([
    writeAlignedString('texture_00'),
    texHead,
    emptyImg,
    streamMeta,
    writeAlignedString(`archive:/CAB-test_live2d/${resSName}`),
  ]);

  // Object 4 & 5: GameObjects (Root + Child)
  function makeGO(name) {
    const compsLen = Buffer.alloc(4); // 0 components
    return Buffer.concat([compsLen, writeAlignedString(name)]);
  }
  const objGoRoot = makeGO('TestCharRoot');
  const objGoChild = makeGO('Drawables');

  // Object 6 & 7: Transforms (Root pathID=10, Child pathID=11)
  function makeTF(goId, childrenIds, fatherId) {
    const goPtr = Buffer.alloc(12);
    goPtr.writeInt32LE(0, 0);
    goPtr.writeBigInt64LE(BigInt(goId), 4);
    const chCount = Buffer.alloc(4);
    chCount.writeInt32LE(childrenIds.length, 0);
    const chPtrs = childrenIds.map((cid) => {
      const b = Buffer.alloc(12);
      b.writeInt32LE(0, 0);
      b.writeBigInt64LE(BigInt(cid), 4);
      return b;
    });
    const fPtr = Buffer.alloc(12);
    fPtr.writeInt32LE(0, 0);
    fPtr.writeBigInt64LE(BigInt(fatherId), 4);
    return Buffer.concat([goPtr, chCount, ...chPtrs, fPtr]);
  }
  const objTfRoot = makeTF(4, [7], 0);
  const objTfChild = makeTF(5, [], 6);

  // TypeTrees
  const ttTextAsset = buildTypeTreeBlob([
    [0, 'TextAsset', 'Base'],
    [1, 'string', 'm_Name'],
    [1, 'string', 'm_Script'],
  ]);
  const ttTexture2D = buildTypeTreeBlob([
    [0, 'Texture2D', 'Base'],
    [1, 'string', 'm_Name'],
    [1, 'int', 'm_Width'],
    [1, 'int', 'm_Height'],
    [1, 'int', 'm_TextureFormat'],
    [1, 'TypelessData', 'image data'],
    [1, 'StreamingInfo', 'm_StreamData'],
    [2, 'UInt64', 'offset'],
    [2, 'unsigned int', 'size'],
    [2, 'string', 'path'],
  ]);
  const ttGO = buildTypeTreeBlob([
    [0, 'GameObject', 'Base'],
    [1, 'vector', 'm_Component'],
    [2, 'Array', 'Array'],
    [3, 'int', 'size'],
    [3, 'ComponentPair', 'data'],
    [4, 'PPtr<Component>', 'component'],
    [5, 'int', 'm_FileID'],
    [5, 'SInt64', 'm_PathID'],
    [1, 'string', 'm_Name'],
  ]);
  const ttTF = buildTypeTreeBlob([
    [0, 'Transform', 'Base'],
    [1, 'PPtr<GameObject>', 'm_GameObject'],
    [2, 'int', 'm_FileID'],
    [2, 'SInt64', 'm_PathID'],
    [1, 'vector', 'm_Children'],
    [2, 'Array', 'Array'],
    [3, 'int', 'size'],
    [3, 'PPtr<Transform>', 'data'],
    [4, 'int', 'm_FileID'],
    [4, 'SInt64', 'm_PathID'],
    [1, 'PPtr<Transform>', 'm_Father'],
    [2, 'int', 'm_FileID'],
    [2, 'SInt64', 'm_PathID'],
  ]);

  function makeTypeEntry(classID, ttBlob) {
    const head = Buffer.alloc(4 + 1 + 2 + 16);
    head.writeInt32LE(classID, 0);
    head.writeUInt8(0, 4);
    head.writeInt16LE(-1, 5);
    const deps = Buffer.alloc(4); // 0 deps (v21)
    return Buffer.concat([head, ttBlob, deps]);
  }

  const typesBuf = Buffer.concat([
    Buffer.from([4, 0, 0, 0]), // 4 types
    makeTypeEntry(49, ttTextAsset), // typeID 0
    makeTypeEntry(28, ttTexture2D), // typeID 1
    makeTypeEntry(1, ttGO),         // typeID 2
    makeTypeEntry(4, ttTF),         // typeID 3
  ]);

  const rawObjs = [
    { pathID: 1n, typeID: 0, buf: objMoc },
    { pathID: 2n, typeID: 0, buf: objPhy },
    { pathID: 3n, typeID: 1, buf: objTex },
    { pathID: 4n, typeID: 2, buf: objGoRoot },
    { pathID: 5n, typeID: 2, buf: objGoChild },
    { pathID: 6n, typeID: 3, buf: objTfRoot },
    { pathID: 7n, typeID: 3, buf: objTfChild },
  ];

  const dataChunks = [];
  let relOff = 0;
  const objMetaEntries = [];
  for (const o of rawObjs) {
    const entry = Buffer.alloc(20);
    entry.writeBigInt64LE(o.pathID, 0);
    entry.writeUInt32LE(relOff, 8);
    entry.writeUInt32LE(o.buf.length, 12);
    entry.writeInt32LE(o.typeID, 16);
    objMetaEntries.push(entry);
    dataChunks.push(o.buf);
    relOff += o.buf.length;
  }

  const objCountBuf = Buffer.alloc(4);
  objCountBuf.writeInt32LE(rawObjs.length, 0);

  const metaParts = [
    Buffer.from('2021.3.25f1\0', 'utf8'),
    Buffer.from([5, 0, 0, 0]), // targetPlatform
    Buffer.from([1]), // enableTypeTree = true
    typesBuf,
    objCountBuf,
  ];
  const preObjMeta = Buffer.concat(metaParts);
  const padTo4 = (4 - ((20 + preObjMeta.length) % 4)) % 4;
  const metadata = Buffer.concat([preObjMeta, Buffer.alloc(padTo4), ...objMetaEntries, Buffer.alloc(16)]);
  const dataSection = Buffer.concat(dataChunks);
  const dataOffset = 20 + metadata.length;
  const cabFileSize = dataOffset + dataSection.length;

  const sfHdr = Buffer.alloc(20);
  sfHdr.writeUInt32BE(metadata.length, 0);
  sfHdr.writeUInt32BE(cabFileSize, 4);
  sfHdr.writeUInt32BE(21, 8); // SerializedFile v21
  sfHdr.writeUInt32BE(dataOffset, 12);
  sfHdr.writeUInt8(0, 16); // little endian

  const cabBuf = Buffer.concat([sfHdr, metadata, dataSection]);

  // 3. Wrap CAB + .resS inside a UnityFS v7 container with LZ4 compression!
  const payload = Buffer.concat([cabBuf, resSBuf]);
  const compressedPayload = encodeLZ4Literals(payload);

  // BlocksInfo
  const hash16 = Buffer.alloc(16);
  const blkCount = Buffer.alloc(4);
  blkCount.writeInt32BE(1, 0);
  const blkEntry = Buffer.alloc(10);
  blkEntry.writeUInt32BE(payload.length, 0);
  blkEntry.writeUInt32BE(compressedPayload.length, 4);
  blkEntry.writeUInt16BE(2, 8); // LZ4

  function makeNode(offset, size, flags, name) {
    const b = Buffer.alloc(20);
    b.writeBigInt64BE(BigInt(offset), 0);
    b.writeBigInt64BE(BigInt(size), 8);
    b.writeUInt32BE(flags, 16);
    return Buffer.concat([b, Buffer.from(name + '\0', 'utf8')]);
  }
  const nodeCount = Buffer.alloc(4);
  nodeCount.writeInt32BE(2, 0);
  const blocksInfoRaw = Buffer.concat([
    hash16,
    blkCount,
    blkEntry,
    nodeCount,
    makeNode(0, cabBuf.length, 4, 'CAB-test_live2d'),
    makeNode(cabBuf.length, resSBuf.length, 0, resSName),
  ]);
  const compressedBlocksInfo = encodeLZ4Literals(blocksInfoRaw);

  const sig = Buffer.from('UnityFS\0', 'utf8');
  const ver = Buffer.alloc(4);
  ver.writeUInt32BE(7, 0);
  const uVer = Buffer.from('5.x.x\0', 'utf8');
  const uRev = Buffer.from('2021.3.25f1\0', 'utf8');

  const preSizeLen = sig.length + ver.length + uVer.length + uRev.length + 20;
  const alignPad = (16 - (preSizeLen % 16)) % 16;
  const totalSize = preSizeLen + alignPad + compressedBlocksInfo.length + compressedPayload.length;

  const restHdr = Buffer.alloc(20);
  restHdr.writeBigInt64BE(BigInt(totalSize), 0);
  restHdr.writeUInt32BE(compressedBlocksInfo.length, 8);
  restHdr.writeUInt32BE(blocksInfoRaw.length, 12);
  restHdr.writeUInt32BE(0x42, 16); // LZ4 (2) | combined (0x40)

  return Buffer.concat([sig, ver, uVer, uRev, restHdr, Buffer.alloc(alignPad), compressedBlocksInfo, compressedPayload]);
}

async function runTests() {
  // 1. Test LZ4 & Texture2D PNG encoder
  const rawTest = Buffer.from('Hello UnityFS LZ4 World! '.repeat(20), 'utf8');
  const lz4Out = decompressLZ4Block(encodeLZ4Literals(rawTest), rawTest.length);
  assert.strictEqual(lz4Out.toString('utf8'), rawTest.toString('utf8'), 'LZ4 roundtrip failed');

  const dxt5Block = Buffer.alloc(16, 0xaa);
  const dxtDecoded = decodeTexture2D(dxt5Block, 4, 4, 12);
  assert.strictEqual(dxtDecoded.supported, true);
  assert.strictEqual(dxtDecoded.rgba.length, 64);
  const pngTest = encodePNG(dxtDecoded.rgba, 4, 4, true);
  assert.strictEqual(pngTest.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');

  // 2. Test full UnityFS v7 + SerializedFile v21 + .resS + Hierarchy + Live2D detection
  const bundleBuf = buildSyntheticUnityFSBundle();
  const parsed = await parseUnityFS(bundleBuf, 'test_char.bundle');
  assert.strictEqual(parsed.signature, 'UnityFS');
  assert.strictEqual(parsed.compression, 'LZ4');
  assert.strictEqual(parsed.entries.length, 2);
  assert.strictEqual(parsed.hierarchy.length, 1);
  assert.strictEqual(parsed.hierarchy[0].name, 'TestCharRoot');
  assert.strictEqual(parsed.hierarchy[0].children[0].name, 'Drawables');

  const indexedAssets = parsed.assets.map((a, i) => ({ ...a, id: `a${i + 1}`, bundleId: 'b1', bundleName: 'test_char.bundle' }));
  const detected = detectModelsFromAssets(indexedAssets);
  assert.strictEqual(detected.length, 1);
  assert.strictEqual(detected[0].engine, 'live2d');
  assert.strictEqual(detected[0].summary.textures, 1);
  assert.strictEqual(detected[0].summary.hasPhysics, true);

  const assetMap = new Map(indexedAssets.map((a) => [a.id, a]));
  const builtFiles = buildModelFiles(detected[0], assetMap);
  const fileNames = builtFiles.map((f) => f.relPath).sort();
  assert.deepStrictEqual(fileNames, [
    'TestChar.moc3',
    'TestChar.model3.json',
    'TestChar.physics3.json',
    'textures/texture_00.png',
  ]);
  const zipBuf = buildZipBufferFromFiles(builtFiles);
  assert.strictEqual(zipBuf.subarray(0, 2).toString('ascii'), 'PK');

  // ASTC void-extent block contains a constant RGBA color and a smaller edge image.
  const astc = Buffer.from('fcfdffffffffffff00110033007700ff', 'hex');
  const decoded = decodeTexture2D(astc, 3, 2, 48);
  assert.strictEqual(decoded.supported, true);
  assert.deepStrictEqual(decoded.rgba, Buffer.from('113377ff'.repeat(6), 'hex'));
  assert.strictEqual(decodeTexture2D(astc.subarray(0, 15), 3, 2, 48).supported, false);

  // 3. Test live Express /api/unityfs/* routes end-to-end
  const tempRoot = fs.realpathSync(os.tmpdir());
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(tempRoot, 'av-ufs-test-')));
  assert.strictEqual(path.dirname(scratch), tempRoot);
  const { server, url } = await startServer({
    port: 0,
    uploadsDir: path.join(scratch, 'uploads'),
    dataDir: path.join(scratch, 'data'),
  });
  try {
    const form = new FormData();
    form.append('files', new Blob([bundleBuf]), 'test_char.bundle');
    const loadRes = await fetch(`${url}/api/unityfs/load`, { method: 'POST', body: form });
    const loadJson = await loadRes.json();
    assert.strictEqual(loadRes.status, 200);
    assert.strictEqual(loadJson.loadedCount, 1);
    assert.strictEqual(loadJson.detectedModels.length, 1);

    const limits = await (await fetch(`${url}/api/upload/limits`)).json();
    const oversize = new FormData();
    for (let i = 0; i <= limits.files; i++) oversize.append('files', new Blob(['fixture']), `${i}.bundle`);
    const rejected = await fetch(`${url}/api/unityfs/load`, { method: 'POST', body: oversize });
    assert.strictEqual(rejected.status, 413);
    const details = await rejected.json();
    assert.strictEqual(details.code, 'LIMIT_FILE_COUNT');
    assert.strictEqual(details.limit, limits.files);
    const afterRejected = await (await fetch(`${url}/api/unityfs/state`)).json();
    assert.strictEqual(afterRejected.bundles.length, 1);

    // The viewer imports a complete model even when its files cross the Bundle preview limit.
    const modelForm = new FormData();
    const modelFolder = '角色集/多动作';
    const appendModelFile = (relativePath, buffer) => {
      modelForm.append('files', new Blob([buffer]), path.posix.basename(relativePath));
      modelForm.append('relativePath', `${modelFolder}/${relativePath}`);
    };
    const motions = Array.from({ length: limits.files + 1 }, (_, index) => ({ File: `motions/动作_${index}.motion3.json` }));
    for (const motion of motions) appendModelFile(motion.File, '{}');
    appendModelFile('多动作.moc3', builtFiles.find((file) => file.relPath.endsWith('.moc3')).buffer);
    appendModelFile('textures/texture_00.png', pngTest);
    appendModelFile('多动作.model3.json', JSON.stringify({ Version: 3, FileReferences: {
      Moc: '多动作.moc3', Textures: ['textures/texture_00.png'], Motions: { Actions: motions },
    } }));
    const uploadRes = await fetch(`${url}/api/upload`, { method: 'POST', body: modelForm });
    const uploaded = await uploadRes.json();
    assert.strictEqual(uploadRes.status, 200, JSON.stringify(uploaded));
    assert.strictEqual(uploaded.added.length, 1);
    assert.strictEqual(uploaded.added[0].meta.motions, motions.length);
    assert.strictEqual(uploaded.added[0].meta.fileCount, motions.length + 3);
    const modelURL = new URL(uploaded.added[0].entryUrl, url);
    const manifestRes = await fetch(modelURL);
    assert.strictEqual(manifestRes.status, 200);
    const manifest = await manifestRes.json();
    for (const relativePath of [manifest.FileReferences.Moc, manifest.FileReferences.Textures[0], motions.at(-1).File]) {
      assert.strictEqual((await fetch(new URL(relativePath, modelURL))).status, 200);
    }

    const texAsset = loadJson.assets.find((a) => a.className === 'Texture2D');
    assert(texAsset, 'Texture2D should be listed');
    const pngRes = await fetch(`${url}/api/unityfs/asset/${texAsset.id}/preview`);
    assert.strictEqual(pngRes.status, 200);
    assert.strictEqual(pngRes.headers.get('content-type'), 'image/png');
    const pngBytes = Buffer.from(await pngRes.arrayBuffer());
    assert.strictEqual(pngBytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');

    const zipRes = await fetch(`${url}/api/unityfs/export-zip?detectedId=${loadJson.detectedModels[0].id}`);
    assert.strictEqual(zipRes.status, 200);
    const zipBytes = Buffer.from(await zipRes.arrayBuffer());
    assert.strictEqual(zipBytes.subarray(0, 2).toString('ascii'), 'PK');

    const resetRes = await fetch(`${url}/api/unityfs/reset`, { method: 'POST' });
    const resetJson = await resetRes.json();
    assert.strictEqual(resetJson.bundles.length, 0);

    console.log('ALL UNITYFS TESTS PASSED!');
    console.log('Verified: LZ4, DXT5/RGBA32/ASTC->PNG, UnityFS v7, SerializedFile v21 TypeTree, .resS streaming, GameObject hierarchy, Live2D auto-assembly, and all /api/unityfs/* endpoints.');
  } finally {
    server.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

if (require.main === module) {
  runTests().catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
  });
}

module.exports = { buildSyntheticUnityFSBundle };
