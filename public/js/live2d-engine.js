class Live2DEngine {
  constructor(canvas, overlayCanvas, stageEl, callbacks = {}) {
    this.canvas = canvas;
    this.overlayCanvas = overlayCanvas;
    this.overlayCtx = overlayCanvas.getContext('2d');
    this.stageEl = stageEl;
    this.callbacks = callbacks;

    this.app = null;
    this.model = null;
    this.baseScale = 1;
    this.zoom = 1;
    this.offsetX = 0;
    this.offsetY = 0;

    this.options = {
      renderScale: 1.5,
      mouseFollow: true,
      breathing: true,
      blinking: true,
      modelDrag: true,
      showHitboxes: false,
      maxZoom: 10,
      zoomSpeed: 4,
    };

    this.paramOverrides = new Map();
    this.partOverrides = new Map();
    this.activeMotionKey = null;
    this.activeMotionStart = 0;
    this.activeMotionDuration = 3000;
    this.selectedMotion = null;
    this.pendingMotion = null;
    this.activeExpression = null;
    this.hitboxCandidates = [];
    this.lastVisibleHitboxes = [];
    this.hoveredHitboxName = null;
    this.flashHitbox = null;

    this.isDragging = false;
    this.dragMoved = false;
    this.dragStart = { x: 0, y: 0, ox: 0, oy: 0 };

    this._initPixi();
    this._bindEvents();
  }

  _initPixi() {
    const rect = this.stageEl.getBoundingClientRect();
    this.app = new PIXI.Application({
      view: this.canvas,
      width: Math.max(rect.width, 300),
      height: Math.max(rect.height, 300),
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      preserveDrawingBuffer: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2) * (this.options.renderScale / 1.5),
    });

    this.app.ticker.add(() => {
      if (this.model && !this.canvas.hidden) {
        this._drawHitboxes();
        this._emitMotionProgress();
      }
      if (this.callbacks.onTick) {
        this.callbacks.onTick(this.app.ticker.FPS);
      }
    });
  }

  resize() {
    if (!this.app) return;
    const rect = this.stageEl.getBoundingClientRect();
    const w = Math.max(Math.floor(rect.width), 100);
    const h = Math.max(Math.floor(rect.height), 100);
    const res = Math.max(0.5, Math.min(3, this.options.renderScale));
    this.app.renderer.resolution = res;
    this.app.renderer.resize(w, h);

    this.overlayCanvas.width = Math.floor(w * window.devicePixelRatio);
    this.overlayCanvas.height = Math.floor(h * window.devicePixelRatio);
    this.overlayCtx.setTransform(window.devicePixelRatio, 0, 0, window.devicePixelRatio, 0, 0);

    if (this.model) {
      this._applyTransform();
    }
  }

  setOptions(partial) {
    Object.assign(this.options, partial);
    if ('renderScale' in partial) {
      this.resize();
    }
    if (this.model) {
      this._applyModelFlags();
      if (!this.options.mouseFollow && this.model.internalModel && this.model.internalModel.focusController) {
        this.model.internalModel.focusController.focus(0, 0);
      }
    }
    if (!this.options.showHitboxes) {
      this.hoveredHitboxName = null;
      this.canvas.style.cursor = '';
      this._clearOverlay();
    }
  }

  _applyModelFlags() {
    if (!this.model || !this.model.internalModel) return;
    const im = this.model.internalModel;
    // Cubism 4 breath & eyeBlink flags
    if (im.breath && typeof im.breath._isEnabled !== 'undefined') {
      im.breath._isEnabled = this.options.breathing;
    }
    if (typeof im._savedEyeBlink === 'undefined' && im.eyeBlink) {
      im._savedEyeBlink = im.eyeBlink;
    }
    if (im._savedEyeBlink) {
      im.eyeBlink = this.options.blinking ? im._savedEyeBlink : undefined;
    }
    if (typeof im._savedBreath === 'undefined' && im.breath) {
      im._savedBreath = im.breath;
    }
    if (im._savedBreath) {
      im.breath = this.options.breathing ? im._savedBreath : undefined;
    }
  }

  async load(source) {
    this.unload();
    this.canvas.hidden = false;
    this.resize();

    const loadOpts = {
      autoInteract: false,
      autoUpdate: true,
    };
    // Avoid blocking initial render on preloading huge motion packs; motions load lazily on demand
    if (PIXI.live2d.MotionPreloadStrategy && typeof PIXI.live2d.MotionPreloadStrategy.NONE !== 'undefined') {
      loadOpts.motionPreload = PIXI.live2d.MotionPreloadStrategy.NONE;
    }

    const model = await PIXI.live2d.Live2DModel.from(source, loadOpts);

    this.model = model;
    this.paramOverrides.clear();
    this.partOverrides.clear();
    this.activeMotionKey = null;
    this.activeExpression = null;
    this.hoveredHitboxName = null;
    this.flashHitbox = null;
    this.lastVisibleHitboxes = [];
    this.hitboxCandidates = this._discoverHitboxCandidates();

    model.anchor.set(0.5, 0.5);
    this.app.stage.addChild(model);

    // Compute natural fit scale using tight drawable bounds when available
    this.model.update(16);
    const fit = this._computeModelFit();
    this.baseScale = fit.scale;
    this.baseCenterOffsetX = fit.centerOffsetX;
    this.baseCenterOffsetY = fit.centerOffsetY;
    this.zoom = 1;
    this.offsetX = 0;
    this.offsetY = 0;
    this._applyTransform();
    this._applyModelFlags();

    // Hook into beforeModelUpdate so parameter/part overrides stick over animations
    if (model.internalModel && typeof model.internalModel.on === 'function') {
      model.internalModel.on('beforeModelUpdate', () => {
        this._applyOverrides();
      });
    }

    this._bindMotionPlayback(model);
    return this.getInspectorData();
  }

  _bindMotionPlayback(model) {
    const manager = model.internalModel?.motionManager;
    if (!manager) return;
    const shouldRequestIdle = manager.state.shouldRequestIdleMotion.bind(manager.state);
    manager.state.shouldRequestIdleMotion = () => !this.selectedMotion && shouldRequestIdle();
    manager.on('motionFinish', () => {
      const selection = this.selectedMotion;
      // The SDK clears the finished motion's reservation after emitting this event.
      queueMicrotask(() => {
        if (this.model === model && selection && this.selectedMotion === selection && !this.pendingMotion) {
          void this._startMotion(model, selection.group, selection.index);
        }
      });
    });
    manager.on('motionStart', (group, index) => {
      if (this.model !== model) return;
      const nextKey = `${group}::${index}`;
      const changed = this.activeMotionKey !== nextKey;
      this.activeMotionKey = nextKey;
      this.activeMotionStart = performance.now();
      this.activeMotionDuration = this._estimateCurrentMotionDuration() || 3500;
      if (changed) {
        this.callbacks.onMotionStart?.(group, index);
      }
    });
  }

  unload() {
    this.selectedMotion = null;
    this.pendingMotion = null;
    if (this.model) {
      try {
        this.app.stage.removeChild(this.model);
        this.model.destroy({ children: true, texture: true, baseTexture: true });
      } catch {
        // ignore cleanup error
      }
      this.model = null;
    }
    this.paramOverrides.clear();
    this.partOverrides.clear();
    this.activeMotionKey = null;
    this.activeExpression = null;
    this.hitboxCandidates = [];
    this.lastVisibleHitboxes = [];
    this.hoveredHitboxName = null;
    this.flashHitbox = null;
    this.canvas.style.cursor = '';
    this._clearOverlay();
  }

  _computeModelFit() {
    const rect = this.stageEl.getBoundingClientRect();
    const im = this.model && this.model.internalModel;
    const mw = im ? im.width : (this.model ? this.model.width : 1000);
    const mh = im ? im.height : (this.model ? this.model.height : 1000);

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    // Collect hit-area drawable indices so invisible touch/drag/collider polygons never skew framing
    const hitAreaIndices = new Set();
    if (im && im.hitAreas && typeof im.hitAreas === 'object') {
      for (const ha of Object.values(im.hitAreas)) {
        if (ha && typeof ha.index === 'number') hitAreaIndices.add(ha.index);
      }
    }

    if (im && typeof im.getDrawableBounds === 'function') {
      const ids = im.coreModel && im.coreModel._drawableIds ? im.coreModel._drawableIds : [];
      const count = ids.length || (im.coreModel && typeof im.coreModel.getDrawableCount === 'function' ? im.coreModel.getDrawableCount() : 0);
      for (let i = 0; i < count; i++) {
        try {
          if (hitAreaIndices.has(i)) continue;
          const id = ids[i] || '';
          if (/^(hitarea|touch|drag|collider)/i.test(id)) continue;
          if (im.coreModel && typeof im.coreModel.getDrawableOpacity === 'function' && im.coreModel.getDrawableOpacity(i) <= 0.01) {
            continue;
          }
          const b = im.getDrawableBounds(i);
          if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || b.width <= 0 || b.height <= 0) continue;

          // Ignore off-canvas parked effects or trigger polygons far outside the authored canvas
          if (b.x + b.width < -mw * 0.15 || b.x > mw * 1.15 || b.y + b.height < -mh * 0.15 || b.y > mh * 1.15) {
            continue;
          }

          // Clamp to the model's authored canvas [0, mw] x [0, mh] so parallax backgrounds
          // or stray off-canvas parts never shrink the initial framing below the canvas size
          const x1 = Math.max(0, b.x);
          const y1 = Math.max(0, b.y);
          const x2 = Math.min(mw, b.x + b.width);
          const y2 = Math.min(mh, b.y + b.height);
          if (x2 <= x1 || y2 <= y1) continue;

          if (x1 < minX) minX = x1;
          if (y1 < minY) minY = y1;
          if (x2 > maxX) maxX = x2;
          if (y2 > maxY) maxY = y2;
        } catch {
          // ignore
        }
      }
    }

    let targetW = mw;
    let targetH = mh;
    let centerOffsetX = 0;
    let centerOffsetY = 0;

    if (Number.isFinite(minX) && maxX > minX && maxY > minY) {
      const tightW = maxX - minX;
      const tightH = maxY - minY;
      if (tightW > mw * 0.08 && tightH > mh * 0.08) {
        targetW = Math.min(mw, tightW);
        targetH = Math.min(mh, tightH);
        centerOffsetX = (minX + maxX) / 2 - mw / 2;
        centerOffsetY = (minY + maxY) / 2 - mh / 2;
      }
    }

    let scale = Math.min((rect.width * 0.84) / targetW, (rect.height * 0.86) / targetH);
    if (!Number.isFinite(scale) || scale <= 0) scale = 0.25;
    return { scale, centerOffsetX, centerOffsetY };
  }

  _applyTransform() {
    if (!this.model) return;
    const rect = this.stageEl.getBoundingClientRect();
    const scale = this.baseScale * this.zoom;
    this.model.scale.set(scale, scale);
    this.model.x = rect.width / 2 - (this.baseCenterOffsetX || 0) * scale + this.offsetX;
    this.model.y = rect.height / 2 - (this.baseCenterOffsetY || 0) * scale + this.offsetY;
    if (this.callbacks.onZoomChange) {
      this.callbacks.onZoomChange(this.zoom);
    }
  }

  resetView() {
    if (!this.model) return;
    const fit = this._computeModelFit();
    this.baseScale = fit.scale;
    this.baseCenterOffsetX = fit.centerOffsetX;
    this.baseCenterOffsetY = fit.centerOffsetY;
    this.zoom = 1;
    this.offsetX = 0;
    this.offsetY = 0;
    this._applyTransform();
  }

  isCubism4() {
    return Boolean(this.model && this.model.internalModel && this.model.internalModel.coreModel && typeof this.model.internalModel.coreModel.getParameterCount === 'function');
  }

  getInspectorData() {
    if (!this.model || !this.model.internalModel) {
      return { motions: [], expressions: [], parameters: [], parts: [], hitAreas: [] };
    }
    const im = this.model.internalModel;
    const mm = im.motionManager;

    // 1. Motions
    const motions = [];
    if (mm && mm.definitions) {
      for (const [group, list] of Object.entries(mm.definitions)) {
        if (!Array.isArray(list)) continue;
        list.forEach((def, index) => {
          const rawFile = (def && (def.File || def.file || def.Name || def.name)) || `${group}_${index + 1}`;
          const cleanName = String(rawFile)
            .split('/')
            .pop()
            .replace(/\.motion3?\.json$/i, '')
            .replace(/\.mtn$/i, '');
          motions.push({
            key: `${group}::${index}`,
            group,
            index,
            name: cleanName || `${group || 'Motion'} #${index + 1}`,
          });
        });
      }
    }

    // 2. Expressions
    const expressions = [];
    const em = mm && mm.expressionManager;
    if (em && Array.isArray(em.definitions)) {
      em.definitions.forEach((def, index) => {
        const name = (def && (def.Name || def.name)) || (def && (def.File || def.file) ? String(def.File || def.file).split('/').pop().replace(/\.exp3?\.json$/i, '') : `Expression ${index + 1}`);
        expressions.push({ index, name });
      });
    }

    // 3. Parameters
    const parameters = [];
    const cm = im.coreModel;
    if (this.isCubism4()) {
      const count = cm.getParameterCount();
      const ids = cm._parameterIds || [];
      const mins = cm._parameterMinimumValues || [];
      const maxs = cm._parameterMaximumValues || [];
      const defs = cm._parameterDefaultValues || [];
      for (let i = 0; i < count; i++) {
        const id = ids[i] || `Param_${i}`;
        const min = Number.isFinite(mins[i]) ? mins[i] : -1;
        const max = Number.isFinite(maxs[i]) ? maxs[i] : 1;
        const defVal = Number.isFinite(defs[i]) ? defs[i] : 0;
        const val = cm.getParameterValueByIndex(i);
        parameters.push({ index: i, id, min, max, defaultValue: defVal, value: val });
      }
    } else if (cm && cm._modelImpl && cm._modelImpl.paramDefSet) {
      // Cubism 2.1
      const list = cm._modelImpl.paramDefSet._paramDefFloatList || [];
      list.forEach((def, i) => {
        const id = def.id && def.id.id ? def.id.id : String(def.id || `Param_${i}`);
        const min = Number.isFinite(def.minValue) ? def.minValue : -1;
        const max = Number.isFinite(def.maxValue) ? def.maxValue : 1;
        const defVal = Number.isFinite(def.defaultValue) ? def.defaultValue : 0;
        const val = typeof cm.getParamFloat === 'function' ? cm.getParamFloat(id) : defVal;
        parameters.push({ index: i, id, min, max, defaultValue: defVal, value: val });
      });
    }

    // 4. Parts
    const parts = [];
    if (this.isCubism4()) {
      const partIds = cm._partIds || [];
      for (let i = 0; i < partIds.length; i++) {
        parts.push({
          index: i,
          id: partIds[i],
          opacity: typeof cm.getPartOpacityByIndex === 'function' ? cm.getPartOpacityByIndex(i) : 1,
        });
      }
    } else if (cm && cm._modelImpl && Array.isArray(cm._modelImpl.partsDataList)) {
      cm._modelImpl.partsDataList.forEach((p, i) => {
        const id = p.id && p.id.id ? p.id.id : String(p.id || `Part_${i}`);
        parts.push({
          index: i,
          id,
          opacity: typeof cm.getPartsOpacity === 'function' ? cm.getPartsOpacity(i) : 1,
        });
      });
    }

    const hitAreas = this.hitboxCandidates.length > 0
      ? this.hitboxCandidates.map((h) => h.name)
      : (im.hitAreas ? Object.keys(im.hitAreas) : []);
    return { motions, expressions, parameters, parts, hitAreas };
  }

  playMotion(group, index, { repeat = false } = {}) {
    if (!this.model) return;
    if (repeat) {
      this.selectedMotion = { group, index };
      if (this.pendingMotion?.group === group && this.pendingMotion.index === index) return;
      if (!this.pendingMotion && this.activeMotionKey === `${group}::${index}` &&
          !this.model.internalModel.motionManager.isFinished()) return;
    }
    return this._startMotion(this.model, group, index);
  }

  async _startMotion(model, group, index) {
    const request = { group, index };
    this.pendingMotion = request;
    let started = false;
    try {
      const priority = PIXI.live2d.MotionPriority ? PIXI.live2d.MotionPriority.FORCE : 3;
      started = await model.motion(group, index, priority);
    } catch (err) {
      console.warn('Motion playback error:', err);
    } finally {
      if (this.pendingMotion === request) {
        this.pendingMotion = null;
        if (started) this.activeMotionDuration = this._estimateCurrentMotionDuration() || 3500;
        const selection = this.selectedMotion;
        if (!started && selection) {
          if (selection.group === group && selection.index === index) {
            if (model.internalModel.motionManager.isFinished()) this.selectedMotion = null;
          } else if (model.internalModel.motionManager.isFinished()) {
            void this._startMotion(model, selection.group, selection.index);
          }
        }
      }
    }
  }

  async playExpression(index) {
    if (!this.model) return;
    this.activeExpression = index;
    try {
      await this.model.expression(index);
    } catch (err) {
      console.warn('Expression error:', err);
    }
  }

  setParameter(id, index, value) {
    this.paramOverrides.set(id, { index, value });
    this._applyOverrides();
  }

  resetParameter(id, index, defaultValue) {
    this.paramOverrides.delete(id);
    if (!this.model || !this.model.internalModel) return;
    const cm = this.model.internalModel.coreModel;
    if (this.isCubism4()) {
      cm.setParameterValueByIndex(index, defaultValue);
    } else if (typeof cm.setParamFloat === 'function') {
      cm.setParamFloat(id, defaultValue);
    }
  }

  resetAllParameters(paramsList) {
    this.paramOverrides.clear();
    if (!this.model || !this.model.internalModel) return;
    const cm = this.model.internalModel.coreModel;
    for (const p of paramsList) {
      if (this.isCubism4()) {
        cm.setParameterValueByIndex(p.index, p.defaultValue);
      } else if (typeof cm.setParamFloat === 'function') {
        cm.setParamFloat(p.id, p.defaultValue);
      }
    }
  }

  setPartOpacity(id, index, opacity) {
    this.partOverrides.set(id, { index, opacity });
    this._applyOverrides();
  }

  resetAllParts(partsList) {
    this.partOverrides.clear();
    if (!this.model || !this.model.internalModel) return;
    const cm = this.model.internalModel.coreModel;
    for (const p of partsList) {
      if (this.isCubism4() && typeof cm.setPartOpacityByIndex === 'function') {
        cm.setPartOpacityByIndex(p.index, 1);
      } else if (typeof cm.setPartsOpacity === 'function') {
        cm.setPartsOpacity(p.index, 1);
      }
    }
  }

  _applyOverrides() {
    if (!this.model || !this.model.internalModel) return;
    const cm = this.model.internalModel.coreModel;
    if (!cm) return;
    const c4 = this.isCubism4();
    for (const [id, entry] of this.paramOverrides.entries()) {
      if (c4) {
        cm.setParameterValueByIndex(entry.index, entry.value);
      } else if (typeof cm.setParamFloat === 'function') {
        cm.setParamFloat(id, entry.value);
      }
    }
    for (const [, entry] of this.partOverrides.entries()) {
      if (c4 && typeof cm.setPartOpacityByIndex === 'function') {
        cm.setPartOpacityByIndex(entry.index, entry.opacity);
      } else if (typeof cm.setPartsOpacity === 'function') {
        cm.setPartsOpacity(entry.index, entry.opacity);
      }
    }
  }

  _estimateCurrentMotionDuration() {
    try {
      const mm = this.model.internalModel.motionManager;
      if (mm && mm.queueManager && mm.queueManager._motions && mm.queueManager._motions.length > 0) {
        const entry = mm.queueManager._motions[mm.queueManager._motions.length - 1];
        const motion = entry && entry._motion;
        if (motion && typeof motion.getDuration === 'function') {
          const sec = motion.getDuration();
          if (sec > 0) return sec * 1000;
        }
      }
    } catch {
      // ignore
    }
    return 0;
  }

  _emitMotionProgress() {
    if (!this.activeMotionKey || !this.callbacks.onMotionProgress) return;
    const elapsed = performance.now() - this.activeMotionStart;
    const ratio = Math.min(1, Math.max(0, elapsed / (this.activeMotionDuration || 3000)));
    this.callbacks.onMotionProgress(this.activeMotionKey, ratio);
  }

  _clearOverlay() {
    if (!this.overlayCtx) return;
    this.overlayCtx.clearRect(0, 0, this.overlayCanvas.width, this.overlayCanvas.height);
  }

  _discoverHitboxCandidates() {
    if (!this.model || !this.model.internalModel) return [];
    const im = this.model.internalModel;
    const candidates = [];
    const seenIndices = new Set();

    // 1. Explicit HitAreas declared in model3.json / model.json
    const hitAreas = im.hitAreas || {};
    for (const [name, area] of Object.entries(hitAreas)) {
      if (!area || typeof area.index !== 'number' || area.index < 0) continue;
      seenIndices.add(area.index);
      candidates.push({ name, index: area.index, explicit: true });
    }

    // 2. Auto-discovered Touch* / HitArea* ArtMeshes inside .moc3 (e.g. Azur Lane / Unity Live2D)
    const ids = im.coreModel && im.coreModel._drawableIds ? im.coreModel._drawableIds : [];
    for (let i = 0; i < ids.length; i++) {
      if (seenIndices.has(i)) continue;
      const id = ids[i] || '';
      if (/^(Touch[A-Za-z0-9_]*|HitArea[A-Za-z0-9_]*|ArtMesh_?Hit[A-Za-z0-9_]*)$/i.test(id)) {
        seenIndices.add(i);
        candidates.push({ name: id, index: i, explicit: false });
      }
    }

    return candidates;
  }

  _convexHull(points) {
    if (points.length <= 3) return points;
    const pts = points.slice().sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const lower = [];
    for (const p of pts) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
        lower.pop();
      }
      lower.push(p);
    }
    const upper = [];
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
        upper.pop();
      }
      upper.push(p);
    }
    lower.pop();
    upper.pop();
    return lower.concat(upper);
  }

  _pointInPolygon(px, py, poly) {
    if (!poly || poly.length < 3) return false;
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i].x;
      const yi = poly[i].y;
      const xj = poly[j].x;
      const yj = poly[j].y;
      const intersect = ((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  _polygonArea(poly) {
    if (!poly || poly.length < 3) return 0;
    let sum = 0;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      sum += poly[j].x * poly[i].y - poly[i].x * poly[j].y;
    }
    return Math.abs(sum) / 2;
  }

  _getVisibleHitboxes() {
    if (!this.model || !this.model.internalModel || this.hitboxCandidates.length === 0) return [];
    const im = this.model.internalModel;
    const rect = this.stageEl.getBoundingClientRect();
    const stageW = Math.max(rect.width, 1);
    const stageH = Math.max(rect.height, 1);
    const out = [];

    for (let cIdx = 0; cIdx < this.hitboxCandidates.length; cIdx++) {
      const cand = this.hitboxCandidates[cIdx];
      try {
        // Auto-discovered Touch* drawables must be active/visible (opacity > 0.01)
        if (!cand.explicit && im.coreModel && typeof im.coreModel.getDrawableOpacity === 'function') {
          if (im.coreModel.getDrawableOpacity(cand.index) <= 0.01) continue;
        }

        let poly = [];
        if (typeof im.getDrawableVertices === 'function') {
          const verts = im.getDrawableVertices(cand.index);
          if (verts && verts.length >= 6) {
            const pts = [];
            for (let j = 0; j < verts.length; j += 2) {
              const vx = verts[j];
              const vy = verts[j + 1];
              if (!Number.isFinite(vx) || !Number.isFinite(vy)) continue;
              const gp = this.model.toGlobal(new PIXI.Point(vx, vy));
              pts.push({ x: gp.x, y: gp.y });
            }
            if (pts.length >= 3) {
              poly = this._convexHull(pts);
            }
          }
        }

        if (poly.length < 3) {
          const b = im.getDrawableBounds(cand.index);
          if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || b.width <= 0 || b.height <= 0) continue;
          const tl = this.model.toGlobal(new PIXI.Point(b.x, b.y));
          const tr = this.model.toGlobal(new PIXI.Point(b.x + b.width, b.y));
          const br = this.model.toGlobal(new PIXI.Point(b.x + b.width, b.y + b.height));
          const bl = this.model.toGlobal(new PIXI.Point(b.x, b.y + b.height));
          poly = [tl, tr, br, bl].map((p) => ({ x: p.x, y: p.y }));
        }

        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const p of poly) {
          if (p.x < minX) minX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.x > maxX) maxX = p.x;
          if (p.y > maxY) maxY = p.y;
        }
        const w = maxX - minX;
        const h = maxY - minY;
        if (w < 6 || h < 6) continue;
        // Skip parked / off-screen hitboxes completely outside the stage viewport
        if (maxX < 0 || minX > stageW || maxY < 0 || minY > stageH) continue;

        const area = this._polygonArea(poly) || (w * h);
        out.push({
          name: cand.name,
          index: cand.index,
          colorIndex: cIdx,
          poly,
          minX,
          minY,
          maxX,
          maxY,
          w,
          h,
          area,
          coversStage: (w * h) > stageW * stageH * 0.85,
        });
      } catch {
        // ignore invalid drawable
      }
    }

    // Draw largest boxes first so smaller specific boxes (e.g. TouchHead) stay on top
    out.sort((a, b) => b.area - a.area);
    return out;
  }

  getActiveHitboxCount() {
    return this._getVisibleHitboxes().length;
  }

  _hitTestInteractive(px, py) {
    const boxes = this._getVisibleHitboxes();
    // Pick smallest-area polygon containing (px, py) so specific regions win over big overlays
    let best = null;
    for (let i = boxes.length - 1; i >= 0; i--) {
      const box = boxes[i];
      if (px < box.minX || px > box.maxX || py < box.minY || py > box.maxY) continue;
      if (this._pointInPolygon(px, py, box.poly)) {
        best = box;
        break;
      }
    }
    return best;
  }

  _resolveMotionForHitbox(areaName) {
    const mm = this.model && this.model.internalModel && this.model.internalModel.motionManager;
    const defs = (mm && mm.definitions) || {};
    const groupKeys = Object.keys(defs).filter((g) => Array.isArray(defs[g]) && defs[g].length > 0);
    if (groupKeys.length === 0) return null;

    const rawLower = String(areaName || '').toLowerCase();
    const snakeLower = String(areaName || '')
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .toLowerCase();
    const stripped = snakeLower.replace(/^(touch_?|hit_?area_?|tap_?)/i, '');
    const compactRaw = rawLower.replace(/[_\-\s]/g, '');

    // 1. Direct match: TouchHead -> touch_head, TouchDrag1 -> touch_drag1, TouchIdle12 -> touch_idle12
    let targetGroup =
      groupKeys.find((g) => g.toLowerCase() === snakeLower || g.toLowerCase() === rawLower) ||
      groupKeys.find((g) => g.toLowerCase().replace(/[_\-\s]/g, '') === compactRaw) ||
      // 2. Standard Cubism naming: Head -> TapHead / tap_head / touch_head
      groupKeys.find((g) => {
        const gl = g.toLowerCase();
        return gl === `tap${stripped}` || gl === `tap_${stripped}` || gl === `touch_${stripped}` || gl === `touch${stripped}`;
      });

    // 3. Numbered fallback (e.g. TouchDrag14 -> touch_idle14 or any touch_drag*)
    if (!targetGroup) {
      const numMatch = rawLower.match(/(drag|idle)(\d+)$/);
      if (numMatch) {
        const [, kind, num] = numMatch;
        targetGroup =
          groupKeys.find((g) => g.toLowerCase() === `touch_idle${num}` || g.toLowerCase() === `idle${num}`) ||
          groupKeys.find((g) => g.toLowerCase().startsWith(`touch_${kind}`));
      }
    }

    // 4. Substring & semantic fallback
    if (!targetGroup && stripped) {
      targetGroup = groupKeys.find((g) => g.toLowerCase().includes(stripped));
    }
    if (!targetGroup) {
      targetGroup =
        groupKeys.find((g) => /^(tap|flick|touch)/i.test(g)) ||
        groupKeys.find((g) => /^main_/i.test(g)) ||
        groupKeys.find((g) => !/^idle\d*$/i.test(g)) ||
        groupKeys[0];
    }

    return targetGroup || null;
  }

  _drawHitboxes() {
    this._clearOverlay();
    if (!this.options.showHitboxes || !this.model || !this.model.internalModel) return;

    const boxes = this._getVisibleHitboxes();
    this.lastVisibleHitboxes = boxes;
    if (boxes.length === 0) return;

    const rect = this.stageEl.getBoundingClientRect();
    const stageW = Math.max(rect.width, 1);
    const stageH = Math.max(rect.height, 1);
    const now = performance.now();
    const palette = ['#38bdf8', '#fb7185', '#facc15', '#4ade80', '#fb923c', '#c084fc', '#f472b6', '#2dd4bf'];
    const ctx = this.overlayCtx;

    ctx.save();
    ctx.font = '600 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textBaseline = 'top';

    for (const box of boxes) {
      const color = palette[box.colorIndex % palette.length];
      const isHovered = this.hoveredHitboxName === box.name;
      const isFlashing = Boolean(this.flashHitbox && this.flashHitbox.name === box.name && now < this.flashHitbox.until);

      ctx.beginPath();
      box.poly.forEach((p, idx) => {
        if (idx === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.closePath();

      const fillAlpha = isFlashing ? '4d' : (isHovered ? '36' : (box.coversStage ? '0c' : '1d'));
      ctx.fillStyle = `${color}${fillAlpha}`;
      ctx.fill();

      ctx.lineWidth = isFlashing ? 3 : (isHovered ? 2.4 : 1.5);
      ctx.strokeStyle = isFlashing ? '#ffffff' : color;
      ctx.stroke();

      // Label clamped inside the visible stage area so tall/edge boxes stay readable
      const mapped = isHovered ? this._resolveMotionForHitbox(box.name) : null;
      const label = mapped ? `${box.name}  ▶ ${mapped}` : box.name;
      const lx = Math.min(Math.max(8, box.minX + 6), Math.max(8, stageW - 140));
      const ly = Math.min(Math.max(8, box.minY + 5), Math.max(8, stageH - 22));

      ctx.lineWidth = 3.2;
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.9)';
      ctx.strokeText(label, lx, ly);
      ctx.fillStyle = isHovered || isFlashing ? '#fef08a' : '#ffffff';
      ctx.fillText(label, lx, ly);
    }

    ctx.restore();
  }

  _bindEvents() {
    this.canvas.addEventListener('pointerdown', (e) => {
      if (!this.model || e.button !== 0) return;
      this.isDragging = true;
      this.dragMoved = false;
      this.dragStart = { x: e.clientX, y: e.clientY, ox: this.offsetX, oy: this.offsetY };
      this.canvas.setPointerCapture(e.pointerId);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.model) return;
      const rect = this.canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;

      if (this.options.mouseFollow && typeof this.model.focus === 'function') {
        this.model.focus(px, py);
      }

      if (this.isDragging && this.options.modelDrag) {
        const dx = e.clientX - this.dragStart.x;
        const dy = e.clientY - this.dragStart.y;
        if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
          this.dragMoved = true;
        }
        this.offsetX = this.dragStart.ox + dx;
        this.offsetY = this.dragStart.oy + dy;
        this._applyTransform();
      } else if (this.options.showHitboxes) {
        const hit = this._hitTestInteractive(px, py);
        this.hoveredHitboxName = hit ? hit.name : null;
        this.canvas.style.cursor = hit ? 'pointer' : '';
      } else if (this.hoveredHitboxName) {
        this.hoveredHitboxName = null;
        this.canvas.style.cursor = '';
      }
    });

    this.canvas.addEventListener('pointerleave', () => {
      if (this.hoveredHitboxName) {
        this.hoveredHitboxName = null;
        this.canvas.style.cursor = '';
      }
    });

    this.canvas.addEventListener('pointerup', (e) => {
      if (!this.model) return;
      const wasMoved = this.dragMoved;
      this.isDragging = false;
      if (this.canvas.hasPointerCapture(e.pointerId)) {
        this.canvas.releasePointerCapture(e.pointerId);
      }
      if (!wasMoved) {
        this._handleTap(e);
      }
    });

    this.canvas.addEventListener('wheel', (e) => {
      if (!this.model) return;
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      const cx = e.clientX - rect.left - rect.width / 2;
      const cy = e.clientY - rect.top - rect.height / 2;
      const speedPct = Math.min(20, Math.max(1, Number(this.options.zoomSpeed) || 4));
      const maxZoom = Math.min(20, Math.max(2, Number(this.options.maxZoom) || 10));
      const intensity = Math.min(1, Math.max(0.35, Math.abs(e.deltaY) / 50));
      const step = 1 + (speedPct / 100) * intensity;
      const factor = e.deltaY < 0 ? step : 1 / step;
      const nextZoom = Math.min(maxZoom, Math.max(0.15, this.zoom * factor));
      const ratio = nextZoom / this.zoom;
      this.offsetX = cx - (cx - this.offsetX) * ratio;
      this.offsetY = cy - (cy - this.offsetY) * ratio;
      this.zoom = nextZoom;
      this._applyTransform();
    }, { passive: false });

    this.canvas.addEventListener('dblclick', () => {
      if (this.model) this.resetView();
    });
  }

  _handleTap(e) {
    if (!this.model) return;
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    // 1. Prefer exact polygon hit test across both explicit HitAreas and auto-discovered Touch* meshes
    let area = null;
    const hit = this._hitTestInteractive(x, y);
    if (hit) {
      area = hit.name;
    } else if (typeof this.model.hitTest === 'function') {
      try {
        const hits = this.model.hitTest(x, y) || [];
        if (hits.length > 0) area = hits[0];
      } catch {
        // ignore
      }
    }
    if (!area) return;

    this.flashHitbox = { name: area, until: performance.now() + 450 };

    const mm = this.model.internalModel && this.model.internalModel.motionManager;
    const defs = (mm && mm.definitions) || {};
    const targetGroup = this._resolveMotionForHitbox(area);

    if (targetGroup && Array.isArray(defs[targetGroup]) && defs[targetGroup].length > 0) {
      const idx = Math.floor(Math.random() * defs[targetGroup].length);
      this.playMotion(targetGroup, idx);
      if (this.callbacks.onHit) {
        this.callbacks.onHit(area, targetGroup, idx);
      }
    } else if (this.callbacks.onHit) {
      this.callbacks.onHit(area, null, null);
    }
  }

  capturePng(bgStyle) {
    if (!this.app) return null;
    this.app.renderer.render(this.app.stage);
    const out = document.createElement('canvas');
    out.width = this.canvas.width;
    out.height = this.canvas.height;
    const ctx = out.getContext('2d');
    if (bgStyle && bgStyle !== 'transparent') {
      ctx.fillStyle = bgStyle;
      ctx.fillRect(0, 0, out.width, out.height);
    }
    ctx.drawImage(this.canvas, 0, 0);
    return out.toDataURL('image/png');
  }
}

window.Live2DEngine = Live2DEngine;
