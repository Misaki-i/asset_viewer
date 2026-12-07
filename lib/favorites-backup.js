const AdmZip = require('adm-zip');
const fs = require('node:fs');
const path = require('node:path');

const manifestName = 'favorites.json';
const maxArchiveBytes = 256 * 1024 * 1024;
const maxManifestBytes = 4 * 1024 * 1024;
const maxThumbnailBytes = 512 * 1024;
const maxFavorites = 10000;
const maxFiles = 50000;
const thumbnailName = /^thumbnails\/[1-9]\d*\.(webp|png|jpg)$/;
const identity = /^[a-f0-9]{64}$/;

function isModelFilePath(relative) {
  return typeof relative === 'string' && relative.split('/').every((part) =>
    part && !/[<>:"\\|?*\x00-\x1f]|[. ]$/.test(part) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

function modelArchiveGroup(filename) {
  if (!isModelFilePath(filename)) return null;
  return /^models\/[1-9]\d*\//.exec(filename)?.[0] || null;
}

function createFavoritesBackup(models, format) {
  const zip = new AdmZip();
  let totalBytes = 0;
  let fileCount = 0;
  let thumbnailCount = 0;
  if (models.length > maxFavorites) throw new Error('收藏数量超过备份限制');
  const addFile = (filename, data) => {
    totalBytes += data.length;
    if (++fileCount > maxFiles || totalBytes > maxArchiveBytes) throw new Error('收藏备份文件过大');
    zip.addFile(filename, data);
  };
  const entries = models.map(({ key, portableKey, entryPath, atlasPath, files, thumbnail }, index) => {
    const prefix = `models/${index + 1}/`;
    const modelPath = prefix + entryPath;
    const value = format === 'paths' ? modelPath : path.posix.basename(modelPath);
    const entry = { key, portableKey, value, modelPath, atlasPath: atlasPath ? prefix + atlasPath : undefined };
    for (const [relative, data] of files) {
      if (!isModelFilePath(relative)) throw new Error(`无法在备份中保存模型文件：${relative}`);
      addFile(prefix + relative, data);
    }
    if (thumbnail) {
      entry.thumbnail = `thumbnails/${index + 1}.${thumbnail.ext}`;
      addFile(entry.thumbnail, thumbnail.data);
      thumbnailCount++;
    }
    return entry;
  });
  const manifest = Buffer.from(JSON.stringify({ kind: 'assetviewer-favorites', version: 2, format, entries }, null, 2));
  if (manifest.length > maxManifestBytes) throw new Error('收藏清单文件过大');
  addFile(manifestName, manifest);
  addFile('favorites.txt', Buffer.from(`\uFEFF${entries.map((entry) => entry.value).join('\r\n')}\r\n`));
  const archive = zip.toBuffer();
  if (archive.length > maxArchiveBytes) throw new Error('收藏备份文件过大');
  return { archive, thumbnailCount };
}

function readEntry(entry, limit, allowEmpty = false) {
  if (!entry || entry.isDirectory || entry.header.size > limit || entry.header.compressedSize > limit + 1024) {
    throw new Error('收藏备份文件缺失或超出大小限制');
  }
  const data = entry.getData();
  if (data.length !== entry.header.size || (!allowEmpty && data.length === 0)) throw new Error('收藏备份文件不完整');
  return data;
}

function readFavoritesBackup(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length > maxArchiveBytes) throw new Error('请选择收藏备份 ZIP 文件');
  const files = new AdmZip(buffer).getEntries();
  const byName = new Map(files.map((file) => [file.entryName, file]));
  if (files.length > maxFiles || files.length !== byName.size) throw new Error('收藏备份目录无效');
  const manifest = JSON.parse(readEntry(byName.get(manifestName), maxManifestBytes).toString('utf8'));
  if (manifest?.kind !== 'assetviewer-favorites' || ![1, 2].includes(manifest.version) ||
      !Array.isArray(manifest.entries) || manifest.entries.length > maxFavorites) {
    throw new Error('收藏清单格式不受支持');
  }

  const keys = new Set();
  const images = new Set();
  const groups = new Map();
  const usedGroups = new Set();
  let totalBytes = 0;
  if (manifest.version === 2) {
    for (const file of files) {
      if (file.isDirectory || !file.entryName.startsWith('models/')) continue;
      const group = modelArchiveGroup(file.entryName);
      if (!group) throw new Error('收藏备份中的模型路径无效');
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(file);
    }
  }
  const readAsset = (file, limit, allowEmpty) => {
    totalBytes += file?.header.size || 0;
    if (totalBytes > maxArchiveBytes) throw new Error('收藏备份文件过大');
    return readEntry(file, limit, allowEmpty);
  };
  return manifest.entries.map((entry) => {
    if (typeof entry?.key !== 'string' || !identity.test(entry.key) || keys.has(entry.key) ||
        (entry.portableKey !== undefined && (typeof entry.portableKey !== 'string' || !identity.test(entry.portableKey)))) {
      throw new Error('收藏清单中的模型标识无效');
    }
    keys.add(entry.key);
    let thumbnail;
    if (entry.thumbnail !== undefined) {
      if (typeof entry.thumbnail !== 'string' || !thumbnailName.test(entry.thumbnail) || images.has(entry.thumbnail)) {
        throw new Error('收藏清单中的缩略图路径无效');
      }
      images.add(entry.thumbnail);
      const image = byName.get(entry.thumbnail);
      const data = readAsset(image, maxThumbnailBytes);
      const ext = entry.thumbnail.split('.').pop();
      if (!isThumbnail(data, ext)) throw new Error('收藏备份中的缩略图格式无效');
      thumbnail = { data, ext };
    }
    const restored = { key: entry.key, portableKey: entry.portableKey, thumbnail };
    if (manifest.version === 1) return restored;
    const group = modelArchiveGroup(entry.modelPath);
    const members = groups.get(group);
    if (!members || usedGroups.has(group) || !byName.has(entry.modelPath) ||
        (entry.atlasPath !== undefined && (modelArchiveGroup(entry.atlasPath) !== group || !byName.has(entry.atlasPath)))) {
      throw new Error('收藏备份中的模型文件缺失或路径无效');
    }
    usedGroups.add(group);
    const filenames = new Set();
    const modelFiles = new Map();
    for (const file of members) {
      const relative = file.entryName.slice(group.length);
      const folded = relative.toLowerCase();
      if (filenames.has(folded)) throw new Error('收藏备份中的模型文件名重复');
      filenames.add(folded);
      modelFiles.set(relative, readAsset(file, maxArchiveBytes, true));
    }
    const entryPath = entry.modelPath.slice(group.length);
    const atlasPath = entry.atlasPath?.slice(group.length);
    if (!modelFiles.get(entryPath)?.length || (atlasPath && !modelFiles.get(atlasPath)?.length)) {
      throw new Error('收藏备份中的模型入口文件为空');
    }
    return { ...restored, entryPath, atlasPath, files: modelFiles };
  });
}

function isThumbnail(data, ext) {
  if (ext === 'png') return data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  if (ext === 'jpg') return data.subarray(0, 3).toString('hex') === 'ffd8ff';
  return ext === 'webp' && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP';
}

function writeFavoritesBackupFolder(archive, parentDirectory) {
  const zip = new AdmZip(archive);
  const manifest = readEntry(zip.getEntry(manifestName), maxManifestBytes);
  const summary = readEntry(zip.getEntry('favorites.txt'), maxManifestBytes);
  const folder = fs.mkdtempSync(path.join(parentDirectory, 'AssetViewer-favorites-'));
  for (const entry of zip.getEntries()) {
    const isThumbnailFile = thumbnailName.test(entry.entryName);
    if (entry.isDirectory || (!isThumbnailFile && !modelArchiveGroup(entry.entryName))) continue;
    const dest = path.join(folder, entry.entryName);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, readEntry(entry, isThumbnailFile ? maxThumbnailBytes : maxArchiveBytes, !isThumbnailFile));
  }
  fs.writeFileSync(path.join(folder, 'favorites.txt'), summary);
  fs.writeFileSync(path.join(folder, manifestName), manifest);
  return folder;
}

module.exports = {
  createFavoritesBackup, readFavoritesBackup, writeFavoritesBackupFolder, isThumbnail, isModelFilePath,
  maxArchiveBytes, maxThumbnailBytes,
};
