const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const objectIdSuffix = /_(?:sharedassets\d+_-?\d+|-?\d{10,})(?=\.motion3\.json$)/i;

function inside(directory, file) {
  const relative = path.relative(directory, file);
  return relative !== '' && relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function motionEntries(groups) {
  return Object.values(groups || {}).filter(Array.isArray).flat()
    .filter((entry) => entry && typeof (entry.File ?? entry.file) === 'string');
}

function localReference(directory, reference) {
  if (!reference || /[:?#]/.test(reference) || /^[\\/]/.test(reference)) return null;
  try {
    return path.resolve(directory, decodeURI(reference));
  } catch {
    return null;
  }
}

function realFile(file) {
  if (!file) return null;
  try {
    const real = fs.realpathSync(file);
    return fs.statSync(real).isFile() ? real : null;
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

function replaceJson(file, contents) {
  const temp = path.join(path.dirname(file), `.assetviewer-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temp, contents, { flag: 'wx', mode: fs.statSync(file).mode & 0o777 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function updateExportIndexes(root, entry, byReference) {
  const directory = path.dirname(entry);
  const indexes = new Set([path.join(directory, 'index.json'), path.join(path.dirname(directory), 'index.json')]);
  const edits = [];
  for (const file of indexes) {
    if (!inside(root, file) || realFile(file) !== file) continue;
    let rows;
    try {
      rows = readJson(file);
    } catch (error) {
      if (error instanceof SyntaxError) continue;
      throw error;
    }
    if (!Array.isArray(rows)) continue;
    let changed = false;
    for (const row of rows) {
      if (typeof row?.entry !== 'string' || localReference(path.dirname(file), row.entry) !== entry ||
          !Array.isArray(row.motions)) continue;
      for (const motion of row.motions) {
        const name = byReference.get(motion?.file);
        if (!name) continue;
        motion.file = name;
        changed = true;
      }
    }
    if (changed) edits.push([file, rows]);
  }
  return edits;
}

function cleanLive2DMotionNames(root, modelPath, otherModelPaths) {
  const realRoot = fs.realpathSync(root);
  const entry = realFile(path.resolve(realRoot, modelPath));
  if (!entry || !inside(realRoot, entry) || !/\.model3\.json$/i.test(entry)) {
    throw new Error('无法定位本地 Cubism 模型入口');
  }
  const directory = path.dirname(entry);
  const model = readJson(entry);
  const motions = motionEntries(model.FileReferences?.Motions);
  const referencedFiles = new Set(motions.map((motion) => localReference(directory, motion.File ?? motion.file)));
  const plans = new Map();
  for (const motion of motions) {
    const field = typeof motion.File === 'string' ? 'File' : 'file';
    const reference = motion[field];
    const cleanName = reference.replace(objectIdSuffix, '');
    if (reference === cleanName || /^\.motion3\.json$/i.test(path.basename(cleanName))) continue;
    const file = localReference(directory, reference);
    const destination = localReference(directory, cleanName);
    const plan = plans.get(file ?? reference) ?? { file, destination, references: [] };
    plan.references.push({ motion, field, reference, cleanName });
    plans.set(file ?? reference, plan);
  }

  const targetCounts = new Map();
  for (const { destination } of plans.values()) {
    if (!destination) continue;
    const key = destination.toLowerCase();
    targetCounts.set(key, (targetCounts.get(key) || 0) + 1);
  }
  const changes = [...plans.values()].filter((plan) => {
    const { file, destination } = plan;
    if (!file || !destination || !inside(directory, file) || realFile(file) !== file ||
        targetCounts.get(destination.toLowerCase()) !== 1 || referencedFiles.has(destination)) return false;
    if (!fs.existsSync(destination)) return true;
    // A previous attempt may have copied the file before publishing the model entry.
    plan.reuse = realFile(destination) === destination &&
      fs.readFileSync(file).equals(fs.readFileSync(destination));
    return plan.reuse;
  });
  const result = { renamed: changes.length, skipped: plans.size - changes.length, retained: 0 };
  if (!changes.length) return result;

  const byReference = new Map();
  for (const { references } of changes) {
    for (const { motion, field, reference, cleanName } of references) {
      motion[field] = cleanName;
      byReference.set(reference, cleanName);
    }
  }
  const stillUsed = new Set(motions.map((motion) => realFile(localReference(directory, motion.File ?? motion.file))));
  for (const otherPath of otherModelPaths) {
    const other = realFile(otherPath);
    if (!other || other === entry) continue;
    // Leave the previous names available whenever another model still references them.
    const otherModel = readJson(other);
    const groups = otherModel.FileReferences?.Motions ?? otherModel.motions;
    for (const motion of motionEntries(groups)) {
      stillUsed.add(realFile(localReference(path.dirname(other), motion.File ?? motion.file)));
    }
  }

  const edits = [...updateExportIndexes(realRoot, entry, byReference), [entry, model]];
  const created = [];
  const updated = [];
  try {
    // Publish all destinations before changing any references.
    for (const { file, destination, reuse } of changes) {
      if (reuse) continue;
      fs.copyFileSync(file, destination, fs.constants.COPYFILE_EXCL);
      created.push(destination);
    }
    for (const [file, json] of edits) {
      const original = fs.readFileSync(file);
      replaceJson(file, `${JSON.stringify(json, null, 2)}\n`);
      updated.push([file, original]);
    }
  } catch (error) {
    // If a rollback itself fails, keep both sets of files so either manifest can load.
    for (const [file, original] of updated.reverse()) replaceJson(file, original);
    for (const file of created) fs.rmSync(file, { force: true });
    throw error;
  }

  for (const { file } of changes) {
    if (!stillUsed.has(file)) {
      try {
        fs.unlinkSync(file);
        continue;
      } catch {
        // The new file and its references are already valid.
      }
    }
    result.retained += 1;
  }
  return result;
}

module.exports = { cleanLive2DMotionNames };
