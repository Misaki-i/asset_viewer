const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const runtimes = new Map();

function runtimeFor(version) {
  if (!runtimes.has(version)) {
    const context = { console, window: {}, Math, Date, TextDecoder, Uint8Array, Float32Array,
      Int16Array, Uint16Array, Int32Array, Uint32Array, ArrayBuffer };
    vm.createContext(context);
    const fileName = `spine-webgl-${version}.js`;
    const supplied = process.env.ASSETVIEWER_SPINE_RUNTIME_DIR && path.join(process.env.ASSETVIEWER_SPINE_RUNTIME_DIR, fileName);
    const file = supplied && fs.existsSync(supplied) ? supplied : path.join(__dirname, '../public/vendor/spine', fileName);
    vm.runInContext(fs.readFileSync(file, 'utf8'), context);
    runtimes.set(version, context.spine);
  }
  return runtimes.get(version);
}

function verifyModel(directory, model) {
  const bytes = fs.readFileSync(path.join(directory, model.entries[0]));
  const isJSON = model.entries[0].endsWith('.json');
  const json = isJSON ? JSON.parse(bytes.toString('utf8')) : null;
  const version = json?.skeleton?.spine || bytes.subarray(0, 128).toString('latin1').match(/([34]\.\d+\.\d+)/)?.[1];
  if (!version) throw new Error('无法识别 Spine 骨骼版本');
  const minor = version.split('.').slice(0, 2).join('.');
  if (minor === '3.6' && !isJSON) {
    return { name: model.name, version, verified: false,
      reason: '保留原始 Spine 3.6 骨骼，项目的二进制解析器支持 3.8 及后续版本' };
  }
  const spine = runtimeFor(minor);
  const atlasFile = path.join(directory, model.atlas);
  const loadTexture = (name) => {
    const file = path.join(path.dirname(atlasFile), name);
    const bytes = fs.readFileSync(file);
    const image = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
    return { getImage: () => image, setFilters() {}, setWraps() {}, dispose() {} };
  };
  const atlas = new spine.TextureAtlas(fs.readFileSync(atlasFile, 'utf8'), loadTexture);
  for (const page of atlas.pages) {
    if (typeof page.setTexture === 'function') page.setTexture(loadTexture(page.name));
  }
  const findRegion = atlas.findRegion.bind(atlas);
  atlas.findRegion = (name) => findRegion(name) ?? findRegion(name.trim());
  const attachments = new spine.AtlasAttachmentLoader(atlas);
  const parser = isJSON ? new spine.SkeletonJson(attachments) : new spine.SkeletonBinary(attachments);
  const source = isJSON ? json : Uint8Array.from(bytes);
  const data = minor === '3.8' ? parser.readSkeletonData(source, true) : parser.readSkeletonData(source);
  const skeleton = new spine.Skeleton(data);
  const state = new spine.AnimationState(new spine.AnimationStateData(data));
  for (const animation of data.animations) {
    skeleton.setToSetupPose();
    state.setAnimation(0, animation.name, false);
    state.update(Math.min(0.2, animation.duration));
    state.apply(skeleton);
    skeleton.updateWorldTransform(spine.Physics?.update);
    if (skeleton.bones.some((bone) => ![bone.worldX, bone.worldY].every(Number.isFinite))) {
      throw new Error(`动作 ${animation.name} 产生无效骨骼坐标`);
    }
  }
  return { name: model.name, version, animations: data.animations.length, bones: data.bones.length };
}

const output = path.resolve(process.argv[2]);
const rows = fs.readFileSync(path.join(output, '_reports/progress.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const result = { models: [], unverified: [], errors: [] };
for (const row of rows) {
  for (const model of row.models || []) {
    if (model.engine !== 'spine') continue;
    try {
      const checked = { ...verifyModel(path.join(output, row.output), model), source: row.source };
      (checked.verified === false ? result.unverified : result.models).push(checked);
    } catch (error) {
      result.errors.push({ source: row.source, name: model.name, error: error.message });
    }
  }
}
if (process.argv[3]) fs.writeFileSync(process.argv[3], JSON.stringify(result, null, 2));
console.log(JSON.stringify({ models: result.models.length,
  animations: result.models.reduce((sum, model) => sum + model.animations, 0), unverified: result.unverified, errors: result.errors }));
process.exitCode = result.errors.length ? 1 : 0;
