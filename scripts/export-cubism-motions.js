const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { buildMotion } = require('../lib/unityfs/cubism');

async function main() {
  const request = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const source = {
    littleEndian: request.littleEndian,
    getCubismClass: (pointer) => request.scripts[`${pointer?.m_FileID}:${pointer?.m_PathID}`],
  };
  const bindings = new Map(request.bindings);
  const usedNames = new Set();
  const result = { motions: [], warnings: [], unityOnlyClips: [], unmappedBindings: 0 };
  const context = { console, setTimeout, clearTimeout, TextDecoder, WebAssembly, atob };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/vendor/live2dcubismcore.min.js'), 'utf8'), context);
  global.window = { Live2DCubismCore: context.Live2DCubismCore };
  global.Live2DCubismCore = context.Live2DCubismCore;
  const engine = require('pixi-live2d-display/cubism4');
  await engine.cubism4Ready();
  const bytes = fs.readFileSync(request.moc);
  const moc = engine.CubismMoc.create(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  if (!moc) throw new Error('Cubism Core 无法打开模型');
  const model = moc.createModel();
  if (!model) throw new Error('Cubism Core 无法实例化模型');
  const drawables = model._model.drawables;
  if (Math.max(...drawables.textureIndices) >= request.textureCount) throw new Error('模型贴图槽位不完整');
  result.core = {
    drawables: Array.from(drawables.ids),
    parameters: Array.from(model._model.parameters.ids),
    parts: Array.from(model._model.parts.ids),
    textures: Array.from(new Set(drawables.textureIndices)).sort(),
  };
  const settings = new engine.Cubism4ModelSettings({
    url: 'http://localhost/export.model3.json',
    Version: 3,
    FileReferences: { Moc: path.basename(request.moc), Textures: Array.from({ length: request.textureCount }, (_, i) => `texture_${i}.png`) },
  });
  const manager = new engine.Cubism4MotionManager(settings, { motionPreload: 'NONE' });
  for (const { clip, pathId } of request.clips) {
    try {
      const clipBindings = clip.m_ClipBindingConstant?.genericBindings || [];
      const cubismClasses = new Set(['CubismParameter', 'CubismPart', 'CubismRenderController']);
      if (!clipBindings.some((binding) => cubismClasses.has(source.getCubismClass(binding.script)))) {
        result.unityOnlyClips.push({ name: clip.m_Name, pathId });
        continue;
      }
      const motion = buildMotion(clip, source, bindings);
      if (!motion) throw new Error('动作曲线无法转换，原始数据保存在 UnityData 中');
      const unmapped = clip.m_ClipBindingConstant.genericBindings.length - motion.Meta.CurveCount;
      result.unmappedBindings += unmapped;
      const base = String(clip.m_Name || 'motion').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[ .]+$/g, '') || 'motion';
      let name = base;
      for (let suffix = 2; usedNames.has(name.toLowerCase()); suffix++) name = `${base}_${suffix}`;
      usedNames.add(name.toLowerCase());
      const file = `motions/${name}.motion3.json`;
      const definition = { File: file, FadeInTime: 0.15, FadeOutTime: 0.15 };
      const group = /^idle$/i.test(base) ? 'Idle' : 'Actions';
      const playable = manager.createMotion(motion, group, definition);
      manager._startMotion(playable);
      const now = performance.now();
      const applied = [0, 0.2, 0.4].map((fraction) => manager.updateParameters(model, now + motion.Meta.Duration * 1000 * fraction));
      if (!applied.some(Boolean)) throw new Error('动作运行时检查未能更新参数');
      if (!model._model.parameters.values.every(Number.isFinite)) throw new Error('动作产生无效参数');
      fs.mkdirSync(path.join(request.destination, 'motions'), { recursive: true });
      fs.writeFileSync(path.join(request.destination, file), JSON.stringify(motion));
      result.motions.push({ name, file, group, definition, pathId, curves: motion.Meta.CurveCount, unmappedBindings: unmapped });
    } catch (error) {
      result.warnings.push({ motion: clip?.m_Name, pathId, error: error.message });
    }
  }
  manager.destroy();
  moc.deleteModel(model);
  moc.release();
  fs.writeFileSync(process.argv[3], JSON.stringify(result));
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
