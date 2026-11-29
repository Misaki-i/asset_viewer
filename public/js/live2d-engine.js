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
    };

    this.paramOverrides = new Map();
    this.partOverrides = new Map();
    this.activeMotionKey = null;
    this.activeMotionStart = 0;
    this.activeMotionDuration = 3000;
    this.activeExpression = null;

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

    const model = await PIXI.live2d.Live2DModel.from(source, {
      autoInteract: false,
      autoUpdate: true,
    });

    this.model = model;
    this.paramOverrides.clear();
    this.partOverrides.clear();
    this.activeMotionKey = null;
    this.activeExpression = null;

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

    // Track motion starts
    if (model.internalModel && model.internalModel.motionManager) {
      const mm = model.internalModel.motionManager;
      if (typeof mm.on === 'function') {
        mm.on('motionStart', (group, index) => {
          this.activeMotionKey = `${group}::${index}`;
          this.activeMotionStart = performance.now();
          this.activeMotionDuration = this._estimateCurrentMotionDuration() || 3500;
          if (this.callbacks.onMotionStart) {
            this.callbacks.onMotionStart(group, index);
          }
        });
      }
    }

    return this.getInspectorData();
  }

  unload() {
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

    if (im && typeof im.getDrawableBounds === 'function') {
      const ids = im.coreModel && im.coreModel._drawableIds ? im.coreModel._drawableIds : [];
      const count = ids.length || (im.coreModel && typeof im.coreModel.getDrawableCount === 'function' ? im.coreModel.getDrawableCount() : 0);
      for (let i = 0; i < count; i++) {
        try {
          if (im.coreModel && typeof im.coreModel.getDrawableOpacity === 'function' && im.coreModel.getDrawableOpacity(i) <= 0.01) {
            continue;
          }
          const b = im.getDrawableBounds(i);
          if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || b.width <= 0 || b.height <= 0) continue;
          if (b.x < minX) minX = b.x;
          if (b.y < minY) minY = b.y;
          if (b.x + b.width > maxX) maxX = b.x + b.width;
          if (b.y + b.height > maxY) maxY = b.y + b.height;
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
        targetW = tightW;
        targetH = tightH;
        centerOffsetX = (minX + maxX) / 2 - mw / 2;
        centerOffsetY = (minY + maxY) / 2 - mh / 2;
      }
    }

    let scale = Math.min((rect.width * 0.8) / targetW, (rect.height * 0.82) / targetH);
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

    const hitAreas = im.hitAreas ? Object.keys(im.hitAreas) : [];
    return { motions, expressions, parameters, parts, hitAreas };
  }

  async playMotion(group, index) {
    if (!this.model) return;
    this.activeMotionKey = `${group}::${index}`;
    this.activeMotionStart = performance.now();
    try {
      const priority = PIXI.live2d.MotionPriority ? PIXI.live2d.MotionPriority.FORCE : 3;
      await this.model.motion(group, index, priority);
      this.activeMotionDuration = this._estimateCurrentMotionDuration() || 3500;
    } catch (err) {
      console.warn('Motion playback error:', err);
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

  _drawHitboxes() {
    this._clearOverlay();
    if (!this.options.showHitboxes || !this.model || !this.model.internalModel) return;
    const im = this.model.internalModel;
    const hitAreas = im.hitAreas || {};
    const names = Object.keys(hitAreas);
    if (names.length === 0) return;

    const palette = ['#facc15', '#f472b6', '#60a5fa', '#34d399', '#fb923c', '#c084fc'];
    const ctx = this.overlayCtx;
    ctx.save();
    ctx.lineWidth = 2;
    ctx.font = 'bold 13px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textBaseline = 'top';

    names.forEach((name, idx) => {
      const area = hitAreas[name];
      if (!area || typeof area.index !== 'number' || area.index < 0) return;
      let bounds;
      try {
        bounds = im.getDrawableBounds(area.index);
      } catch {
        return;
      }
      if (!bounds || bounds.width <= 0 || bounds.height <= 0) return;

      const tl = this.model.toGlobal(new PIXI.Point(bounds.x, bounds.y));
      const br = this.model.toGlobal(new PIXI.Point(bounds.x + bounds.width, bounds.y + bounds.height));
      const x = Math.min(tl.x, br.x);
      const y = Math.min(tl.y, br.y);
      const w = Math.abs(br.x - tl.x);
      const h = Math.abs(br.y - tl.y);
      const color = palette[idx % palette.length];

      ctx.strokeStyle = color;
      ctx.fillStyle = `${color}22`;
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);

      // High-contrast label like l2d.su
      const label = name;
      const lx = x + 6;
      const ly = y + 5;
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.88)';
      ctx.strokeText(label, lx, ly);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(label, lx, ly);
      ctx.lineWidth = 2;
    });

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
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
          this.dragMoved = true;
        }
        this.offsetX = this.dragStart.ox + dx;
        this.offsetY = this.dragStart.oy + dy;
        this._applyTransform();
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
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      const nextZoom = Math.min(6, Math.max(0.15, this.zoom * factor));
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
    if (!this.model || typeof this.model.hitTest !== 'function') return;
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    let hits = [];
    try {
      hits = this.model.hitTest(x, y) || [];
    } catch {
      hits = [];
    }
    if (hits.length === 0) return;

    const area = hits[0];
    const mm = this.model.internalModel && this.model.internalModel.motionManager;
    const defs = (mm && mm.definitions) || {};
    const groupKeys = Object.keys(defs);
    const areaLower = area.toLowerCase();

    // Find best matching motion group for the touched area
    let targetGroup =
      groupKeys.find((g) => g.toLowerCase() === `tap${areaLower}` || g.toLowerCase() === `tap_${areaLower}` || g.toLowerCase() === `touch_${areaLower}`) ||
      groupKeys.find((g) => g.toLowerCase().includes(areaLower)) ||
      groupKeys.find((g) => g.toLowerCase().startsWith('tap') || g.toLowerCase().startsWith('flick')) ||
      groupKeys.find((g) => g.toLowerCase() !== 'idle' && defs[g] && defs[g].length > 0);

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
