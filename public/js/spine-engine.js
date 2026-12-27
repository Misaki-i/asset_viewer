class SpineEngine {
  constructor(canvas, stageEl, callbacks = {}) {
    this.canvas = canvas;
    this.stageEl = stageEl;
    this.callbacks = callbacks;

    this.runtimes = {};
    this.spine = null;
    this.gl = null;
    this.sceneRenderer = null;
    this.hasPmaBatchShader = false;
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
      maxZoom: 10,
      zoomSpeed: 4,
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
    const ver = ['3.8', '4.0', '4.1', '4.2'].includes(minorVersion) ? minorVersion : '4.2';
    if (this.runtimes[ver]) {
      // Restore active global `spine` reference (required by Spine 3.8 internal globals)
      window.spine = this.runtimes[ver];
      return this.runtimes[ver];
    }

    const src = `/vendor/spine/spine-webgl-${ver}.js`;
    // Isolate global `window.spine` so loading 3.8 vs 4.x never mutates a previously cached runtime
    window.spine = undefined;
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
    if (this.sceneRenderer && this.spine) {
      const webglNs = this.spine.webgl || this.spine;
      this.sceneRenderer.resize(webglNs.ResizeMode.Expand);
    }
  }

  async _detectSpineMinor(modelDesc) {
    const declaredMinor = modelDesc.spineMinor?.match(/^[34]\.\d+/)?.[0];
    if (!modelDesc.spineVersionAuto && declaredMinor) {
      return declaredMinor;
    }
    try {
      const res = await fetch(modelDesc.entryUrl);
      if (!res.ok) return declaredMinor || '4.2';
      if (modelDesc.isBinary) {
        const buf = await res.arrayBuffer();
        const bytes = new Uint8Array(buf, 0, Math.min(buf.byteLength, 128));
        let text = '';
        for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
        const m = text.match(/([34]\.\d+)\.\d+/) || text.match(/([34]\.\d+)/);
        if (m) return m[1];
      } else {
        const text = await res.text();
        const m = text.slice(0, 1024).match(/"spine"\s*:\s*"([34]\.\d+)/);
        if (m) return m[1];
      }
    } catch {
      // fallback
    }
    return declaredMinor || '4.2';
  }

  async load(modelDesc, onAtlasPma) {
    this.unload();
    this.canvas.hidden = false;

    const detectedMinor = await this._detectSpineMinor(modelDesc);
    modelDesc.spineMinor = detectedMinor;
    if (modelDesc.spineVersionAuto) {
      modelDesc.format = `Spine ${detectedMinor}`;
    }

    const spineLib = await this._ensureRuntime(detectedMinor);
    const webglNs = spineLib.webgl || spineLib;
    this.spine = spineLib;
    window.spine = spineLib;

    const context = new webglNs.ManagedWebGLRenderingContext(this.canvas, {
      alpha: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
    });
    this.gl = context.gl;
    this.sceneRenderer = new webglNs.SceneRenderer(this.canvas, context);
    this.hasPmaBatchShader = this._usePmaBatchShader(webglNs, context);
    this.assetManager = new webglNs.AssetManager(context);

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
        if (performance.now() - start > 120000) {
          reject(new Error('Spine 资源加载超时（请检查网络或重试）'));
          return;
        }
        requestAnimationFrame(poll);
      };
      poll();
    });

    const getAsset = (url) => (
      typeof this.assetManager.require === 'function'
        ? this.assetManager.require(url)
        : this.assetManager.get(url)
    );

    const pageMetadata = await this._readAtlasPageMetadata(atlasUrl);
    const atlas = getAsset(atlasUrl);
    this._normalizeAtlasPages(atlas, pageMetadata);
    onAtlasPma?.(this._detectAtlasPma(atlas, pageMetadata));
    if (detectedMinor === '3.8') {
      // The 3.8 atlas parser trims region names, while skeleton attachment paths may retain whitespace.
      const findRegion = atlas.findRegion.bind(atlas);
      atlas.findRegion = (name) => findRegion(name) ?? findRegion(name.trim());
    }
    const atlasLoader = new spineLib.AtlasAttachmentLoader(atlas);
    const parser = isBinary ? new spineLib.SkeletonBinary(atlasLoader) : new spineLib.SkeletonJson(atlasLoader);
    const skeletonAsset = getAsset(entryUrl);
    const skeletonData = detectedMinor === '3.8'
      ? parser.readSkeletonData(skeletonAsset, true)
      : parser.readSkeletonData(skeletonAsset);

    const skeleton = new spineLib.Skeleton(skeletonData);
    const initialSkin = skeletonData.skins.find((skin) => skin.name !== 'default') || skeletonData.defaultSkin;
    if (initialSkin) skeleton.setSkin(initialSkin);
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

    this.activeSkin = skeleton.skin?.name ?? 'default';
    this.resetView();

    this.lastFrameTime = performance.now() / 1000;
    this._startLoop();

    return this.getInspectorData();
  }

  /**
   * Read each page's declared size and alpha mode from the raw `.atlas` text.
   * Necessary for Spine 3.8 because `TextureAtlas.load()` overwrites `page.width`/`page.height`
   * with the actual PNG image dimensions before we can compare them.
   */
  async _readAtlasPageMetadata(atlasUrl) {
    const map = new Map();
    try {
      const res = await fetch(atlasUrl);
      if (!res.ok) return map;
      const text = await res.text();
      const lines = text.split(/\r?\n/);
      let currentPage = null;
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) {
          currentPage = null;
          continue;
        }
        if (!currentPage && /\.(png|webp|jpg|jpeg)$/i.test(line)) {
          currentPage = {};
          map.set(line, currentPage);
          continue;
        }
        if (currentPage) {
          const size = line.match(/^size\s*:\s*(\d+)\s*,\s*(\d+)$/i);
          const pma = line.match(/^pma\s*:\s*(true|false)$/i);
          if (size) {
            currentPage.width = Number(size[1]);
            currentPage.height = Number(size[2]);
          }
          if (pma) currentPage.pma = pma[1].toLowerCase() === 'true';
          if (!line.includes(':')) currentPage = null;
        }
      }
    } catch {
      // fallback to runtime page.width/page.height
    }
    return map;
  }

  _detectAtlasPma(atlas, pageMetadata) {
    const pages = atlas?.pages || [];
    const declaredModes = new Set(pages.map((page) => pageMetadata.get(page.name)?.pma));
    declaredModes.delete(undefined);
    if (declaredModes.size === 1) return declaredModes.values().next().value;
    if (declaredModes.size > 1) return null;

    let translucent = 0;
    let brighterThanAlpha = 0;
    for (const page of pages) {
      const sample = this._sampleAtlasAlpha(page.texture?.getImage?.());
      if (!sample) continue;
      translucent += sample.translucent;
      brighterThanAlpha += sample.brighterThanAlpha;
    }
    // Premultiplied color channels cannot exceed alpha in a straight read of the source bytes.
    // Pool the evidence across pages so darker pages do not veto a clear straight-alpha signal.
    return brighterThanAlpha >= 24 && brighterThanAlpha / translucent >= 0.25 ? false : null;
  }

  _sampleAtlasAlpha(image) {
    if (!image?.width || !image?.height) return null;
    try {
      const sample = document.createElement('canvas');
      sample.width = Math.min(image.width, 256);
      sample.height = Math.min(image.height, 256);
      const ctx = sample.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(image, 0, 0, sample.width, sample.height);
      const { data } = ctx.getImageData(0, 0, sample.width, sample.height);
      let translucent = 0;
      let brighterThanAlpha = 0;
      for (let i = 0; i < data.length; i += 4) {
        const alpha = data[i + 3];
        if (alpha < 16 || alpha > 235) continue;
        translucent++;
        if (Math.max(data[i], data[i + 1], data[i + 2]) > alpha + 32) brighterThanAlpha++;
      }
      return { translucent, brighterThanAlpha };
    } catch {
      return null;
    }
  }

  _usePmaBatchShader(webglNs, context) {
    const shader = this.sceneRenderer.batcherShader;
    const fragment = shader?.getFragmentSource?.();
    const sampler = 'uniform sampler2D u_texture;';
    const sample = 'vec4 texColor = texture2D(u_texture, v_texCoords);';
    if (!fragment?.includes(sampler) || !fragment.includes(sample)) return false;

    // Multiply and screen require premultiplied RGB even for straight-alpha textures.
    const pmaFragment = fragment
      .replace(sampler, `${sampler}\nuniform bool u_straightAlpha;`)
      .replace(sample, `${sample}\nif (u_straightAlpha) texColor.rgb *= texColor.a;`);
    this.sceneRenderer.batcherShader = new webglNs.Shader(context, shader.getVertexShaderSource(), pmaFragment);
    shader.dispose();
    return true;
  }

  /**
   * Fix UV distortion when a mobile/Unity texture PNG was downscaled relative to the
   * `size:` declared in the `.atlas` file (e.g. atlas declares 4096x2048 while PNG is 2048x1024),
   * and also fix `u2`/`v2` for 270-degree rotated regions in Spine 3.8 / 4.1.
   */
  _normalizeAtlasPages(atlas, declaredSizes = null) {
    if (!atlas || !Array.isArray(atlas.pages) || !Array.isArray(atlas.regions)) return;
    for (const page of atlas.pages) {
      const img = page.texture && typeof page.texture.getImage === 'function' ? page.texture.getImage() : null;
      const declared = declaredSizes && declaredSizes.get(page.name);
      const origW = (declared && declared.width) || page.width;
      const origH = (declared && declared.height) || page.height;
      if (!img || !img.width || !img.height || !origW || !origH) continue;

      const sx = img.width / origW;
      const sy = img.height / origH;
      const needsRescale = Math.abs(sx - 1) > 0.001 || Math.abs(sy - 1) > 0.001;

      if (needsRescale) {
        page.width = img.width;
        page.height = img.height;
      }

      for (const region of atlas.regions) {
        if (region.page !== page) continue;
        const deg = typeof region.degrees === 'number' ? region.degrees : (region.rotate ? 90 : 0);
        const rotated = deg === 90 || deg === 270;

        if (needsRescale) {
          region.x *= sx;
          region.y *= sy;
          if (rotated) {
            region.width *= sy;
            region.originalWidth *= sy;
            region.offsetX *= sy;
            region.height *= sx;
            region.originalHeight *= sx;
            region.offsetY *= sx;
          } else {
            region.width *= sx;
            region.originalWidth *= sx;
            region.offsetX *= sx;
            region.height *= sy;
            region.originalHeight *= sy;
            region.offsetY *= sy;
          }
        }

        if (needsRescale || deg === 270) {
          region.u = region.x / page.width;
          region.v = region.y / page.height;
          region.u2 = (region.x + (rotated ? region.height : region.width)) / page.width;
          region.v2 = (region.y + (rotated ? region.width : region.height)) / page.height;
        }
      }
    }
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
    this.hasPmaBatchShader = false;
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
      if (this.hasPmaBatchShader) {
        this.sceneRenderer.batcherShader.setUniformi('u_straightAlpha', this.options.pma ? 0 : 1);
      }
      const renderPma = this.hasPmaBatchShader || this.options.pma;
      this.sceneRenderer.drawSkeleton(this.skeleton, renderPma);
      if (this.options.showDebug) {
        this.sceneRenderer.drawSkeletonDebug(this.skeleton, renderPma);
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
