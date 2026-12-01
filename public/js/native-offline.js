/* Android's asynchronous local API & Scheme C mobile UI controller.
   Desktop/browser behavior is completely unchanged. */
(() => {
  if (!window.AssetViewerAndroid) return;
  const native = window.AssetViewerAndroid;
  const pending = new Map();
  let sequence = 0;
  const originalFetch = window.fetch.bind(window);

  const svg = {
    plus: '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><path d="M10 4v12M4 10h12"/></svg>',
    settings: '<svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="2.6"/><path d="M16.2 12.2a1.3 1.3 0 00.26 1.43l.05.05a1.55 1.55 0 11-2.2 2.2l-.05-.05a1.3 1.3 0 00-1.43-.26 1.3 1.3 0 00-.78 1.18v.14a1.55 1.55 0 01-3.1 0v-.08a1.3 1.3 0 00-.84-1.18 1.3 1.3 0 00-1.43.26l-.05.05a1.55 1.55 0 11-2.2-2.2l.05-.05a1.3 1.3 0 00.26-1.43 1.3 1.3 0 00-1.18-.78H3.4a1.55 1.55 0 010-3.1h.08a1.3 1.3 0 001.18-.84 1.3 1.3 0 00-.26-1.43l-.05-.05a1.55 1.55 0 112.2-2.2l.05.05a1.3 1.3 0 001.43.26h.06a1.3 1.3 0 00.78-1.18V3.4a1.55 1.55 0 013.1 0v.08a1.3 1.3 0 00.78 1.18 1.3 1.3 0 001.43-.26l.05-.05a1.55 1.55 0 112.2 2.2l-.05.05a1.3 1.3 0 00-.26 1.43v.06a1.3 1.3 0 001.18.78h.14a1.55 1.55 0 010 3.1h-.08a1.3 1.3 0 00-1.18.78z"/></svg>',
    back: '<svg viewBox="0 0 20 20" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12.5 4.5L7 10l5.5 5.5"/></svg>',
    fullscreen: '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7.5V4h3.5M12.5 4H16v3.5M16 12.5V16h-3.5M7.5 16H4v-3.5"/></svg>',
    exitFs: '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M7.5 4v3.5H4M16 7.5h-3.5V4M12.5 16v-3.5H16M4 12.5h3.5V16"/></svg>',
    star: '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M10 3l2.1 4.4 4.9.7-3.5 3.4.8 4.8L10 14l-4.3 2.3.8-4.8L3 8.1l4.9-.7L10 3z"/></svg>',
    motion: '<svg viewBox="0 0 20 20" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="4.5" r="1.8"/><path d="M6.5 9.2l3.5-1.2 3.5 1.2M10 8v4.5l-2.5 3.5M10 12.5l2.5 3.5"/></svg>',
    smile: '<svg viewBox="0 0 20 20" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10" cy="10" r="7"/><circle cx="7.5" cy="8.5" r="0.8" fill="currentColor"/><circle cx="12.5" cy="8.5" r="0.8" fill="currentColor"/><path d="M7 12.2c.8 1.2 2 1.8 3 1.8s2.2-.6 3-1.8"/></svg>',
    bg: '<svg viewBox="0 0 20 20" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="14" height="12" rx="2.5"/><circle cx="7.5" cy="8.5" r="1.3"/><path d="M4.5 14l3.5-3.5 2.5 2.5 2-2 3 3"/></svg>',
    camera: '<svg viewBox="0 0 20 20" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6.5A1.5 1.5 0 015.5 5H7l1.2-1.5h3.6L13 5h1.5A1.5 1.5 0 0116 6.5v8a1.5 1.5 0 01-1.5 1.5h-9A1.5 1.5 0 014 14.5v-8z"/><circle cx="10" cy="10.5" r="2.5"/></svg>',
    sliders: '<svg viewBox="0 0 20 20" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 6h12M4 10h12M4 14h12"/><circle cx="7" cy="6" r="1.6" fill="currentColor"/><circle cx="13" cy="10" r="1.6" fill="currentColor"/><circle cx="9" cy="14" r="1.6" fill="currentColor"/></svg>',
    folder: '<svg viewBox="0 0 20 20" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6a2 2 0 012-2h3.5l1.5 2H15a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2V6z"/></svg>',
    file: '<svg viewBox="0 0 20 20" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h5l4 4v9a1 1 0 01-1 1H6a1 1 0 01-1-1V4a1 1 0 011-1z"/><path d="M11 3v4h4"/></svg>',
  };

  let lastSync = { model: null, engine: null, inspector: null, bg: 'mist', favorited: false };
  let activeDockTab = '';
  let uiRefs = null;

  function resizeAfterPaint() {
    requestAnimationFrame(() => {
      window.dispatchEvent(new Event('resize'));
      window.NativeOffline.stageActions?.resizeEngines?.();
      setTimeout(() => {
        window.dispatchEvent(new Event('resize'));
        window.NativeOffline.stageActions?.resizeEngines?.();
      }, 90);
    });
  }

  function setSheet(name) {
    const next = name || '';
    if (next) document.body.dataset.androidSheet = next;
    else delete document.body.dataset.androidSheet;
    if (!next) activeDockTab = '';
    updateDockActive();
  }

  function setFullscreen(enabled) {
    const next = Boolean(enabled);
    if (next) setSheet('');
    document.body.classList.toggle('android-fullscreen', next);
    document.body.classList.toggle('web-fullscreen', next);
    if (uiRefs?.fsExit) uiRefs.fsExit.hidden = !next;
    try {
      if (typeof native.setFullscreen === 'function') native.setFullscreen(next);
    } catch { /* ignore */ }
    resizeAfterPaint();
  }

  function setPanel(panel) {
    const next = panel === 'stage' ? 'stage' : 'library';
    if (next !== 'stage') {
      if (document.body.classList.contains('android-fullscreen')) setFullscreen(false);
      setSheet('');
    }
    document.body.dataset.mobilePanel = next;
    uiRefs?.compatNav?.querySelectorAll('button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.panel === next);
    });
    resizeAfterPaint();
  }

  function openImportSheet(open) {
    if (!uiRefs?.importBackdrop) return;
    uiRefs.importBackdrop.hidden = !open;
  }

  function updateDockActive() {
    if (!uiRefs?.dock) return;
    const sheet = document.body.dataset.androidSheet || '';
    uiRefs.dock.querySelectorAll('[data-dock]').forEach((btn) => {
      const key = btn.dataset.dock;
      const isActive = (sheet === 'tools' && key === 'tools') || (sheet === 'inspector' && key === activeDockTab);
      btn.classList.toggle('active', isActive);
    });
  }

  let quickMotionSig = '';
  function renderQuickMotions(detail) {
    if (!uiRefs?.motionStrip) return;
    const strip = uiRefs.motionStrip;
    if (!detail?.model || !detail?.inspector) {
      quickMotionSig = '';
      strip.innerHTML = '';
      strip.hidden = true;
      return;
    }
    const items = detail.engine === 'spine'
      ? (detail.inspector.animations || []).map((a) => ({
          key: a.name,
          label: a.name,
          active: detail.activeAnimation === a.name,
          onClick: () => window.NativeOffline.stageActions?.playSpineAnimation?.(a.name),
        }))
      : (detail.inspector.motions || []).map((m) => ({
          key: m.key,
          label: m.name,
          active: detail.activeMotionKey === m.key,
          onClick: () => window.NativeOffline.stageActions?.playLive2DMotion?.(m.group, m.index),
        }));

    if (!items.length) {
      quickMotionSig = '';
      strip.innerHTML = '';
      strip.hidden = true;
      return;
    }
    strip.hidden = false;
    const shown = items.slice(0, 60);
    const sig = `${detail.model.id}:${detail.engine}:${shown.map((x) => x.key).join('|')}`;
    if (sig === quickMotionSig && strip.children.length === shown.length) {
      Array.from(strip.children).forEach((chip, i) => {
        chip.classList.toggle('active', Boolean(shown[i]?.active));
      });
      return;
    }
    quickMotionSig = sig;
    strip.innerHTML = '';
    shown.forEach((item) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `android-motion-chip${item.active ? ' active' : ''}`;
      chip.textContent = item.label;
      chip.addEventListener('click', item.onClick);
      strip.appendChild(chip);
    });
  }

  function syncToolsSheet(detail) {
    if (!uiRefs?.toolsSheet) return;
    const bg = detail.bg || 'mist';
    uiRefs.toolsSheet.querySelectorAll('[data-bg]').forEach((tile) => {
      tile.classList.toggle('active', tile.dataset.bg === bg);
    });
    const pmaRow = uiRefs.toolsSheet.querySelector('[data-tool-row="pma"]');
    if (pmaRow) pmaRow.hidden = detail.engine !== 'spine';
    const syncCheck = (id, checked) => {
      const el = document.getElementById(id);
      if (el) el.checked = Boolean(checked);
    };
    syncCheck('android-tool-follow', detail.mouseFollow);
    syncCheck('android-tool-life', detail.breathing || detail.blinking);
    syncCheck('android-tool-hitbox', detail.showHitboxes);
    syncCheck('android-tool-pma', detail.pma);
    syncCheck('android-tool-dark', detail.theme === 'dark');
  }

  function syncStageOverlay(detail) {
    lastSync = { ...lastSync, ...detail };
    if (!uiRefs) return;
    const model = detail.model;
    uiRefs.stageTitle.textContent = model ? model.name : '预览舞台';
    uiRefs.stageBadge.textContent = model ? (model.format || model.engine || '') : '';
    uiRefs.stageBadge.hidden = !model || !uiRefs.stageBadge.textContent;
    uiRefs.favBtn.hidden = !model;
    uiRefs.favBtn.classList.toggle('favorited', Boolean(detail.favorited));
    uiRefs.fsBtn.hidden = !model;
    uiRefs.dock.hidden = !model;
    const exprLabel = uiRefs.dock.querySelector('[data-dock="expressions"] span');
    if (exprLabel) exprLabel.textContent = detail.engine === 'spine' ? '皮肤' : '表情';
    const moreLabel = uiRefs.dock.querySelector('[data-dock="more"] span');
    if (moreLabel) moreLabel.textContent = detail.engine === 'spine' ? '插槽' : '参数';
    renderQuickMotions(detail);
    syncToolsSheet(detail);
    if (!model && document.body.dataset.androidSheet === 'inspector') setSheet('');
  }

  window.NativeOffline = {
    backgroundDownloads: typeof native.backgroundDownloads === 'function' && native.backgroundDownloads(),
    stageActions: null,
    resolve(id, reply) {
      const request = pending.get(id);
      if (!request) return;
      pending.delete(id);
      clearTimeout(request.timer);
      request.resolve(new Response(JSON.stringify(reply.body), {
        status: reply.status,
        headers: { 'Content-Type': 'application/json' },
      }));
    },
    pick: (directory = false) => native.pick(directory),
    savePng: (name, data) => native.savePng(name, data),
    setPanel,
    setSheet,
    setFullscreen,
    openImportSheet,
    handleBack() {
      if (uiRefs?.importBackdrop && !uiRefs.importBackdrop.hidden) {
        openImportSheet(false);
        return true;
      }
      const modal = document.querySelector('.modal-backdrop:not([hidden])');
      if (modal) {
        document.activeElement?.blur();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        return true;
      }
      if (document.body.classList.contains('android-fullscreen')) {
        setFullscreen(false);
        return true;
      }
      if (document.body.dataset.androidSheet) {
        setSheet('');
        return true;
      }
      if (document.body.dataset.mobilePanel !== 'library') {
        setPanel('library');
        return true;
      }
      return false;
    },
    bindGestures(canvas, engine) {
      const points = new Map();
      let previous = null;
      const measure = () => {
        const [a, b] = [...points.values()];
        return { distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      };
      canvas.addEventListener('pointerdown', (event) => {
        if (event.pointerType !== 'touch') return;
        points.set(event.pointerId, { x: event.clientX, y: event.clientY });
        canvas.setPointerCapture(event.pointerId);
        if (points.size >= 2) {
          previous = measure(); engine.isDragging = false; engine.dragMoved = true;
          event.preventDefault(); event.stopImmediatePropagation();
        }
      }, true);
      canvas.addEventListener('pointermove', (event) => {
        if (!points.has(event.pointerId)) return;
        points.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (points.size < 2 || !previous) return;
        event.preventDefault(); event.stopImmediatePropagation();
        const current = measure();
        if (engine.model || engine.skeleton) {
          const next = Math.max(0.15, Math.min(engine.options.maxZoom || 10, engine.zoom * current.distance / previous.distance));
          const ratio = next / engine.zoom;
          const rect = canvas.getBoundingClientRect();
          const x = previous.x - rect.left - rect.width / 2;
          const y = previous.y - rect.top - rect.height / 2;
          engine.offsetX = x - (x - engine.offsetX) * ratio + current.x - previous.x;
          engine.offsetY = y - (y - engine.offsetY) * ratio + current.y - previous.y;
          engine.zoom = next;
          engine._applyTransform?.();
        }
        previous = current;
      }, true);
      const end = (event) => {
        const pinching = points.size >= 2 || previous;
        points.delete(event.pointerId);
        if (pinching) {
          engine.isDragging = false; engine.dragMoved = true;
          event.preventDefault(); event.stopImmediatePropagation();
          if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
        }
        if (points.size < 2) previous = null;
        if (event.type === 'pointercancel') engine.isDragging = false;
      };
      canvas.addEventListener('pointerup', end, true);
      canvas.addEventListener('pointercancel', end, true);
    },
  };

  window.fetch = async (input, options = {}) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href);
    if (url.origin !== location.origin) throw new Error('离线版不连接远程服务，请导入本地模型。');
    if (!url.pathname.startsWith('/api/')) return originalFetch(input, options);
    const method = options.method || input.method || 'GET';
    const body = options.body || (input instanceof Request && !['GET', 'HEAD'].includes(method.toUpperCase()) ? await input.clone().text() : '');
    return new Promise((resolve, reject) => {
      const id = String(++sequence);
      const timeout = url.pathname.endsWith('/prefetch') ? 6 * 60 * 60 * 1000 : url.pathname.includes('/github/') ? 30 * 60 * 1000 : 120000;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('操作超时，请检查网络后重试。')); }, timeout);
      pending.set(id, { resolve, timer });
      try { native.request(id, url.pathname + url.search, method.toUpperCase(), body); }
      catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
    });
  };

  document.documentElement.classList.add('android-offline');
  // Capture clicks before the desktop file-input handlers.
  document.addEventListener('click', (event) => {
    const picker = event.target.closest('#btn-pick-folder, #btn-pick-files, #btn-empty-pick, #dropzone');
    if (picker) {
      event.preventDefault(); event.stopImmediatePropagation();
      native.pick(picker.id === 'btn-pick-folder');
    }
  }, true);

  window.addEventListener('android-stage-sync', ({ detail }) => syncStageOverlay(detail || {}));

  window.addEventListener('DOMContentLoaded', () => {
    // Hidden compatibility nav so existing hooks/tests calling .android-nav [data-panel=...] keep working seamlessly
    const compatNav = document.createElement('nav');
    compatNav.className = 'android-nav';
    compatNav.innerHTML = '<button type="button" data-panel="stage">预览</button><button type="button" data-panel="library" class="active">模型画廊</button><button type="button" data-panel="inspector">动作 / 参数</button>';
    document.body.appendChild(compatNav);
    compatNav.addEventListener('click', (event) => {
      const button = event.target.closest('[data-panel]');
      if (!button) return;
      const target = button.dataset.panel;
      if (target === 'inspector') {
        if (!document.getElementById('inspector-dock').hidden) {
          setPanel('stage');
          activeDockTab = 'motions';
          setSheet('inspector');
        } else {
          setPanel('library');
        }
        return;
      }
      setPanel(target);
    });

    // 1. Gallery Header (Scheme C Left Phone)
    const sidebar = document.getElementById('sidebar');
    const galleryHeader = document.createElement('header');
    galleryHeader.className = 'android-gallery-header';
    galleryHeader.id = 'android-gallery-header';
    galleryHeader.innerHTML = `
      <h1 class="android-gallery-title">模型画廊</h1>
      <button type="button" class="android-pill-btn primary" id="android-btn-import">${svg.plus}<span>导入</span></button>
      <button type="button" class="android-pill-btn" id="android-btn-github">GitHub</button>
      <button type="button" class="android-pill-btn icon-only" id="android-btn-gallery-settings" aria-label="设置" title="设置">${svg.settings}</button>
    `;
    sidebar.prepend(galleryHeader);

    // 2. Import Choice Sheet
    const importBackdrop = document.createElement('div');
    importBackdrop.className = 'android-import-backdrop';
    importBackdrop.id = 'android-import-backdrop';
    importBackdrop.hidden = true;
    importBackdrop.innerHTML = `
      <div class="android-import-sheet" role="dialog" aria-modal="true">
        <div class="android-sheet-handle"></div>
        <div class="android-sheet-title-row">
          <span class="android-sheet-title">导入本机模型</span>
          <button type="button" class="android-sheet-close" id="android-import-close" aria-label="关闭">×</button>
        </div>
        <button type="button" class="android-import-option" id="android-import-files">
          ${svg.file}
          <span><strong>选择文件或 ZIP 压缩包</strong><small>支持 .zip 或直接多选模型文件</small></span>
        </button>
        <button type="button" class="android-import-option" id="android-import-folder">
          ${svg.folder}
          <span><strong>选择整个模型目录</strong><small>递归导入完整文件夹（支持大容量模型包）</small></span>
        </button>
      </div>
    `;
    document.body.appendChild(importBackdrop);

    // 2b. Global Import Progress Overlay (always visible over Gallery & Stage)
    const importProgress = document.createElement('div');
    importProgress.className = 'android-import-progress-backdrop';
    importProgress.id = 'android-import-progress';
    importProgress.hidden = true;
    importProgress.innerHTML = `
      <div class="android-import-progress-card" role="status" aria-live="polite">
        <div class="spinner"></div>
        <h4 class="android-import-progress-title" id="android-import-title">正在导入模型到离线库…</h4>
        <div class="android-import-progress-stats" id="android-import-stats">正在准备读取文件…</div>
        <div class="android-import-progress-track"><div class="android-import-progress-bar"></div></div>
        <div class="android-import-progress-file" id="android-import-file">请保持应用在前台</div>
      </div>
    `;
    document.body.appendChild(importProgress);

    const fmtSize = (bytes) => {
      const n = Number(bytes) || 0;
      if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
      if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
      if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
      return `${n} B`;
    };
    const showImportProgress = (title, stats, fileText) => {
      importProgress.hidden = false;
      document.getElementById('android-import-title').textContent = title;
      document.getElementById('android-import-stats').textContent = stats;
      document.getElementById('android-import-file').textContent = fileText || '请保持应用在前台';
      const importBtn = document.getElementById('android-btn-import');
      if (importBtn) importBtn.disabled = true;
    };
    const hideImportProgress = () => {
      importProgress.hidden = true;
      const importBtn = document.getElementById('android-btn-import');
      if (importBtn) importBtn.disabled = false;
    };
    window.addEventListener('offline-import-start', () => {
      openImportSheet(false);
      showImportProgress('正在导入本机模型…', '准备读取文件…', '请保持应用在前台');
    });
    window.addEventListener('offline-import-progress', ({ detail }) => {
      const d = detail || {};
      const files = d.files || 0;
      const bytesText = fmtSize(d.bytes || 0);
      if (d.phase === 'scanning') {
        showImportProgress('正在扫描识别模型…', `已复制 ${files} 个文件 · ${bytesText}`, '正在解析 Live2D / Spine 结构…');
      } else if (d.phase === 'saving') {
        showImportProgress('正在写入离线模型库…', `发现 ${d.models || 0} 个模型 · ${bytesText}`, '即将完成…');
      } else {
        const title = d.phase === 'extracting' ? '正在解压并导入文件…' : '正在复制模型目录…';
        showImportProgress(title, `已处理 ${files} 个文件 · ${bytesText}`, d.file || '正在读取…');
      }
    });
    window.addEventListener('offline-import-done', () => hideImportProgress());

    // 3. Stage Overlay Header, Fullscreen Exit Pill, Quick-Motion Strip & Floating Bottom Pill Dock
    const stageCard = document.getElementById('stage-card');
    const stageHeader = document.createElement('div');
    stageHeader.className = 'android-stage-header';
    stageHeader.id = 'android-stage-header';
    stageHeader.innerHTML = `
      <button type="button" class="android-circle-btn" id="android-btn-back" aria-label="返回画廊" title="返回画廊">${svg.back}</button>
      <div class="android-stage-title-wrap">
        <span class="android-stage-title" id="android-stage-title">预览舞台</span>
        <span class="android-stage-badge" id="android-stage-badge" hidden></span>
      </div>
      <button type="button" class="android-circle-btn" id="android-btn-fullscreen" aria-label="全屏预览" title="全屏预览" hidden>${svg.fullscreen}</button>
      <button type="button" class="android-circle-btn" id="android-btn-fav" aria-label="收藏模型" title="收藏模型" hidden>${svg.star}</button>
    `;
    stageCard.appendChild(stageHeader);

    const fsExit = document.createElement('button');
    fsExit.type = 'button';
    fsExit.className = 'android-fs-exit';
    fsExit.id = 'android-fs-exit';
    fsExit.hidden = true;
    fsExit.innerHTML = `${svg.exitFs}<span>退出全屏</span>`;
    stageCard.appendChild(fsExit);

    const motionStrip = document.createElement('div');
    motionStrip.className = 'android-motion-strip';
    motionStrip.id = 'android-motion-strip';
    motionStrip.hidden = true;
    stageCard.appendChild(motionStrip);

    const dock = document.createElement('div');
    dock.className = 'android-stage-dock';
    dock.id = 'android-stage-dock';
    dock.hidden = true;
    dock.innerHTML = `
      <button type="button" class="android-dock-btn" data-dock="motions">${svg.motion}<span>动作</span></button>
      <button type="button" class="android-dock-btn" data-dock="expressions">${svg.smile}<span>表情</span></button>
      <button type="button" class="android-dock-btn" data-dock="tools">${svg.bg}<span>背景</span></button>
      <button type="button" class="android-dock-btn" data-dock="screenshot">${svg.camera}<span>截图</span></button>
      <button type="button" class="android-dock-btn" data-dock="more">${svg.sliders}<span>参数</span></button>
    `;
    stageCard.appendChild(dock);

    // 4. Add drag-handle + close bar to Half-Screen Inspector Sheet
    const inspectorDock = document.getElementById('inspector-dock');
    const inspectorSheetHead = document.createElement('div');
    inspectorSheetHead.innerHTML = `
      <div class="android-sheet-bar"><div class="android-sheet-handle"></div></div>
      <div class="android-sheet-title-row">
        <span class="android-sheet-title">模型操控</span>
        <button type="button" class="android-sheet-close" id="android-inspector-close" aria-label="收起">×</button>
      </div>
    `;
    inspectorDock.prepend(inspectorSheetHead);

    // 5. Visual Background & Stage Tools Sheet (Scheme C Right Phone)
    const toolsSheet = document.createElement('section');
    toolsSheet.className = 'android-tools-sheet';
    toolsSheet.id = 'android-tools-sheet';
    toolsSheet.innerHTML = `
      <div class="android-sheet-handle"></div>
      <div class="android-sheet-title-row" style="padding:0;">
        <span class="android-sheet-title">背景与舞台工具</span>
        <button type="button" class="android-sheet-close" id="android-tools-close" aria-label="关闭">×</button>
      </div>
      <div class="android-bg-grid">
        <button type="button" class="android-bg-tile" data-bg="mist"><span class="android-bg-swatch sw-mist"></span><span>雾蓝</span></button>
        <button type="button" class="android-bg-tile" data-bg="dark"><span class="android-bg-swatch sw-dark"></span><span>深邃夜</span></button>
        <button type="button" class="android-bg-tile" data-bg="light"><span class="android-bg-swatch sw-light"></span><span>浅色</span></button>
        <button type="button" class="android-bg-tile" data-bg="checker"><span class="android-bg-swatch sw-checker"></span><span>透明格</span></button>
        <button type="button" class="android-bg-tile" data-bg="chroma"><span class="android-bg-swatch sw-chroma"></span><span>绿幕</span></button>
      </div>
      <div class="android-tools-toggles">
        <label class="toggle-row">
          <span>眼神跟随</span>
          <input type="checkbox" id="android-tool-follow" class="switch-input" />
          <span class="switch-track"></span>
        </label>
        <label class="toggle-row">
          <span>呼吸与眨眼</span>
          <input type="checkbox" id="android-tool-life" class="switch-input" />
          <span class="switch-track"></span>
        </label>
        <label class="toggle-row">
          <span>触摸热区 / 骨骼调试</span>
          <input type="checkbox" id="android-tool-hitbox" class="switch-input" />
          <span class="switch-track"></span>
        </label>
        <label class="toggle-row" data-tool-row="pma" hidden>
          <span>PMA 预乘透明度</span>
          <input type="checkbox" id="android-tool-pma" class="switch-input" />
          <span class="switch-track"></span>
        </label>
        <label class="toggle-row">
          <span>深色外观</span>
          <input type="checkbox" id="android-tool-dark" class="switch-input" />
          <span class="switch-track"></span>
        </label>
      </div>
      <div class="android-tools-actions">
        <button type="button" class="android-tools-btn" id="android-tool-reset">重置缩放</button>
        <button type="button" class="android-tools-btn" id="android-tool-fullscreen">全屏预览</button>
        <button type="button" class="android-tools-btn" id="android-tool-thumb">设为封面</button>
        <button type="button" class="android-tools-btn" id="android-tool-settings">更多设置</button>
        <button type="button" class="android-tools-btn primary" id="android-tool-screenshot">导出 PNG 截图</button>
      </div>
    `;
    document.body.appendChild(toolsSheet);

    uiRefs = {
      compatNav,
      importBackdrop,
      stageTitle: document.getElementById('android-stage-title'),
      stageBadge: document.getElementById('android-stage-badge'),
      favBtn: document.getElementById('android-btn-fav'),
      fsBtn: document.getElementById('android-btn-fullscreen'),
      fsExit,
      motionStrip,
      dock,
      toolsSheet,
    };

    // Wire Gallery Header & Import Sheet
    document.getElementById('android-btn-import').addEventListener('click', () => openImportSheet(true));
    document.getElementById('android-btn-github').addEventListener('click', () => {
      document.getElementById('btn-open-github-inline')?.click();
    });
    document.getElementById('android-btn-gallery-settings').addEventListener('click', () => {
      document.getElementById('btn-settings')?.click();
    });
    document.getElementById('android-import-close').addEventListener('click', () => openImportSheet(false));
    importBackdrop.addEventListener('click', (event) => {
      if (event.target === importBackdrop) openImportSheet(false);
    });
    document.getElementById('android-import-files').addEventListener('click', () => {
      openImportSheet(false);
      native.pick(false);
    });
    document.getElementById('android-import-folder').addEventListener('click', () => {
      openImportSheet(false);
      native.pick(true);
    });

    // Wire Stage Header & Fullscreen
    document.getElementById('android-btn-back').addEventListener('click', () => setPanel('library'));
    document.getElementById('android-btn-fav').addEventListener('click', () => {
      document.getElementById('st-favorite')?.click();
    });
    document.getElementById('android-btn-fullscreen').addEventListener('click', () => setFullscreen(true));
    fsExit.addEventListener('click', () => setFullscreen(false));

    // Wire Bottom Pill Dock
    dock.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-dock]');
      if (!btn) return;
      const action = btn.dataset.dock;
      if (action === 'screenshot') {
        document.getElementById('st-screenshot')?.click();
        return;
      }
      if (action === 'tools') {
        setSheet(document.body.dataset.androidSheet === 'tools' ? '' : 'tools');
        return;
      }
      const isSpine = lastSync.engine === 'spine';
      const tabMap = {
        motions: isSpine ? 'animations' : 'motions',
        expressions: isSpine ? 'skins' : 'expressions',
        more: isSpine ? 'slots' : 'parameters',
      };
      const targetTab = tabMap[action];
      if (!targetTab) return;
      if (document.body.dataset.androidSheet === 'inspector' && activeDockTab === action) {
        setSheet('');
        return;
      }
      activeDockTab = action;
      window.NativeOffline.stageActions?.openInspectorTab?.(targetTab);
      setSheet('inspector');
    });

    document.getElementById('android-inspector-close').addEventListener('click', () => setSheet(''));
    document.getElementById('android-tools-close').addEventListener('click', () => setSheet(''));

    // Wire Tools Sheet controls
    toolsSheet.querySelectorAll('[data-bg]').forEach((tile) => {
      tile.addEventListener('click', () => {
        window.NativeOffline.stageActions?.setBackground?.(tile.dataset.bg);
      });
    });
    const proxyToggle = (id, targetId) => {
      document.getElementById(id).addEventListener('change', (e) => {
        const target = document.getElementById(targetId);
        if (!target) return;
        target.checked = e.target.checked;
        target.dispatchEvent(new Event('change', { bubbles: true }));
      });
    };
    proxyToggle('android-tool-follow', 'set-mouse-follow');
    proxyToggle('android-tool-hitbox', 'set-hitboxes');
    proxyToggle('android-tool-pma', 'set-spine-pma');
    document.getElementById('android-tool-life').addEventListener('change', (e) => {
      for (const tid of ['set-breathing', 'set-blinking']) {
        const el = document.getElementById(tid);
        if (el) { el.checked = e.target.checked; el.dispatchEvent(new Event('change', { bubbles: true })); }
      }
    });
    document.getElementById('android-tool-dark').addEventListener('change', (e) => {
      const currentlyDark = document.documentElement.getAttribute('data-theme') === 'dark';
      if (currentlyDark !== e.target.checked) document.getElementById('btn-theme')?.click();
    });
    document.getElementById('android-tool-reset').addEventListener('click', () => {
      document.getElementById('st-reset')?.click();
      setSheet('');
    });
    document.getElementById('android-tool-fullscreen').addEventListener('click', () => setFullscreen(true));
    document.getElementById('android-tool-thumb').addEventListener('click', () => {
      document.getElementById('st-set-thumb')?.click();
      setSheet('');
    });
    document.getElementById('android-tool-settings').addEventListener('click', () => {
      setSheet('');
      document.getElementById('btn-settings')?.click();
    });
    document.getElementById('android-tool-screenshot').addEventListener('click', () => {
      setSheet('');
      document.getElementById('st-screenshot')?.click();
    });

    // Escape key also exits fullscreen cleanly
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && document.body.classList.contains('android-fullscreen')) {
        setFullscreen(false);
      }
    });

    // Override shared translations for Android offline descriptions
    const labels = {
      zh: { viewFlat: '画廊', emptySub: '导入完整模型目录或 ZIP，即可离线预览 Live2D / Spine。', emptyLibraryBtn: '打开模型画廊', mountDirTitle: '手机离线模型库', mountDirDesc: '导入文件会复制到应用内部存储。移除模型可保留副本并在此恢复；同一导入包的全部模型移除后，勾选永久删除才会释放该包文件。卸载应用会删除离线库。' },
      en: { viewFlat: 'Gallery', emptySub: 'Import a complete model folder or ZIP to preview Live2D / Spine offline.', emptyLibraryBtn: 'Open Gallery', mountDirTitle: 'Offline model library', mountDirDesc: 'Imports are copied into app storage. Hidden models can be restored here. Shared package files are deleted only after all models in the package are removed and permanent deletion is selected. Uninstalling removes the library.' },
      ja: { viewFlat: 'ギャラリー', emptySub: 'モデル一式のフォルダーまたは ZIP を読み込むと、オフラインで表示できます。', emptyLibraryBtn: 'ギャラリーを開く', mountDirTitle: 'オフラインライブラリ', mountDirDesc: 'モデルはアプリ内にコピーされます。非表示モデルはここで復元できます。同じパッケージの全モデルを削除対象にして完全削除を選ぶと、共有ファイルを削除します。アンインストールするとライブラリも削除されます。' },
    };
    for (const [lang, values] of Object.entries(labels)) Object.assign(window.I18N[lang], values);
    const githubDescriptions = {
      zh: '公开仓库可直接连接；私有仓库请填写仅有 Contents 只读权限的 Token。Token 通过 Android Keystore 加密保存在本机，界面仅显示掩码。打开模型会下载全部引用资源供离线使用，支持 Git LFS。',
      en: 'Connect public repositories directly, or supply a token with read-only Contents access for private repositories. Tokens are encrypted with Android Keystore. Opening a model downloads all referenced assets for offline use, including Git LFS files.',
      ja: '公開リポジトリ、または Contents 読み取り権限の Token で非公開リポジトリに接続します。Token は Android Keystore で暗号化されます。モデルを開くと Git LFS を含む参照リソースをダウンロードし、オフラインで利用できます。',
    };
    for (const [lang, description] of Object.entries(githubDescriptions)) {
      labels[lang].ghAddDesc = description;
      window.I18N[lang].ghAddDesc = description;
    }
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.dataset.i18n;
      const lang = document.querySelector('#settings-lang-cards .active')?.dataset.lang || 'zh';
      if (labels[lang]?.[key]) el.textContent = labels[lang][key];
    });
    const mounted = document.getElementById('mounted-dirs-list');
    if (mounted) mounted.hidden = true;
    const aboutDesc = document.querySelector('[data-pane="about"] .setting-desc');
    if (aboutDesc) aboutDesc.textContent = 'Android 独立离线版。单指拖动，双指缩放，双击还原视图；右上角支持全屏预览，底部快捷动作条支持单手切换动画。全部渲染运行时随安装包提供。';

    // Sync initial state captured before DOMContentLoaded and land on Gallery Home
    syncStageOverlay(lastSync);
    setPanel('library');
  });
})();
