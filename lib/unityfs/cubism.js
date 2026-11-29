const { crc32 } = require('./compress');

const hash = (name) => crc32(Buffer.from(name));
const localPointer = (id) => ({ m_FileID: 0, m_PathID: id });
const bindingTypes = new Map([
  ['CubismParameter', ['Parameter', hash('Value')]],
  ['CubismPart', ['PartOpacity', hash('Opacity')]],
  ['CubismRenderController', ['Model', hash('Opacity')]],
]);

function getCubismModel(moc, textures) {
  const { gameObjects, transforms, getObject, getCubismClass } = moc.cubismSource;
  const root = [...gameObjects.values()].find((go) => go.componentIds.some((id) => {
    const pointer = localPointer(id);
    const model = getObject(pointer, 114);
    return model?._moc?.m_FileID === 0 && model._moc.m_PathID === moc.pathID &&
      getCubismClass(model.m_Script) === 'CubismModel';
  }));
  if (!root) return null;
  const rootTransform = [...transforms.values()].find((tf) => tf.gameObjectId === root.pathID);
  if (!rootTransform) return null;

  const textureByPath = new Map(textures.map((tex) => [tex.pathID, tex]));
  const modelTextures = new Map();
  const bindingIds = new Map();
  const hitAreas = [];
  const lipSync = [];
  let missingTexture = false;
  const visited = new Set();
  const pending = [[rootTransform, '']];
  while (pending.length) {
    const [tf, relativePath] = pending.pop();
    if (visited.has(tf.pathID)) continue;
    visited.add(tf.pathID);
    const go = gameObjects.get(tf.gameObjectId);
    if (!go) continue;
    const components = new Map();
    for (const id of go.componentIds) {
      const component = getObject(localPointer(id), 114);
      const type = component && getCubismClass(component.m_Script);
      if (type) components.set(type, component);
    }

    for (const type of bindingTypes.keys()) {
      if (components.has(type)) bindingIds.set(`${type}:${relativePath ? hash(relativePath) : 0}`, go.name);
    }
    const texturePtr = components.get('CubismRenderer')?._mainTexture;
    if (texturePtr?.m_PathID && texturePtr.m_PathID !== '0') {
      const texture = texturePtr.m_FileID === 0 && textureByPath.get(texturePtr.m_PathID);
      if (texture) modelTextures.set(texture.pathID, texture);
      else missingTexture = true;
    }
    if (components.has('CubismDrawable') && components.has('CubismRaycastable')) {
      hitAreas.push({ Id: go.name, Name: go.name });
    }
    if (components.has('CubismParameter') && components.has('CubismMouthParameter')) lipSync.push(go.name);
    for (const childId of tf.childrenIds) {
      const child = transforms.get(childId);
      const childName = child && gameObjects.get(child.gameObjectId)?.name;
      if (childName) pending.push([child, relativePath ? `${relativePath}/${childName}` : childName]);
    }
  }

  let orderedTextures = [...modelTextures.values()];
  if (orderedTextures.length > 1) {
    const numbered = orderedTextures.map((tex) => [tex, /(?:^|[_-])texture[_-]?(\d+)(?:\.[^.]+)?$/i.exec(tex.name)?.[1]]);
    numbered.sort((a, b) => Number(a[1]) - Number(b[1]));
    if (numbered.some(([, slot], index) => slot === undefined || Number(slot) !== index)) missingTexture = true;
    orderedTextures = numbered.map(([tex]) => tex);
  }

  // The Cubism render controller supplies the model-level opacity track.
  bindingIds.set('CubismRenderController:0', 'Opacity');
  const clips = new Map();
  for (const id of root.componentIds) {
    const animator = getObject(localPointer(id), 95);
    const controller = animator && getObject(animator.m_Controller, 91);
    for (const pointer of controller?.m_AnimationClips || []) {
      if (pointer.m_FileID === 0) clips.set(pointer.m_PathID, pointer);
    }
  }
  return { orderedTextures, missingTexture, bindingIds, hitAreas, lipSync, clips: [...clips.values()] };
}

function readStreamedCurves(stream, littleEndian) {
  if (!Number.isInteger(stream.curveCount) || stream.curveCount < 0 || stream.curveCount > stream.data.length) {
    throw new Error('Unity 动作曲线数量无效');
  }
  const curves = Array.from({ length: stream.curveCount }, () => []);
  const raw = Buffer.alloc(stream.data.length * 4);
  const writeWord = littleEndian ? raw.writeUInt32LE.bind(raw) : raw.writeUInt32BE.bind(raw);
  stream.data.forEach((word, index) => writeWord(word >>> 0, index * 4));
  const float = littleEndian ? raw.readFloatLE.bind(raw) : raw.readFloatBE.bind(raw);
  const uint = littleEndian ? raw.readUInt32LE.bind(raw) : raw.readUInt32BE.bind(raw);
  for (let offset = 0; offset < raw.length;) {
    const time = float(offset);
    const count = uint(offset + 4);
    offset += 8;
    if (count > (raw.length - offset) / 20) throw new Error('Unity 动作关键帧数据不完整');
    for (let i = 0; i < count; i++, offset += 20) {
      const curve = curves[uint(offset)];
      const coefficients = [float(offset + 4), float(offset + 8), float(offset + 12), float(offset + 16)];
      if (!curve || !Number.isFinite(time) || !coefficients.every(Number.isFinite)) {
        throw new Error('Unity 动作关键帧数据无效');
      }
      curve.push([time, ...coefficients]);
    }
  }
  return curves;
}

function streamedSegments(keys, start, stop) {
  if (!keys.length) return null;
  const boundaries = [start, ...new Set(keys.map(([time]) => time).filter((time) => time > start && time < stop)), stop];
  let index = 0;
  function evaluate(time) {
    const [keyTime, a, b, c, value] = keys[index];
    // Unity uses a very negative sentinel for the value before the first frame.
    const dt = Math.abs(keyTime) < 1e20 ? time - keyTime : 0;
    return [((a * dt + b) * dt + c) * dt + value, (3 * a * dt + 2 * b) * dt + c];
  }
  while (index + 1 < keys.length && keys[index + 1][0] <= start) index++;
  const segments = [0, evaluate(start)[0]];
  for (let i = 1; i < boundaries.length; i++) {
    const left = boundaries[i - 1];
    const right = boundaries[i];
    const [y, slope] = evaluate(left);
    const [predicted, endSlope] = evaluate(right);
    const [, a, b, c] = keys[index];
    let nextIndex = index;
    while (nextIndex + 1 < keys.length && keys[nextIndex + 1][0] <= right) nextIndex++;
    const previousIndex = index;
    index = nextIndex;
    const [z] = evaluate(right);
    const end = right - start;
    const dt = right - left;
    if (!a && !b && !c) {
      segments.push(Math.abs(y - z) < 1e-7 ? 0 : 2, end, z);
    } else if (Math.abs(predicted - z) > Math.max(0.001, 0.0001 * Math.max(Math.abs(y), Math.abs(z)))) {
      const split = right - Math.min(0.0001, dt / 8);
      const third = (split - left) / 3;
      index = previousIndex;
      const [value, derivative] = evaluate(split);
      index = nextIndex;
      segments.push(1, left - start + third, y + slope * third, split - start - third,
        value - derivative * third, split - start, value, 2, end, z);
    } else if (a || b) {
      const third = dt / 3;
      segments.push(1, left - start + third, y + slope * third, end - third, z - endSlope * third, end, z);
    } else {
      segments.push(0, end, z);
    }
  }
  return segments;
}

function denseSegments(dense, index, start, stop) {
  const { m_CurveCount: stride, m_SampleRate: fps, m_FrameCount: frames, m_BeginTime: begin, m_SampleArray: samples } = dense;
  if (!frames || !fps || !Number.isFinite(begin) || samples.length !== frames * stride) return null;
  function sample(time) {
    const frame = Math.max(0, Math.min(frames - 1, (time - begin) * fps));
    const low = Math.floor(frame);
    const a = samples[low * stride + index];
    const b = samples[Math.min(low + 1, frames - 1) * stride + index];
    return a + (b - a) * (frame - low);
  }
  const segments = [0, sample(start)];
  for (let frame = 0; frame < frames; frame++) {
    const time = begin + frame / fps;
    if (time > start && time < stop) segments.push(0, time - start, samples[frame * stride + index]);
  }
  segments.push(0, stop - start, sample(stop));
  return segments;
}

function buildMotion(clip, source, bindingIds) {
  const muscle = clip?.m_MuscleClip;
  const start = muscle?.m_StartTime;
  const stop = muscle?.m_StopTime;
  const data = muscle?.m_Clip?.data;
  const bindings = clip?.m_ClipBindingConstant?.genericBindings;
  if (!Number.isFinite(start) || !Number.isFinite(stop) || stop <= start || !data?.m_StreamedClip || !bindings) return null;
  const streamed = readStreamedCurves(data.m_StreamedClip, source.littleEndian);
  const dense = data.m_DenseClip;
  const denseCount = dense?.m_CurveCount || 0;
  const constants = data.m_ConstantClip?.data || [];
  // Other Unity bindings can occupy multiple curve slots. Do not guess their offsets.
  if (bindings.length !== streamed.length + denseCount + constants.length) return null;

  const curves = [];
  const added = new Set();
  let segmentCount = 0;
  let pointCount = 0;
  for (const [index, binding] of bindings.entries()) {
    if (binding.typeID !== 114) continue;
    const type = source.getCubismClass(binding.script);
    const definition = bindingTypes.get(type);
    const id = bindingIds.get(`${type}:${binding.path >>> 0}`);
    if (!id || !definition || definition[1] !== (binding.attribute >>> 0)) continue;
    const [target] = definition;
    const key = `${target}:${id}`;
    if (added.has(key)) continue;
    let segments;
    if (index < streamed.length) {
      segments = streamedSegments(streamed[index], start, stop);
    } else if (index < streamed.length + denseCount) {
      segments = denseSegments(dense, index - streamed.length, start, stop);
    } else {
      const value = constants[index - streamed.length - denseCount];
      segments = [0, value, 0, stop - start, value];
    }
    if (!segments?.every(Number.isFinite)) continue;
    added.add(key);
    curves.push({ Target: target, Id: id, Segments: segments });
    pointCount++;
    for (let i = 2; i < segments.length;) {
      const points = segments[i] === 1 ? 3 : 1;
      i += 1 + points * 2;
      segmentCount++;
      pointCount += points;
    }
  }
  if (!curves.length) return null;
  return {
    Version: 3,
    Meta: {
      Duration: stop - start,
      Fps: clip.m_SampleRate || 30,
      Loop: Boolean(muscle.m_LoopTime),
      AreBeziersRestricted: true,
      CurveCount: curves.length,
      TotalSegmentCount: segmentCount,
      TotalPointCount: pointCount,
      UserDataCount: 0,
      TotalUserDataSize: 0,
    },
    Curves: curves,
  };
}

module.exports = { getCubismModel, buildMotion };
