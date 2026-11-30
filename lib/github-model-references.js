const path = require('path');

// Resolve model references within a repository, including shared resources in parent folders.
function collectModelReferences(model, { settings, atlasText = '' } = {}) {
  const files = new Set([model.relPath]);
  const add = (entry, reference) => {
    if (!reference) return;
    if (typeof reference !== 'string' || /^[\/\\]|:|\\/.test(reference)) throw new Error('模型引用包含远程或绝对路径');
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(entry), reference));
    if (resolved === '..' || resolved.startsWith('../')) throw new Error('模型引用越过仓库根目录');
    files.add(resolved);
  };
  if (model.engine === 'live2d' && settings) {
    const modern = Boolean(settings.FileReferences);
    const refs = settings.FileReferences || settings;
    for (const key of modern ? ['Moc', 'Physics', 'Pose', 'DisplayInfo', 'UserData'] : ['model', 'physics', 'pose']) add(model.relPath, refs[key]);
    for (const texture of refs[modern ? 'Textures' : 'textures'] || []) add(model.relPath, texture);
    for (const expression of refs[modern ? 'Expressions' : 'expressions'] || []) add(model.relPath, expression[modern ? 'File' : 'file']);
    for (const motions of Object.values(refs[modern ? 'Motions' : 'motions'] || {})) {
      for (const motion of motions) {
        add(model.relPath, motion[modern ? 'File' : 'file']);
        add(model.relPath, motion[modern ? 'Sound' : 'sound']);
      }
    }
  } else if (model.engine === 'spine') {
    const atlasPath = model.relAtlasPath || decodeURIComponent(model.atlasUrl.split(`/gh-raw/${encodeURIComponent(model.githubRepoId)}/`)[1] || '');
    if (!atlasPath) throw new Error('模型缺少图集路径');
    files.add(atlasPath);
    let pageExpected = true;
    for (const raw of atlasText.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) { pageExpected = true; continue; }
      if (pageExpected) { add(atlasPath, line); pageExpected = false; }
    }
  }
  return [...files];
}

module.exports = { collectModelReferences };
