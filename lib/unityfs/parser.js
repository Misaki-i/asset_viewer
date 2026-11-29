const { decompressBlock, decodeTexture2D, encodePNG, TEXTURE_FORMATS } = require('./compress');

const CLASS_NAMES = {
  1: 'GameObject',
  4: 'Transform',
  21: 'Material',
  23: 'MeshRenderer',
  28: 'Texture2D',
  33: 'MeshFilter',
  43: 'Mesh',
  48: 'Shader',
  49: 'TextAsset',
  74: 'AnimationClip',
  83: 'AudioClip',
  90: 'Avatar',
  91: 'AnimatorController',
  95: 'Animator',
  114: 'MonoBehaviour',
  115: 'MonoScript',
  128: 'Font',
  137: 'SkinnedMeshRenderer',
  142: 'AssetBundle',
  213: 'Sprite',
  222: 'CanvasRenderer',
  224: 'RectTransform',
};

// Unity common TypeTree string table (offset -> string when high bit 0x80000000 is set)
const COMMON_STRING_TABLE = {
  0: 'AABB', 5: 'AnimationClip', 19: 'AnimationCurve', 34: 'AnimationState', 49: 'Array',
  55: 'Base', 60: 'BitField', 69: 'bitset', 76: 'bool', 81: 'char', 86: 'ColorRGBA',
  96: 'Component', 106: 'data', 111: 'deque', 117: 'double', 124: 'dynamic_array',
  138: 'FastPropertyName', 155: 'first', 161: 'float', 167: 'Font', 172: 'GameObject',
  183: 'Generic Mono', 196: 'GradientNEW', 208: 'GUID', 213: 'GUIStyle', 222: 'int', 226: 'list',
  231: 'long long', 241: 'map', 245: 'Matrix4x4f', 256: 'MdFour', 263: 'MonoBehaviour',
  277: 'MonoScript', 288: 'm_ByteSize', 299: 'm_Curve', 307: 'm_EditorClassIdentifier',
  331: 'm_EditorHideFlags', 349: 'm_Enabled', 359: 'm_ExtensionPtr', 374: 'm_GameObject',
  387: 'm_Index', 395: 'm_IsArray', 405: 'm_IsStatic', 416: 'm_MetaFlag', 427: 'm_Name',
  434: 'm_ObjectHideFlags', 452: 'm_PrefabInternal', 469: 'm_PrefabParentObject', 490: 'm_Script',
  499: 'm_StaticEditorFlags', 519: 'm_Type', 526: 'm_Version', 536: 'Object', 543: 'pair',
  548: 'PPtr<Component>', 564: 'PPtr<GameObject>', 581: 'PPtr<Material>',
  596: 'PPtr<MonoBehaviour>', 616: 'PPtr<MonoScript>', 633: 'PPtr<Object>', 646: 'PPtr<Prefab>',
  659: 'PPtr<Sprite>', 672: 'PPtr<TextAsset>', 688: 'PPtr<Texture>', 702: 'PPtr<Texture2D>',
  718: 'PPtr<Transform>', 734: 'Prefab', 741: 'Quaternionf', 753: 'Rectf', 759: 'RectInt',
  767: 'RectOffset', 778: 'second', 785: 'set', 789: 'short', 795: 'size', 800: 'SInt16',
  807: 'SInt32', 814: 'SInt64', 821: 'SInt8', 827: 'staticvector', 840: 'string', 847: 'TextAsset',
  857: 'TextMesh', 866: 'Texture', 874: 'Texture2D', 884: 'Transform', 894: 'TypelessData',
  907: 'UInt16', 914: 'UInt32', 921: 'UInt64', 928: 'UInt8', 934: 'unsigned int',
  947: 'unsigned long long', 966: 'unsigned short', 981: 'vector', 988: 'Vector2f',
  997: 'Vector3f', 1006: 'Vector4f', 1015: 'm_ScriptingClassIdentifier', 1042: 'Gradient',
  1051: 'Type*', 1057: 'int2_storage', 1070: 'int3_storage', 1083: 'BoundsInt',
  1093: 'm_CorrespondingSourceObject', 1121: 'm_PrefabInstance', 1138: 'm_PrefabAsset',
  1152: 'FileSize',
};

class BinaryReader {
  constructor(buf, littleEndian = false, offset = 0) {
    this.buf = buf;
    this.le = littleEndian;
    this.pos = offset;
  }

  get remaining() {
    return this.buf.length - this.pos;
  }

  seek(offset) {
    this.pos = offset;
  }

  skip(n) {
    this.pos += n;
  }

  align(boundary = 4) {
    const rem = this.pos % boundary;
    if (rem !== 0) this.pos += (boundary - rem);
  }

  readUInt8() {
    const v = this.buf.readUInt8(this.pos);
    this.pos += 1;
    return v;
  }

  readInt8() {
    const v = this.buf.readInt8(this.pos);
    this.pos += 1;
    return v;
  }

  readUInt16() {
    const v = this.le ? this.buf.readUInt16LE(this.pos) : this.buf.readUInt16BE(this.pos);
    this.pos += 2;
    return v;
  }

  readInt16() {
    const v = this.le ? this.buf.readInt16LE(this.pos) : this.buf.readInt16BE(this.pos);
    this.pos += 2;
    return v;
  }

  readUInt32() {
    const v = this.le ? this.buf.readUInt32LE(this.pos) : this.buf.readUInt32BE(this.pos);
    this.pos += 4;
    return v;
  }

  readInt32() {
    const v = this.le ? this.buf.readInt32LE(this.pos) : this.buf.readInt32BE(this.pos);
    this.pos += 4;
    return v;
  }

  readFloat() {
    const v = this.le ? this.buf.readFloatLE(this.pos) : this.buf.readFloatBE(this.pos);
    this.pos += 4;
    return v;
  }

  readDouble() {
    const v = this.le ? this.buf.readDoubleLE(this.pos) : this.buf.readDoubleBE(this.pos);
    this.pos += 8;
    return v;
  }

  readInt64Number() {
    const v = this.le ? this.buf.readBigInt64LE(this.pos) : this.buf.readBigInt64BE(this.pos);
    this.pos += 8;
    return Number(v);
  }

  readInt64String() {
    const v = this.le ? this.buf.readBigInt64LE(this.pos) : this.buf.readBigInt64BE(this.pos);
    this.pos += 8;
    return v.toString();
  }

  readUInt64Number() {
    const v = this.le ? this.buf.readBigUInt64LE(this.pos) : this.buf.readBigUInt64BE(this.pos);
    this.pos += 8;
    return Number(v);
  }

  readBytes(len) {
    if (len < 0 || this.pos + len > this.buf.length) {
      throw new Error(`Out of bounds read: len=${len}, pos=${this.pos}, size=${this.buf.length}`);
    }
    const slice = this.buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    return slice;
  }

  readCString(maxLen = 4096) {
    const start = this.pos;
    let end = start;
    const limit = Math.min(this.buf.length, start + maxLen);
    while (end < limit && this.buf[end] !== 0) end++;
    const str = this.buf.subarray(start, end).toString('utf8');
    this.pos = end < this.buf.length ? end + 1 : end;
    return str;
  }

  readAlignedString() {
    const len = this.readInt32();
    if (len < 0 || len > this.remaining) {
      throw new Error(`Invalid aligned string length: ${len}`);
    }
    const str = this.buf.subarray(this.pos, this.pos + len).toString('utf8');
    this.pos += len;
    this.align(4);
    return str;
  }

  readAlignedBytes() {
    const len = this.readInt32();
    if (len < 0 || len > this.remaining) {
      throw new Error(`Invalid aligned bytes length: ${len}`);
    }
    const bytes = this.buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    this.align(4);
    return bytes;
  }
}

function readTypeTreeString(strBuf, offset) {
  const isCommon = (offset & 0x80000000) !== 0;
  const idx = offset & 0x7fffffff;
  if (isCommon) {
    return COMMON_STRING_TABLE[idx] || `common_${idx}`;
  }
  if (idx >= strBuf.length) return `str_${idx}`;
  let end = idx;
  while (end < strBuf.length && strBuf[end] !== 0) end++;
  return strBuf.subarray(idx, end).toString('utf8');
}

function buildTypeTreeNodeHierarchy(flatNodes) {
  if (!flatNodes || flatNodes.length === 0) return null;
  const root = { ...flatNodes[0], children: [] };
  const stack = [root];
  for (let i = 1; i < flatNodes.length; i++) {
    const node = { ...flatNodes[i], children: [] };
    while (stack.length > 1 && stack[stack.length - 1].level >= node.level) {
      stack.pop();
    }
    stack[stack.length - 1].children.push(node);
    stack.push(node);
  }
  return root;
}

function readValueByTypeTree(reader, node, maxBytesLimit = 64 * 1024 * 1024) {
  const type = node.type;
  const alignAfter = (node.metaFlag & 0x4000) !== 0;
  let value;

  if (type === 'SInt8') value = reader.readInt8();
  else if (type === 'UInt8' || type === 'char') value = reader.readUInt8();
  else if (type === 'SInt16' || type === 'short') value = reader.readInt16();
  else if (type === 'UInt16' || type === 'unsigned short') value = reader.readUInt16();
  else if (type === 'SInt32' || type === 'int') value = reader.readInt32();
  else if (type === 'UInt32' || type === 'unsigned int' || type === 'Type*') value = reader.readUInt32();
  else if (type === 'SInt64' || type === 'long long') value = reader.readInt64String();
  else if (type === 'UInt64' || type === 'unsigned long long' || type === 'FileSize') value = reader.readUInt64Number();
  else if (type === 'float') value = reader.readFloat();
  else if (type === 'double') value = reader.readDouble();
  else if (type === 'bool') value = reader.readUInt8() !== 0;
  else if (type === 'string') {
    const len = reader.readInt32();
    if (len < 0 || len > reader.remaining) throw new Error(`Invalid string len ${len}`);
    const raw = reader.readBytes(len);
    // Keep Buffer for m_Script (may contain binary .moc3 / .skel!)
    if (node.name === 'm_Script') {
      value = raw;
    } else {
      value = raw.toString('utf8');
    }
    reader.align(4);
    return value;
  } else if (type === 'TypelessData') {
    const len = reader.readInt32();
    if (len < 0 || len > reader.remaining || len > maxBytesLimit) {
      throw new Error(`Invalid TypelessData len ${len}`);
    }
    value = reader.readBytes(len);
    if (alignAfter) reader.align(4);
    return value;
  } else if (type === 'Array' || (node.children.length === 1 && node.children[0].type === 'Array')) {
    const arrNode = type === 'Array' ? node : node.children[0];
    const elemNode = arrNode.children[1];
    const count = reader.readInt32();
    if (count < 0 || count > 20_000_000) throw new Error(`Invalid array count ${count}`);

    if (elemNode && (elemNode.type === 'UInt8' || elemNode.type === 'SInt8' || elemNode.type === 'char')) {
      value = reader.readBytes(count);
    } else {
      const arr = [];
      for (let i = 0; i < count; i++) {
        arr.push(readValueByTypeTree(reader, elemNode, maxBytesLimit));
      }
      value = arr;
    }
    if (alignAfter || (arrNode.metaFlag & 0x4000) !== 0) reader.align(4);
    return value;
  } else if (node.children.length > 0) {
    const obj = {};
    for (const child of node.children) {
      obj[child.name] = readValueByTypeTree(reader, child, maxBytesLimit);
    }
    value = obj;
  } else if (node.byteSize > 0) {
    value = reader.readBytes(node.byteSize);
  } else {
    value = null;
  }

  if (alignAfter) reader.align(4);
  return value;
}

function classifyTextAsset(name, buf) {
  const lower = (name || '').toLowerCase();
  if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'MOC3') {
    return { subType: 'live2d-moc3', ext: '.moc3' };
  }
  if (lower.endsWith('.moc3') || lower.endsWith('.moc3.bytes')) return { subType: 'live2d-moc3', ext: '.moc3' };
  if (lower.endsWith('.model3.json')) return { subType: 'live2d-model3', ext: '.model3.json' };
  if (/\.physics3(?:\.json)?$/.test(lower)) return { subType: 'live2d-physics3', ext: '.physics3.json' };
  if (/\.pose3(?:\.json)?$/.test(lower)) return { subType: 'live2d-pose3', ext: '.pose3.json' };
  if (/\.cdi3(?:\.json)?$/.test(lower)) return { subType: 'live2d-cdi3', ext: '.cdi3.json' };
  if (lower.endsWith('.exp3.json')) return { subType: 'live2d-exp3', ext: '.exp3.json' };
  if (lower.endsWith('.motion3.json')) return { subType: 'live2d-motion3', ext: '.motion3.json' };
  if (lower.endsWith('.atlas') || lower.endsWith('.atlas.txt')) return { subType: 'spine-atlas', ext: '.atlas' };
  if (lower.endsWith('.skel') || lower.endsWith('.skel.bytes')) return { subType: 'spine-skel', ext: '.skel' };

  // Content sniffing
  const headText = buf.subarray(0, Math.min(buf.length, 512)).toString('utf8').trim();
  if (headText.startsWith('{') || headText.startsWith('[')) {
    if (headText.includes('"FileReferences"') && headText.includes('"Moc"')) return { subType: 'live2d-model3', ext: '.model3.json' };
    if (headText.includes('"PhysicsSettings"')) return { subType: 'live2d-physics3', ext: '.physics3.json' };
    if (headText.includes('"FadeInTime"') && headText.includes('"Parameters"')) return { subType: 'live2d-exp3', ext: '.exp3.json' };
    if (headText.includes('"Curves"') && headText.includes('"Meta"')) return { subType: 'live2d-motion3', ext: '.motion3.json' };
    if (headText.includes('"skeleton"') && headText.includes('"spine"')) return { subType: 'spine-json', ext: '.json' };
    return { subType: 'json', ext: '.json' };
  }
  if (/size:\s*\d+\s*,\s*\d+/i.test(headText) && /filter:/i.test(headText)) {
    return { subType: 'spine-atlas', ext: '.atlas' };
  }
  const binaryHead = buf.subarray(0, Math.min(buf.length, 96)).toString('latin1');
  if (/[34]\.\d+\.\d+/.test(binaryHead) && buf.length > 64) {
    // Likely binary Spine .skel
    const nonPrintable = buf.subarray(0, 32).filter((b) => b < 9 || (b > 13 && b < 32)).length;
    if (nonPrintable > 4) return { subType: 'spine-skel', ext: '.skel' };
  }

  // Plain text vs binary
  let controlCount = 0;
  const checkLen = Math.min(buf.length, 512);
  for (let i = 0; i < checkLen; i++) {
    const b = buf[i];
    if (b === 0 || (b < 9) || (b > 13 && b < 32)) controlCount++;
  }
  if (checkLen > 0 && controlCount / checkLen > 0.1) {
    return { subType: 'binary', ext: '.bytes' };
  }
  return { subType: 'text', ext: '.txt' };
}

function isLikelySerializedFile(buf) {
  if (!buf || buf.length < 24) return false;
  const metadataSize = buf.readUInt32BE(0);
  const fileSize = buf.readUInt32BE(4);
  const version = buf.readUInt32BE(8);
  const dataOffset = buf.readUInt32BE(12);
  if (version >= 22) {
    const v22Meta = buf.readUInt32BE(20);
    const v22FileSize = Number(buf.readBigInt64BE(24));
    const v22DataOffset = Number(buf.readBigInt64BE(32));
    return version <= 30 && v22Meta > 0 && v22FileSize <= buf.length + 64 && v22DataOffset <= buf.length;
  }
  return version >= 9 && version <= 21 && metadataSize > 0 && fileSize <= buf.length + 64 && dataOffset <= buf.length;
}

function parseSerializedFile(buf, cabName, resourceMap) {
  const reader = new BinaryReader(buf, false, 0);
  let metadataSize = reader.readUInt32();
  let fileSize = reader.readUInt32();
  const version = reader.readUInt32();
  let dataOffset = reader.readUInt32();
  const endianByte = reader.readUInt8();
  reader.skip(3); // reserved

  if (version >= 22) {
    metadataSize = reader.readUInt32();
    fileSize = reader.readInt64Number();
    dataOffset = reader.readInt64Number();
    reader.skip(8); // unknown
  }

  const littleEndian = endianByte === 0;
  reader.le = littleEndian;

  const unityVersion = version >= 7 ? reader.readCString() : '';
  const targetPlatform = version >= 8 ? reader.readInt32() : 0;
  const enableTypeTree = version >= 13 ? reader.readUInt8() !== 0 : true;

  // Types table
  const typeCount = reader.readInt32();
  const types = [];
  for (let i = 0; i < typeCount; i++) {
    const classID = reader.readInt32();
    const isStrippedType = version >= 16 ? reader.readUInt8() !== 0 : false;
    const scriptTypeIndex = version >= 17 ? reader.readInt16() : -1;
    let scriptID = null;
    if ((version >= 13 && classID === 114) || (version >= 17 && scriptTypeIndex >= 0) || classID < 0) {
      scriptID = reader.readBytes(16).toString('hex');
    }
    const oldTypeHash = reader.readBytes(16).toString('hex');

    let typeTree = null;
    if (enableTypeTree) {
      const nodeCount = reader.readInt32();
      const stringBufferSize = reader.readInt32();
      const rawNodes = [];
      for (let n = 0; n < nodeCount; n++) {
        const nodeVersion = reader.readUInt16();
        const level = reader.readUInt8();
        const typeFlags = reader.readUInt8();
        const typeStrOffset = reader.readUInt32();
        const nameStrOffset = reader.readUInt32();
        const byteSize = reader.readInt32();
        const index = reader.readInt32();
        const metaFlag = reader.readInt32();
        if (version >= 19) reader.skip(8); // refTypeHash
        rawNodes.push({
          version: nodeVersion,
          level,
          typeFlags,
          typeStrOffset,
          nameStrOffset,
          byteSize,
          index,
          metaFlag,
        });
      }
      const strBuf = reader.readBytes(stringBufferSize);
      const flatNodes = rawNodes.map((n) => ({
        ...n,
        type: readTypeTreeString(strBuf, n.typeStrOffset),
        name: readTypeTreeString(strBuf, n.nameStrOffset),
      }));
      typeTree = buildTypeTreeNodeHierarchy(flatNodes);

      if (version >= 21) {
        const depCount = reader.readInt32();
        if (depCount > 0 && depCount < 100000) {
          reader.skip(depCount * 4);
        }
      }
    }

    types.push({ classID, isStrippedType, scriptTypeIndex, scriptID, oldTypeHash, typeTree });
  }

  // Object table
  const objectCount = reader.readInt32();
  const objects = [];
  for (let i = 0; i < objectCount; i++) {
    if (version >= 14) reader.align(4);
    const pathID = reader.readInt64String();
    const byteStart = version >= 22 ? reader.readInt64Number() : reader.readUInt32();
    const byteSize = reader.readUInt32();
    const typeID = reader.readInt32();
    const typeEntry = types[typeID] || { classID: typeID, typeTree: null };
    objects.push({
      pathID,
      absOffset: dataOffset + byteStart,
      byteSize,
      typeID,
      classID: typeEntry.classID,
      className: CLASS_NAMES[typeEntry.classID] || `Class_${typeEntry.classID}`,
      typeTree: typeEntry.typeTree,
    });
  }

  // Extract container path mapping from AssetBundle (classID 142) first
  const containerPaths = new Map(); // pathID -> virtual asset path
  for (const obj of objects) {
    if (obj.classID !== 142) continue;
    try {
      const slice = buf.subarray(obj.absOffset, obj.absOffset + obj.byteSize);
      const r = new BinaryReader(slice, littleEndian, 0);
      if (obj.typeTree) {
        const data = readValueByTypeTree(r, obj.typeTree);
        if (data && Array.isArray(data.m_Container)) {
          for (const pair of data.m_Container) {
            const vPath = pair && pair.first;
            const pid = pair && pair.second && pair.second.asset && pair.second.asset.m_PathID;
            if (vPath && pid !== undefined && pid !== null) {
              containerPaths.set(String(pid), vPath);
            }
          }
        }
      }
    } catch {
      // ignore container parse errors
    }
  }

  // Parse individual objects
  const parsedAssets = [];
  const gameObjects = new Map(); // pathID -> { pathID, name, componentIds }
  const transforms = new Map(); // pathID -> { pathID, gameObjectId, fatherId, childrenIds }
  const objectById = new Map(objects.map((obj) => [obj.pathID, obj]));
  const scriptClasses = new Map();

  function getObject(pointer, classID) {
    if (!pointer || pointer.m_FileID !== 0) return null;
    const obj = objectById.get(pointer.m_PathID);
    if (!obj || obj.classID !== classID || !obj.typeTree ||
        obj.absOffset < 0 || obj.absOffset + obj.byteSize > buf.length) return null;
    const raw = buf.subarray(obj.absOffset, obj.absOffset + obj.byteSize);
    try {
      return readValueByTypeTree(new BinaryReader(raw, littleEndian), obj.typeTree);
    } catch {
      return null;
    }
  }

  function getCubismClass(pointer) {
    if (!pointer || pointer.m_FileID !== 0) return null;
    if (!scriptClasses.has(pointer.m_PathID)) {
      const script = getObject(pointer, 115);
      const className = script?.m_Namespace?.startsWith('Live2D.Cubism.') ? script.m_ClassName : null;
      scriptClasses.set(pointer.m_PathID, className);
    }
    return scriptClasses.get(pointer.m_PathID);
  }

  const cubismSource = { gameObjects, transforms, getObject, getCubismClass, littleEndian };

  for (const obj of objects) {
    if (obj.absOffset < 0 || obj.absOffset + obj.byteSize > buf.length) continue;
    const slice = buf.subarray(obj.absOffset, obj.absOffset + obj.byteSize);
    const r = new BinaryReader(slice, littleEndian, 0);
    const containerPath = containerPaths.get(obj.pathID) || null;

    if (obj.classID === 49) {
      // TextAsset
      let name = '';
      let scriptBuf = Buffer.alloc(0);
      try {
        if (obj.typeTree) {
          const parsed = readValueByTypeTree(r, obj.typeTree);
          name = parsed.m_Name || '';
          scriptBuf = Buffer.isBuffer(parsed.m_Script)
            ? parsed.m_Script
            : Buffer.from(String(parsed.m_Script || ''), 'utf8');
        } else {
          name = r.readAlignedString();
          scriptBuf = r.readAlignedBytes();
        }
      } catch {
        try {
          r.seek(0);
          name = r.readAlignedString();
          scriptBuf = r.readAlignedBytes();
        } catch {
          continue;
        }
      }
      const displayName = name || (containerPath ? containerPath.split('/').pop() : `TextAsset_${obj.pathID}`);
      const kindInfo = classifyTextAsset(containerPath || displayName, scriptBuf);
      parsedAssets.push({
        pathID: obj.pathID,
        cabName,
        classID: obj.classID,
        className: 'TextAsset',
        name: displayName,
        containerPath,
        subType: kindInfo.subType,
        ext: kindInfo.ext,
        size: scriptBuf.length,
        rawBytes: scriptBuf,
      });
    } else if (obj.classID === 28) {
      // Texture2D
      let name = '';
      let width = 0;
      let height = 0;
      let formatId = 0;
      let imgData = Buffer.alloc(0);
      let streamInfo = null;

      try {
        if (obj.typeTree) {
          const parsed = readValueByTypeTree(r, obj.typeTree);
          name = parsed.m_Name || '';
          width = Number(parsed.m_Width) || 0;
          height = Number(parsed.m_Height) || 0;
          formatId = Number(parsed.m_TextureFormat) || 0;
          if (Buffer.isBuffer(parsed['image data']) && parsed['image data'].length > 0) {
            imgData = parsed['image data'];
          }
          if (parsed.m_StreamData && parsed.m_StreamData.size > 0 && parsed.m_StreamData.path) {
            streamInfo = parsed.m_StreamData;
          }
        } else {
          // Fallback reader for standard Unity 2018-2022 Texture2D
          name = r.readAlignedString();
          // Skip forcedFallbackFormat (4) + downscaleFallback (1) + isAlphaChannelOptional (1) + align
          // Too version-dependent without TypeTree; try heuristic scan for stream data
          width = 0;
          height = 0;
        }
      } catch {
        // Fallback name extraction only
        try {
          r.seek(0);
          name = r.readAlignedString();
        } catch {
          name = `Texture2D_${obj.pathID}`;
        }
      }

      // Resolve external .resS stream if inline image data is empty
      if (imgData.length === 0 && streamInfo && streamInfo.path) {
        const resName = String(streamInfo.path).split('/').pop();
        const resBuf = resourceMap.get(resName) || resourceMap.get(streamInfo.path);
        const stOff = Number(streamInfo.offset) || 0;
        const stSize = Number(streamInfo.size) || 0;
        if (resBuf && stOff >= 0 && stOff + stSize <= resBuf.length) {
          imgData = resBuf.subarray(stOff, stOff + stSize);
        }
      }

      const displayName = name || (containerPath ? containerPath.split('/').pop() : `Texture2D_${obj.pathID}`);
      const formatName = TEXTURE_FORMATS[formatId] || `Format_${formatId}`;

      parsedAssets.push({
        pathID: obj.pathID,
        cabName,
        classID: obj.classID,
        className: 'Texture2D',
        name: displayName,
        containerPath,
        subType: 'texture',
        ext: '.png',
        width,
        height,
        formatId,
        formatName,
        size: imgData.length || obj.byteSize,
        imageData: imgData,
        rawBytes: slice,
        _pngCache: null,
        getPng() {
          if (this._pngCache) return this._pngCache;
          const decoded = decodeTexture2D(this.imageData, this.width, this.height, this.formatId);
          if (!decoded.supported || !decoded.rgba) return null;
          this._pngCache = encodePNG(decoded.rgba, this.width, this.height, true);
          return this._pngCache;
        },
      });
    } else if (obj.classID === 1) {
      // GameObject
      try {
        if (obj.typeTree) {
          const parsed = readValueByTypeTree(r, obj.typeTree);
          const name = parsed.m_Name || `GameObject_${obj.pathID}`;
          const comps = Array.isArray(parsed.m_Component)
            ? parsed.m_Component.map((c) => String((c.component || c.second || {}).m_PathID || ''))
            : [];
          gameObjects.set(obj.pathID, { pathID: obj.pathID, name, componentIds: comps });
          parsedAssets.push({
            pathID: obj.pathID,
            cabName,
            classID: 1,
            className: 'GameObject',
            name,
            containerPath,
            subType: 'gameobject',
            ext: '.json',
            size: obj.byteSize,
            meta: { componentCount: comps.length },
            rawBytes: slice,
          });
        }
      } catch {
        // ignore
      }
    } else if (obj.classID === 4 || obj.classID === 224) {
      // Transform / RectTransform
      try {
        if (obj.typeTree) {
          const parsed = readValueByTypeTree(r, obj.typeTree);
          const goId = parsed.m_GameObject ? String(parsed.m_GameObject.m_PathID || '') : '';
          const fatherId = parsed.m_Father ? String(parsed.m_Father.m_PathID || '0') : '0';
          const childrenIds = Array.isArray(parsed.m_Children)
            ? parsed.m_Children.map((c) => String(c.m_PathID || '')).filter(Boolean)
            : [];
          transforms.set(obj.pathID, {
            pathID: obj.pathID,
            gameObjectId: goId,
            fatherId,
            childrenIds,
          });
        }
      } catch {
        // ignore
      }
    } else if ([74, 83, 114, 142, 213, 21].includes(obj.classID)) {
      // AnimationClip, AudioClip, MonoBehaviour, AssetBundle, Sprite, Material
      let name = '';
      let parsedSummary = null;
      try {
        if (obj.classID === 114 && obj.typeTree?.children.some((node) => node.name === '_bytes')) {
          const data = getObject({ m_FileID: 0, m_PathID: obj.pathID }, 114);
          if (getCubismClass(data?.m_Script) === 'CubismMoc' && Buffer.isBuffer(data._bytes) &&
              data._bytes.toString('ascii', 0, 4) === 'MOC3') {
            parsedAssets.push({
              pathID: obj.pathID, cabName, classID: 114, className: 'MonoBehaviour',
              name: data.m_Name || `CubismMoc_${obj.pathID}`, containerPath,
              subType: 'live2d-moc3', ext: '.moc3', size: data._bytes.length,
              rawBytes: data._bytes, cubismSource,
            });
            continue;
          }
        }
        if (obj.typeTree && obj.byteSize < 2 * 1024 * 1024) {
          const parsed = readValueByTypeTree(r, obj.typeTree);
          name = parsed.m_Name || '';
          if (obj.classID === 142) {
            parsedSummary = {
              m_Name: parsed.m_Name,
              containerEntries: Array.isArray(parsed.m_Container)
                ? parsed.m_Container.map((p) => ({ path: p.first, pathID: p.second?.asset?.m_PathID }))
                : [],
            };
          } else if (obj.classID === 83) {
            parsedSummary = {
              m_Name: parsed.m_Name,
              channels: parsed.m_Channels,
              frequency: parsed.m_Frequency,
              length: parsed.m_Length,
              compressionFormat: parsed.m_CompressionFormat,
            };
          } else if (obj.classID === 74) {
            parsedSummary = {
              m_Name: parsed.m_Name,
              sampleRate: parsed.m_SampleRate,
              legacy: parsed.m_Legacy,
            };
          }
        } else {
          name = r.readAlignedString();
        }
      } catch {
        try {
          r.seek(0);
          if (obj.classID === 114) {
            // MonoBehaviour starts with PPtr m_GameObject (12), m_Enabled (4), PPtr m_Script (12), m_Name (aligned string)
            r.skip(28);
          }
          const maybe = r.readAlignedString();
          if (/^[\x20-\x7e\u4e00-\u9fff._\-/ ]{1,120}$/.test(maybe)) name = maybe;
        } catch {
          // ignore
        }
      }
      const displayName = name || (containerPath ? containerPath.split('/').pop() : `${obj.className}_${obj.pathID}`);
      parsedAssets.push({
        pathID: obj.pathID,
        cabName,
        classID: obj.classID,
        className: obj.className,
        name: displayName,
        containerPath,
        subType: obj.className.toLowerCase(),
        ext: '.bin',
        size: obj.byteSize,
        meta: parsedSummary,
        rawBytes: slice,
      });
    }
  }

  // Build GameObject / Transform Hierarchy Tree
  const hierarchy = [];
  const visitedTransforms = new Set();

  function buildHierarchyNode(tfId, depth = 0) {
    if (depth > 32 || visitedTransforms.has(tfId)) return null;
    const tf = transforms.get(tfId);
    if (!tf) return null;
    visitedTransforms.add(tfId);
    const go = gameObjects.get(tf.gameObjectId);
    const children = [];
    for (const childTfId of tf.childrenIds) {
      const childNode = buildHierarchyNode(childTfId, depth + 1);
      if (childNode) children.push(childNode);
    }
    return {
      id: `${cabName}:${tf.gameObjectId || tfId}`,
      name: go ? go.name : `Transform_${tfId}`,
      pathID: tf.gameObjectId || tfId,
      children,
    };
  }

  for (const tf of transforms.values()) {
    if (!tf.fatherId || tf.fatherId === '0' || !transforms.has(tf.fatherId)) {
      const node = buildHierarchyNode(tf.pathID, 0);
      if (node) hierarchy.push(node);
    }
  }

  return {
    cabName,
    version,
    unityVersion,
    targetPlatform,
    enableTypeTree,
    objectCount: objects.length,
    assets: parsedAssets,
    hierarchy,
  };
}

/**
 * Parse a UnityFS / UnityRaw AssetBundle buffer.
 */
async function parseUnityFS(buffer, fileName = 'bundle') {
  if (!Buffer.isBuffer(buffer) || buffer.length < 32) {
    throw new Error('文件过小，不是有效的 UnityFS 资源包');
  }

  const reader = new BinaryReader(buffer, false, 0);
  const signature = reader.readCString(32);

  if (signature !== 'UnityFS') {
    // Check if it is a standalone SerializedFile (.assets)
    if (isLikelySerializedFile(buffer)) {
      const sf = parseSerializedFile(buffer, fileName, new Map());
      return {
        fileName,
        signature: 'SerializedFile',
        formatVersion: sf.version,
        unityVersion: sf.unityVersion,
        unityRevision: sf.unityVersion,
        compression: 'None',
        totalSize: buffer.length,
        entries: [{ path: fileName, size: buffer.length, flags: 4 }],
        serializedFiles: [sf],
        assets: sf.assets,
        hierarchy: sf.hierarchy,
      };
    }
    throw new Error(`不支持的容器头 "${signature.slice(0, 16)}"（当前支持未加密的 UnityFS 或独立 SerializedFile）`);
  }

  const formatVersion = reader.readUInt32();
  const unityVersion = reader.readCString(64);
  const unityRevision = reader.readCString(64);
  const totalSize = reader.readInt64Number();
  const compressedBlocksInfoSize = reader.readUInt32();
  const uncompressedBlocksInfoSize = reader.readUInt32();
  const flags = reader.readUInt32();

  if (formatVersion >= 7) {
    reader.align(16);
  }

  const compressionType = flags & 0x3f;
  const blocksInfoAtEnd = (flags & 0x80) !== 0;
  const needPaddingAtStart = (flags & 0x200) !== 0;

  let compressedBlocksInfo;
  let dataStartOffset;

  if (blocksInfoAtEnd) {
    dataStartOffset = reader.pos;
    if (buffer.length < compressedBlocksInfoSize) {
      throw new Error('UnityFS 文件截断：无法读取尾部 BlocksInfo');
    }
    compressedBlocksInfo = buffer.subarray(buffer.length - compressedBlocksInfoSize);
  } else {
    compressedBlocksInfo = reader.readBytes(compressedBlocksInfoSize);
    if (needPaddingAtStart) reader.align(16);
    dataStartOffset = reader.pos;
  }

  const blocksInfoBuf = await decompressBlock(compressedBlocksInfo, uncompressedBlocksInfoSize, compressionType);
  const biReader = new BinaryReader(blocksInfoBuf, false, 0);
  biReader.skip(16); // uncompressedDataHash

  const blockCount = biReader.readInt32();
  const blocks = [];
  for (let i = 0; i < blockCount; i++) {
    blocks.push({
      uncompressedSize: biReader.readUInt32(),
      compressedSize: biReader.readUInt32(),
      flags: biReader.readUInt16(),
    });
  }

  const nodeCount = biReader.readInt32();
  const nodes = [];
  for (let i = 0; i < nodeCount; i++) {
    nodes.push({
      offset: biReader.readInt64Number(),
      size: biReader.readInt64Number(),
      flags: biReader.readUInt32(),
      path: biReader.readCString(512),
    });
  }

  // Decompress all data blocks into contiguous payload
  const decompressedChunks = [];
  let cursor = dataStartOffset;
  for (const blk of blocks) {
    if (cursor + blk.compressedSize > buffer.length) {
      throw new Error(`UnityFS 数据块越界 (offset=${cursor}, size=${blk.compressedSize})`);
    }
    const rawBlk = buffer.subarray(cursor, cursor + blk.compressedSize);
    cursor += blk.compressedSize;
    const blkComp = blk.flags & 0x3f;
    const outBlk = await decompressBlock(rawBlk, blk.uncompressedSize, blkComp);
    decompressedChunks.push(outBlk);
  }
  const combinedData = Buffer.concat(decompressedChunks);

  // Separate CAB serialized files vs .resS / .resource streaming files
  const resourceMap = new Map();
  const entries = [];
  for (const node of nodes) {
    const end = Math.min(combinedData.length, node.offset + node.size);
    const fileBuf = combinedData.subarray(node.offset, end);
    entries.push({ path: node.path, size: node.size, flags: node.flags, buffer: fileBuf });
    const baseName = node.path.split('/').pop();
    resourceMap.set(node.path, fileBuf);
    resourceMap.set(baseName, fileBuf);
  }

  const serializedFiles = [];
  const allAssets = [];
  const allHierarchy = [];

  for (const ent of entries) {
    const isSerialized = ((ent.flags & 4) !== 0 || isLikelySerializedFile(ent.buffer)) && !/\.(resS|resource)$/i.test(ent.path);
    if (!isSerialized) continue;
    try {
      const sf = parseSerializedFile(ent.buffer, ent.path, resourceMap);
      serializedFiles.push(sf);
      allAssets.push(...sf.assets);
      allHierarchy.push(...sf.hierarchy);
    } catch {
      // skip non-serialized internal entry
    }
  }

  const compNames = { 0: 'None', 1: 'LZMA', 2: 'LZ4', 3: 'LZ4HC' };
  return {
    fileName,
    signature,
    formatVersion,
    unityVersion: serializedFiles[0]?.unityVersion || unityVersion,
    unityRevision: unityRevision === '0.0.0' ? (serializedFiles[0]?.unityVersion || unityRevision) : unityRevision,
    compression: compNames[compressionType] || `Type_${compressionType}`,
    totalSize,
    entries: entries.map((e) => ({ path: e.path, size: e.size, flags: e.flags })),
    serializedFiles,
    assets: allAssets,
    hierarchy: allHierarchy,
  };
}

module.exports = {
  parseUnityFS,
  parseSerializedFile,
  isLikelySerializedFile,
};
