"""Export Unity bundles to a resumable, source-preserving directory tree.

Requires UnityPy and Pillow. Live2D conversion uses the accompanying Node script
and AssetViewer's existing Cubism converter and playback runtime.
"""

import argparse
import base64
import gc
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import time
import uuid
import warnings
import zlib
from collections import Counter, defaultdict
from concurrent.futures import FIRST_COMPLETED, ProcessPoolExecutor, wait
from pathlib import Path

import UnityPy
from PIL import Image, ImageDraw
from UnityPy.helpers.MeshHelper import MeshHandler

VERSION = 1
SCRIPT_DIR = Path(__file__).resolve().parent
BUNDLE_SIGNATURES = (b'UnityFS\0', b'UnityRaw\0', b'UnityWeb\0')


def run_node(script, *args):
    env = os.environ.copy()
    if env.get('ASSETVIEWER_ELECTRON_NODE') == '1':
        env['ELECTRON_RUN_AS_NODE'] = '1'
    script_dir = env.get('ASSETVIEWER_NODE_SCRIPTS', str(SCRIPT_DIR))
    return subprocess.run([env.get('ASSETVIEWER_NODE', 'node'), os.path.join(script_dir, script), *map(str, args)],
                          capture_output=True, encoding='utf-8', errors='replace', timeout=600, env=env,
                          creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0)


def safe_name(value):
    value = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', str(value)).strip(' .')[:120] or 'unnamed'
    if re.fullmatch(r'(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?', value, re.I):
        value = '_' + value
    return value


def clean_json(value):
    if isinstance(value, dict):
        return {str(key): str(item) if key == 'm_PathID' else clean_json(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean_json(item) for item in value]
    if isinstance(value, (bytes, bytearray, memoryview)):
        return {'encoding': 'base64', 'data': base64.b64encode(value).decode('ascii')}
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value


def json_bytes(value):
    return (json.dumps(clean_json(value), ensure_ascii=False, allow_nan=False, separators=(',', ':')) + '\n').encode('utf-8')


def write_json(file, value):
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_bytes(json_bytes(value))


def object_key(obj):
    return (obj.assets_file.name, obj.path_id)


def dereference(pointer):
    if not pointer or not pointer.m_PathID:
        return None
    return pointer.deref()


class BundleExport:
    def __init__(self, source, destination, fallback):
        UnityPy.config.FALLBACK_UNITY_VERSION = fallback
        warnings.filterwarnings('ignore', message='No valid Unity version found.*')
        self.source = source
        self.destination = destination
        self.env = UnityPy.load(str(source))
        self.objects = list(self.env.objects)
        self.data_cache = {}
        self.classes = {}
        self.heads = {}
        self.texture_files = {}
        self.text_files = {}
        self.consumed = set()
        self.used = set()
        self.records = []
        self.issues = []
        self.counts = Counter()
        self.models = []
        self.painting_dependencies = []
        self.packed_offsets = Counter()
        self.dump_handles = {}

    def data(self, obj):
        key = object_key(obj)
        if key not in self.data_cache:
            self.data_cache[key] = obj.parse_as_dict()
        return self.data_cache[key]

    def script_class(self, pointer):
        script = dereference(pointer)
        if script is None:
            return ''
        key = object_key(script)
        if key not in self.classes:
            self.classes[key] = script.read().m_ClassName
        return self.classes[key]

    def unique(self, category, name):
        file = Path(category) / safe_name(name)
        candidate = file
        suffix = 2
        while candidate.as_posix().casefold() in self.used:
            candidate = file.with_name(f'{file.stem}_{suffix}{file.suffix}')
            suffix += 1
        self.used.add(candidate.as_posix().casefold())
        return candidate

    def save(self, relative, content):
        file = self.destination / relative
        file.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(content, str):
            content = content.encode('utf-8', errors='surrogateescape')
        file.write_bytes(content)
        return Path(relative).as_posix()

    def issue(self, obj, operation, error):
        self.issues.append({'class': obj.type.name, 'pathId': str(obj.path_id), 'operation': operation, 'error': str(error)})

    def dump_object(self, obj, record):
        kind = obj.type.name
        try:
            data = self.data(obj)
            if kind == 'MonoBehaviour' and '_bytes' in data and object_key(obj) in self.consumed:
                data = {**data, '_bytes': {'exportedAs': 'Live2D moc3', 'length': len(data['_bytes'])}}
            relative = f'UnityData/{kind}.jsonl'
            if relative not in self.dump_handles:
                file = self.destination / relative
                file.parent.mkdir(parents=True, exist_ok=True)
                self.dump_handles[relative] = file.open('wb')
            self.dump_handles[relative].write(json_bytes({'pathId': str(obj.path_id), 'assetFile': obj.assets_file.name, 'data': data}))
            record['serialized'] = relative
            self.counts['unity_objects_json'] += 1
        except Exception as error:
            self.issue(obj, 'serialize', error)
            relative = f'Raw/{kind}.bin'
            raw = obj.get_raw_data()
            offset = self.packed_offsets[kind]
            file = self.destination / relative
            file.parent.mkdir(parents=True, exist_ok=True)
            with file.open('ab') as handle:
                handle.write(raw)
            self.packed_offsets[kind] += len(raw)
            record['raw'] = {'file': relative, 'offset': offset, 'size': len(raw), 'endian': obj.reader.endian}
            self.counts['raw_objects'] += 1

    def export_texture(self, obj):
        key = object_key(obj)
        if key in self.texture_files:
            return self.texture_files[key]
        texture = obj.read()
        stream = getattr(texture, 'm_StreamData', None)
        if not texture.image_data and not getattr(stream, 'size', 0):
            raise ValueError('Texture2D 是占位对象，源包未包含像素数据')
        relative = self.unique('Textures', texture.m_Name + '.png')
        file = self.destination / relative
        file.parent.mkdir(parents=True, exist_ok=True)
        texture.image.save(file, compress_level=3)
        self.texture_files[key] = relative.as_posix()
        self.counts['textures'] += 1
        return relative.as_posix()

    def export_text(self, obj):
        data = obj.read()
        raw = data.m_Script.encode('utf-8', errors='surrogateescape') if isinstance(data.m_Script, str) else bytes(data.m_Script)
        name = data.m_Name
        if re.search(r'\.(physics3|pose3|cdi3|motion3|exp3)$', name, re.I):
            name += '.json'
        if not Path(name).suffix:
            try:
                json.loads(raw)
                name += '.json'
            except (ValueError, UnicodeError):
                if raw.startswith(b'MOC3'):
                    name += '.moc3'
                else:
                    try:
                        raw.decode('utf-8')
                        name += '.txt'
                    except UnicodeError:
                        name += '.bytes'
        relative = self.save(self.unique('TextAssets', name), raw)
        self.text_files[object_key(obj)] = (data.m_Name, relative)
        self.counts['text_assets'] += 1
        return relative

    def export_assets(self):
        for obj in self.objects:
            kind = obj.type.name
            name = obj.peek_name() or kind
            record = {'class': kind, 'pathId': str(obj.path_id), 'assetFile': obj.assets_file.name, 'name': name, 'files': []}
            try:
                if kind == 'Texture2D':
                    record['files'].append(self.export_texture(obj))
                elif kind == 'Sprite':
                    sprite = obj.read()
                    relative = self.unique('Sprites', sprite.m_Name + '.png')
                    file = self.destination / relative
                    file.parent.mkdir(parents=True, exist_ok=True)
                    sprite.image.save(file, compress_level=3)
                    record['files'].append(relative.as_posix())
                    self.counts['sprites'] += 1
                elif kind == 'TextAsset':
                    record['files'].append(self.export_text(obj))
                elif kind == 'Mesh':
                    content = obj.read().export()
                    if content:
                        record['files'].append(self.save(self.unique('Meshes', name + '.obj'), content))
                        self.counts['meshes'] += 1
                elif kind == 'AudioClip':
                    for filename, raw in obj.read().samples.items():
                        record['files'].append(self.save(self.unique('Audio', filename), raw))
                        self.counts['audio'] += 1
                elif kind == 'Font':
                    raw = bytes(obj.read().m_FontData)
                    if raw:
                        extension = '.otf' if raw.startswith(b'OTTO') else '.ttf'
                        record['files'].append(self.save(self.unique('Fonts', name + extension), raw))
                        self.counts['fonts'] += 1
                elif kind == 'Shader':
                    record['files'].append(self.save(self.unique('Shaders', name + '.shader'), obj.read().export()))
                    self.counts['shaders'] += 1
            except Exception as error:
                operation = 'empty_texture' if kind == 'Texture2D' and '占位对象' in str(error) else 'export'
                self.issue(obj, operation, error)
                if operation == 'empty_texture':
                    self.counts['empty_textures'] += 1
            if not record['files'] or kind in ('Mesh', 'Sprite'):
                self.dump_object(obj, record)
            self.records.append(record)

    def export_spine(self):
        for obj in self.objects:
            if obj.type.name != 'TextAsset':
                continue
            name = obj.peek_name()
            if not name or not re.search(r'\.atlas(?:\.txt)?$', name, re.I):
                continue
            self.counts['spine_atlas_sources'] += 1
            try:
                data = obj.read()
                atlas = data.m_Script if isinstance(data.m_Script, str) else data.m_Script.decode('utf-8')
                base = re.sub(r'\.atlas(?:\.txt)?$', '', name, flags=re.I)
                skeletons = [other for other in self.objects if other.type.name == 'TextAsset' and
                             (other.peek_name() or '').lower() in (base.lower(), base.lower() + '.skel', base.lower() + '.json', base.lower() + '.skel.bytes')]
                if not skeletons:
                    raise ValueError('Spine 图集缺少同名骨骼文件')
                relative = Path('Spine') / safe_name(base)
                atlas_file = self.save(relative / (safe_name(base) + '.atlas'), atlas)
                skeleton_files = []
                for skeleton in skeletons:
                    original, exported = self.text_files[object_key(skeleton)]
                    filename = re.sub(r'\.bytes$', '', original, flags=re.I)
                    if not Path(filename).suffix:
                        raw = (self.destination / exported).read_bytes()
                        filename += '.json' if raw.lstrip().startswith(b'{') else '.skel'
                    skeleton_files.append(self.save(relative / safe_name(filename), (self.destination / exported).read_bytes()))
                pages = [line.strip() for line in atlas.splitlines() if re.search(r'\.(png|jpe?g|webp)$', line.strip(), re.I)]
                for page in pages:
                    # Atlas paths are external data. Only local leaf names are emitted.
                    if Path(page).name != page or '\\' in page or ':' in page:
                        raise ValueError('图集引用包含目录路径，需手动检查')
                    texture = next((tex for tex in self.objects if tex.type.name == 'Texture2D' and
                                    (tex.peek_name() or '').casefold() == Path(page).stem.casefold()), None)
                    if texture is None:
                        raise ValueError(f'图集缺少贴图 {page}')
                    source = self.destination / self.export_texture(texture)
                    self.save(relative / page, source.read_bytes())
                self.counts['spine_models'] += 1
                self.models.append({'engine': 'spine', 'name': base, 'atlas': atlas_file, 'entries': skeleton_files, 'textures': len(pages)})
            except Exception as error:
                self.issue(obj, 'spine', error)

    def export_live2d(self):
        by_go = defaultdict(dict)
        names = {}
        parent = {}
        mocs = []
        models = []
        for obj in self.objects:
            if obj.type.name == 'GameObject':
                names[object_key(obj)] = obj.read().m_Name
            elif obj.type.name in ('Transform', 'RectTransform'):
                transform = obj.read()
                go = dereference(transform.m_GameObject)
                father = dereference(transform.m_Father)
                if go and father:
                    parent[object_key(go)] = object_key(dereference(father.read().m_GameObject))
            elif obj.type.name == 'MonoBehaviour':
                try:
                    head = obj.parse_monobehaviour_head()
                    self.heads[object_key(obj)] = head
                    cls = self.script_class(head.m_Script)
                    go = dereference(head.m_GameObject)
                    if go:
                        by_go[object_key(go)][cls] = obj
                    if cls == 'CubismMoc':
                        mocs.append(obj)
                    elif cls == 'CubismModel':
                        models.append(obj)
                except Exception as error:
                    self.issue(obj, 'component', error)
        for moc_obj in mocs:
            try:
                moc_key = object_key(moc_obj)
                model_obj = next((obj for obj in models if object_key(dereference(obj.read()._moc)) == moc_key), None)
                # TypeTree fields with leading underscores are accessible in dict form.
                if model_obj is None:
                    raise ValueError('CubismMoc 缺少关联 CubismModel')
                root = object_key(dereference(self.heads[object_key(model_obj)].m_GameObject))
                name = safe_name(self.heads[moc_key].m_Name or self.source.name)
                folder = Path('Live2D') / name
                moc = bytes(self.data(moc_obj)['_bytes'])
                if not moc.startswith(b'MOC3'):
                    raise ValueError('CubismMoc 数据头无效')
                self.save(folder / (name + '.moc3'), moc)
                self.consumed.add(moc_key)

                def relative_go(key):
                    components = []
                    visited = set()
                    while key != root:
                        if key in visited or key not in parent:
                            return None
                        visited.add(key)
                        components.append(names[key])
                        key = parent[key]
                    return '/'.join(reversed(components))

                bindings = {'CubismRenderController:0': 'Opacity'}
                textures = {}
                hits = []
                groups = defaultdict(list)
                displays = {'Parameters': [], 'Parts': []}
                for go, components in by_go.items():
                    relative = relative_go(go)
                    if relative is None:
                        continue
                    identifier = names[go]
                    for cls in ('CubismParameter', 'CubismPart'):
                        if cls in components:
                            bindings[f'{cls}:{zlib.crc32(relative.encode()) if relative else 0}'] = identifier
                    for cls, label in [('CubismMouthParameter', 'LipSync'), ('CubismEyeBlinkParameter', 'EyeBlink')]:
                        if cls in components:
                            groups[label].append(identifier)
                    if 'CubismRenderer' in components:
                        pointer = components['CubismRenderer'].read()._mainTexture
                        texture = dereference(pointer)
                        if texture:
                            textures[object_key(texture)] = texture
                    if 'CubismRaycastable' in components and 'CubismDrawable' in components:
                        hits.append({'Id': identifier, 'Name': identifier})
                    for cls, category in [('CubismDisplayInfoParameterName', 'Parameters'), ('CubismDisplayInfoPartName', 'Parts')]:
                        if cls in components:
                            data = self.data(components[cls])
                            label = next((value for key, value in data.items() if key not in ('m_Name',) and isinstance(value, str) and value), '')
                            if label:
                                displays[category].append({'Id': identifier, 'Name': label, **({'GroupId': ''} if category == 'Parameters' else {})})
                ordered = sorted(textures.values(), key=lambda obj: obj.peek_name())
                if not ordered:
                    raise ValueError('Cubism 模型未关联贴图')
                if len(ordered) > 1 and any(not re.search(rf'texture[_-]?0*{slot}$', obj.peek_name(), re.I) for slot, obj in enumerate(ordered)):
                    raise ValueError('无法确定 Cubism 多贴图槽位')
                refs = {'Moc': name + '.moc3', 'Textures': []}
                for slot, texture in enumerate(ordered):
                    source = self.destination / self.export_texture(texture)
                    destination = f'textures/texture_{slot:02d}.png'
                    self.save(folder / destination, source.read_bytes())
                    refs['Textures'].append(destination)
                for original, exported in self.text_files.values():
                    match = re.fullmatch(re.escape(name) + r'\.(physics3|pose3|cdi3)(?:\.json)?', original, re.I)
                    if match:
                        kind = match.group(1).lower()
                        target = f'{name}.{kind}.json'
                        content = (self.destination / exported).read_bytes()
                        json.loads(content)
                        self.save(folder / target, content)
                        refs[{'physics3': 'Physics', 'pose3': 'Pose', 'cdi3': 'DisplayInfo'}[kind]] = target
                if (displays['Parameters'] or displays['Parts']) and 'DisplayInfo' not in refs:
                    target = name + '.cdi3.json'
                    write_json(self.destination / folder / target, {'Version': 3, **displays, 'ParameterGroups': []})
                    refs['DisplayInfo'] = target
                clips = {}
                for obj in self.objects:
                    if obj.type.name != 'Animator':
                        continue
                    animator = obj.read()
                    if object_key(dereference(animator.m_GameObject)) != root:
                        continue
                    controller = dereference(animator.m_Controller)
                    if controller:
                        for pointer in controller.read().m_AnimationClips:
                            clip = dereference(pointer)
                            if clip:
                                clips[object_key(clip)] = clip
                request = {'moc': str(self.destination / folder / refs['Moc']), 'destination': str(self.destination / folder),
                           'textureCount': len(ordered), 'littleEndian': moc_obj.reader.endian == '<',
                           'bindings': list(bindings.items()), 'scripts': {}, 'clips': []}
                for clip in clips.values():
                    data = self.data(clip)
                    for binding in clip.read().m_ClipBindingConstant.genericBindings:
                        pointer = binding.script
                        request['scripts'][f'{pointer.m_FileID}:{pointer.m_PathID}'] = self.script_class(pointer)
                    request['clips'].append({'clip': data, 'pathId': str(clip.path_id)})
                request_file = self.destination / '_motion-request.json'
                result_file = self.destination / '_motion-result.json'
                write_json(request_file, request)
                completed = run_node('export-cubism-motions.js', request_file, result_file)
                if completed.returncode:
                    raise RuntimeError(completed.stderr[-2000:])
                result = json.loads(result_file.read_text(encoding='utf-8'))
                request_file.unlink()
                result_file.unlink()
                for motion in result['motions']:
                    refs.setdefault('Motions', {}).setdefault(motion['group'], []).append(motion['definition'])
                for issue in result['warnings']:
                    self.issue(moc_obj, 'motion', issue)
                manifest = {'Version': 3, 'FileReferences': refs,
                            'Groups': [{'Target': 'Parameter', 'Name': label, 'Ids': values} for label, values in groups.items()], 'HitAreas': hits}
                entry = folder / (name + '.model3.json')
                write_json(self.destination / entry, manifest)
                result['core'].update({'motionCount': len(result['motions']), 'unmappedBindings': result['unmappedBindings']})
                write_json(self.destination / folder / 'validation.json', result['core'])
                self.models.append({'engine': 'live2d', 'name': name, 'entry': entry.as_posix(), 'textures': len(ordered),
                                    'motions': len(result['motions']), 'sourceClips': len(clips),
                                    'unityOnlyClips': result.get('unityOnlyClips', []), 'unmappedBindings': result['unmappedBindings']})
                self.counts['live2d_models'] += 1
                self.counts['live2d_motions'] += len(result['motions'])
                self.counts['unmapped_live2d_bindings'] += result['unmappedBindings']
                self.counts['unity_only_animation_clips'] += len(result.get('unityOnlyClips', []))
            except Exception as error:
                self.issue(moc_obj, 'live2d', error)
        self.counts['cubism_moc_sources'] += len(mocs)

    def restore_paintings(self):
        textures = {obj.peek_name().casefold(): obj for obj in self.objects if obj.type.name == 'Texture2D'}
        for obj in self.objects:
            if obj.type.name != 'Mesh':
                continue
            name = re.sub(r'[-_]mesh$', '', obj.peek_name(), flags=re.I)
            texture = textures.get(name.casefold())
            if texture is None:
                normalized = re.sub(r'_hx$', '', name, flags=re.I).casefold()
                matches = [item for texture_name, item in textures.items()
                           if re.sub(r'_hx$', '', texture_name, flags=re.I) == normalized]
                if len(matches) == 1:
                    texture = matches[0]
            if texture is None and len(textures) == 1 and sum(obj.type.name == 'Mesh' for obj in self.objects) == 1:
                # Some modified bundles rename only the mesh or only the texture.
                texture = next(iter(textures.values()))
            if texture is None and self.source.name.lower().endswith('_tex'):
                companion = self.source.with_name(self.source.name[:-4])
                if companion.is_file():
                    external = UnityPy.load(str(companion))
                    matches = [item for item in external.objects if item.type.name == 'Texture2D' and
                               (item.peek_name() or '').casefold() == name.casefold()]
                    if len(matches) == 1:
                        texture = matches[0]
                        self.painting_dependencies.append(str(companion))
            if texture is None:
                self.issue(obj, 'painting', '找不到与网格对应的贴图，已保留网格 OBJ')
                continue
            try:
                mesh = MeshHandler(obj.read())
                mesh.process()
                vertices, uvs = mesh.m_Vertices, mesh.m_UV0
                if not vertices or not uvs or len(vertices) != len(uvs):
                    continue
                if any(abs(vertex[2]) > 0.001 for vertex in vertices):
                    continue
                width = math.ceil(max(vertex[0] for vertex in vertices))
                height = math.ceil(max(vertex[1] for vertex in vertices))
                if min(width, height) <= 0 or width * height > 150_000_000:
                    raise ValueError(f'立绘画布大小异常 {width}x{height}')
                source = Image.open(self.destination / self.export_texture(texture)).convert('RGBA')
                canvas = Image.new('RGBA', (width, height))
                for triangles in mesh.get_triangles():
                    for triangle in triangles:
                        target = [(vertices[i][0], height - vertices[i][1]) for i in triangle]
                        uv = [(uvs[i][0] * source.width, (1 - uvs[i][1]) * source.height) for i in triangle]
                        draw_triangle(canvas, source, target, uv)
                relative = self.unique('Paintings', name + '.png')
                file = self.destination / relative
                file.parent.mkdir(parents=True, exist_ok=True)
                canvas.save(file, compress_level=3)
                self.counts['restored_paintings'] += 1
            except Exception as error:
                self.issue(obj, 'painting', error)

    def run(self):
        try:
            # Export portable files first so model assemblers can reuse them.
            self.export_assets()
            if any(obj.type.name == 'MonoBehaviour' for obj in self.objects):
                self.export_live2d()
            self.export_spine()
            self.restore_paintings()
            write_json(self.destination / 'assets.json', self.records)
            return {'counts': dict(self.counts), 'types': dict(Counter(obj.type.name for obj in self.objects)),
                    'models': self.models, 'issues': self.issues, 'paintingDependencies': self.painting_dependencies}
        finally:
            for handle in self.dump_handles.values():
                handle.close()


def draw_triangle(canvas, source, target, uv):
    left = max(0, math.floor(min(point[0] for point in target)))
    top = max(0, math.floor(min(point[1] for point in target)))
    right = min(canvas.width, math.ceil(max(point[0] for point in target)))
    bottom = min(canvas.height, math.ceil(max(point[1] for point in target)))
    if left >= right or top >= bottom:
        return
    (x0, y0), (x1, y1), (x2, y2) = target
    determinant = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
    if abs(determinant) < 1e-8:
        return
    coefficients = []
    for component in (0, 1):
        v0, v1, v2 = [point[component] for point in uv]
        a = ((v1 - v0) * (y2 - y0) - (v2 - v0) * (y1 - y0)) / determinant
        b = ((x1 - x0) * (v2 - v0) - (x2 - x0) * (v1 - v0)) / determinant
        coefficients.extend((a, b, v0 - a * x0 - b * y0 + a * left + b * top))
    patch = source.transform((right - left, bottom - top), Image.Transform.AFFINE, coefficients, Image.Resampling.BILINEAR)
    mask = Image.new('L', patch.size)
    ImageDraw.Draw(mask).polygon([(x - left, y - top) for x, y in target], fill=255)
    # Use replacement inside each triangle to avoid darkening shared edges.
    canvas.paste(patch, (left, top), mask)


def process_bundle(task):
    source, relative, output, fallback, bundles_only = task
    source, output = Path(source), Path(output)
    target = output / 'Assets' / Path(*[safe_name(part) for part in Path(relative).parts])
    stage = None
    try:
        fingerprint = {'size': source.stat().st_size, 'mtimeNs': source.stat().st_mtime_ns}
        marker = target / 'bundle.json'
        if marker.is_file():
            previous = json.loads(marker.read_text(encoding='utf-8'))
            if previous.get('fingerprint') == fingerprint and previous.get('version') == VERSION:
                needs_spine = any(issue['operation'] == 'spine' for issue in previous['issues'])
                needs_live2d = any(issue['operation'] in ('live2d', 'motion') for issue in previous['issues']) or any(
                    model['engine'] == 'live2d' and model['sourceClips'] != model['motions'] + len(model.get('unityOnlyClips', []))
                    for model in previous['models'])
                # A separate mesh bundle can refer to a sibling texture bundle.
                needs_painting = previous['counts'].get('meshes', 0) and not previous['counts'].get('restored_paintings', 0)
                needs_empty_check = any(issue['operation'] == 'export' and issue['class'] == 'Texture2D' for issue in previous['issues'])
                if needs_spine or needs_painting or needs_empty_check or needs_live2d:
                    repair = BundleExport(source, target, fallback)
                    assets = json.loads((target / 'assets.json').read_text(encoding='utf-8'))
                    for asset in assets:
                        if asset['class'] == 'Texture2D' and asset['files']:
                            repair.texture_files[(asset['assetFile'], int(asset['pathId']))] = asset['files'][0]
                        if asset['class'] == 'TextAsset' and asset['files']:
                            repair.text_files[(asset['assetFile'], int(asset['pathId']))] = (asset['name'], asset['files'][0])
                    repair.used.update(file.relative_to(target).as_posix().casefold() for file in target.rglob('*') if file.is_file())
                    replaced_operations = set()
                    if needs_painting:
                        repair.restore_paintings()
                        replaced_operations.add('painting')
                    if needs_spine:
                        repair.export_spine()
                        replaced_operations.add('spine')
                    if needs_live2d:
                        repair.export_live2d()
                        previous['models'] = [model for model in previous['models'] if model['engine'] != 'live2d']
                        for count in ('live2d_models', 'live2d_motions', 'unmapped_live2d_bindings', 'unity_only_animation_clips', 'cubism_moc_sources'):
                            previous['counts'].pop(count, None)
                        replaced_operations.update(('live2d', 'motion', 'component'))
                    if needs_empty_check:
                        for obj in repair.objects:
                            if obj.type.name == 'Texture2D' and object_key(obj) not in repair.texture_files:
                                try:
                                    repair.export_texture(obj)
                                except Exception as error:
                                    operation = 'empty_texture' if '占位对象' in str(error) else 'export'
                                    repair.issue(obj, operation, error)
                                    if operation == 'empty_texture':
                                        repair.counts['empty_textures'] += 1
                        replaced_operations.add('export')
                    previous['counts'] = dict(Counter(previous['counts']) + repair.counts)
                    previous['issues'] = [issue for issue in previous['issues'] if issue['operation'] not in replaced_operations] + repair.issues
                    previous['models'].extend(repair.models)
                    previous['paintingDependencies'] = repair.painting_dependencies
                    write_json(marker, previous)
                if 'cubism_moc_sources' not in previous['counts'] or 'spine_atlas_sources' not in previous['counts']:
                    previous['counts'].setdefault('cubism_moc_sources', sum(model['engine'] == 'live2d' for model in previous['models']))
                    previous['counts'].setdefault('spine_atlas_sources', sum(model['engine'] == 'spine' for model in previous['models']))
                    write_json(marker, previous)
                return previous
            raise ValueError(f'输出目录已有其他版本的结果，请为新一轮指定新的 --output 路径 {target}')
        with source.open('rb') as handle:
            signature = handle.read(16)
        if not signature.startswith(BUNDLE_SIGNATURES):
            if bundles_only:
                raise ValueError('文件没有受支持的 Unity Bundle 文件头')
            destination = output / 'SourceFiles' / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, destination)
            return {'source': relative, 'status': 'source_file', 'file': destination.relative_to(output).as_posix(), 'counts': {'source_files': 1}}
        target.parent.mkdir(parents=True, exist_ok=True)
        stage = target.with_name(target.name + '.partial-' + uuid.uuid4().hex[:8])
        stage.mkdir()
        start = time.monotonic()
        with source.open('rb') as handle:
            digest = hashlib.file_digest(handle, 'sha256').hexdigest()
        exporter = BundleExport(source, stage, fallback)
        result = exporter.run()
        result.update({'version': VERSION, 'source': relative, 'output': target.relative_to(output).as_posix(), 'fingerprint': fingerprint,
                       'sha256': digest, 'status': 'complete', 'seconds': round(time.monotonic() - start, 2)})
        write_json(stage / 'bundle.json', result)
        stage.rename(target)
        return result
    except Exception as error:
        return {'source': relative, 'status': 'failed', 'error': str(error), 'partial': str(stage) if stage else None, 'counts': {}}
    finally:
        gc.collect()


def validate_output(output, records, deep_verify=False, cancelled=lambda: False):
    problems = []
    verified_images = 0
    verified_models = 0
    for record in records:
        if cancelled():
            break
        if record['status'] != 'complete':
            continue
        directory = output / record['output']
        try:
            for source_count, exported_count in [('cubism_moc_sources', 'live2d_models'), ('spine_atlas_sources', 'spine_models')]:
                if record['counts'].get(source_count, 0) > record['counts'].get(exported_count, 0):
                    problems.append({'source': record['source'], 'error': f'{source_count} 包含未完成整理的模型，见 issues.json'})
            for image in directory.rglob('*.png'):
                with Image.open(image) as opened:
                    if opened.width <= 0 or opened.height <= 0:
                        raise ValueError(f'图片尺寸无效 {image}')
                    if deep_verify:
                        opened.verify()
                with image.open('rb') as handle:
                    handle.seek(-12, 2)
                    if handle.read()[4:8] != b'IEND':
                        raise ValueError(f'PNG 文件未完整写入 {image}')
                verified_images += 1
            for model in record.get('models', []):
                if model['engine'] == 'spine':
                    references = [model['atlas'], *model['entries']]
                    for reference in references:
                        if not (directory / reference).is_file():
                            raise ValueError(f'Spine 文件不存在 {reference}')
                else:
                    entry = directory / model['entry']
                    manifest = json.loads(entry.read_text(encoding='utf-8'))
                    refs = manifest['FileReferences']
                    references = [refs['Moc'], *refs['Textures']]
                    references.extend(refs[key] for key in ('Physics', 'Pose', 'DisplayInfo') if key in refs)
                    for motions in refs.get('Motions', {}).values():
                        references.extend(motion['File'] for motion in motions)
                    if len(references) != len(set(reference.casefold() for reference in references)):
                        raise ValueError('模型引用文件名重复')
                    for reference in references:
                        file = (entry.parent / reference).resolve()
                        if not file.is_relative_to(entry.parent.resolve()) or not file.is_file():
                            raise ValueError(f'Live2D 引用文件不存在或越界 {reference}')
                    if model['motions'] + len(model.get('unityOnlyClips', [])) != model['sourceClips']:
                        problems.append({'source': record['source'], 'model': model['name'],
                                         'error': f'源动作 {model["sourceClips"]} 个，成功转换 {model["motions"]} 个，见 issues.json'})
                verified_models += 1
        except Exception as error:
            problems.append({'source': record['source'], 'error': str(error)})
    return {'images': verified_images, 'models': verified_models, 'problems': problems}


def emit(event, **data):
    print(json.dumps({'event': event, **data}, ensure_ascii=False), flush=True)


def lock_output(output):
    """Hold an OS file lock so separate app instances cannot write the same output."""
    file = (output / '.assetviewer-batch.lock').open('a+b')
    try:
        if os.name == 'nt':
            import msvcrt
            file.seek(0)
            msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        file.close()
        raise
    return file


def discover_files(source, output, bundles_only, cancelled):
    for directory, folders, files in os.walk(source):
        if cancelled():
            return
        parent = Path(directory)
        folders[:] = [name for name in folders if parent / name != output and
                      not (parent / name).is_symlink() and
                      not (hasattr(Path, 'is_junction') and (parent / name).is_junction())]
        for name in files:
            file = parent / name
            if file.is_symlink() or not file.is_file():
                continue
            if not bundles_only or file.suffix.lower() in ('.bundle', '.ab', '.unity3d'):
                yield file
                continue
            try:
                with file.open('rb') as handle:
                    if handle.read(16).startswith(BUNDLE_SIGNATURES):
                        yield file
            except OSError:
                continue


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--workers', type=int, default=3)
    parser.add_argument('--fallback-version', default='2022.3.62f3')
    parser.add_argument('--match', help='Only source paths containing this text')
    parser.add_argument('--limit', type=int)
    parser.add_argument('--deep-verify', action='store_true', help='Verify every PNG data chunk, with additional disk reads')
    parser.add_argument('--bundles-only', action='store_true', help='Scan for Unity Bundle files and skip unrelated files')
    parser.add_argument('--cancel-file', type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args()
    source = args.source.resolve(strict=True)
    output = (args.output or source / 'Output').resolve()
    if output == source or source.is_relative_to(output):
        raise ValueError('输出路径必须与源目录分开')
    if args.bundles_only and not args.output and output.parent != source:
        raise ValueError('Output 指向来源目录之外的位置')
    def cancelled():
        return args.cancel_file is not None and args.cancel_file.is_file()

    emit('scanning')
    files = sorted(discover_files(source, output, args.bundles_only, cancelled))
    files = [file for file in files if not args.match or args.match.replace('\\', '/').casefold() in file.relative_to(source).as_posix().casefold()]
    if args.limit:
        files = files[:args.limit]
    if cancelled():
        emit('cancelled')
        return 0
    if not files:
        emit('error', reason='noBundles')
        print('未匹配到源文件，请检查源目录和 --match 参数', file=sys.stderr)
        return 1
    output.mkdir(parents=True, exist_ok=True)
    try:
        lock = lock_output(output)
    except OSError:
        emit('error', reason='outputLocked')
        return 1
    with lock:
        return export_files(source, output, files, args, cancelled)


def export_files(source, output, files, args, cancelled):
    reports = output / '_reports'
    reports.mkdir(exist_ok=True)
    tasks = iter((str(file), file.relative_to(source).as_posix(), str(output), args.fallback_version, args.bundles_only) for file in files)
    records = []
    counts = Counter()
    failures = []
    workers = max(1, args.workers)
    started = time.monotonic()
    emit('exporting', done=0, total=len(files), failed=0, counts={})
    with (reports / 'progress.jsonl').open('w', encoding='utf-8') as log:
        with ProcessPoolExecutor(max_workers=workers) as pool:
            pending = {pool.submit(process_bundle, task) for task in (next(tasks, None) for _ in range(workers)) if task}
            while pending:
                completed, pending = wait(pending, return_when=FIRST_COMPLETED)
                for future in completed:
                    record = future.result()
                    records.append(record)
                    counts.update(record['counts'])
                    if record['status'] == 'failed':
                        failures.append(record)
                    log.write(json.dumps(record, ensure_ascii=False) + '\n')
                    log.flush()
                    emit('exporting', done=len(records), total=len(files), failed=len(failures), counts=dict(counts),
                         last=record['source'], lastError=record.get('error'))
                    if not cancelled():
                        task = next(tasks, None)
                        if task:
                            pending.add(pool.submit(process_bundle, task))
    if cancelled():
        emit('cancelled')
        return 0
    emit('validating')
    records.sort(key=lambda record: record['source'].casefold())
    duplicates = defaultdict(list)
    for record in records:
        if record.get('sha256'):
            duplicates[record['sha256']].append(record['source'])
    summary = {'source': str(source), 'total': len(files), 'completed': len(records) - len(failures), 'failed': len(failures),
               'counts': dict(counts), 'seconds': round(time.monotonic() - started, 2),
               'duplicateGroups': [paths for paths in duplicates.values() if len(paths) > 1]}
    write_json(reports / 'index.json', records)
    write_json(reports / 'summary.json', summary)
    write_json(reports / 'failures.json', failures)
    models = [{**model, 'source': record['source'], 'directory': record['output']} for record in records for model in record.get('models', [])]
    write_json(reports / 'models.json', models)
    issues = [{'source': record['source'], **issue} for record in records for issue in record.get('issues', [])]
    write_json(reports / 'issues.json', issues)
    validation = validate_output(output, records, args.deep_verify, cancelled)
    if cancelled():
        emit('cancelled')
        return 0
    validation['imageCheck'] = 'all PNG chunks' if args.deep_verify else 'PNG headers, dimensions and end chunks'
    spine_check = run_node('verify-spine-exports.js', output, reports / 'spine-validation.json')
    if spine_check.returncode:
        validation['problems'].append({'operation': 'spine_runtime', 'error': spine_check.stdout or spine_check.stderr})
    else:
        spine_result = json.loads(spine_check.stdout)
        validation['spineModels'] = spine_result['models']
        validation['spineAnimations'] = spine_result['animations']
        validation['spineUnverified'] = spine_result['unverified']
    write_json(reports / 'validation.json', validation)
    readme = ('整理结果保留在 Assets 下，各目录对应来源批次和原始 Bundle。\n\n'
              'Live2D 内打开 model3.json，Spine 内打开 skel 并配合同目录 atlas 和贴图。\n'
              'Textures 为完整贴图，Sprites 为裁切图片，Paintings 为通过网格与 UV 还原的立绘。\n'
              'Audio、Fonts、Meshes、TextAssets、Shaders 分别存放对应的通用文件。\n'
              'UnityData 保存 Unity 组件、场景和原始动画的 JSONL，Raw 保存无法解析为 JSON 的对象。\n'
              'assets.json 记录对象编号和文件对应关系，Raw 对象的偏移和长度也记录在其中。\n\n'
              f'处理 {summary["completed"]}/{summary["total"]} 个源文件，失败 {summary["failed"]} 个。\n'
              '_reports 中包含总索引、模型索引、问题明细和统计，progress.jsonl 支持检查进度。\n'
              '部分动画的绑定在源包中找不到对应模型目标，数量记录在模型 validation.json 和索引中。\n'
              '相同内容的 Bundle 保留各自来源副本，重复分组记录在 summary.json。\n')
    (output / '整理说明.txt').write_text(readme, encoding='utf-8-sig')
    emit('complete', done=len(records), total=len(files), failed=len(failures), counts=dict(counts),
         issues=len(issues), validationProblems=len(validation['problems']),
         unverifiedSpine=len(validation.get('spineUnverified', [])))
    return bool(failures or validation['problems'])


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    raise SystemExit(main())
