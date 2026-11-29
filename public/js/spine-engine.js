class SpineEngine {
  constructor(canvas, stageEl, callbacks = {}) {
    this.canvas = canvas;
    this.stageEl = stageEl;
    this.callbacks = callbacks;

    this.runtimes = {};
    this.spine = null;
    this.gl = null;
    this.sceneRenderer = null;
    this.assetManager = null;
    this.skeleton = null;
    this.state = null;
    this.bounds = { x: 0, y: 0, width: 400, height: 400 };

    this.zoom = 1;
    this.offsetX = 0;
    this.offsetY = 0;
    this.paused = false;
    this.loop = true;
    this.speed = 1.0;
    this.activeAnimation = null;
    this.activeSkin = null;

    this.options = {
      renderScale: 1.5,
      modelDrag: true,
      showDebug: false,
      pma: true,
    };

    this.rafId = null;
    this.lastFrameTime = 0;
    this.fpsAccum = 0;
    this.fpsFrames = 0;
    this.isDragging = false;
    this.dragStart = { x: 0, y: 0, ox: 0, oy: 0 };

    this._bindEvents();
  }

  async _ensureRuntime(minorVersion) {
    const ver = ['4.0', '4.1', '4.2'].includes(minorVersion) ? minorVersion : '4.2';
    if (this.runtimes[ver]) return this.runtimes[ver];

    const src = `/vendor/spine/spine-webgl-${ver}.js`;
    const prevSpine = window.spine;
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.onload = resolve;
      script.onerror = () => reject(new Error(`无法加载 Spine ${ver} 运行时 (${src})`));
      document.head.appendChild(script);
    });
    const loaded = window.spine;
    if (!loaded) throw new Error(`Spine ${ver} 运行时初始化失败`);
    this.runtimes[ver] = loaded;
    if (prevSpine && prevSpine !== loaded) {
      window.spine = loaded;
    }
    return loaded;
  }

  setOptions(partial) {
    Object.assign(this.options, partial);
    if ('renderScale' in partial) {
      this.resize();
    }
  }

  resize() {
    const rect = this.stageEl.getBoundingClientRect();
    const scale = Math.max(0.5, Math.min(3, this.options.renderScale));
    const w = Math.max(Math.floor(rect.width * scale), 100);
    const h = Math.max(Math.floor(rect.height * scale), 100);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    if (this.gl) {
      this.gl.viewport(0, 0, w, h);
    }
    if (this.sceneRenderer) {
      this.sceneRenderer.resize(this.spine.ResizeMode.Expand);
    }
  }

  async load(modelDesc) {
    this.unload();
    this.canvas.hidden = false;

    const spineLib = await this._ensureRuntime(modelDesc.spineMinor || '4.2');
    this.spine = spineLib;

    const context = new spineLib.ManagedWebGLRenderingContext(this.canvas, {
      alpha: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
    });
    this.gl = context.gl;
    this.sceneRenderer = new spineLib.SceneRenderer(this.canvas, context);
    this.assetManager = new spineLib.AssetManager(context);

    this.resize();

    const atlasUrl = modelDesc.atlasUrl;
    const entryUrl = modelDesc.entryUrl;
    const isBinary = Boolean(modelDesc.isBinary);

    this.assetManager.loadTextureAtlas(atlasUrl);
    if (isBinary) {
      this.assetManager.loadBinary(entryUrl);
    } else {
      this.assetManager.loadText(entryUrl);
    }

    await new Promise((resolve, reject) => {
      const start = performance.now();
      const poll = () => {
        if (this.assetManager.isLoadingComplete()) {
          if (this.assetManager.hasErrors()) {
            const errs = this.assetManager.getErrors();
            const firstErr = Object.values(errs)[0] || 'Spine 资源加载失败';
            reject(new Error(String(firstErr)));
          } else {
            resolve();
          }
          return;
        }
        if (performance.now() - start > 30000) {
          reject(new Error('Spine 资源加载超时'));
          return;
        }
        requestAnimationFrame(poll);
      };
      poll();
    });

    const atlas = this.assetManager.require(atlasUrl);
    const atlasLoader = new spineLib.AtlasAttachmentLoader(atlas);
    let skeletonData;
    if (isBinary) {
      const binary = new spineLib.SkeletonBinary(atlasLoader);
      skeletonData = binary.readSkeletonData(this.assetManager.require(entryUrl));
    } else {
      const json = new spineLib.SkeletonJson(atlasLoader);
      skeletonData = json.readSkeletonData(this.assetManager.require(entryUrl));
    }

    const skeleton = new spineLib.Skeleton(skeletonData);
    skeleton.setToSetupPose();
    skeleton.updateWorldTransform(spineLib.Physics ? spineLib.Physics.update : undefined);

    const offset = new spineLib.Vector2();
    const size = new spineLib.Vector2();
    skeleton.getBounds(offset, size, []);

    this.bounds = {
      x: offset.x,
      y: offset.y,
      width: Math.max(size.x, 120),
      height: Math.max(size.y, 120),
    };

    const stateData = new spineLib.AnimationStateData(skeletonData);
    stateData.defaultMix = 0.2;
    const state = new spineLib.AnimationState(stateData);

    this.skeleton = skeleton;
    this.state = state;
    this.paused = false;
    this.loop = true;
    this.speed = 1.0;

    const anims = skeletonData.animations || [];
    const defaultAnim = anims.find((a) => /idle|stand|walk|run/i.test(a.name)) || anims[0];
    if (defaultAnim) {
      this.playAnimation(defaultAnim.name);
    }

    this.activeSkin = skeleton.skin ? skeleton.skin.name : (skeletonData.skins[0] ? skeletonData.skins[0].name : 'default');
    this.resetView();

    this.lastFrameTime = performance.now() / 1000;
    this._startLoop();

    return this.getInspectorData();
  }

  unload() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.assetManager) {
      try { this.assetManager.dispose(); } catch { /* ignore */ }
      this.assetManager = null;
    }
    if (this.sceneRenderer) {
      try { this.sceneRenderer.dispose(); } catch { /* ignore */ }
      this.sceneRenderer = null;
    }
    this.skeleton = null;
    this.state = null;
    this.activeAnimation = null;
    this.activeSkin = null;
    if (this.gl) {
      this.gl.clearColor(0, 0, 0, 0);
      this.gl.clear(this.gl.COLOR_BUFFER_BIT);
    }
  }

  resetView() {
    this.zoom = 1;
    this.offsetX = 0;
    this.offsetY = 0;
    if (this.callbacks.onZoomChange) {
      this.callbacks.onZoomChange(this.zoom);
    }
  }

  getInspectorData() {
    if (!this.skeleton) {
      return { animations: [], skins: [], slots: [] };
    }
    const data = this.skeleton.data;
    const animations = (data.animations || []).map((a, index) => ({
      index,
      name: a.name,
      duration: a.duration || 0,
    }));
    const skins = (data.skins || []).map((s, index) => ({
      index,
      name: s.name,
    }));
    const slots = (this.skeleton.slots || []).map((slot, index) => ({
      index,
      name: slot.data.name,
      alpha: slot.color.a,
    }));
    return { animations, skins, slots };
  }

  playAnimation(name) {
    if (!this.state) return;
    this.activeAnimation = name;
    this.state.setAnimation(0, name, this.loop);
  }

  setSkin(name) {
    if (!this.skeleton) return;
    this.activeSkin = name;
    this.skeleton.setSkinByName(name);
    this.skeleton.setSlotsToSetupPose();
  }

  setSlotAlpha(index, alpha) {
    if (!this.skeleton || !this.skeleton.slots[index]) return;
    this.skeleton.slots[index].color.a = alpha;
  }

  resetAllSlots() {
    if (!this.skeleton) return;
    this.skeleton.slots.forEach((s) => {
      s.color.a = s.data.color ? s.data.color.a : 1;
    });
  }

  setPaused(paused) {
    this.paused = Boolean(paused);
  }

  setLoop(loop) {
    this.loop = Boolean(loop);
    if (this.activeAnimation && this.state) {
      const entry = this.state.getCurrent(0);
      if (entry) entry.loop = this.loop;
    }
  }

  setSpeed(speed) {
    this.speed = Math.max(0.1, Math.min(3, Number(speed) || 1));
  }

  _startLoop() {
    const render = () => {
      if (!this.skeleton || !this.sceneRenderer || !this.gl) return;
      const now = performance.now() / 1000;
      const delta = Math.min(now - this.lastFrameTime, 0.1);
      this.lastFrameTime = now;

      // FPS reporting
      this.fpsAccum += delta;
      this.fpsFrames += 1;
      if (this.fpsAccum >= 0.35) {
        const fps = this.fpsFrames / this.fpsAccum;
        this.fpsAccum = 0;
        this.fpsFrames = 0;
        if (this.callbacks.onTick) this.callbacks.onTick(fps);
      }

      if (!this.paused) {
        const dt = delta * this.speed;
        this.state.update(dt);
        this.state.apply(this.skeleton);
        if (typeof this.skeleton.update === 'function') {
          this.skeleton.update(dt);
        }
        if (this.spine.Physics) {
          this.skeleton.updateWorldTransform(this.spine.Physics.update);
        } else {
          this.skeleton.updateWorldTransform();
        }
      }

      // Report animation progress
      if (this.callbacks.onAnimationProgress && this.activeAnimation) {
        const track = this.state.getCurrent(0);
        if (track && track.animation && track.animation.duration > 0) {
          const progress = (track.animationTime % track.animation.duration) / track.animation.duration;
          this.callbacks.onAnimationProgress(this.activeAnimation, progress);
        }
      }

      // Camera fit
      const cam = this.sceneRenderer.camera;
      const w = this.canvas.width;
      const h = this.canvas.height;
      const fitZoom = Math.max(
        (this.bounds.width * 1.32) / Math.max(w, 1),
        (this.bounds.height * 1.28) / Math.max(h, 1)
      );
      cam.viewportWidth = w;
      cam.viewportHeight = h;
      cam.zoom = fitZoom / this.zoom;
      const centerX = this.bounds.x + this.bounds.width / 2;
      const centerY = this.bounds.y + this.bounds.height / 2;
      cam.position.x = centerX - this.offsetX * cam.zoom * this.options.renderScale;
      cam.position.y = centerY + this.offsetY * cam.zoom * this.options.renderScale;
      cam.update();

      this.gl.clearColor(0, 0, 0, 0);
      this.gl.clear(this.gl.COLOR_BUFFER_BIT);

      this.sceneRenderer.begin();
      this.sceneRenderer.drawSkeleton(this.skeleton, this.options.pma);
      if (this.options.showDebug) {
        this.sceneRenderer.drawSkeletonDebug(this.skeleton, this.options.pma);
      }
      this.sceneRenderer.end();

      this.rafId = requestAnimationFrame(render);
    };
    this.rafId = requestAnimationFrame(render);
  }

  _bindEvents() {
    this.canvas.addEventListener('pointerdown', (e) => {
      if (!this.skeleton || e.button !== 0 || !this.options.modelDrag) return;
      this.isDragging = true;
      this.dragStart = { x: e.clientX, y: e.clientY, ox: this.offsetX, oy: this.offsetY };
      this.canvas.setPointerCapture(e.pointerId);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.isDragging || !this.options.modelDrag) return;
      this.offsetX = this.dragStart.ox + (e.clientX - this.dragStart.x);
      this.offsetY = this.dragStart.oy + (e.clientY - this.dragStart.y);
    });

    this.canvas.addEventListener('pointerup', (e) => {
      this.isDragging = false;
      if (this.canvas.hasPointerCapture(e.pointerId)) {
        this.canvas.releasePointerCapture(e.pointerId);
      }
    });

    this.canvas.addEventListener('wheel', (e) => {
      if (!this.skeleton) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      this.zoom = Math.min(6, Math.max(0.2, this.zoom * factor));
      if (this.callbacks.onZoomChange) {
        this.callbacks.onZoomChange(this.zoom);
      }
    }, { passive: false });

    this.canvas.addEventListener('dblclick', () => {
      if (this.skeleton) this.resetView();
    });
  }

  capturePng(bgStyle) {
    if (!this.skeleton) return null;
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

window.SpineEngine = SpineEngine;
