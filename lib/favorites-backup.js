const AdmZip = require('adm-zip');
const fs = require('node:fs');
const path = require('node:path');

const manifestName = 'favorites.json';
const projectManifestName = 'project.json';
const maxArchiveBytes = 256 * 1024 * 1024;
const maxProjectArchiveBytes = 1024 * 1024 * 1024;
const maxManifestBytes = 4 * 1024 * 1024;
const maxThumbnailBytes = 512 * 1024;
const maxProjectIconBytes = 2 * 1024 * 1024;
const maxFavorites = 10000;
const maxFiles = 50000;
const thumbnailName = /^thumbnails\/[1-9]\d*\.(webp|png|jpg)$/;
const projectThumbnailName = /^thumbnails\/[^/]+\.(webp|png|jpg)$/;
const identity = /^[a-f0-9]{64}$/;

function isModelFilePath(relative) {
  return typeof relative === 'string' && relative.split('/').every((part) =>
    part && !/[<>:"\\|?*\x00-\x1f]|[. ]$/.test(part) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

function modelArchiveGroup(filename) {
  if (!isModelFilePath(filename)) return null;
  return /^models\/[^/]+\//.exec(filename)?.[0] || null;
}

function projectModelFolder(name, used) {
  let base = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || 'Model';
  if (!isModelFilePath(base)) base = '_' + base;
  let folder = base;
  for (let n = 2; used.has(folder.normalize().toLowerCase()); n++) {
    folder = base + ' (' + n + ')';
  }
  used.add(folder.normalize().toLowerCase());
  return folder;
}

function createModelBackup(models, format, project, report) {
  const zip = new AdmZip();
  const byteLimit = project ? maxProjectArchiveBytes : maxArchiveBytes;
  let totalBytes = 0;
  let fileCount = 0;
  let thumbnailCount = 0;
  if (models.length > maxFavorites) throw new Error('收藏数量超过备份限制');
  const addFile = (filename, data) => {
    totalBytes += data.length;
    if (++fileCount > maxFiles || totalBytes > byteLimit) throw new Error('备份文件过大');
    zip.addFile(filename, data);
  };
  const usedFolders = new Set();
  const exported = new Map();
  function projectPrefix(files, folder) {
    // Preserve relative references. Only isolate a model when the same path has different content.
    let prefix = 'models/';
    let suffix = 1;
    while (true) {
      let conflict = false;
      for (const [relative, data] of files) {
        const filename = prefix + relative;
        const previous = exported.get(filename.normalize().toLowerCase());
        if (previous && (previous.filename !== filename || !previous.data.equals(data))) {
          conflict = true;
          break;
        }
      }
      if (!conflict) return prefix;
      prefix = 'models/' + folder + (suffix === 1 ? '' : ' (' + suffix + ')') + '/';
      suffix++;
    }
  }
  const entries = models.map(({ name, key, portableKey, entryPath, atlasPath, files, thumbnail }, index) => {
    const folder = project ? projectModelFolder(name || path.posix.basename(entryPath), usedFolders) : index + 1;
    const prefix = project ? projectPrefix(files, folder) : `models/${folder}/`;
    const modelPath = prefix + entryPath;
    const value = format === 'paths' ? modelPath : path.posix.basename(modelPath);
    const entry = { key, portableKey, value, modelPath, atlasPath: atlasPath ? prefix + atlasPath : undefined };
    if (project) entry.files = [];
    for (const [relative, data] of files) {
      if (!isModelFilePath(relative)) throw new Error(`无法在备份中保存模型文件：${relative}`);
      if (project) {
        const filename = prefix + relative;
        entry.files.push(filename);
        const folded = filename.normalize().toLowerCase();
        if (exported.has(folded)) continue;
        exported.set(folded, { filename, data });
      }
      addFile(prefix + relative, data);
    }
    if (thumbnail) {
      entry.thumbnail = `thumbnails/${folder}.${thumbnail.ext}`;
      addFile(entry.thumbnail, thumbnail.data);
      thumbnailCount++;
    }
    return entry;
  });
  const manifestData = { kind: 'assetviewer-favorites', version: 2, format, entries };
  if (project) {
    const { name, shortLabel, icon } = project;
    manifestData.kind = 'assetviewer-project';
    manifestData.version = 3;
    manifestData.project = { name, shortLabel };
    if (icon) {
      const filename = `icon.${icon.ext}`;
      addFile(filename, icon.data);
      manifestData.project.icon = filename;
    }
  }
  const manifest = Buffer.from(JSON.stringify(manifestData, null, 2));
  if (manifest.length > maxManifestBytes) throw new Error('收藏清单文件过大');
  addFile(project ? projectManifestName : manifestName, manifest);
  if (!project) addFile('favorites.txt', Buffer.from(`\uFEFF${entries.map((entry) => entry.value).join('\r\n')}\r\n`));
  function finish(archive) {
    if (archive.length > byteLimit) throw new Error('备份文件过大');
    return { archive, thumbnailCount };
  }
  if (!report) return finish(zip.toBuffer());
  let done = 0;
  report('正在压缩文件', done, fileCount);
  return new Promise((resolve, reject) => {
    zip.toBuffer(resolve, reject, undefined, () => report('正在压缩文件', ++done, fileCount));
  }).then(finish);
}

function createFavoritesBackup(models, format) {
  return createModelBackup(models, format);
}

function createProjectBackup(models, project, report) {
  return createModelBackup(models, 'paths', project, report);
}

function readEntry(entry, limit, allowEmpty = false) {
  if (!entry || entry.isDirectory || entry.header.size > limit || entry.header.compressedSize > limit + 1024) {
    throw new Error('收藏备份文件缺失或超出大小限制');
  }
  const data = entry.getData();
  if (data.length !== entry.header.size || (!allowEmpty && data.length === 0)) throw new Error('收藏备份文件不完整');
  return data;
}

function readModelBackup(buffer, isProject, report) {
  const byteLimit = isProject ? maxProjectArchiveBytes : maxArchiveBytes;
  if (!Buffer.isBuffer(buffer) || buffer.length > byteLimit) throw new Error('请选择有效的备份 ZIP 文件');
  const files = new AdmZip(buffer).getEntries();
  const byName = new Map(files.map((file) => [file.entryName, file]));
  if (files.length > maxFiles || files.length !== byName.size) throw new Error('收藏备份目录无效');
  const filename = isProject ? projectManifestName : manifestName;
  const kind = isProject ? 'assetviewer-project' : 'assetviewer-favorites';
  const manifest = JSON.parse(readEntry(byName.get(filename), maxManifestBytes).toString('utf8'));
  const versions = isProject ? [2, 3] : [1, 2];
  if (manifest?.kind !== kind || !versions.includes(manifest.version) ||
      !Array.isArray(manifest.entries) || manifest.entries.length > maxFavorites) {
    throw new Error('备份清单格式不受支持');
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
    if (totalBytes > byteLimit) throw new Error('备份文件过大');
    return readEntry(file, limit, allowEmpty);
  };
  let project;
  if (isProject) {
    const { name, shortLabel = '', icon } = manifest.project || {};
    if (typeof name !== 'string' || !name.trim() || name.length > 60 || typeof shortLabel !== 'string' || shortLabel.length > 4) {
      throw new Error('项目名称或简称无效');
    }
    project = { name: name.trim(), shortLabel };
    if (icon !== undefined) {
      const ext = typeof icon === 'string' && /^icon\.(webp|png|jpg)$/.exec(icon)?.[1];
      if (!ext) throw new Error('项目图标路径无效');
      const data = readAsset(byName.get(icon), maxProjectIconBytes);
      if (!isThumbnail(data, ext)) throw new Error('项目图标格式无效');
      project.icon = { data, ext };
    }
  }
  report?.('正在解压并校验模型', 0, manifest.entries.length);
  const entries = manifest.entries.map((entry, index) => {
    if (typeof entry?.key !== 'string' || !identity.test(entry.key) || keys.has(entry.key) ||
        (entry.portableKey !== undefined && (typeof entry.portableKey !== 'string' || !identity.test(entry.portableKey)))) {
      throw new Error('收藏清单中的模型标识无效');
    }
    keys.add(entry.key);
    let thumbnail;
    if (entry.thumbnail !== undefined) {
      const pattern = isProject ? projectThumbnailName : thumbnailName;
      if (!isModelFilePath(entry.thumbnail) || !pattern.test(entry.thumbnail) || images.has(entry.thumbnail)) {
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
    const shared = manifest.version === 3;
    const group = shared ? 'models/' : modelArchiveGroup(entry.modelPath);
    const validPath = name => isModelFilePath(name) && name.startsWith(group) && byName.has(name);
    if (!group || !validPath(entry.modelPath) || (entry.atlasPath !== undefined && !validPath(entry.atlasPath))) {
      throw new Error('收藏备份中的模型文件缺失或路径无效');
    }
    let members;
    if (shared) {
      if (!Array.isArray(entry.files) || !entry.files.every(validPath)) throw new Error('项目模型文件缺失或路径无效');
      members = entry.files.map(name => byName.get(name));
    } else {
      members = groups.get(group);
      if (!members || usedGroups.has(group)) throw new Error('收藏备份中的模型目录无效');
      usedGroups.add(group);
    }
    const filenames = new Set();
    const modelFiles = new Map();
    for (const file of members) {
      const relative = file.entryName.slice(group.length);
      const folded = relative.toLowerCase();
      if (filenames.has(folded)) throw new Error('收藏备份中的模型文件名重复');
      filenames.add(folded);
      modelFiles.set(relative, readAsset(file, byteLimit, true));
    }
    const entryPath = entry.modelPath.slice(group.length);
    const atlasPath = entry.atlasPath?.slice(group.length);
    if (!modelFiles.get(entryPath)?.length || (atlasPath && !modelFiles.get(atlasPath)?.length)) {
      throw new Error('收藏备份中的模型入口文件为空');
    }
    report?.('正在解压并校验模型', index + 1, manifest.entries.length);
    return { ...restored, entryPath, atlasPath, files: modelFiles };
  });
  return { entries, project };
}

function readFavoritesBackup(buffer) {
  return readModelBackup(buffer, false).entries;
}

function readProjectBackup(buffer, report) {
  return readModelBackup(buffer, true, report);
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
  createProjectBackup, readProjectBackup, maxArchiveBytes, maxProjectArchiveBytes, maxThumbnailBytes, maxProjectIconBytes,
};
