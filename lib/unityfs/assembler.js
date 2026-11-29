const path = require('path');
const fs = require('fs');
const AdmZip = require('adm-zip');

function sanitizeName(name) {
  return String(name || 'asset')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/^\.+$/, '_')
    .trim() || 'asset';
}

function stripExt(name) {
  return String(name || '')
    .replace(/\.(model3|physics3|pose3|cdi3|exp3|motion3)\.json$/i, '')
    .replace(/\.(moc3|skel|atlas|png|jpg|json|txt|bytes)+$/i, '');
}

/**
 * Detect Live2D Cubism and Spine models across one or more parsed UnityFS bundles.
 */
function detectModelsFromAssets(allAssets) {
  const detected = [];
  const textures = allAssets.filter((a) => a.className === 'Texture2D');
  const textAssets = allAssets.filter((a) => a.className === 'TextAsset');

  // 1. Live2D Cubism 3/4/5 detection (based on .moc3 TextAssets)
  const moc3Assets = textAssets.filter((a) => a.subType === 'live2d-moc3');
  for (let idx = 0; idx < moc3Assets.length; idx++) {
    const moc = moc3Assets[idx];
    const baseName = sanitizeName(stripExt(moc.name)) || `live2d_${idx + 1}`;
    const sameBundle = (a) => a.bundleId === moc.bundleId;

    // Gather companion assets (prefer same bundle, fallback to all loaded bundles)
    const model3 = textAssets.find((a) => a.subType === 'live2d-model3' && sameBundle(a)) ||
      textAssets.find((a) => a.subType === 'live2d-model3');
    const physics3 = textAssets.find((a) => a.subType === 'live2d-physics3' && sameBundle(a)) ||
      textAssets.find((a) => a.subType === 'live2d-physics3');
    const pose3 = textAssets.find((a) => a.subType === 'live2d-pose3' && sameBundle(a)) ||
      textAssets.find((a) => a.subType === 'live2d-pose3');
    const cdi3 = textAssets.find((a) => a.subType === 'live2d-cdi3' && sameBundle(a)) ||
      textAssets.find((a) => a.subType === 'live2d-cdi3');
    const expressions = textAssets.filter((a) => a.subType === 'live2d-exp3' && (moc3Assets.length === 1 || sameBundle(a)));
    const motions = textAssets.filter((a) => a.subType === 'live2d-motion3' && (moc3Assets.length === 1 || sameBundle(a)));

    let modelTextures = textures.filter((t) => sameBundle(t));
    if (modelTextures.length === 0) modelTextures = textures;
    modelTextures.sort((a, b) => a.name.localeCompare(b.name));

    detected.push({
      id: `det-l2d-${idx + 1}`,
      name: baseName,
      engine: 'live2d',
      format: 'Live2D Cubism 4',
      bundleName: moc.bundleName,
      mocAssetId: moc.id,
      model3AssetId: model3 ? model3.id : null,
      physicsAssetId: physics3 ? physics3.id : null,
      poseAssetId: pose3 ? pose3.id : null,
      cdiAssetId: cdi3 ? cdi3.id : null,
      expressionAssetIds: expressions.map((e) => e.id),
      motionAssetIds: motions.map((m) => m.id),
      textureAssetIds: modelTextures.map((t) => t.id),
      summary: {
        textures: modelTextures.length,
        motions: motions.length,
        expressions: expressions.length,
        hasPhysics: Boolean(physics3),
        hasModel3: Boolean(model3),
      },
    });
  }

  // 2. Spine detection (based on .atlas TextAssets paired with .skel or spine .json)
  const atlasAssets = textAssets.filter((a) => a.subType === 'spine-atlas');
  const skelAssets = textAssets.filter((a) => a.subType === 'spine-skel' || a.subType === 'spine-json');

  for (let idx = 0; idx < atlasAssets.length; idx++) {
    const atlas = atlasAssets[idx];
    const atlasBase = stripExt(atlas.name).toLowerCase();
    const matchedSkel =
      skelAssets.find((s) => s.bundleId === atlas.bundleId && stripExt(s.name).toLowerCase() === atlasBase) ||
      skelAssets.find((s) => s.bundleId === atlas.bundleId) ||
      skelAssets[0];
    if (!matchedSkel) continue;

    // Parse image page filenames referenced by the .atlas
    const atlasText = atlas.rawBytes.toString('utf8');
    const pageNames = [];
    for (const rawLine of atlasText.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (/\.(png|jpg|jpeg|webp)$/i.test(line)) pageNames.push(line);
    }

    const matchedTextures = [];
    for (const page of pageNames) {
      const pageBase = stripExt(page).toLowerCase();
      const tex =
        textures.find((t) => t.bundleId === atlas.bundleId && stripExt(t.name).toLowerCase() === pageBase) ||
        textures.find((t) => stripExt(t.name).toLowerCase() === pageBase);
      if (tex) matchedTextures.push({ pageName: page, asset: tex });
    }
    if (matchedTextures.length === 0) {
      textures
        .filter((t) => t.bundleId === atlas.bundleId)
        .forEach((t) => matchedTextures.push({ pageName: `${sanitizeName(stripExt(t.name))}.png`, asset: t }));
    }

    const baseName = sanitizeName(stripExt(matchedSkel.name) || stripExt(atlas.name) || `spine_${idx + 1}`);
    detected.push({
      id: `det-spine-${idx + 1}`,
      name: baseName,
      engine: 'spine',
      format: matchedSkel.subType === 'spine-skel' ? 'Spine (Binary)' : 'Spine (JSON)',
      bundleName: atlas.bundleName,
      atlasAssetId: atlas.id,
      skelAssetId: matchedSkel.id,
      isBinary: matchedSkel.subType === 'spine-skel',
      textureMappings: matchedTextures.map((m) => ({ pageName: m.pageName, assetId: m.asset.id })),
      summary: {
        textures: matchedTextures.length,
        pagesExpected: pageNames.length,
        binary: matchedSkel.subType === 'spine-skel',
      },
    });
  }

  return detected;
}

/**
 * Assemble a detected Live2D or Spine model into virtual { relPath, buffer } files.
 */
function buildModelFiles(detected, assetById) {
  const files = [];

  if (detected.engine === 'live2d') {
    const moc = assetById.get(detected.mocAssetId);
    if (!moc) throw new Error('未找到 .moc3 资产');
    const base = sanitizeName(detected.name);
    const mocFileName = `${base}.moc3`;
    files.push({ relPath: mocFileName, buffer: moc.rawBytes });

    // Decode Texture2D assets to PNG
    const texturePaths = [];
    detected.textureAssetIds.forEach((tid, idx) => {
      const tex = assetById.get(tid);
      if (!tex) return;
      const png = tex.getPng();
      if (!png) return;
      const tName = `${sanitizeName(stripExt(tex.name) || `texture_0${idx}`)}.png`;
      const rel = `textures/${tName}`;
      texturePaths.push(rel);
      files.push({ relPath: rel, buffer: png });
    });

    let physicsRel = null;
    if (detected.physicsAssetId) {
      const ph = assetById.get(detected.physicsAssetId);
      if (ph) {
        physicsRel = `${base}.physics3.json`;
        files.push({ relPath: physicsRel, buffer: ph.rawBytes });
      }
    }

    let poseRel = null;
    if (detected.poseAssetId) {
      const po = assetById.get(detected.poseAssetId);
      if (po) {
        poseRel = `${base}.pose3.json`;
        files.push({ relPath: poseRel, buffer: po.rawBytes });
      }
    }

    let cdiRel = null;
    if (detected.cdiAssetId) {
      const cdi = assetById.get(detected.cdiAssetId);
      if (cdi) {
        cdiRel = `${base}.cdi3.json`;
        files.push({ relPath: cdiRel, buffer: cdi.rawBytes });
      }
    }

    const expressionEntries = [];
    detected.expressionAssetIds.forEach((eid, idx) => {
      const exp = assetById.get(eid);
      if (!exp) return;
      const eName = sanitizeName(stripExt(exp.name) || `exp_${idx + 1}`);
      const rel = `expressions/${eName}.exp3.json`;
      expressionEntries.push({ Name: eName, File: rel });
      files.push({ relPath: rel, buffer: exp.rawBytes });
    });

    const motionGroups = {};
    detected.motionAssetIds.forEach((mid, idx) => {
      const mot = assetById.get(mid);
      if (!mot) return;
      const mName = sanitizeName(stripExt(mot.name) || `motion_${idx + 1}`);
      const rel = `motions/${mName}.motion3.json`;
      const group = /idle/i.test(mName) ? 'Idle' : 'Tap';
      if (!motionGroups[group]) motionGroups[group] = [];
      motionGroups[group].push({ File: rel });
      files.push({ relPath: rel, buffer: mot.rawBytes });
    });

    // Build / normalize model3.json so all relative paths match exported files
    let modelJson = {
      Version: 3,
      FileReferences: {
        Moc: mocFileName,
        Textures: texturePaths,
      },
      Groups: [
        { Target: 'Parameter', Name: 'EyeBlink', Ids: ['ParamEyeLOpen', 'ParamEyeROpen'] },
        { Target: 'Parameter', Name: 'LipSync', Ids: ['ParamMouthOpenY'] },
      ],
      HitAreas: [],
    };

    if (detected.model3AssetId) {
      const existing = assetById.get(detected.model3AssetId);
      if (existing) {
        try {
          const parsed = JSON.parse(existing.rawBytes.toString('utf8'));
          modelJson = {
            ...parsed,
            Version: parsed.Version || 3,
            FileReferences: {
              ...(parsed.FileReferences || {}),
              Moc: mocFileName,
              Textures: texturePaths.length > 0 ? texturePaths : (parsed.FileReferences?.Textures || []),
            },
          };
        } catch {
          // keep generated
        }
      }
    }

    if (physicsRel) modelJson.FileReferences.Physics = physicsRel;
    if (poseRel) modelJson.FileReferences.Pose = poseRel;
    if (cdiRel) modelJson.FileReferences.DisplayInfo = cdiRel;
    if (expressionEntries.length > 0) modelJson.FileReferences.Expressions = expressionEntries;
    if (Object.keys(motionGroups).length > 0) modelJson.FileReferences.Motions = motionGroups;

    files.push({
      relPath: `${base}.model3.json`,
      buffer: Buffer.from(JSON.stringify(modelJson, null, 2), 'utf8'),
    });
  } else if (detected.engine === 'spine') {
    const atlas = assetById.get(detected.atlasAssetId);
    const skel = assetById.get(detected.skelAssetId);
    if (!atlas || !skel) throw new Error('Spine 资产不完整');
    const base = sanitizeName(detected.name);
    files.push({ relPath: `${base}.atlas`, buffer: atlas.rawBytes });
    files.push({ relPath: `${base}${detected.isBinary ? '.skel' : '.json'}`, buffer: skel.rawBytes });

    for (const map of detected.textureMappings) {
      const tex = assetById.get(map.assetId);
      if (!tex) continue;
      const png = tex.getPng();
      if (!png) continue;
      files.push({ relPath: sanitizeName(map.pageName), buffer: png });
    }
  }

  return files;
}

function writeModelFilesToDir(files, targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  for (const f of files) {
    const full = path.resolve(targetDir, f.relPath);
    if (!full.startsWith(path.resolve(targetDir) + path.sep)) continue;
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, f.buffer);
  }
}

function buildZipBufferFromFiles(files) {
  const zip = new AdmZip();
  for (const f of files) {
    zip.addFile(f.relPath, f.buffer);
  }
  return zip.toBuffer();
}

function buildAllAssetsZip(allAssets) {
  const zip = new AdmZip();
  const used = new Set();

  for (const asset of allAssets) {
    let buf = null;
    let fileName = sanitizeName(asset.name);

    if (asset.className === 'Texture2D') {
      buf = asset.getPng();
      if (!buf) continue;
      if (!fileName.toLowerCase().endsWith('.png')) fileName += '.png';
      fileName = `Texture2D/${fileName}`;
    } else if (asset.className === 'TextAsset') {
      buf = asset.rawBytes;
      if (!fileName.includes('.') && asset.ext) fileName += asset.ext;
      fileName = `TextAsset/${fileName}`;
    } else {
      continue;
    }

    let finalName = fileName;
    let counter = 1;
    while (used.has(finalName.toLowerCase())) {
      const ext = path.extname(fileName);
      finalName = `${fileName.slice(0, fileName.length - ext.length)}_${counter++}${ext}`;
    }
    used.add(finalName.toLowerCase());
    zip.addFile(finalName, buf);
  }
  return zip.toBuffer();
}

module.exports = {
  detectModelsFromAssets,
  buildModelFiles,
  writeModelFilesToDir,
  buildZipBufferFromFiles,
  buildAllAssetsZip,
};
