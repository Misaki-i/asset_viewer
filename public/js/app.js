(() => {
  const STORAGE_KEY = 'asset_viewer_prefs_v1';

  const defaultPrefs = {
    theme: 'light',
    lang: 'zh',
    mode: 'viewer',
    bg: 'mist',
    customBg: '#454959',
    renderScale: 1.5,
    quickPanel: false,
    partitioned: true,
    persistUpload: true,
    mouseFollow: true,
    breathing: true,
    blinking: true,
    modelDrag: true,
    showHitboxes: false,
    spinePma: true,
    spinePmaByModel: {},
    maxZoomPct: 1000,
    zoomSpeed: 4,
    libraryView: 'flat', // 'flat' | 'tree' | 'grid'
  };

  function loadPrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      return { ...defaultPrefs, ...saved };
    } catch {
      return { ...defaultPrefs };
    }
  }

  const prefs = loadPrefs();
  if (window.NativeOffline) {
    let savedKeys = {};
    try { savedKeys = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); } catch { savedKeys = {}; }
    if (!savedKeys.theme) prefs.theme = 'dark';
    if (!savedKeys.bg) prefs.bg = 'dark';
    prefs.persistUpload = true;
    prefs.renderScale = Math.min(prefs.renderScale, 1.5);
    if (!savedKeys.mode || prefs.mode === 'unityfs' || prefs.mode === 'viewer') prefs.mode = 'library';
  }
  let batchState = null;
  let batchRequest = false;
  let batchError = null;
  let batchPoll;
  let batchVersion = 0;
  let bundlePreviewLimit = null;
  let uploadLimits;
  let repoDownload = null;
  let repoDownloadPromptPending = false;
  let clearingAllCache = false;
  let filePreview = null;
  function savePrefs() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  }

  const state = {
    libraryModels: [],
    sessionModels: [],
    favorites: new Set(),
    customDirs: [],
    projects: [],
    activeProjectId: '',
    githubRepos: [],
    githubCache: { fileCount: 0, totalBytes: 0 },
    hiddenLocalCount: 0,
    ghAssetRev: Date.now().toString(36),
    activeModel: null,
    activeEngine: null, // 'live2d' | 'spine'
    spineAtlasPma: null,
    inspectorData: null,
    sidebarTab: 'motions',
    quickTab: 'motions',
    sidebarSearch: '',
    quickSearch: '',
    libraryFilter: 'all',
    libraryDirKey: '',
    libraryDirLabel: '',
    librarySearch: '',
    libraryRenderLimit: window.NativeOffline ? 30 : 60,
    expandedFolders: new Set(),
    folderTreeInitialized: false,
    batchThumbRunning: false,
    batchThumbAbort: false,
    motionPrefetchAbort: null,
    motionPrefetchState: null,
    motionNamesPending: new Set(),
    loadSeq: 0,
    unityfs: {
      bundles: [],
      assets: [],
      hierarchy: [],
      detectedModels: [],
      activeTab: 'detected',
      filter: 'all',
      search: '',
    },
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);
  const stageCard = $('stage-card');
  const live2dCanvas = $('live2d-canvas');
  const spineCanvas = $('spine-canvas');
  const overlayCanvas = $('overlay-canvas');

  let live2dEngine = null;
  let spineEngine = null;
  let bannerTimer = null;
  let fpsLastUpdate = 0;

  function t(key) {
    const dict = (window.I18N && window.I18N[prefs.lang]) || window.I18N.zh;
    return dict[key] || window.I18N.zh[key] || key;
  }

  function showToast(msg, type = 'info') {
    const stack = $('toast-stack');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s ease';
      setTimeout(() => el.remove(), 260);
    }, 3000);
  }

  function showStageBanner(text) {
    const banner = $('stage-banner');
    banner.textContent = text;
    banner.hidden = false;
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => {
      banner.hidden = true;
    }, 2600);
  }

  function setLoading(visible, text, progress = null) {
    const loading = $('stage-loading');
    if (loading.hidden === visible) {
      loading.hidden = !visible;
      syncStageModelNavigation();
    }
    if (text) $('stage-loading-text').textContent = text;
    const wrap = $('stage-progress-wrap');
    if (!wrap) return;
    if (!visible || !progress) {
      wrap.hidden = true;
      $('stage-progress-bar').style.width = '0%';
      $('stage-progress-detail').textContent = '';
      $('stage-progress-pct').textContent = '0%';
      return;
    }
    wrap.hidden = false;
    const pct = Math.min(100, Math.max(0, Math.round(progress.pct || 0)));
    $('stage-progress-bar').style.width = `${pct}%`;
    $('stage-progress-detail').textContent = progress.detail || '';
    $('stage-progress-pct').textContent = progress.meta || `${pct}%`;
  }

  function formatBytes(bytes) {
    if (!bytes) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let i = 0;
    let val = bytes;
    while (val >= 1024 && i < units.length - 1) {
      val /= 1024;
      i += 1;
    }
    return `${val.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
  }

  async function checkUploadLimits(files, unity = false) {
    if (!uploadLimits) {
      try {
        const res = await fetch('/api/upload/limits');
        if (!res.ok) return null;
        uploadLimits = await res.json();
      } catch {
        // The upload routes also enforce the limits and return the same error codes.
        return null;
      }
    }
    if (unity && files.length > uploadLimits.files) return { code: 'LIMIT_FILE_COUNT', limit: uploadLimits.files };
    if (files.some((file) => file.size > uploadLimits.fileSize)) return { code: 'LIMIT_FILE_SIZE', limit: uploadLimits.fileSize };
    return null;
  }

  function uploadLimitMessage(error, unity) {
    const kind = { LIMIT_FILE_COUNT: 'Count', LIMIT_FILE_SIZE: 'Size' }[error?.code];
    if (!kind || (!unity && kind === 'Count')) return '';
    const limit = kind === 'Count' ? error.limit : formatBytes(error.limit);
    return t(`${unity ? 'unity' : 'library'}Upload${kind}Limit`).replace('{limit}', limit);
  }

  function explainUploadLimit(error, unity) {
    const message = uploadLimitMessage(error, unity);
    if (!message) return false;
    if (unity) {
      bundlePreviewLimit = error;
      renderBundleBatch();
      focusBundleBatch();
    } else {
      showToast(message, 'error');
    }
    return true;
  }

  function applyI18n() {
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      el.textContent = t(key);
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      const key = el.getAttribute('data-i18n-placeholder');
      el.setAttribute('placeholder', t(key));
    });
    document.querySelectorAll('[data-i18n-aria]').forEach((el) => {
      el.setAttribute('aria-label', t(el.dataset.i18nAria));
    });
    for (const id of ['btn-prev-stage-model', 'btn-next-stage-model']) {
      const button = $(id);
      button.title = button.getAttribute('aria-label');
    }
    renderBundleBatch();
    updateModeHeader();
    renderInspectorUI();
  }

  function syncAndroidStageUI() {
    if (!window.NativeOffline) return;
    window.dispatchEvent(new CustomEvent('android-stage-sync', {
      detail: {
        model: state.activeModel,
        engine: state.activeEngine,
        inspector: state.inspectorData,
        activeMotionKey: live2dEngine?.activeMotionKey || '',
        activeAnimation: spineEngine?.activeAnimation || '',
        favorited: Boolean(state.activeModel && state.favorites.has(state.activeModel.id)),
        bg: prefs.bg,
        theme: prefs.theme,
        mouseFollow: prefs.mouseFollow,
        breathing: prefs.breathing,
        blinking: prefs.blinking,
        showHitboxes: prefs.showHitboxes,
        pma: $('set-spine-pma')?.checked ?? prefs.spinePma,
      },
    }));
  }

  function applyTheme() {
    document.documentElement.setAttribute('data-theme', prefs.theme);
    const isDark = prefs.theme === 'dark';
    const moon = document.querySelector('#btn-theme .icon-moon');
    const sun = document.querySelector('#btn-theme .icon-sun');
    if (moon) moon.hidden = isDark;
    if (sun) sun.hidden = !isDark;
    syncAndroidStageUI();
  }

  function applyBackground() {
    stageCard.classList.remove('bg-mist', 'bg-checker', 'bg-dark', 'bg-light', 'bg-chroma');
    stageCard.style.background = '';
    const customPicker = $('bg-custom-color');
    if (prefs.bg === 'custom') {
      customPicker.hidden = false;
      stageCard.style.background = prefs.customBg;
    } else {
      customPicker.hidden = true;
      stageCard.classList.add(`bg-${prefs.bg}`);
    }
    $('bg-select').value = prefs.bg;
    customPicker.value = prefs.customBg;
    syncAndroidStageUI();
  }

  function syncSpinePma() {
    const model = state.activeModel?.engine === 'spine' ? state.activeModel : null;
    const savedMode = model ? prefs.spinePmaByModel?.[model.id] : null;
    const pma = typeof savedMode === 'boolean' ? savedMode : (state.spineAtlasPma ?? prefs.spinePma);
    $('set-spine-pma').checked = pma;
    $('spine-pma-label').textContent = t(model ? 'spinePmaForModel' : 'spinePma');
    const button = $('stage-pma-button');
    button.hidden = !model;
    button.setAttribute('aria-pressed', String(pma));
    button.setAttribute('aria-label', t('spinePmaForModel'));
    button.title = t('spinePmaForModel');
    button.textContent = t(pma ? 'spinePmaOn' : 'spinePmaOff');
    spineEngine?.setOptions({ pma });
    syncAndroidStageUI();
  }

  function setSpinePma(pma) {
    const model = state.activeModel;
    if (model?.engine === 'spine') {
      prefs.spinePmaByModel = { ...prefs.spinePmaByModel, [model.id]: pma };
    } else {
      prefs.spinePma = pma;
    }
    savePrefs();
    syncSpinePma();
  }

  function applyLayoutAndSettingsUI() {
    syncRepositoryProviderForm();
    document.body.classList.toggle('partitioned', prefs.partitioned);
    $('set-render-scale').value = prefs.renderScale;
    $('set-render-scale-num').value = prefs.renderScale;
    $('set-quick-panel').checked = prefs.quickPanel;
    $('set-partition-layout').checked = prefs.partitioned;
    $('set-persist-upload').checked = prefs.persistUpload;
    $('set-mouse-follow').checked = prefs.mouseFollow;
    $('set-breathing').checked = prefs.breathing;
    $('set-blinking').checked = prefs.blinking;
    $('set-model-drag').checked = prefs.modelDrag;
    $('set-hitboxes').checked = prefs.showHitboxes;
    syncSpinePma();
    $('set-max-zoom').value = prefs.maxZoomPct;
    $('set-max-zoom-num').value = prefs.maxZoomPct;
    $('set-zoom-speed').value = prefs.zoomSpeed;
    $('set-zoom-speed-num').value = prefs.zoomSpeed;

    $('st-hitboxes').classList.toggle('active', prefs.showHitboxes);
    $('st-drag').classList.toggle('active', prefs.modelDrag);
    $('st-mouse-follow').classList.toggle('active', prefs.mouseFollow);
    $('st-quick-panel').classList.toggle('active', prefs.quickPanel);
    $('quick-panel').hidden = !(prefs.quickPanel && state.activeModel);

    document.querySelectorAll('#lang-dropdown [data-lang]').forEach((b) => {
      b.classList.toggle('active', b.dataset.lang === prefs.lang);
    });
    document.querySelectorAll('#settings-lang-cards [data-lang]').forEach((b) => {
      b.classList.toggle('active', b.dataset.lang === prefs.lang);
    });

    if (live2dEngine) {
      live2dEngine.setOptions({
        renderScale: prefs.renderScale,
        mouseFollow: prefs.mouseFollow,
        breathing: prefs.breathing,
        blinking: prefs.blinking,
        modelDrag: prefs.modelDrag,
        showHitboxes: prefs.showHitboxes,
        maxZoom: (prefs.maxZoomPct || 1000) / 100,
        zoomSpeed: prefs.zoomSpeed || 4,
      });
    }
    if (spineEngine) {
      spineEngine.setOptions({
        renderScale: prefs.renderScale,
        modelDrag: prefs.modelDrag,
        showDebug: prefs.showHitboxes,
        maxZoom: (prefs.maxZoomPct || 1000) / 100,
        zoomSpeed: prefs.zoomSpeed || 4,
      });
    }
    syncAndroidStageUI();
  }

  function updateModeHeader() {
    const map = {
      viewer: [t('modeViewer'), t('modeViewerSub')],
      library: [t('modeLibrary'), t('modeLibrarySub')],
      unityfs: [t('modeUnityFS'), t('modeUnityFSSub')],
      files: [t('modeFiles'), t('modeFilesSub')],
    };
    const [title, sub] = map[prefs.mode] || map.viewer;
    $('current-mode-title').textContent = title;
    $('current-mode-subtitle').textContent = sub;

    $('view-viewer').hidden = prefs.mode !== 'viewer';
    $('view-library').hidden = prefs.mode !== 'library';
    $('view-unityfs').hidden = prefs.mode !== 'unityfs';
    $('view-files').hidden = prefs.mode !== 'files';

    const emptyDefault = $('stage-empty-default');
    const emptyUnity = $('stage-empty-unityfs');
    if (emptyDefault && emptyUnity) {
      emptyDefault.hidden = prefs.mode === 'unityfs';
      emptyUnity.hidden = prefs.mode !== 'unityfs';
    }

    document.querySelectorAll('#mode-dropdown .dropdown-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === prefs.mode);
    });
    syncLeftNavRailActive();
  }

  function syncLeftNavRailActive() {
    const rail = $('left-nav-rail');
    if (!rail) return;
    rail.querySelectorAll('[data-rail-mode]').forEach((btn) => {
      btn.classList.toggle('active', prefs.mode === btn.dataset.railMode);
    });
  }

  function switchMode(mode) {
    prefs.mode = mode;
    savePrefs();
    updateModeHeader();
    $('mode-dropdown').hidden = true;
    if (mode === 'files' && state.activeModel) {
      loadModelFileTree(state.activeModel);
    }
    if (mode === 'unityfs') {
      fetchUnityFSState();
      if (!batchRequest) void pollBundleBatch();
    }
  }

  // Engines init
  function initEngines() {
    live2dEngine = new window.Live2DEngine(live2dCanvas, overlayCanvas, stageCard, {
      onTick: (fps) => updateFps(fps),
      onZoomChange: (z) => {
        $('zoom-chip').textContent = `${Math.round(z * 100)}%`;
      },
      onHit: (area, group, idx) => {
        const msg = group ? `触摸 ${area} → 播放 ${group}${idx > 0 ? ` #${idx + 1}` : ''}` : `触摸区域: ${area}`;
        showStageBanner(msg);
      },
      onMotionStart: () => {
        updateActiveMotionHighlight();
      },
      onMotionProgress: (key, ratio) => {
        updateMotionProgressBars(key, ratio);
      },
    });

    spineEngine = new window.SpineEngine(spineCanvas, stageCard, {
      onTick: (fps) => updateFps(fps),
      onZoomChange: (z) => {
        $('zoom-chip').textContent = `${Math.round(z * 100)}%`;
      },
      onAnimationProgress: (name, ratio) => {
        updateMotionProgressBars(name, ratio);
      },
    });

    const ro = new ResizeObserver(() => {
      if (state.activeEngine === 'live2d' && live2dEngine) live2dEngine.resize();
      if (state.activeEngine === 'spine' && spineEngine) spineEngine.resize();
    });
    ro.observe(stageCard);
  }

  function updateFps(fps) {
    const now = performance.now();
    if (now - fpsLastUpdate < 350) return;
    fpsLastUpdate = now;
    $('fps-chip').textContent = `${Math.round(fps || 0)} FPS`;
  }

  // Fetch local library from Node.js backend
  async function fetchLibrary(rescan = false) {
    try {
      const endpoint = rescan ? '/api/rescan' : '/api/models';
      const res = await fetch(endpoint, { method: rescan ? 'POST' : 'GET' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '加载资源库失败');
      state.libraryModels = data.models || [];
      if (Array.isArray(data.favorites)) {
        state.favorites = new Set(data.favorites);
      }
      if (Array.isArray(data.customDirs)) {
        state.customDirs = data.customDirs;
        if (Array.isArray(data.projects)) state.projects = data.projects;
      }
      if (Array.isArray(data.githubRepos)) {
        state.githubRepos = data.githubRepos;
      }
      if (data.githubCache) {
        state.githubCache = data.githubCache;
      }
      if (typeof data.hiddenCount === 'number') {
        state.hiddenLocalCount = data.hiddenCount;
      }
      renderModelLists();
      renderMountedDirs();
      renderGitHubRepos();
      syncRestoreHiddenBtn();
      if (rescan) showToast(`扫描完成，发现 ${state.libraryModels.length} 个模型`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function allAvailableModels() {
    const ids = new Set(state.sessionModels.map((m) => m.id));
    return [...state.sessionModels, ...state.libraryModels.filter((m) => !ids.has(m.id))];
  }

  function renderModelRow(model, compact = false) {
    const div = document.createElement('div');
    div.className = `model-row-card${state.activeModel && state.activeModel.id === model.id ? ' active' : ''}`;
    div.dataset.id = model.id;

    const thumb = document.createElement('div');
    thumb.className = 'model-row-thumb';
    // Priority: rendered portrait thumbnail (5-10KB WebP). On Android offline, never decode raw 4K UV texture atlases in gallery cards.
    const thumbSrc = model.thumbUrl || (!window.NativeOffline && model.source !== 'github' ? model.previewUrl : null);
    if (thumbSrc) {
      const img = document.createElement('img');
      img.src = thumbSrc;
      img.alt = model.name;
      img.loading = 'lazy';
      img.decoding = 'async';
      img.onerror = () => {
        thumb.textContent = model.engine === 'spine' ? 'SPINE' : 'L2D';
      };
      thumb.appendChild(img);
    } else {
      thumb.textContent = model.engine === 'spine' ? 'SPINE' : 'L2D';
    }

    const info = document.createElement('div');
    info.className = 'model-row-info';

    const title = document.createElement('div');
    title.className = 'model-row-title';
    title.textContent = model.name;
    title.title = model.name;

    const meta = document.createElement('div');
    meta.className = 'model-row-meta';
    const fmtBadge = document.createElement('span');
    fmtBadge.className = `badge ${model.engine === 'spine' ? 'badge-spine' : 'badge-l2d'}`;
    fmtBadge.textContent = model.format || (model.engine === 'spine' ? 'Spine' : 'Live2D');
    meta.appendChild(fmtBadge);

    if (model.source === 'github') {
      const b = document.createElement('span');
      b.className = 'badge badge-github';
      b.textContent = repositoryProviderLabel(model.provider);
      meta.appendChild(b);
      if (model.cached) {
        const cb = document.createElement('span');
        cb.className = 'badge badge-cached';
        cb.textContent = t('filterCached');
        meta.appendChild(cb);
      }
    } else if (model.source === 'remote') {
      const b = document.createElement('span');
      b.className = 'badge badge-neutral';
      b.textContent = 'Remote';
      meta.appendChild(b);
    } else if (model.source === 'sample') {
      const b = document.createElement('span');
      b.className = 'badge badge-neutral';
      b.textContent = 'Sample';
      meta.appendChild(b);
    } else if (model.source === 'memory') {
      const b = document.createElement('span');
      b.className = 'badge badge-neutral';
      b.textContent = 'Local';
      meta.appendChild(b);
    } else if (!compact && model.rootLabel) {
      const b = document.createElement('span');
      b.className = 'badge badge-neutral';
      b.textContent = model.rootLabel;
      meta.appendChild(b);
    }

    if (state.favorites.has(model.id)) {
      const star = document.createElement('span');
      star.style.color = '#f59e0b';
      star.style.fontSize = '12px';
      star.textContent = '★';
      meta.appendChild(star);
    }

    info.appendChild(title);
    info.appendChild(meta);
    div.appendChild(thumb);
    div.appendChild(info);

    if (model.source === 'github' && model.cached) {
      const clearBtn = document.createElement('button');
      clearBtn.className = 'row-clear-cache-btn';
      clearBtn.type = 'button';
      clearBtn.title = '清除此模型缓存';
      clearBtn.innerHTML = '<svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6h11M8 6V4.5A1 1 0 019 3.5h2a1 1 0 011 1V6M6 6l.7 9.2a1.3 1.3 0 001.3 1.3h4a1.3 1.3 0 001.3-1.3L14 6"/></svg>';
      clearBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        clearSingleModelCache(model);
      });
      div.appendChild(clearBtn);
    }

    if (model.source !== 'github' && (model.deletable || model.source === 'memory' || model.source === 'local' || model.source === 'upload' || model.source === 'sample')) {
      const del = document.createElement('button');
      del.className = 'row-delete-btn';
      del.type = 'button';
      del.title = model.source === 'upload' ? '清除导入缓存' : model.source === 'memory' ? '从列表移除临时模型' : '移除本地资源文件';
      del.innerHTML = '<svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6h11M8 6V4.5A1 1 0 019 3.5h2a1 1 0 011 1V6M6 6l.7 9.2a1.3 1.3 0 001.3 1.3h4a1.3 1.3 0 001.3-1.3L14 6"/></svg>';
      del.addEventListener('click', (ev) => {
        ev.stopPropagation();
        removeLocalModel(model);
      });
      div.appendChild(del);
    }

    div.addEventListener('click', () => loadModel(model));
    if (!window.NativeOffline) {
      div.addEventListener('contextmenu', (ev) => openModelProjectMenu(ev, model));
    }
    return div;
  }

  function buildLibraryFolderTree(models) {
    const root = { key: '__root__', name: '', children: new Map(), models: [] };

    for (const m of models) {
      let rootBucket = m.rootLabel || (m.source === 'github' ? 'GitHub' : m.source === 'sample' ? '内置示例' : '本地模型');
      // Shorten "GitHub · owner/repo" to "repo" so multiple GitHub repos remain distinguishable in the narrow sidebar
      if (rootBucket.startsWith('GitHub · ')) {
        const repoFull = rootBucket.slice('GitHub · '.length);
        const parts = repoFull.split('/');
        rootBucket = parts.length === 2 ? parts[1] : repoFull;
      }
      const dirParts = m.relDir ? m.relDir.split('/').filter(Boolean) : [];
      // Treat the leaf folder as the model's own folder if there are multiple segments
      const folderParts = dirParts.length > 1 ? [rootBucket, ...dirParts.slice(0, -1)] : [rootBucket];

      let cur = root;
      let pathKey = '';
      for (const seg of folderParts) {
        pathKey = pathKey ? `${pathKey}/${seg}` : seg;
        if (!cur.children.has(seg)) {
          cur.children.set(seg, { key: pathKey, name: seg, children: new Map(), models: [] });
        }
        cur = cur.children.get(seg);
      }
      cur.models.push(m);
    }

    // Compact single-child intermediate folders (except top-level root buckets) & compute total counts
    function finalize(node, isTopBucket) {
      let childList = Array.from(node.children.values()).map((ch) => finalize(ch, false));
      childList.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

      if (!isTopBucket && node.models.length === 0 && childList.length === 1) {
        const only = childList[0];
        return {
          key: only.key,
          name: `${node.name}/${only.name}`,
          children: only.children,
          models: only.models,
          totalCount: only.totalCount,
          isTopBucket: false,
        };
      }

      const sortedModels = [...node.models].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      const totalCount = sortedModels.length + childList.reduce((acc, c) => acc + c.totalCount, 0);
      return {
        key: node.key,
        name: node.name,
        children: childList,
        models: sortedModels,
        totalCount,
        isTopBucket: Boolean(isTopBucket),
      };
    }

    const roots = Array.from(root.children.values()).map((ch) => finalize(ch, true));
    roots.sort((a, b) => a.name.localeCompare(b.name));
    return roots;
  }

  function collectAllFolderKeys(nodes, out = []) {
    for (const n of nodes) {
      out.push(n.key);
      if (n.children && n.children.length > 0) collectAllFolderKeys(n.children, out);
    }
    return out;
  }

  function collectModelsInTreeNode(node, out = []) {
    if (node.models && node.models.length > 0) out.push(...node.models);
    if (node.children && node.children.length > 0) {
      for (const ch of node.children) collectModelsInTreeNode(ch, out);
    }
    return out;
  }

  function renderFolderTreeNodes(nodes, container, forceExpand = false) {
    const trashSvg = '<svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6h11M8 6V4.5A1 1 0 019 3.5h2a1 1 0 011 1V6M6 6l.7 9.2a1.3 1.3 0 001.3 1.3h4a1.3 1.3 0 001.3-1.3L14 6"/></svg>';

    for (const node of nodes) {
      const group = document.createElement('div');
      group.className = 'folder-group';
      const isOpen = forceExpand || state.expandedFolders.has(node.key);

      const nodeModels = collectModelsInTreeNode(node);
      const localModels = nodeModels.filter((m) => m.source !== 'github');
      const cachedGhModels = nodeModels.filter((m) => m.source === 'github' && m.cached);
      const ghRepoIds = new Set(nodeModels.filter((m) => m.source === 'github' && m.githubRepoId).map((m) => m.githubRepoId));
      const isSingleGhTopBucket = Boolean(node.isTopBucket && localModels.length === 0 && ghRepoIds.size === 1);

      let actionTitle = '';
      if (localModels.some((model) => model.source === 'upload')) {
        actionTitle = `清除文件夹「${node.name}」下的导入缓存`;
      } else if (localModels.length > 0) {
        actionTitle = `移除文件夹「${node.name}」下的本地资源 (${localModels.length})`;
      } else if (isSingleGhTopBucket && state.libraryFilter !== 'cached') {
        actionTitle = `移除 GitHub 仓库「${node.name}」或清空其缓存`;
      } else if (cachedGhModels.length > 0) {
        actionTitle = `清除文件夹「${node.name}」下全部缓存 (${cachedGhModels.length})`;
      }

      const row = document.createElement('div');
      row.className = 'folder-row';
      row.innerHTML = `
        <span class="folder-chevron">${isOpen ? '▾' : '▸'}</span>
        <svg class="folder-icon" viewBox="0 0 20 20" width="14" height="14" fill="currentColor"><path d="M2.5 5.5A1.5 1.5 0 014 4h3.6l1.5 1.8H16A1.5 1.5 0 0117.5 7.3v7.2A1.5 1.5 0 0116 16H4a1.5 1.5 0 01-1.5-1.5v-9z"/></svg>
        <span class="folder-name" title="${escapeHtml(node.name)}">${escapeHtml(node.name)}</span>
        ${actionTitle ? `<button class="folder-action-btn" type="button" title="${escapeHtml(actionTitle)}">${trashSvg}</button>` : ''}
        <span class="folder-count">${node.totalCount}</span>
      `;
      const folderActionBtn = row.querySelector('.folder-action-btn');
      if (folderActionBtn) {
        folderActionBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          handleFolderRemoveAction(node);
        });
      }
      group.appendChild(row);

      const childrenBox = document.createElement('div');
      childrenBox.className = 'folder-children';
      childrenBox.hidden = !isOpen;

      const populateChildren = () => {
        if (childrenBox.dataset.populated === '1') return;
        childrenBox.dataset.populated = '1';
        if (node.children.length > 0) {
          renderFolderTreeNodes(node.children, childrenBox, forceExpand);
        }
        for (const m of node.models) {
          const item = document.createElement('div');
          item.className = `folder-model-row${state.activeModel && state.activeModel.id === m.id ? ' active' : ''}`;
          item.dataset.id = m.id;
          const leafName = m.relDir ? m.relDir.split('/').filter(Boolean).pop() : m.name;
          const labelText = (m.name && !m.name.includes(' / ')) ? m.name : leafName;
          const thumbMarkup = m.thumbUrl
            ? `<span class="folder-model-thumb"><img src="${escapeHtml(m.thumbUrl)}" alt="" loading="lazy" /></span>`
            : `<span class="badge ${m.engine === 'spine' ? 'badge-spine' : 'badge-l2d'}">${m.engine === 'spine' ? 'SP' : 'L2D'}</span>`;
          const isLocalRemovable = m.source !== 'github' && (m.deletable || m.source === 'memory' || m.source === 'local' || m.source === 'upload' || m.source === 'sample');
          item.innerHTML = `
            ${thumbMarkup}
            <span class="folder-model-name" title="${escapeHtml(m.name)}">${escapeHtml(labelText)}</span>
            ${m.cached ? `<span class="badge badge-cached">${escapeHtml(t('filterCached'))}</span>` : ''}
            ${m.source === 'github' && m.cached ? `<button class="row-clear-cache-btn" type="button" title="清除此模型缓存"><svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6h11M8 6V4.5A1 1 0 019 3.5h2a1 1 0 011 1V6M6 6l.7 9.2a1.3 1.3 0 001.3 1.3h4a1.3 1.3 0 001.3-1.3L14 6"/></svg></button>` : ''}
            ${isLocalRemovable ? `<button class="row-delete-btn" type="button" title="${m.source === 'upload' ? '清除导入缓存' : m.source === 'memory' ? '从列表移除临时模型' : '移除本地资源文件'}"><svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6h11M8 6V4.5A1 1 0 019 3.5h2a1 1 0 011 1V6M6 6l.7 9.2a1.3 1.3 0 001.3 1.3h4a1.3 1.3 0 001.3-1.3L14 6"/></svg></button>` : ''}
            ${state.favorites.has(m.id) ? '<span style="color:#f59e0b;font-size:11px;">★</span>' : ''}
          `;
          const clearBtn = item.querySelector('.row-clear-cache-btn');
          if (clearBtn) {
            clearBtn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              clearSingleModelCache(m);
            });
          }
          const delBtn = item.querySelector('.row-delete-btn');
          if (delBtn) {
            delBtn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              removeLocalModel(m);
            });
          }
          item.addEventListener('click', () => loadModel(m));
          if (!window.NativeOffline) {
            item.addEventListener('contextmenu', (ev) => openModelProjectMenu(ev, m));
          }
          childrenBox.appendChild(item);
        }
      };

      if (isOpen) populateChildren();

      row.addEventListener('click', () => {
        const nowOpen = childrenBox.hidden;
        if (nowOpen) {
          state.expandedFolders.add(node.key);
          populateChildren();
        } else {
          state.expandedFolders.delete(node.key);
        }
        childrenBox.hidden = !nowOpen;
        row.querySelector('.folder-chevron').textContent = nowOpen ? '▾' : '▸';
        syncStageModelNavigation();
      });
      if (!window.NativeOffline) {
        row.addEventListener('contextmenu', (ev) => openFolderProjectMenu(ev, node));
      }

      group.appendChild(childrenBox);
      container.appendChild(group);
    }
  }

  function getStageModelNeighbors() {
    const currentId = $('stage-model-label').dataset.modelId;
    const rows = Array.from($('library-list').querySelectorAll(
      '.model-row-card, .folder-model-row:not(.folder-children[hidden] *)'
    ));
    const index = rows.findIndex((row) => row.dataset.id === currentId);
    return index === -1 ? [] : [rows[index - 1], rows[index + 1]];
  }

  function syncStageModelNavigation() {
    const navigation = $('stage-model-navigation');
    navigation.hidden = $('stage-status-pill').hidden;
    const busy = navigation.hidden || !$('stage-loading').hidden || state.batchThumbRunning;
    const [previous, next] = busy ? [] : getStageModelNeighbors();
    $('btn-prev-stage-model').disabled = !previous;
    $('btn-next-stage-model').disabled = !next;
  }

  function renderModelLists() {
    const all = allAvailableModels();
    $('session-count').textContent = String(all.length);
    $('menu-library-count').textContent = String(state.libraryModels.length);

    const cachedCount = all.filter((m) => m.cached).length;
    const cachedBadge = $('cached-filter-count');
    if (cachedBadge) cachedBadge.textContent = String(cachedCount);
    const showFavoriteBackup = !window.NativeOffline && state.libraryFilter === 'favorite';
    $('btn-export-favorites').hidden = !showFavoriteBackup;
    $('btn-import-favorites').hidden = !showFavoriteBackup;

    // Sync view mode switcher UI
    const isTree = prefs.libraryView === 'tree';
    document.querySelectorAll('#library-view-switch .seg-btn').forEach((b) => {
      const selected = b.dataset.view === prefs.libraryView;
      b.classList.toggle('active', selected);
      b.setAttribute('aria-pressed', String(selected));
    });
    const treeActions = $('library-tree-actions');
    if (treeActions) treeActions.hidden = !isTree;

    // Compact list in Viewer mode
    const viewerList = $('viewer-model-list');
    viewerList.innerHTML = '';
    if (all.length === 0) {
      viewerList.innerHTML = `<div class="empty-mini">暂无模型，可拖入 ZIP / 文件夹或粘贴远程链接</div>`;
    } else {
      all.slice(0, 12).forEach((m) => viewerList.appendChild(renderModelRow(m, true)));
    }

    renderProjectRail(all);
    renderLibraryList(all, isTree);
    syncStageModelNavigation();
  }

  // --- Custom Projects (Left Nav Rail) ---
  let editingProjectId = null;
  let editingProjectIconDataUrl = '';
  let editingProjectClearIcon = false;
  let editingProjectModelIds = [];
  let draggedProjectId = '';

  function getModelProjectRootKey(model) {
    if (!model) return '';
    if (model.source === 'github' && model.githubRepoId) return `repo:${model.githubRepoId}`;
    const dirParts = model.relDir ? model.relDir.split('/').filter(Boolean) : [];
    if ((model.rootKey === 'models' || model.rootKey === 'uploads') && dirParts.length > 0) {
      return `${model.rootKey}/${dirParts[0]}`;
    }
    return model.rootKey || '';
  }

  function collectProjectSourceOptions(all) {
    const map = new Map();
    for (const r of state.githubRepos || []) {
      const key = `repo:${r.id}`;
      map.set(key, {
        kind: 'repo',
        key,
        rawId: r.id,
        label: `${r.owner}/${r.repo}`,
        sub: r.provider ? r.provider.toUpperCase() : 'Git',
        count: 0,
      });
    }
    for (const m of all) {
      const k = getModelProjectRootKey(m);
      if (!k) continue;
      if (!map.has(k)) {
        const isRepo = k.startsWith('repo:');
        const label = k.includes('/')
          ? k
          : (m.rootLabel || k);
        map.set(k, {
          kind: isRepo ? 'repo' : 'root',
          key: k,
          rawId: isRepo ? k.slice(5) : k,
          label,
          sub: m.source === 'sample' ? '示例' : '本地目录',
          count: 0,
        });
      }
      map.get(k).count += 1;
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }

  function modelMatchesProject(model, project) {
    if (!project || !project.sources) return false;
    const { roots = [], repos = [], modelIds = [] } = project.sources;
    if (modelIds.includes(model.id)) return true;
    if (model.githubRepoId && repos.includes(model.githubRepoId)) return true;
    const rk = getModelProjectRootKey(model);
    if (rk && !rk.startsWith('repo:') && roots.includes(rk)) return true;
    return false;
  }

  function hideContextMenu() {
    const menu = $('app-context-menu');
    if (menu) {
      menu.hidden = true;
      menu.innerHTML = '';
    }
  }

  function showContextMenu(x, y, entries) {
    const menu = $('app-context-menu');
    if (!menu || !entries.length) return;
    menu.innerHTML = '';
    for (const entry of entries) {
      if (entry.type === 'divider') {
        const d = document.createElement('div');
        d.className = 'context-menu-divider';
        menu.appendChild(d);
      } else if (entry.type === 'title') {
        const tEl = document.createElement('div');
        tEl.className = 'context-menu-title';
        tEl.textContent = entry.label;
        menu.appendChild(tEl);
      } else {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `context-menu-item${entry.danger ? ' danger' : ''}`;
        if (entry.checked !== undefined) {
          const chk = document.createElement('span');
          chk.className = 'context-menu-check';
          chk.textContent = entry.checked ? '✓' : '';
          btn.appendChild(chk);
        }
        const txt = document.createElement('span');
        txt.textContent = entry.label;
        btn.appendChild(txt);
        btn.addEventListener('click', () => {
          hideContextMenu();
          entry.onClick?.();
        });
        menu.appendChild(btn);
      }
    }
    menu.hidden = false;
    const rect = menu.getBoundingClientRect();
    const left = Math.min(window.innerWidth - rect.width - 8, Math.max(8, x));
    const top = Math.min(window.innerHeight - rect.height - 8, Math.max(8, y));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  async function updateProjectSources(project, nextSources, toastMsg) {
    const res = await fetch(`/api/projects/${encodeURIComponent(project.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sources: nextSources }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '更新项目失败');
    state.projects = data.projects || state.projects;
    renderModelLists();
    if (toastMsg) showToast(toastMsg, 'success');
  }

  function openModelProjectMenu(ev, model) {
    ev.preventDefault();
    ev.stopPropagation();
    const items = [{ type: 'title', label: `添加到项目 · ${model.name}` }];
    if ((state.projects || []).length === 0) {
      items.push({
        label: '＋ 新建项目并添加',
        onClick: () => openProjectModal(null, { modelIds: [model.id], nameHint: model.name }),
      });
    } else {
      for (const proj of state.projects) {
        const direct = (proj.sources?.modelIds || []).includes(model.id);
        const viaRule = modelMatchesProject(model, proj);
        items.push({
          label: proj.name,
          checked: viaRule,
          onClick: async () => {
            try {
              const curIds = new Set(proj.sources?.modelIds || []);
              if (direct) {
                curIds.delete(model.id);
                await updateProjectSources(proj, { ...proj.sources, modelIds: [...curIds] }, `已从「${proj.name}」移除`);
              } else {
                curIds.add(model.id);
                await updateProjectSources(proj, { ...proj.sources, modelIds: [...curIds] }, `已添加到「${proj.name}」`);
              }
            } catch (err) {
              showToast(err.message || '操作失败', 'error');
            }
          },
        });
      }
      items.push({ type: 'divider' });
      items.push({
        label: '＋ 新建项目并添加',
        onClick: () => openProjectModal(null, { modelIds: [model.id] }),
      });
    }
    showContextMenu(ev.clientX, ev.clientY, items);
  }

  function openFolderProjectMenu(ev, node) {
    const models = collectModelsInTreeNode(node);
    if (!models.length) return;
    ev.preventDefault();
    ev.stopPropagation();
    const ids = models.map((m) => m.id);
    const items = [{ type: 'title', label: `将文件夹添加到项目 (${models.length})` }];
    if ((state.projects || []).length === 0) {
      items.push({
        label: '＋ 新建项目并添加',
        onClick: () => openProjectModal(null, { modelIds: ids, nameHint: node.name }),
      });
    } else {
      for (const proj of state.projects) {
        const allIncluded = models.every((m) => modelMatchesProject(m, proj));
        items.push({
          label: proj.name,
          checked: allIncluded,
          onClick: async () => {
            try {
              const curIds = new Set(proj.sources?.modelIds || []);
              if (allIncluded) {
                ids.forEach((id) => curIds.delete(id));
                await updateProjectSources(proj, { ...proj.sources, modelIds: [...curIds] }, `已从「${proj.name}」移除 ${ids.length} 个模型`);
              } else {
                ids.forEach((id) => curIds.add(id));
                await updateProjectSources(proj, { ...proj.sources, modelIds: [...curIds] }, `已将 ${ids.length} 个模型添加到「${proj.name}」`);
              }
            } catch (err) {
              showToast(err.message || '操作失败', 'error');
            }
          },
        });
      }
      items.push({ type: 'divider' });
      items.push({
        label: '＋ 新建项目并添加',
        onClick: () => openProjectModal(null, { modelIds: ids, nameHint: node.name }),
      });
    }
    showContextMenu(ev.clientX, ev.clientY, items);
  }

  function syncLeftNavRailActive() {
    const rail = $('left-nav-rail');
    if (!rail) return;
    rail.querySelectorAll('[data-rail-mode]').forEach((btn) => {
      const mode = btn.dataset.railMode;
      const active = mode === 'library'
        ? (prefs.mode === 'library' && !state.activeProjectId)
        : prefs.mode === mode;
      btn.classList.toggle('active', active);
    });
    rail.querySelectorAll('[data-project-id]').forEach((btn) => {
      btn.classList.toggle('active', prefs.mode === 'library' && state.activeProjectId === btn.dataset.projectId);
    });
  }

  function renderProjectRail(all) {
    const container = $('nav-rail-projects');
    if (!container || window.NativeOffline) return;

    const projects = Array.isArray(state.projects) ? state.projects : [];
    if (state.activeProjectId && !projects.some((p) => p.id === state.activeProjectId)) {
      state.activeProjectId = '';
    }

    container.innerHTML = '';
    for (const proj of projects) {
      const count = all.filter((m) => modelMatchesProject(m, proj)).length;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'nav-rail-btn dir-item';
      btn.dataset.projectId = proj.id;
      btn.dataset.tooltip = `${proj.name} (${count})`;
      btn.setAttribute('aria-label', proj.name);
      btn.draggable = true;

      const avatar = document.createElement('span');
      avatar.className = 'nav-rail-avatar';
      const fallbackText = (proj.shortLabel || proj.name || '项').slice(0, 2);
      if (proj.iconUrl) {
        const img = document.createElement('img');
        img.src = proj.iconUrl;
        img.alt = proj.name;
        img.loading = 'lazy';
        img.onerror = () => { avatar.textContent = fallbackText; };
        avatar.appendChild(img);
      } else {
        avatar.textContent = fallbackText;
      }
      btn.appendChild(avatar);

      btn.addEventListener('click', () => selectLibraryProject(proj.id));

      btn.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        showContextMenu(ev.clientX, ev.clientY, [
          { type: 'title', label: `${proj.name} (${count})` },
          { label: '编辑项目', onClick: () => openProjectModal(proj) },
          { label: '导出项目', onClick: () => openProjectExportDialog(proj) },
          { label: '删除项目', danger: true, onClick: () => deleteProject(proj) },
        ]);
      });

      btn.addEventListener('dragstart', (ev) => {
        draggedProjectId = proj.id;
        btn.classList.add('dragging');
        if (ev.dataTransfer) {
          ev.dataTransfer.effectAllowed = 'move';
          ev.dataTransfer.setData('text/plain', proj.id);
        }
      });
      btn.addEventListener('dragend', () => {
        draggedProjectId = '';
        btn.classList.remove('dragging');
        container.querySelectorAll('.drag-over').forEach((el) => el.classList.remove('drag-over'));
      });
      btn.addEventListener('dragover', (ev) => {
        if (!draggedProjectId || draggedProjectId === proj.id) return;
        ev.preventDefault();
        btn.classList.add('drag-over');
      });
      btn.addEventListener('dragleave', () => {
        btn.classList.remove('drag-over');
      });
      btn.addEventListener('drop', async (ev) => {
        ev.preventDefault();
        btn.classList.remove('drag-over');
        const fromId = draggedProjectId;
        if (!fromId || fromId === proj.id) return;
        const ids = projects.map((p) => p.id);
        const fromIdx = ids.indexOf(fromId);
        const toIdx = ids.indexOf(proj.id);
        if (fromIdx === -1 || toIdx === -1) return;
        ids.splice(fromIdx, 1);
        ids.splice(toIdx, 0, fromId);
        try {
          const res = await fetch('/api/projects/reorder', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids }),
          });
          const data = await res.json();
          if (res.ok && Array.isArray(data.projects)) {
            state.projects = data.projects;
            renderModelLists();
          }
        } catch (err) {
          showToast(err.message || '排序保存失败', 'error');
        }
      });

      container.appendChild(btn);
    }

    syncLeftNavRailActive();
  }

  function renderProjectIconPreview() {
    const preview = $('project-icon-preview');
    const clearBtn = $('btn-project-icon-clear');
    if (!preview) return;
    const name = $('project-name-input')?.value.trim() || '';
    const shortVal = $('project-short-input')?.value.trim() || '';
    const existing = editingProjectId ? state.projects.find((p) => p.id === editingProjectId) : null;
    const src = editingProjectIconDataUrl || (!editingProjectClearIcon && existing?.iconUrl ? existing.iconUrl : '');
    preview.innerHTML = '';
    if (src) {
      const img = document.createElement('img');
      img.src = src;
      img.alt = name || '项目图标';
      preview.appendChild(img);
      if (clearBtn) clearBtn.hidden = false;
    } else {
      preview.textContent = (shortVal || name || '项').slice(0, 2);
      if (clearBtn) clearBtn.hidden = true;
    }
  }

  function selectLibraryProject(id) {
    document.body.classList.remove('sidebar-collapsed');
    state.activeProjectId = id;
    state.libraryFilter = 'all';
    state.libraryRenderLimit = 60;
    document.querySelectorAll('.filter-pill').forEach((p) => p.classList.toggle('active', p.dataset.filter === 'all'));
    switchMode('library');
    renderModelLists();
  }

  function openProjectModal(project = null, preset = {}) {
    const modal = $('project-modal');
    if (!modal) return;
    editingProjectId = project ? project.id : null;
    editingProjectIconDataUrl = '';
    editingProjectClearIcon = false;
    editingProjectModelIds = project ? [...(project.sources?.modelIds || [])] : [...(preset.modelIds || [])];

    $('project-modal-title').textContent = project ? '编辑项目' : '新建项目';
    $('project-name-input').value = project ? project.name : (preset.nameHint || '');
    $('project-short-input').value = project ? (project.shortLabel || '') : '';
    $('btn-project-delete').hidden = !project;
    $('btn-project-import').hidden = Boolean(project);
    $('btn-project-import-zip').hidden = Boolean(project);
    renderProjectIconPreview();

    const listEl = $('project-sources-list');
    listEl.innerHTML = '';
    const options = collectProjectSourceOptions(allAvailableModels());
    const selRoots = new Set(project?.sources?.roots || []);
    const selRepos = new Set(project?.sources?.repos || []);
    if (options.length === 0) {
      listEl.innerHTML = '<div class="empty-mini">暂无可绑定的文件夹或仓库，创建后也可右键模型添加。</div>';
    } else {
      for (const opt of options) {
        const row = document.createElement('label');
        row.className = 'project-source-item';
        const checked = opt.kind === 'repo' ? selRepos.has(opt.rawId) : selRoots.has(opt.rawId);
        row.innerHTML = `
          <input type="checkbox" data-source-kind="${opt.kind}" data-source-id="${escapeHtml(opt.rawId)}" ${checked ? 'checked' : ''} />
          <span class="project-source-name" title="${escapeHtml(opt.label)}">${escapeHtml(opt.label)}</span>
          <span class="project-source-count">${escapeHtml(opt.sub)} · ${opt.count}</span>
        `;
        listEl.appendChild(row);
      }
    }
    modal.hidden = false;
    setTimeout(() => $('project-name-input')?.focus(), 40);
  }

  async function saveProjectFromModal() {
    const name = $('project-name-input').value.trim();
    if (!name) {
      showToast('请输入项目名称', 'error');
      return;
    }
    const shortLabel = $('project-short-input').value.trim();
    const roots = [];
    const repos = [];
    $('project-sources-list').querySelectorAll('input[type="checkbox"]:checked').forEach((input) => {
      if (input.dataset.sourceKind === 'repo') repos.push(input.dataset.sourceId);
      else roots.push(input.dataset.sourceId);
    });
    const payload = {
      name,
      shortLabel,
      sources: { roots, repos, modelIds: editingProjectModelIds },
    };
    if (editingProjectIconDataUrl) payload.iconDataUrl = editingProjectIconDataUrl;
    else if (editingProjectClearIcon) payload.clearIcon = true;

    const btn = $('btn-project-save');
    btn.disabled = true;
    try {
      const url = editingProjectId ? `/api/projects/${encodeURIComponent(editingProjectId)}` : '/api/projects';
      const method = editingProjectId ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '保存项目失败');
      state.projects = data.projects || [];
      $('project-modal').hidden = true;
      if (!editingProjectId && data.project?.id) {
        state.activeProjectId = data.project.id;
        switchMode('library');
      }
      renderModelLists();
      showToast(editingProjectId ? `已更新项目「${name}」` : `已创建项目「${name}」`, 'success');
    } catch (err) {
      showToast(err.message || '保存项目失败', 'error');
    } finally {
      btn.disabled = false;
    }
  }

  async function deleteProject(project) {
    if (!project) return;
    const ok = await openConfirmDialog({
      title: '删除项目',
      message: `确定删除项目「${project.name}」吗？\n仅移除左侧分类与绑定配置，不会删除任何本地模型文件。`,
      confirmText: '确认删除',
    });
    if (!ok) return;
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(project.id)}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '删除项目失败');
      state.projects = data.projects || [];
      if (state.activeProjectId === project.id) state.activeProjectId = '';
      $('project-modal').hidden = true;
      renderModelLists();
      showToast(`已删除项目「${project.name}」`, 'success');
    } catch (err) {
      showToast(err.message || '删除项目失败', 'error');
    }
  }

  function openProjectProgress(title, name, stage) {
    const dialog = $('project-progress');
    const meter = $('project-progress-meter');
    const stop = $('project-progress-stop');
    let stream;
    $('project-progress-title').textContent = title;
    $('project-progress-name').textContent = name;
    dialog.oncancel = event => event.preventDefault();
    stop.onclick = () => {
      state.batchThumbAbort = true;
      stop.disabled = true;
    };
    stop.disabled = false;
    function update(label, done = 0, total = 0, bytes = false) {
      $('project-progress-stage').textContent = label;
      $('project-progress-percent').textContent = total ? Math.floor(done / total * 100) + '%' : '';
      $('project-progress-detail').textContent = total
        ? (bytes ? formatBytes(done) + ' / ' + formatBytes(total) : done + ' / ' + total)
        : '请稍候…';
      if (total) {
        meter.max = total;
        meter.value = done;
      } else meter.removeAttribute('value');
    }
    function disconnect() {
      stream?.close();
      stream = null;
    }
    function connect() {
      if (!window.EventSource) return Promise.resolve('');
      return new Promise(resolve => {
        stream = new EventSource('/api/projects/progress');
        const fallback = () => {
          clearTimeout(timer);
          disconnect();
          resolve('');
        };
        const timer = setTimeout(fallback, 2000);
        stream.onerror = fallback;
        stream.onmessage = event => {
          if (!stream) return;
          const data = JSON.parse(event.data);
          if (data.token) {
            clearTimeout(timer);
            resolve('?progress=' + encodeURIComponent(data.token));
          } else update(data.stage, data.done, data.total);
        };
      });
    }
    update(stage);
    stop.hidden = true;
    dialog.showModal();
    return { update, connect, disconnect, stop, close() { disconnect(); dialog.close(); } };
  }

  function openProjectExportDialog(project) {
    const dialog = $('project-export-dialog');
    const input = $('project-export-name');
    const invalid = /[<>:"/\\|?*\x00-\x1f]/g;
    const defaultName = 'AssetViewer-' + (project.name.replace(invalid, '_').replace(/[. ]+$/, '') || 'Project');
    input.placeholder = defaultName;
    input.value = '';
    input.setCustomValidity('');
    input.oninput = () => input.setCustomValidity('');
    $('project-export-next').textContent = window.showDirectoryPicker ? '选择保存位置' : '继续导出';
    $('project-export-cancel').onclick = () => dialog.close();
    $('project-export-form').onsubmit = event => {
      event.preventDefault();
      const name = input.value.trim() || defaultName;
      if (name.match(invalid) || name.endsWith('.') || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)) {
        input.setCustomValidity('请使用有效的文件夹名称，避免特殊字符、保留名称或末尾的句点。');
        input.reportValidity();
        return;
      }
      dialog.close();
      void exportLibraryProject(project, name);
    };
    dialog.showModal();
  }

  async function exportLibraryProject(project, name) {
    let progress;
    try {
      const libraryIds = new Set(state.libraryModels.map((model) => model.id));
      const temporary = state.sessionModels.find((model) => !libraryIds.has(model.id) && modelMatchesProject(model, project));
      if (temporary) throw new Error(`请先将临时模型「${temporary.name}」导入资源库，再导出项目`);
      if (state.batchThumbRunning) throw new Error('请等待缩略图生成完成后再导出');
      let parent;
      if (window.showDirectoryPicker) {
        try {
          parent = await window.showDirectoryPicker({ id: 'project-export', mode: 'readwrite' });
        } catch (error) {
          if (error.name === 'AbortError') return;
          throw error;
        }
      } else if (!window.confirm('当前环境无法直接写入目录。建议使用桌面版或在本机 Chrome / Edge 打开。是否改为下载 ZIP，解压后即可导入整个文件夹？')) {
        return;
      }
      progress = openProjectProgress('导出项目', project.name, '正在准备项目');
      const missing = state.libraryModels.filter(m => modelMatchesProject(m, project) && !m.thumbUrl);
      if (missing.length) {
        const previous = state.activeModel;
        progress.stop.hidden = false;
        try {
          if (!await generateThumbnails(missing, progress.update)) return;
        } finally {
          progress.stop.hidden = true;
          progress.update('正在恢复预览');
          if (previous) await loadModel(previous);
          else unloadCurrentModel();
        }
      }
      progress.update('正在打包项目');
      const query = await progress.connect();
      const response = await fetch(`/api/projects/${encodeURIComponent(project.id)}/export${query}`);
      progress.disconnect();
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || '导出项目失败');
      }
      const models = Number(response.headers.get('X-Project-Model-Count'));
      const images = Number(response.headers.get('X-Project-Thumbnails'));
      if (images < models && !window.confirm('有 ' + (models - images) + ' 个模型缺少有效缩略图，仍要保存项目吗？')) {
        await response.body.cancel();
        return;
      }
      const total = Number(response.headers.get('Content-Length'));
      let done = 0;
      let lastUpdate = 0;
      const label = '正在接收项目文件';
      progress.update(label, 0, total, true);
      const body = response.body.pipeThrough(new TransformStream({
        transform(chunk, controller) {
          done += chunk.byteLength;
          if (done === total || performance.now() - lastUpdate >= 80) {
            lastUpdate = performance.now();
            progress.update(label, done, total, true);
          }
          controller.enqueue(chunk);
        },
        flush() { progress.update('正在准备写入文件'); },
      }));
      const archive = await new Response(body, { headers: { 'Content-Type': 'application/zip' } }).blob();
      const folder = parent && await writeBackupFolder(parent, archive, name, progress.update);
      if (!parent) downloadBlob(archive, name + '.zip');
      showToast((parent ? '已保存至 ' + parent.name + '/' + folder : '已开始下载 ' + name + '.zip') +
        '，包含 ' + models + ' 个模型、' + images + ' 张缩略图', 'success');
    } catch (error) {
      showToast(error.message || '导出项目失败', 'error');
    } finally {
      progress?.close();
    }
  }

  function uploadProject(file, query, update) {
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open('POST', '/api/projects/import' + query);
      request.responseType = 'json';
      request.setRequestHeader('Content-Type', 'application/zip');
      request.upload.onprogress = e => update('正在传输项目文件', e.loaded, file.size, true);
      request.upload.onload = () => update('正在读取项目清单');
      request.onerror = request.onabort = () => reject(new Error('项目上传中断'));
      request.onload = () => {
        if (request.status === 200 && request.response?.project) resolve(request.response);
        else {
          const message = request.response?.error;
          reject(new Error(message && !message.startsWith('ADM-ZIP:') ? message : '导入失败，请选择完整的 AssetViewer 项目 ZIP 文件'));
        }
      };
      request.send(file);
    });
  }

  async function importLibraryProject(source) {
    const button = $('btn-project-import');
    const folder = Array.isArray(source);
    const name = folder ? source[0].webkitRelativePath.split('/')[0] : source.name;
    const progress = openProjectProgress('导入项目', name, '正在准备导入');
    button.disabled = true;
    try {
      const file = folder ? await packBackupFolder(source, 'project.json', progress.update) : source;
      const query = await progress.connect();
      const result = await uploadProject(file, query, progress.update);
      progress.disconnect();
      progress.update('正在刷新项目列表');
      state.libraryModels = result.models;
      state.projects = result.projects;
      state.librarySearch = '';
      $('library-search').value = '';
      $('project-modal').hidden = true;
      selectLibraryProject(result.project.id);
      showToast(`已导入项目「${result.project.name}」及 ${result.project.sources.modelIds.length} 个模型`, 'success');
    } catch (error) {
      showToast(error.message || '导入项目失败', 'error');
    } finally {
      progress.close();
      button.disabled = false;
    }
  }

  function renderLibraryList(all, isTree) {
    const libList = $('library-list');
    libList.classList.toggle('is-tree', isTree);
    libList.classList.toggle('is-grid', !window.NativeOffline && prefs.libraryView === 'grid');
    libList.innerHTML = '';
    const activeProject = state.activeProjectId
      ? state.projects.find((p) => p.id === state.activeProjectId)
      : null;
    const q = state.librarySearch.trim().toLowerCase();
    const filtered = all.filter((m) => {
      if (activeProject && !modelMatchesProject(m, activeProject)) return false;
      if (state.libraryFilter === 'live2d' && m.engine !== 'live2d') return false;
      if (state.libraryFilter === 'spine' && m.engine !== 'spine') return false;
      if (state.libraryFilter === 'github' && m.source !== 'github') return false;
      if (state.libraryFilter === 'cached' && !m.cached) return false;
      if (state.libraryFilter === 'favorite' && !state.favorites.has(m.id)) return false;
      if (q) {
        const hay = `${m.name} ${m.format || ''} ${m.relDir || ''} ${m.rootLabel || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const dirBanner = $('library-dir-banner');
    const dirBannerLabel = $('library-dir-banner-label');
    if (dirBanner && dirBannerLabel) {
      dirBanner.hidden = !activeProject;
      if (activeProject) {
        dirBannerLabel.textContent = `${activeProject.name} · ${filtered.length}`;
      }
    }

    if (filtered.length === 0) {
      if (window.NativeOffline && all.length === 0) {
        libList.innerHTML = `
          <div class="android-empty-gallery">
            <h4>画廊还没有模型</h4>
            <p>导入本机 Live2D / Spine 模型文件夹或 ZIP，或连接 GitHub 私有库开始离线预览。</p>
            <div class="android-empty-actions">
              <button type="button" class="android-pill-btn primary" data-empty-act="files">选择文件 / ZIP</button>
              <button type="button" class="android-pill-btn" data-empty-act="folder">选择模型目录</button>
              <button type="button" class="android-pill-btn" data-empty-act="github">连接 GitHub</button>
            </div>
          </div>
        `;
        libList.querySelector('[data-empty-act="files"]')?.addEventListener('click', () => window.NativeOffline.pick(false));
        libList.querySelector('[data-empty-act="folder"]')?.addEventListener('click', () => window.NativeOffline.pick(true));
        libList.querySelector('[data-empty-act="github"]')?.addEventListener('click', () => openSettingsTab('github'));
        return;
      }
      libList.innerHTML = `<div class="empty-mini">${state.libraryFilter === 'cached' ? '暂无已缓存的 GitHub 模型，点击任意模型加载后会自动缓存' : '没有匹配的模型'}</div>`;
      return;
    }

    if (isTree) {
      const treeRoots = buildLibraryFolderTree(filtered);
      // On first open in tree mode, expand top-level buckets so user immediately sees subfolders
      if (!state.folderTreeInitialized) {
        state.folderTreeInitialized = true;
        treeRoots.forEach((r) => state.expandedFolders.add(r.key));
      }
      const autoExpand = Boolean(q) || state.libraryFilter === 'cached' || state.libraryFilter === 'favorite';
      renderFolderTreeNodes(treeRoots, libList, autoExpand);
      state._lastTreeRoots = treeRoots;
      return;
    }

    const limit = state.libraryRenderLimit || 60;
    const visible = filtered.slice(0, limit);
    visible.forEach((m) => libList.appendChild(renderModelRow(m, false)));
    if (filtered.length > limit) {
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'btn btn-outline';
      moreBtn.style.marginTop = '6px';
      moreBtn.textContent = `加载更多（已显示 ${visible.length} / ${filtered.length}）`;
      moreBtn.addEventListener('click', () => {
        state.libraryRenderLimit += 80;
        renderModelLists();
      });
      libList.appendChild(moreBtn);
    }
  }

  let activeConfirmResolver = null;
  let activeConfirmHasCheckbox = false;

  function openConfirmDialog({
    title = '确认操作',
    message = '',
    confirmText = '确认',
    cancelText = '取消',
    checkboxLabel = '',
    checkboxChecked = false,
  } = {}) {
    const modal = $('confirm-modal');
    if (!modal) {
      const ok = window.confirm(message || title);
      return Promise.resolve(checkboxLabel ? { confirmed: ok, checked: checkboxChecked } : ok);
    }

    if (activeConfirmResolver) {
      activeConfirmResolver(activeConfirmHasCheckbox ? { confirmed: false, checked: false } : false);
      activeConfirmResolver = null;
    }

    activeConfirmHasCheckbox = Boolean(checkboxLabel);
    $('confirm-modal-title').textContent = title;
    $('confirm-modal-msg').textContent = message;
    $('btn-confirm-ok').textContent = confirmText;
    $('btn-confirm-cancel').textContent = cancelText;

    const checkWrap = $('confirm-modal-check-wrap');
    const checkInput = $('confirm-modal-check');
    const checkLabelEl = $('confirm-modal-check-label');
    if (checkWrap && checkInput && checkLabelEl) {
      checkWrap.hidden = !activeConfirmHasCheckbox;
      checkInput.checked = Boolean(checkboxChecked);
      checkLabelEl.textContent = checkboxLabel || '';
    }

    modal.hidden = false;

    return new Promise((resolve) => {
      activeConfirmResolver = resolve;
    });
  }

  function closeConfirmDialog(confirmed) {
    const modal = $('confirm-modal');
    const checked = Boolean($('confirm-modal-check') && $('confirm-modal-check').checked);
    const hasCb = activeConfirmHasCheckbox;
    if (modal) modal.hidden = true;
    activeConfirmHasCheckbox = false;
    if (activeConfirmResolver) {
      const fn = activeConfirmResolver;
      activeConfirmResolver = null;
      fn(hasCb ? { confirmed: Boolean(confirmed), checked } : Boolean(confirmed));
    }
  }

  function syncRestoreHiddenBtn() {
    const btn = $('btn-restore-hidden-models');
    if (!btn) return;
    const n = state.hiddenLocalCount || 0;
    btn.hidden = n <= 0;
    btn.textContent = `恢复已隐藏的本地模型 (${n})`;
  }

  function syncActiveCardCacheBtn() {
    const m = state.activeModel;
    const ghBtn = $('btn-clear-active-cache');
    if (ghBtn) {
      ghBtn.hidden = !(m && m.source === 'github' && m.cached);
    }
    const localBtn = $('btn-remove-active-local');
    if (localBtn) {
      const canRemoveLocal = Boolean(
        m && m.source !== 'github' && (m.deletable || m.source === 'memory' || m.source === 'local' || m.source === 'upload' || m.source === 'sample')
      );
      localBtn.hidden = !canRemoveLocal;
      if (canRemoveLocal) {
        localBtn.title = m.source === 'upload' ? '清除当前模型导入缓存' : m.source === 'memory' ? '从列表移除当前临时模型' : '移除当前本地资源文件';
      }
    }
  }

  async function clearImportedCache(models, name) {
    const confirmed = await openConfirmDialog({
      title: '清除导入缓存',
      message: `确定清除「${name}」中 ${models.length} 个模型的导入副本吗？之后可从原目录重新导入。`,
      confirmText: '清除缓存',
    });
    if (!confirmed) return;
    try {
      const res = await fetch('/api/models/clear-cache-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelIds: models.map((model) => model.id) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '清除缓存失败');
      state.libraryModels = data.models;
      if (models.some((model) => model.id === state.activeModel?.id) &&
          !state.libraryModels.some((model) => model.id === state.activeModel?.id)) unloadCurrentModel();
      renderModelLists();
      const result = `${data.removedFiles} 个文件，释放 ${formatBytes(data.freedBytes)}`;
      if (data.failedPaths || data.remainingIds.length) {
        showToast(`缓存未清理完（已删除 ${result}）。请检查文件权限或占用情况。`, 'error');
      } else if (data.removedFiles) {
        showToast(`已清除「${name}」的导入缓存（${result}）`, 'success');
      } else {
        showToast(`「${name}」暂无可清理的导入缓存`, 'info');
      }
    } catch (error) {
      showToast(`清除缓存失败：${error.message}`, 'error');
    }
  }

  async function removeLocalModel(model) {
    if (!model || model.source === 'github') return;
    if (model.source === 'upload') return clearImportedCache([model], model.name);

    if (model.source === 'memory') {
      const ok = await openConfirmDialog({
        title: '移除临时模型',
        message: `确定从当前会话列表中移除「${model.name}」吗？（不会删除磁盘上的原始文件）`,
        confirmText: '确认移除',
      });
      if (!ok) return;
      state.sessionModels = state.sessionModels.filter((m) => m.id !== model.id);
      if (state.activeModel && state.activeModel.id === model.id) {
        unloadCurrentModel();
      }
      renderModelLists();
      showToast(`已移除临时模型「${model.name}」`, 'success');
      return;
    }

    const loc = [model.rootLabel, model.relDir].filter(Boolean).join(' / ');
    const ans = await openConfirmDialog({
      title: '移除本地资源文件',
      message: `确定要移除本地模型「${model.name}」吗？${loc ? `\n位置：${loc}` : ''}`,
      confirmText: '确认移除',
      checkboxLabel: '同时从磁盘永久删除该模型的本地文件（不可恢复）',
      checkboxChecked: false,
    });
    if (!ans || !ans.confirmed) return;

    try {
      const res = await fetch(`/api/models/${encodeURIComponent(model.id)}?deleteFiles=${ans.checked ? '1' : '0'}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || '移除失败', 'error');
        return;
      }
      state.libraryModels = data.models || [];
      if (typeof data.hiddenCount === 'number') {
        state.hiddenLocalCount = data.hiddenCount;
      }
      if (state.activeModel && state.activeModel.id === model.id) {
        unloadCurrentModel();
      }
      syncRestoreHiddenBtn();
      renderModelLists();
      if (data.mode === 'hide') {
        showToast(`已从列表移除「${model.name}」（保留本地磁盘文件）`, 'success');
      } else {
        const sizeHint = data.removedFiles > 0 ? `（${data.removedFiles} 个文件，释放 ${formatBytes(data.freedBytes)}）` : '';
        showToast(`已永久删除本地资源「${model.name}」${sizeHint}`, 'success');
      }
    } catch (err) {
      showToast(`移除失败: ${err.message || err}`, 'error');
    }
  }

  async function handleFolderRemoveAction(node) {
    const nodeModels = collectModelsInTreeNode(node);
    if (nodeModels.length === 0) return;
    const imported = nodeModels.filter((model) => model.source === 'upload');
    if (imported.length) return clearImportedCache(imported, node.name);

    const localModels = nodeModels.filter((m) => m.source !== 'github');
    const cachedGhModels = nodeModels.filter((m) => m.source === 'github' && m.cached);
    const ghRepoIds = Array.from(new Set(nodeModels.filter((m) => m.source === 'github' && m.githubRepoId).map((m) => m.githubRepoId)));
    const isSingleGhTopBucket = Boolean(node.isTopBucket && localModels.length === 0 && ghRepoIds.length === 1);

    // 1. Folder containing local models (uploads / local dirs / mounted dirs / samples / session)
    if (localModels.length > 0) {
      const memModels = localModels.filter((m) => m.source === 'memory');
      const diskModels = localModels.filter((m) => m.source !== 'memory');

      if (diskModels.length === 0) {
        const ok = await openConfirmDialog({
          title: '移除文件夹',
          message: `确定从当前会话中移除文件夹「${node.name}」下的 ${memModels.length} 个临时模型吗？（不会影响磁盘文件）`,
          confirmText: '确认移除',
        });
        if (!ok) return;
        const memIds = new Set(memModels.map((m) => m.id));
        state.sessionModels = state.sessionModels.filter((m) => !memIds.has(m.id));
        if (state.activeModel && memIds.has(state.activeModel.id)) unloadCurrentModel();
        renderModelLists();
        showToast(`已移除文件夹「${node.name}」（${memModels.length} 个模型）`, 'success');
        return;
      }

      const ans = await openConfirmDialog({
        title: '移除本地文件夹',
        message: `确定要移除文件夹「${node.name}」下的全部 ${localModels.length} 个本地模型吗？`,
        confirmText: '确认移除',
        checkboxLabel: '同时从磁盘永久删除文件夹内这些模型的本地文件（不可恢复）',
        checkboxChecked: false,
      });
      if (!ans || !ans.confirmed) return;

      try {
        const res = await fetch('/api/models/remove-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            modelIds: diskModels.map((m) => m.id),
            deleteFiles: Boolean(ans.checked),
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          showToast(data.error || '移除文件夹失败', 'error');
          return;
        }
        const removedSet = new Set(localModels.map((m) => m.id));
        if (memModels.length > 0) {
          state.sessionModels = state.sessionModels.filter((m) => !removedSet.has(m.id));
        }
        state.libraryModels = data.models || [];
        if (typeof data.hiddenCount === 'number') {
          state.hiddenLocalCount = data.hiddenCount;
        }
        if (state.activeModel && removedSet.has(state.activeModel.id)) {
          unloadCurrentModel();
        }
        syncRestoreHiddenBtn();
        renderModelLists();
        if (data.mode === 'hide') {
          showToast(`已从列表移除文件夹「${node.name}」（${localModels.length} 个模型，保留磁盘文件）`, 'success');
        } else {
          const sizeHint = data.removedFiles > 0 ? `，共 ${data.removedFiles} 个文件，释放 ${formatBytes(data.freedBytes)}` : '';
          showToast(`已永久删除文件夹「${node.name}」（${localModels.length} 个模型${sizeHint}）`, 'success');
        }
      } catch (err) {
        showToast(`移除文件夹失败: ${err.message || err}`, 'error');
      }
      return;
    }

    // 2. Top-level GitHub repo bucket (when not in 'cached' filter): allow removing repo OR clearing repo cache
    if (isSingleGhTopBucket && state.libraryFilter !== 'cached') {
      const repoId = ghRepoIds[0];
      const ans = await openConfirmDialog({
        title: '移除 GitHub 仓库或清空缓存',
        message: `请选择对 GitHub 仓库「${node.name}」（共 ${node.totalCount} 个模型，已缓存 ${cachedGhModels.length} 个）的操作：`,
        confirmText: '确认执行',
        checkboxLabel: '同时从配置中移除该 GitHub 仓库（取消勾选则仅清空该仓库本地缓存）',
        checkboxChecked: true,
      });
      if (!ans || !ans.confirmed) return;

      try {
        if (ans.checked) {
          const res = await fetch(`/api/github/repos/${encodeURIComponent(repoId)}`, { method: 'DELETE' });
          const data = await res.json();
          if (!res.ok) {
            showToast(data.error || '移除仓库失败', 'error');
            return;
          }
          state.githubRepos = data.repos || [];
          state.githubCache = data.cache || state.githubCache;
          state.libraryModels = data.models || [];
          if (state.activeModel && state.activeModel.githubRepoId === repoId) {
            unloadCurrentModel();
          }
          renderGitHubRepos();
          renderModelLists();
          showToast(`已移除 GitHub 仓库「${node.name}」并清空其缓存`, 'success');
        } else {
          const res = await fetch('/api/github/cache/clear', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ repoId }),
          });
          const data = await res.json();
          if (!res.ok) {
            showToast(data.error || '清空缓存失败', 'error');
            return;
          }
          state.githubCache = data.cache || state.githubCache;
          state.ghAssetRev = Date.now().toString(36);
          state.libraryModels.forEach((m) => { if (m.githubRepoId === repoId) m.cached = false; });
          if (state.activeModel && state.activeModel.githubRepoId === repoId) {
            state.activeModel.cached = false;
          }
          syncActiveCardCacheBtn();
          renderGitHubRepos();
          renderModelLists();
          showToast(`已清空仓库「${node.name}」的全部本地缓存`, 'success');
        }
      } catch (err) {
        showToast(`操作失败: ${err.message || err}`, 'error');
      }
      return;
    }

    // 3. GitHub subfolder with cached models: clear cache for all cached models inside this folder
    if (cachedGhModels.length > 0) {
      const ok = await openConfirmDialog({
        title: '清除文件夹缓存',
        message: `确定要清除文件夹「${node.name}」下已缓存的 ${cachedGhModels.length} 个 GitHub 模型缓存吗？清除后下次打开需要重新下载。`,
        confirmText: '确认清除',
      });
      if (!ok) return;

      try {
        const res = await fetch('/api/models/clear-cache-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ modelIds: cachedGhModels.map((m) => m.id) }),
        });
        const data = await res.json();
        if (!res.ok) {
          showToast(data.error || '清除缓存失败', 'error');
          return;
        }
        const clearedIds = new Set(cachedGhModels.map((m) => m.id));
        state.libraryModels.forEach((m) => { if (clearedIds.has(m.id)) m.cached = false; });
        if (state.activeModel && clearedIds.has(state.activeModel.id)) {
          state.activeModel.cached = false;
        }
        if (data.cache) {
          state.githubCache = data.cache;
          renderGitHubRepos();
        }
        state.ghAssetRev = Date.now().toString(36);
        syncActiveCardCacheBtn();
        renderModelLists();
        showToast(
          `已清除文件夹「${node.name}」下 ${cachedGhModels.length} 个模型的缓存（${data.removedFiles} 个文件，释放 ${formatBytes(data.freedBytes)}）`,
          'success'
        );
      } catch (err) {
        showToast(`清除缓存失败: ${err.message || err}`, 'error');
      }
    }
  }

  async function clearSingleModelCache(model) {
    if (!model || model.source !== 'github') return;
    const ok = await openConfirmDialog({
      title: '清除模型缓存',
      message: `确定要清除「${model.name}」的本地缓存吗？清除后下次打开该模型将重新从 GitHub 下载。`,
      confirmText: '确认清除',
    });
    if (!ok) return;
    try {
      const res = await fetch(`/api/models/${encodeURIComponent(model.id)}/cache`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || '清除缓存失败', 'error');
        return;
      }
      model.cached = Boolean(data.cached);
      const libMatch = state.libraryModels.find((x) => x.id === model.id);
      if (libMatch) libMatch.cached = Boolean(data.cached);
      if (state.activeModel && state.activeModel.id === model.id) {
        state.activeModel.cached = Boolean(data.cached);
      }
      if (data.cache) {
        state.githubCache = data.cache;
        renderGitHubRepos();
      }
      state.ghAssetRev = Date.now().toString(36);
      syncActiveCardCacheBtn();
      renderModelLists();
      if (data.removedFiles > 0) {
        showToast(`已清除「${model.name}」的缓存（${data.removedFiles} 个文件，释放 ${formatBytes(data.freedBytes)}）`, 'success');
      } else {
        showToast(`「${model.name}」暂无本地缓存文件`, 'info');
      }
    } catch (err) {
      showToast(`清除缓存失败: ${err.message || err}`, 'error');
    }
  }

  function stopBackgroundMotionPrefetch() {
    if (state.motionPrefetchAbort) {
      try { state.motionPrefetchAbort.abort(); } catch { /* ignore */ }
      state.motionPrefetchAbort = null;
    }
    state.motionPrefetchState = null;
  }

  function updateMotionPrefetchBanner() {
    const info = state.motionPrefetchState;
    document.querySelectorAll('.motion-prefetch-bar').forEach((el) => {
      if (!info || info.done >= info.total) {
        el.remove();
        return;
      }
      const pct = info.total > 0 ? Math.min(100, Math.round((info.done / info.total) * 100)) : 0;
      const label = el.querySelector('.motion-prefetch-label');
      const fill = el.querySelector('.motion-prefetch-fill');
      if (label) label.textContent = `后台预热动作 ${info.done}/${info.total}`;
      if (fill) fill.style.width = `${pct}%`;
    });
  }

  async function startBackgroundMotionPrefetch(model, seq) {
    if (window.NativeOffline) return; // Android downloads all referenced motions before reporting cached.
    stopBackgroundMotionPrefetch();
    if (!model || model.source !== 'github' || model.engine !== 'live2d') return;
    const ctrl = new AbortController();
    state.motionPrefetchAbort = ctrl;
    try {
      const res = await fetch(`/api/models/${encodeURIComponent(model.id)}/prefetch-motions`, {
        method: 'POST',
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) return;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let renderedBar = false;
      while (true) {
        if (seq !== state.loadSeq) {
          try { reader.cancel(); } catch { /* ignore */ }
          return;
        }
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const ev = JSON.parse(line);
            if (seq !== state.loadSeq) return;
            if (ev.type === 'start' && ev.total > 0) {
              state.motionPrefetchState = { modelId: model.id, done: 0, total: ev.total };
            } else if (ev.type === 'progress') {
              state.motionPrefetchState = { modelId: model.id, done: ev.done, total: ev.total };
              // Only show the mini bar if not already 100% cache hit
              if (!renderedBar && ev.cacheHits < ev.done && ev.done < ev.total) {
                renderedBar = true;
                renderInspectorUI();
              } else if (renderedBar) {
                updateMotionPrefetchBanner();
              }
            } else if (ev.type === 'done') {
              state.motionPrefetchState = null;
              if (renderedBar) updateMotionPrefetchBanner();
              if (ev.rateLimit) showToast(ev.rateLimit.error, 'error');
            }
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // aborted or non-fatal
    } finally {
      if (state.motionPrefetchAbort === ctrl) {
        state.motionPrefetchAbort = null;
      }
      if (seq === state.loadSeq && state.motionPrefetchState) {
        state.motionPrefetchState = null;
        updateMotionPrefetchBanner();
      }
    }
  }

  function unloadCurrentModel() {
    stopBackgroundMotionPrefetch();
    if (live2dEngine) live2dEngine.unload();
    if (spineEngine) spineEngine.unload();
    live2dCanvas.hidden = true;
    spineCanvas.hidden = true;
    state.activeModel = null;
    state.activeEngine = null;
    state.spineAtlasPma = null;
    syncSpinePma();
    state.inspectorData = null;
    syncActiveCardCacheBtn();
    $('stage-empty').hidden = false;
    $('stage-toolbar').hidden = true;
    $('stage-status-pill').hidden = true;
    syncStageModelNavigation();
    $('inspector-dock').hidden = true;
    $('quick-panel').hidden = true;
    syncAndroidStageUI();
  }

  async function prefetchGitHubModel(model, seq) {
    if (!model || model.source !== 'github') return { ok: true, failedFiles: [], succeeded: 0, total: 0 };
    if (window.NativeOffline) {
      const response = await fetch(`/api/models/${encodeURIComponent(model.id)}/prefetch`, { method: 'POST' });
      const data = await response.json();
      if (!response.ok || !data.model) throw new Error(data.error || 'GitHub 模型下载失败，请检查网络后重试');
      if (seq === state.loadSeq) Object.assign(model, data.model);
      return { ok: true, failedFiles: [], succeeded: 1, total: 1 };
    }
    const result = { ok: true, failedFiles: [], succeeded: 0, total: 0 };
    try {
      const res = await fetch(`/api/models/${encodeURIComponent(model.id)}/prefetch`, { method: 'POST' });
      if (!res.ok || !res.body) {
        result.ok = false;
        if (res.status === 429) {
          result.rateLimit = await res.json();
          return result;
        }
        result.failedFiles.push(`预拉取接口返回 HTTP ${res.status}`);
        return result;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const startedAt = performance.now();
      let buf = '';
      let lastPct = 0;

      const calcProgress = (ev, currentFile = '') => {
        const loaded = Number(ev.overallLoaded) || 0;
        const totalB = Number(ev.overallTotal) || 0;
        let pct = 0;
        if (totalB > 0) {
          pct = Math.min(100, Math.round((loaded / totalB) * 100));
        } else if (ev.total > 0) {
          const frac = ev.fileTotal > 0 ? Math.min(1, (ev.received || 0) / ev.fileTotal) : 0;
          pct = Math.min(100, Math.round((((ev.done || 0) + frac) / ev.total) * 100));
        }
        // Keep progress monotonic for smoother visual feel
        if (ev.type !== 'start' && pct < lastPct) pct = lastPct;
        lastPct = pct;

        const elapsedSec = Math.max(0.25, (performance.now() - startedAt) / 1000);
        const speedStr = loaded > 0 && elapsedSec > 0.35 ? ` · ${formatBytes(loaded / elapsedSec)}/s` : '';
        const bytesStr = totalB > 0 ? `${formatBytes(loaded)} / ${formatBytes(totalB)}` : '';
        const detail = [currentFile, bytesStr].filter(Boolean).join(' · ');
        return { pct, detail, meta: `${pct}%${speedStr}` };
      };

      while (true) {
        if (seq !== state.loadSeq) {
          try { reader.cancel(); } catch { /* ignore */ }
          return result;
        }
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const ev = JSON.parse(line);
            if (seq !== state.loadSeq) return result;
            if (ev.type === 'start' && ev.total > 0) {
              result.total = ev.total;
              const p = calcProgress(ev, `共 ${ev.total} 个核心文件`);
              setLoading(true, `正在下载核心资源 (0/${ev.total})`, p);
            } else if (ev.type === 'chunk') {
              const p = calcProgress(ev, ev.file || '');
              setLoading(true, `正在下载核心资源 (${ev.done}/${ev.total})`, p);
            } else if (ev.type === 'progress') {
              result.total = ev.total || result.total;
              if (typeof ev.succeeded === 'number') result.succeeded = ev.succeeded;
              const p = calcProgress(ev, ev.file || '');
              if (ev.ok === false) {
                setLoading(true, `拉取失败 (${ev.done}/${ev.total}) · ${ev.file || ''}`, p);
              } else {
                setLoading(true, `正在下载核心资源 (${ev.succeeded || ev.done}/${ev.total})`, p);
              }
            } else if (ev.type === 'done') {
              result.total = ev.total || result.total;
              result.succeeded = typeof ev.succeeded === 'number' ? ev.succeeded : result.succeeded;
              result.failedFiles = Array.isArray(ev.failedFiles) ? ev.failedFiles : [];
              result.rateLimit = ev.rateLimit;
              result.ok = !result.rateLimit && result.failedFiles.length === 0;
              if (result.ok) {
                const totalB = Number(ev.overallTotal) || 0;
                setLoading(true, '资源下载完成，正在初始化渲染...', {
                  pct: 100,
                  detail: totalB > 0 ? `共 ${formatBytes(totalB)}` : `共 ${result.total} 个文件`,
                  meta: '100%',
                });
              }
            }
          } catch {
            // ignore
          }
        }
      }
    } catch (err) {
      result.ok = false;
      result.failedFiles.push(err.message || '预拉取请求中断');
    }
    return result;
  }

  async function loadModel(model, { refreshEntry = false } = {}) {
    if (clearingAllCache) return;
    if (window.NativeOffline && !state.batchThumbRunning) {
      document.querySelector('.android-nav [data-panel="stage"]')?.click();
    }
    const seq = ++state.loadSeq;
    stopBackgroundMotionPrefetch();
    let lastPrefetchError = '';
    setLoading(true, t('loadingModel'));
    try {
      if (live2dEngine) live2dEngine.unload();
      if (spineEngine) spineEngine.unload();

      state.activeModel = model;
      state.activeEngine = model.engine;
      state.spineAtlasPma = null;
      syncSpinePma();
      state.sidebarSearch = '';
      state.quickSearch = '';
      $('sidebar-inspector-search').value = '';
      $('quick-panel-search').value = '';

      $('inspector-dock').hidden = false;
      $('inspector-dock').classList.remove('collapsed');

      if (model.source === 'github') {
        const pf = await prefetchGitHubModel(model, seq);
        if (seq !== state.loadSeq) return;
        if (pf.rateLimit) {
          model.cached = false;
          throw new Error(pf.rateLimit.error);
        }
        if (pf && pf.failedFiles && pf.failedFiles.length > 0) {
          lastPrefetchError = pf.failedFiles[0];
          model.cached = false;
          // If all files failed (e.g. proxy down / network unreachable), fail fast with the exact cause
          if (pf.total > 0 && pf.succeeded === 0) {
            throw new Error(`核心资源拉取失败（0/${pf.total}）：${pf.failedFiles[0]}`);
          }
          showToast(`部分资源预拉取失败，将尝试直接加载：${pf.failedFiles[0]}`, 'error');
        } else {
          model.cached = true;
        }
        setLoading(true, '正在解码贴图与初始化 WebGL...', {
          pct: 100,
          detail: '核心资源已就绪',
          meta: '100%',
        });
      }

      const withGhRev = (u) =>
        model.source === 'github' && typeof u === 'string' && u.startsWith('/gh-raw/')
          ? `/gh-raw-v/${state.ghAssetRev}/${u.slice('/gh-raw/'.length)}`
          : u;

      let inspectorData;
      if (model.engine === 'live2d') {
        spineCanvas.hidden = true;
        live2dCanvas.hidden = false;
        let source = model.localFiles || withGhRev(model.entryUrl);
        if (refreshEntry && typeof source === 'string') {
          const entryUrl = new URL(source, location.href);
          entryUrl.searchParams.set('motionNames', Date.now().toString(36));
          source = entryUrl.href;
        }
        inspectorData = await live2dEngine.load(source);
        if (seq !== state.loadSeq) return;
        state.sidebarTab = 'motions';
        state.quickTab = 'motions';
      } else if (model.engine === 'spine') {
        live2dCanvas.hidden = true;
        spineCanvas.hidden = false;
        const loadModelDesc = model.source === 'github'
          ? { ...model, entryUrl: withGhRev(model.entryUrl), atlasUrl: withGhRev(model.atlasUrl) }
          : model;
        inspectorData = await spineEngine.load(loadModelDesc, (pma) => {
          if (seq !== state.loadSeq || state.activeModel !== model) return;
          state.spineAtlasPma = pma;
          syncSpinePma();
        });
        if (seq !== state.loadSeq) return;
        state.sidebarTab = 'animations';
        state.quickTab = 'animations';
      } else {
        throw new Error(`不支持的模型引擎: ${model.engine}`);
      }

      state.inspectorData = inspectorData;
      $('stage-empty').hidden = true;
      $('stage-toolbar').hidden = false;
      $('stage-status-pill').hidden = false;
      $('stage-model-label').textContent = `${model.name} · ${model.format}`;
      $('stage-model-label').dataset.modelId = model.id;

      // Update active model card
      $('active-model-tag').textContent = (model.format || model.engine).toUpperCase();
      $('active-model-name').textContent = model.name;
      $('active-model-sub').textContent = model.relDir || model.remoteUrl || model.rootLabel || 'Local Session';
      renderActiveCardThumb(model);
      syncActiveCardCacheBtn();

      // Sync favorite icon & Quick Panel visibility
      $('st-favorite').classList.toggle('favorited', state.favorites.has(model.id));
      $('quick-panel').hidden = !prefs.quickPanel;

      renderModelLists();
      renderInspectorUI();
      if (prefs.mode === 'files') {
        loadModelFileTree(model);
      }
      showStageBanner(`已加载 ${model.name} (${model.format})`);

      // Silently warm up Live2D motions in the background so clicking any motion plays immediately
      if (model.source === 'github' && model.engine === 'live2d') {
        startBackgroundMotionPrefetch(model, seq);
      }

      // Auto-capture real rendered 160x160 portrait thumbnail if missing
      if (!model.thumbUrl && !state.batchThumbRunning && model.source !== 'memory') {
        const capturedId = model.id;
        setTimeout(() => {
          if (state.activeModel && state.activeModel.id === capturedId && !state.activeModel.thumbUrl) {
            saveModelThumbnail(state.activeModel, 'auto', true);
          }
        }, 420);
      }
      return true;
    } catch (err) {
      if (seq !== state.loadSeq) return;
      console.error(err);
      let detail = err.message || String(err);
      if (err && (err.status || err.url)) {
        const fileHint = err.url ? String(err.url).split('/').pop().split('?')[0] : '';
        const statusHint = err.status ? `HTTP ${err.status}` : '';
        const extra = [fileHint, statusHint].filter(Boolean).join(', ');
        if (extra) detail = `${detail} (${extra})`;
      }
      if (lastPrefetchError && !detail.includes(lastPrefetchError)) {
        detail = `${detail} — ${lastPrefetchError}`;
      }
      showToast(`模型加载失败: ${detail}`, 'error');
    } finally {
      if (seq === state.loadSeq) {
        setLoading(false);
      }
    }
  }

  // Inspector UI rendering (Shared between Sidebar Inspector and Floating Quick Panel!)
  function getTabsForEngine(engine) {
    if (engine === 'spine') {
      return [
        { id: 'animations', label: t('tabAnimations') },
        { id: 'skins', label: t('tabSkins') },
        { id: 'slots', label: t('tabSlots') },
      ];
    }
    return [
      { id: 'motions', label: t('tabMotions') },
      { id: 'expressions', label: t('tabExpressions') },
      { id: 'parameters', label: t('tabParams') },
      { id: 'parts', label: t('tabParts') },
    ];
  }

  function renderInspectorUI() {
    if (!state.activeModel || !state.inspectorData) return;
    renderInspectorTarget('sidebar', $('sidebar-inspector-tabs'), $('sidebar-inspector-content'), state.sidebarTab, state.sidebarSearch);
    renderInspectorTarget('quick', $('quick-panel-tabs'), $('quick-panel-content'), state.quickTab, state.quickSearch);
    syncAndroidStageUI();
  }

  async function cleanMotionNames(model) {
    if (state.motionNamesPending.has(model.id)) return;
    const confirmed = await openConfirmDialog({
      title: t('cleanMotionNames'),
      message: t('cleanMotionNamesPrompt'),
      confirmText: t('cleanMotionNames'),
      cancelText: t('cleanMotionNamesCancel'),
    });
    if (!confirmed || state.motionNamesPending.has(model.id)) return;
    const loadSeq = state.loadSeq;
    state.motionNamesPending.add(model.id);
    renderInspectorUI();
    try {
      const res = await fetch(`/api/models/${encodeURIComponent(model.id)}/clean-motion-names`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error || res.status);
      const message = result.renamed
        ? t('cleanMotionNamesDone').replace('{count}', result.renamed)
        : t('cleanMotionNamesNone');
      const skipped = result.skipped ? ` ${t('cleanMotionNamesSkipped').replace('{count}', result.skipped)}` : '';
      const retained = result.retained ? ` ${t('cleanMotionNamesRetained').replace('{count}', result.retained)}` : '';
      showToast(message + skipped + retained, result.renamed ? 'success' : 'info');
      if (result.renamed && state.activeModel?.id === model.id && loadSeq === state.loadSeq) {
        await loadModel(model, { refreshEntry: true });
      }
    } catch (error) {
      showToast(`${t('cleanMotionNamesFailed')} ${error.message}`, 'error');
    } finally {
      state.motionNamesPending.delete(model.id);
      renderInspectorUI();
    }
  }

  function renderInspectorTarget(scope, tabsContainer, contentContainer, activeTab, searchQuery) {
    const tabs = getTabsForEngine(state.activeEngine);
    tabsContainer.innerHTML = '';
    tabs.forEach((tab) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `inspector-tab${tab.id === activeTab ? ' active' : ''}`;
      btn.textContent = tab.label;
      btn.addEventListener('click', () => {
        if (scope === 'sidebar') state.sidebarTab = tab.id;
        else state.quickTab = tab.id;
        renderInspectorUI();
      });
      tabsContainer.appendChild(btn);
    });

    if (scope === 'sidebar') {
      const showSearch = ['motions', 'parameters', 'parts', 'animations', 'slots'].includes(activeTab);
      $('sidebar-inspector-search-wrap').hidden = !showSearch;
      $('sidebar-inspector-search').placeholder = `${t('searchPlaceholder')} ${tabs.find((x) => x.id === activeTab)?.label || ''}`;
    } else {
      $('quick-panel-search').placeholder = `${t('searchPlaceholder')} ${tabs.find((x) => x.id === activeTab)?.label || ''}`;
    }

    contentContainer.innerHTML = '';
    const q = (searchQuery || '').trim().toLowerCase();
    const data = state.inspectorData;

    if (state.activeEngine === 'live2d') {
      if (activeTab === 'motions') {
        const model = state.activeModel;
        if (model.cubismVersion === 4 && ['local', 'upload'].includes(model.source) && data.motions?.length) {
          const actions = document.createElement('div');
          actions.className = 'motion-name-actions';
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'btn-mini-outline';
          button.disabled = state.motionNamesPending.has(model.id);
          button.textContent = t('cleanMotionNames');
          button.addEventListener('click', () => cleanMotionNames(model));
          actions.appendChild(button);
          contentContainer.appendChild(actions);
        }
        const pf = state.motionPrefetchState;
        if (pf && state.activeModel && pf.modelId === state.activeModel.id && pf.done < pf.total) {
          const pct = pf.total > 0 ? Math.min(100, Math.round((pf.done / pf.total) * 100)) : 0;
          const pfBar = document.createElement('div');
          pfBar.className = 'motion-prefetch-bar';
          pfBar.innerHTML = `
            <span class="motion-prefetch-label">后台预热动作 ${pf.done}/${pf.total}</span>
            <span class="motion-prefetch-track"><span class="motion-prefetch-fill" style="width:${pct}%"></span></span>
          `;
          contentContainer.appendChild(pfBar);
        }
        const list = (data.motions || []).filter((m) => !q || `${m.name} ${m.group}`.toLowerCase().includes(q));
        if (list.length === 0) {
          contentContainer.insertAdjacentHTML('beforeend', `<div class="empty-mini">${t('noItems')}</div>`);
          return;
        }
        list.forEach((m, idx) => {
          const isActive = live2dEngine && live2dEngine.activeMotionKey === m.key;
          const idxLabel = String(idx + 1).padStart(2, '0');
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `motion-item${isActive ? ' active' : ''}`;
          btn.dataset.motionKey = m.key;
          btn.dataset.motionIndex = idxLabel;
          btn.innerHTML = `
            ${isActive ? '<span class="motion-wave"><span></span><span></span><span></span></span>' : `<span class="motion-index">${idxLabel}</span>`}
            <span class="motion-name" title="${escapeHtml(m.name)}">${escapeHtml(m.name)}</span>
            ${m.group ? `<span class="motion-group-tag">${escapeHtml(m.group)}</span>` : ''}
            ${isActive ? '<span class="motion-progress-bar"><span class="motion-progress-fill"></span></span>' : ''}
          `;
          btn.addEventListener('click', () => {
            live2dEngine.playMotion(m.group, m.index, { repeat: true });
            updateActiveMotionHighlight(m.key);
          });
          contentContainer.appendChild(btn);
        });
      } else if (activeTab === 'expressions') {
        const list = (data.expressions || []).filter((e) => !q || e.name.toLowerCase().includes(q));
        if (list.length === 0) {
          contentContainer.innerHTML = `<div class="empty-mini">${t('noItems')}</div>`;
          return;
        }
        list.forEach((exp, idx) => {
          const isActive = live2dEngine && live2dEngine.activeExpression === exp.index;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `motion-item${isActive ? ' active' : ''}`;
          btn.innerHTML = `
            <span class="motion-index">${String(idx + 1).padStart(2, '0')}</span>
            <span class="motion-name">${escapeHtml(exp.name)}</span>
          `;
          btn.addEventListener('click', () => {
            live2dEngine.playExpression(exp.index);
            renderInspectorUI();
          });
          contentContainer.appendChild(btn);
        });
      } else if (activeTab === 'parameters') {
        const list = (data.parameters || []).filter((p) => !q || p.id.toLowerCase().includes(q));
        const bar = document.createElement('div');
        bar.className = 'panel-toolbar-row';
        bar.innerHTML = `<span>${list.length} / ${(data.parameters || []).length}</span><button class="text-btn" type="button">${t('resetAll')}</button>`;
        bar.querySelector('button').addEventListener('click', () => {
          live2dEngine.resetAllParameters(data.parameters || []);
          (data.parameters || []).forEach((p) => { p.value = p.defaultValue; });
          renderInspectorUI();
        });
        contentContainer.appendChild(bar);

        if (list.length === 0) {
          contentContainer.insertAdjacentHTML('beforeend', `<div class="empty-mini">${t('noItems')}</div>`);
          return;
        }
        list.forEach((p) => {
          const override = live2dEngine.paramOverrides.get(p.id);
          const curVal = override ? override.value : p.value;
          const step = Math.abs(p.max - p.min) <= 2 ? 0.01 : 0.1;

          const row = document.createElement('div');
          row.className = 'param-item';
          row.innerHTML = `
            <div class="param-header">
              <span class="param-label" title="${escapeHtml(p.id)}">${escapeHtml(p.id)}</span>
            </div>
            <div class="param-controls">
              <input type="range" class="range-slider" min="${p.min}" max="${p.max}" step="${step}" value="${curVal}" />
              <input type="number" class="num-input" min="${p.min}" max="${p.max}" step="${step}" value="${Number(curVal).toFixed(2)}" />
              <button type="button" class="icon-btn-sm" title="重置">↺</button>
            </div>
          `;
          const slider = row.querySelector('.range-slider');
          const num = row.querySelector('.num-input');
          const resetBtn = row.querySelector('.icon-btn-sm');

          slider.addEventListener('input', () => {
            const v = parseFloat(slider.value);
            num.value = v.toFixed(2);
            p.value = v;
            live2dEngine.setParameter(p.id, p.index, v);
          });
          num.addEventListener('change', () => {
            const v = Math.min(p.max, Math.max(p.min, parseFloat(num.value) || 0));
            slider.value = v;
            num.value = v.toFixed(2);
            p.value = v;
            live2dEngine.setParameter(p.id, p.index, v);
          });
          resetBtn.addEventListener('click', () => {
            p.value = p.defaultValue;
            slider.value = p.defaultValue;
            num.value = Number(p.defaultValue).toFixed(2);
            live2dEngine.resetParameter(p.id, p.index, p.defaultValue);
          });
          contentContainer.appendChild(row);
        });
      } else if (activeTab === 'parts') {
        const list = (data.parts || []).filter((p) => !q || p.id.toLowerCase().includes(q));
        const bar = document.createElement('div');
        bar.className = 'panel-toolbar-row';
        bar.innerHTML = `<span>${list.length} / ${(data.parts || []).length}</span><button class="text-btn" type="button">${t('resetAll')}</button>`;
        bar.querySelector('button').addEventListener('click', () => {
          live2dEngine.resetAllParts(data.parts || []);
          (data.parts || []).forEach((p) => { p.opacity = 1; });
          renderInspectorUI();
        });
        contentContainer.appendChild(bar);

        if (list.length === 0) {
          contentContainer.insertAdjacentHTML('beforeend', `<div class="empty-mini">${t('noItems')}</div>`);
          return;
        }
        list.forEach((p) => {
          const override = live2dEngine.partOverrides.get(p.id);
          const curOp = override ? override.opacity : p.opacity;

          const row = document.createElement('div');
          row.className = 'param-item';
          row.innerHTML = `
            <div class="param-header">
              <span class="param-label" title="${escapeHtml(p.id)}">${escapeHtml(p.id)}</span>
            </div>
            <div class="param-controls">
              <input type="range" class="range-slider" min="0" max="1" step="0.01" value="${curOp}" />
              <input type="number" class="num-input" min="0" max="1" step="0.05" value="${Number(curOp).toFixed(2)}" />
              <button type="button" class="icon-btn-sm" title="显示/隐藏">${curOp > 0 ? '👁' : '✕'}</button>
            </div>
          `;
          const slider = row.querySelector('.range-slider');
          const num = row.querySelector('.num-input');
          const toggleBtn = row.querySelector('.icon-btn-sm');

          slider.addEventListener('input', () => {
            const v = parseFloat(slider.value);
            num.value = v.toFixed(2);
            p.opacity = v;
            toggleBtn.textContent = v > 0 ? '👁' : '✕';
            live2dEngine.setPartOpacity(p.id, p.index, v);
          });
          num.addEventListener('change', () => {
            const v = Math.min(1, Math.max(0, parseFloat(num.value) || 0));
            slider.value = v;
            num.value = v.toFixed(2);
            p.opacity = v;
            toggleBtn.textContent = v > 0 ? '👁' : '✕';
            live2dEngine.setPartOpacity(p.id, p.index, v);
          });
          toggleBtn.addEventListener('click', () => {
            const next = p.opacity > 0 ? 0 : 1;
            p.opacity = next;
            slider.value = next;
            num.value = next.toFixed(2);
            toggleBtn.textContent = next > 0 ? '👁' : '✕';
            live2dEngine.setPartOpacity(p.id, p.index, next);
          });
          contentContainer.appendChild(row);
        });
      }
    } else if (state.activeEngine === 'spine') {
      if (activeTab === 'animations') {
        const ctrl = document.createElement('div');
        ctrl.className = 'spine-controls-bar';
        ctrl.innerHTML = `
          <div class="spine-controls-row">
            <button class="btn btn-outline" style="height:28px;padding:0 10px;font-size:12px;" data-act="playpause" type="button">${spineEngine.paused ? `▶ ${t('play')}` : `⏸ ${t('pause')}`}</button>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
              <input type="checkbox" data-act="loop" ${spineEngine.loop ? 'checked' : ''} /> ${t('loop')}
            </label>
            <span class="ml-auto" style="font-family:var(--font-mono);">${spineEngine.speed.toFixed(2)}x</span>
          </div>
          <div class="spine-controls-row">
            <span>${t('speed')}</span>
            <input type="range" class="range-slider" data-act="speed" min="0.2" max="2.0" step="0.05" value="${spineEngine.speed}" />
          </div>
        `;
        ctrl.querySelector('[data-act="playpause"]').addEventListener('click', () => {
          spineEngine.setPaused(!spineEngine.paused);
          renderInspectorUI();
        });
        ctrl.querySelector('[data-act="loop"]').addEventListener('change', (e) => {
          spineEngine.setLoop(e.target.checked);
        });
        ctrl.querySelector('[data-act="speed"]').addEventListener('input', (e) => {
          spineEngine.setSpeed(parseFloat(e.target.value));
          ctrl.querySelector('.ml-auto').textContent = `${spineEngine.speed.toFixed(2)}x`;
        });
        contentContainer.appendChild(ctrl);

        const list = (data.animations || []).filter((a) => !q || a.name.toLowerCase().includes(q));
        if (list.length === 0) {
          contentContainer.insertAdjacentHTML('beforeend', `<div class="empty-mini">${t('noItems')}</div>`);
          return;
        }
        list.forEach((a, idx) => {
          const isActive = spineEngine.activeAnimation === a.name;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `motion-item${isActive ? ' active' : ''}`;
          btn.dataset.motionKey = a.name;
          btn.innerHTML = `
            ${isActive ? '<span class="motion-wave"><span></span><span></span><span></span></span>' : `<span class="motion-index">${String(idx + 1).padStart(2, '0')}</span>`}
            <span class="motion-name">${escapeHtml(a.name)}</span>
            <span class="motion-group-tag">${a.duration.toFixed(2)}s</span>
            ${isActive ? '<span class="motion-progress-bar"><span class="motion-progress-fill"></span></span>' : ''}
          `;
          btn.addEventListener('click', () => {
            spineEngine.playAnimation(a.name);
            renderInspectorUI();
          });
          contentContainer.appendChild(btn);
        });
      } else if (activeTab === 'skins') {
        const list = (data.skins || []).filter((s) => !q || s.name.toLowerCase().includes(q));
        if (list.length === 0) {
          contentContainer.innerHTML = `<div class="empty-mini">${t('noItems')}</div>`;
          return;
        }
        list.forEach((s, idx) => {
          const isActive = spineEngine.activeSkin === s.name;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `motion-item${isActive ? ' active' : ''}`;
          btn.innerHTML = `
            <span class="motion-index">${String(idx + 1).padStart(2, '0')}</span>
            <span class="motion-name">${escapeHtml(s.name)}</span>
          `;
          btn.addEventListener('click', () => {
            spineEngine.setSkin(s.name);
            renderInspectorUI();
          });
          contentContainer.appendChild(btn);
        });
      } else if (activeTab === 'slots') {
        const list = (data.slots || []).filter((s) => !q || s.name.toLowerCase().includes(q));
        const bar = document.createElement('div');
        bar.className = 'panel-toolbar-row';
        bar.innerHTML = `<span>${list.length} / ${(data.slots || []).length}</span><button class="text-btn" type="button">${t('resetAll')}</button>`;
        bar.querySelector('button').addEventListener('click', () => {
          spineEngine.resetAllSlots();
          (data.slots || []).forEach((s) => { s.alpha = 1; });
          renderInspectorUI();
        });
        contentContainer.appendChild(bar);

        list.forEach((s) => {
          const row = document.createElement('div');
          row.className = 'param-item';
          row.innerHTML = `
            <div class="param-header">
              <span class="param-label" title="${escapeHtml(s.name)}">${escapeHtml(s.name)}</span>
            </div>
            <div class="param-controls">
              <input type="range" class="range-slider" min="0" max="1" step="0.01" value="${s.alpha}" />
              <input type="number" class="num-input" min="0" max="1" step="0.05" value="${Number(s.alpha).toFixed(2)}" />
              <button type="button" class="icon-btn-sm">${s.alpha > 0 ? '👁' : '✕'}</button>
            </div>
          `;
          const slider = row.querySelector('.range-slider');
          const num = row.querySelector('.num-input');
          const toggleBtn = row.querySelector('.icon-btn-sm');
          slider.addEventListener('input', () => {
            const v = parseFloat(slider.value);
            s.alpha = v;
            num.value = v.toFixed(2);
            toggleBtn.textContent = v > 0 ? '👁' : '✕';
            spineEngine.setSlotAlpha(s.index, v);
          });
          num.addEventListener('change', () => {
            const v = Math.min(1, Math.max(0, parseFloat(num.value) || 0));
            s.alpha = v;
            slider.value = v;
            num.value = v.toFixed(2);
            toggleBtn.textContent = v > 0 ? '👁' : '✕';
            spineEngine.setSlotAlpha(s.index, v);
          });
          toggleBtn.addEventListener('click', () => {
            const next = s.alpha > 0 ? 0 : 1;
            s.alpha = next;
            slider.value = next;
            num.value = next.toFixed(2);
            toggleBtn.textContent = next > 0 ? '👁' : '✕';
            spineEngine.setSlotAlpha(s.index, next);
          });
          contentContainer.appendChild(row);
        });
      }
    }
  }

  function updateActiveMotionHighlight(explicitKey) {
    const activeKey = typeof explicitKey === 'string'
      ? explicitKey
      : (state.activeEngine === 'live2d' ? (live2dEngine?.activeMotionKey || '') : (spineEngine?.activeAnimation || ''));
    // Update existing motion buttons in-place so rapid motion loops never destroy DOM nodes mid-click.
    const buttons = document.querySelectorAll('.motion-item[data-motion-key]');
    if (buttons.length > 0) {
      buttons.forEach((btn) => {
        const isActive = btn.dataset.motionKey === activeKey;
        const wasActive = btn.classList.contains('active');
        if (isActive === wasActive) return;
        btn.classList.toggle('active', isActive);
        const leading = btn.querySelector('.motion-wave, .motion-index');
        if (leading) {
          const nextLead = document.createElement('span');
          if (isActive) {
            nextLead.className = 'motion-wave';
            nextLead.innerHTML = '<span></span><span></span><span></span>';
          } else {
            nextLead.className = 'motion-index';
            nextLead.textContent = btn.dataset.motionIndex || '';
          }
          leading.replaceWith(nextLead);
        }
        const bar = btn.querySelector('.motion-progress-bar');
        if (isActive && !bar) {
          btn.insertAdjacentHTML('beforeend', '<span class="motion-progress-bar"><span class="motion-progress-fill"></span></span>');
        } else if (!isActive && bar) {
          bar.remove();
        }
      });
      syncAndroidStageUI();
    } else if (state.sidebarTab === 'motions' || state.quickTab === 'motions') {
      renderInspectorUI();
    }
  }

  function updateMotionProgressBars(key, ratio) {
    const pct = `${Math.round(ratio * 100)}%`;
    document.querySelectorAll(`.motion-item[data-motion-key="${CSS.escape(key)}"] .motion-progress-fill`).forEach((el) => {
      el.style.width = pct;
    });
  }

  // Model file structure inspector
  async function loadModelFileTree(model) {
    const container = $('files-list');
    if (!model || (!model.rootKey && model.source !== 'github')) {
      $('files-count').textContent = '0';
      container.innerHTML = `<div class="empty-mini">仅本地库或 GitHub 仓库模型支持文件结构检视</div>`;
      return;
    }
    try {
      const res = await fetch(`/api/models/${encodeURIComponent(model.id)}/files`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '读取文件清单失败');
      const files = data.files || [];
      $('files-count').textContent = String(files.length);
      container.innerHTML = '';
      files.forEach((f, index) => {
        const row = document.createElement('div');
        row.className = 'file-item';
        row.innerHTML = `
          <span class="file-kind-pill">${escapeHtml(f.kind)}</span>
          <span class="file-path-text" title="${escapeHtml(f.relPath)}">${escapeHtml(f.relPath)}</span>
          <span class="file-size-text">${formatBytes(f.size)}</span>
        `;
        row.addEventListener('click', () => openPreviewList(files, index, openFilePreview));
        container.appendChild(row);
      });
    } catch (err) {
      container.innerHTML = `<div class="empty-mini">${escapeHtml(err.message)}</div>`;
    }
  }

  function openPreviewList(items, index, render) {
    filePreview?.request.abort();
    filePreview = { items, index, render };
    showPreviewItem(index);
    $('file-preview-modal').hidden = false;
    $('btn-close-file-preview').focus({ preventScroll: true });
  }

  function showPreviewItem(index) {
    if (!filePreview || index < 0 || index >= filePreview.items.length) return;
    filePreview.request?.abort();
    filePreview.request = new AbortController();
    filePreview.index = index;

    const previous = $('btn-prev-file-preview');
    const next = $('btn-next-file-preview');
    const focused = document.activeElement;
    previous.disabled = index === 0;
    next.disabled = index === filePreview.items.length - 1;
    if (focused === previous && previous.disabled) (next.disabled ? $('btn-close-file-preview') : next).focus();
    if (focused === next && next.disabled) (previous.disabled ? $('btn-close-file-preview') : previous).focus();

    void filePreview.render(filePreview.items[index], filePreview.request.signal);
    $('file-preview-body').scrollTop = 0;
  }

  function closeFilePreview() {
    filePreview?.request.abort();
    filePreview = null;
    $('file-preview-modal').hidden = true;
  }

  async function openFilePreview(file, signal) {
    const body = $('file-preview-body');
    $('file-preview-title').textContent = file.relPath;
    body.innerHTML = '<div class="empty-mini">加载中...</div>';

    if (file.kind === 'image') {
      body.innerHTML = `<img src="${file.url}" alt="${escapeHtml(file.name)}" />`;
    } else if (file.kind === 'json' || file.kind === 'text') {
      try {
        const res = await fetch(file.url, { signal });
        const txt = await res.text();
        if (signal.aborted) return;
        let pretty = txt;
        if (file.kind === 'json') {
          try {
            pretty = JSON.stringify(JSON.parse(txt), null, 2);
          } catch { /* keep raw */ }
        }
        const pre = document.createElement('pre');
        pre.textContent = pretty.slice(0, 120000);
        body.innerHTML = '';
        body.appendChild(pre);
      } catch (err) {
        if (signal.aborted) return;
        body.innerHTML = `<div class="empty-mini">读取失败: ${escapeHtml(err.message)}</div>`;
      }
    } else {
      body.innerHTML = `<div class="empty-mini">二进制文件 (${formatBytes(file.size)}) · <a href="${file.url}" download="${escapeHtml(file.name)}" style="color:var(--accent);">下载文件</a></div>`;
    }
  }

  // --- UnityFS (AssetsStudio) Module ---
  function focusBundleBatch() {
    const input = $('bundle-batch-path');
    const start = $('bundle-batch-start');
    $('bundle-batch-form').scrollIntoView({ block: 'nearest' });
    if (!input.hidden && !input.disabled) input.focus({ preventScroll: true });
    else if (!start.disabled) start.focus({ preventScroll: true });
  }

  async function bundleBatchCall(action, source) {
    const desktop = window.assetViewerBatch;
    if (desktop) return desktop[action]();
    const isStatus = action === 'status';
    const res = await fetch(`/api/unityfs/batch${action === 'cancel' ? '/cancel' : ''}`, isStatus ? undefined : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source }),
    });
    const result = await res.json();
    if (!res.ok) throw new Error(result.error || res.statusText);
    return result;
  }

  async function pollBundleBatch() {
    clearTimeout(batchPoll);
    const version = ++batchVersion;
    try {
      const status = await bundleBatchCall('status');
      if (version !== batchVersion) return;
      batchState = status;
    } catch (error) {
      if (version !== batchVersion) return;
      batchError = { reason: error.message === 'localOnly' ? 'localOnly' : 'workerError' };
    }
    renderBundleBatch();
    if (batchState?.running) batchPoll = setTimeout(pollBundleBatch, 650);
  }

  async function runBundleBatchAction(action) {
    if (batchRequest) return;
    clearTimeout(batchPoll);
    batchVersion++;
    batchRequest = true;
    batchError = null;
    renderBundleBatch();
    try {
      const result = await bundleBatchCall(action, $('bundle-batch-path').value.trim());
      if (action === 'pick' && result.state) {
        batchState = result.state;
        bundlePreviewLimit = null;
      }
      if (action === 'cancel' && result) batchState = result;
      if (result?.error) batchError = { reason: result.error, diagnostics: result.diagnostics };
    } catch (error) {
      batchError = { reason: error.message === 'localOnly' ? 'localOnly' : 'workerError', diagnostics: error.message };
    } finally {
      batchRequest = false;
      renderBundleBatch();
      if (batchState?.running || batchError?.reason === 'busy') void pollBundleBatch();
    }
  }

  function renderBundleBatch() {
    const desktop = Boolean(window.assetViewerBatch);
    const status = batchState;
    const running = Boolean(status?.running);
    const error = batchError || (status?.phase === 'error' ? status : null);
    const localOnly = error?.reason === 'localOnly';
    const start = $('bundle-batch-start');
    start.textContent = t(desktop ? 'bundleBatchPick' : 'bundleBatchStart');
    start.disabled = running || batchRequest || localOnly;
    const input = $('bundle-batch-path');
    input.hidden = desktop || localOnly;
    input.disabled = running || batchRequest;
    const cancel = $('bundle-batch-cancel');
    cancel.hidden = !running;
    cancel.disabled = batchRequest || status?.phase === 'stopping';
    const reveal = $('bundle-batch-reveal');
    reveal.hidden = !desktop || !(status?.reports || status?.done);
    reveal.disabled = batchRequest;
    $('bundle-batch-result').hidden = !status && !error && !bundlePreviewLimit;
    $('bundle-batch-stage').textContent = status ? t(`bundleBatch_${status.phase}`) : '';
    const completed = status?.total ? `${status.done} / ${status.total}` : '';
    $('bundle-batch-count').textContent = completed;
    const progress = $('bundle-batch-progress');
    progress.hidden = !status || (!running && !completed);
    if (completed) {
      progress.max = status.total;
      progress.value = status.done;
    } else {
      progress.removeAttribute('value');
    }
    const fields = [
      ['live2d_models', 'Live2D'], ['live2d_motions', t('bundleBatchMotions')], ['spine_models', 'Spine'],
      ['restored_paintings', t('bundleBatchPaintings')], ['textures', t('bundleBatchTextures')], ['sprites', t('bundleBatchSprites')],
    ];
    const counts = fields.filter(([key]) => status?.counts?.[key]).map(([key, label]) => `${label} ${status.counts[key]}`);
    if (status?.failed) counts.push(`${t('bundleBatchFailed')} ${status.failed}`);
    if (status?.reports && (status.issues || status.validationProblems || status.unverifiedSpine)) counts.push(t('bundleBatchSeeReports'));
    for (const [id, value] of [
      ['bundle-batch-file', running ? status?.last || status?.source : ''],
      ['bundle-batch-counts', counts.join(' · ')],
      ['bundle-batch-output', status?.reports || status?.done ? status.output : ''],
      ['bundle-batch-error', error ? t(`bundleBatch_${error.reason}`) : (status?.lastError || uploadLimitMessage(bundlePreviewLimit, true))],
    ]) {
      const field = $(id);
      field.textContent = value || '';
      field.hidden = !value;
    }
    $('bundle-batch-error').title = error?.diagnostics || '';
  }

  async function fetchUnityFSState() {
    try {
      const res = await fetch('/api/unityfs/state');
      const data = await res.json();
      if (res.ok) {
        applyUnityFSData(data);
      }
    } catch {
      // ignore
    }
  }

  function applyUnityFSData(data) {
    state.unityfs.bundles = data.bundles || [];
    state.unityfs.assets = data.assets || [];
    state.unityfs.hierarchy = data.hierarchy || [];
    state.unityfs.detectedModels = data.detectedModels || [];
    renderUnityFS();
  }

  async function handleUnityFSFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    if (prefs.mode !== 'unityfs') {
      switchMode('unityfs');
    }

    setLoading(true, t('parsingUnityFS'));
    try {
      if (explainUploadLimit(await checkUploadLimits(files, true), true)) return;
      const form = new FormData();
      files.forEach((f) => form.append('files', f, f.name));
      const res = await fetch('/api/unityfs/load', { method: 'POST', body: form });
      const data = await res.json();
      if (!res.ok) {
        if (explainUploadLimit(data, true)) return;
        throw new Error(data.error || 'UnityFS 解析失败');
      }

      bundlePreviewLimit = null;
      renderBundleBatch();
      applyUnityFSData(data);
      const detCount = (data.detectedModels || []).length;
      const assetCount = (data.assets || []).length;
      if (detCount > 0) {
        state.unityfs.activeTab = 'detected';
      } else if (assetCount > 0) {
        state.unityfs.activeTab = 'catalog';
      }
      renderUnityFS();
      showToast(`解包成功：${data.loadedCount} 个 Bundle · ${assetCount} 个资产 · 识别 ${detCount} 个模型`, 'success');
    } catch (err) {
      showToast(err.message || 'UnityFS 解析失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  async function resetUnityFSSession() {
    try {
      const res = await fetch('/api/unityfs/reset', { method: 'POST' });
      const data = await res.json();
      if (res.ok) {
        applyUnityFSData(data);
        showToast('已重置 UnityFS 会话');
      }
    } catch {
      // ignore
    }
  }

  async function importDetectedUnityModel(detectedId) {
    setLoading(true, '正在组装并导入模型...');
    try {
      const res = await fetch('/api/unityfs/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ detectedId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '导入失败');
      state.libraryModels = data.models || [];
      renderModelLists();
      const added = data.added || [];
      if (added[0]) {
        showToast(`已导入 ${added[0].name}，正在预览`, 'success');
        await loadModel(added[0]);
      } else {
        showToast('已导出到上传目录，请在本地资源库中查看', 'success');
      }
    } catch (err) {
      showToast(err.message || '模型导入失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  async function openUnityAssetPreview(asset, signal) {
    const body = $('file-preview-body');
    $('file-preview-title').textContent = `${asset.className} · ${asset.name}`;
    body.innerHTML = '<div class="empty-mini">加载资产预览...</div>';

    const dlUrl = `/api/unityfs/asset/${encodeURIComponent(asset.id)}/download`;
    const previewUrl = `/api/unityfs/asset/${encodeURIComponent(asset.id)}/preview`;

    const barHtml = `
      <div class="preview-action-bar">
        <span>${escapeHtml(asset.className)} · ${formatBytes(asset.size)}${asset.width ? ` · ${asset.width}×${asset.height} (${escapeHtml(asset.formatName || '')})` : ''}${asset.containerPath ? ` · ${escapeHtml(asset.containerPath)}` : ''}</span>
        <a class="btn btn-primary" style="height:28px;font-size:12px;text-decoration:none;" href="${dlUrl}" download>下载资产</a>
      </div>
    `;

    if (asset.className === 'Texture2D') {
      try {
        const res = await fetch(previewUrl, { signal });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          if (signal.aborted) return;
          body.innerHTML = `${barHtml}<div class="empty-mini">${escapeHtml(err.error || '无法解码该贴图格式')}</div>`;
          return;
        }
        const blob = await res.blob();
        if (signal.aborted) return;
        const objUrl = URL.createObjectURL(blob);
        signal.addEventListener('abort', () => URL.revokeObjectURL(objUrl), { once: true });
        body.innerHTML = `${barHtml}<img src="${objUrl}" alt="${escapeHtml(asset.name)}" />`;
      } catch (err) {
        if (signal.aborted) return;
        body.innerHTML = `${barHtml}<div class="empty-mini">${escapeHtml(err.message)}</div>`;
      }
      return;
    }

    try {
      const res = await fetch(previewUrl, { signal });
      const data = await res.json();
      if (signal.aborted) return;
      if (data.kind === 'json' || data.kind === 'text') {
        let text = data.text || '';
        if (data.kind === 'json') {
          try { text = JSON.stringify(JSON.parse(text), null, 2); } catch { /* raw */ }
        }
        body.innerHTML = barHtml;
        const pre = document.createElement('pre');
        pre.textContent = text;
        body.appendChild(pre);
      } else if (data.kind === 'binary') {
        body.innerHTML = barHtml;
        const pre = document.createElement('pre');
        pre.textContent = `Binary (${data.subType}, ${formatBytes(data.size)})\n\nHeader Hex (first 256 bytes):\n${data.hexPreview}`;
        body.appendChild(pre);
      } else {
        body.innerHTML = barHtml;
        const pre = document.createElement('pre');
        pre.textContent = JSON.stringify(data, null, 2);
        body.appendChild(pre);
      }
    } catch (err) {
      if (signal.aborted) return;
      body.innerHTML = `${barHtml}<div class="empty-mini">读取失败: ${escapeHtml(err.message)}</div>`;
    }
  }

  function renderHierarchyNodes(nodes, container) {
    nodes.forEach((node) => {
      const wrap = document.createElement('div');
      const hasChildren = Array.isArray(node.children) && node.children.length > 0;
      const row = document.createElement('div');
      row.className = 'tree-node-row';
      row.innerHTML = `
        <span class="tree-toggle">${hasChildren ? '▾' : '·'}</span>
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(node.name)}">${escapeHtml(node.name)}</span>
      `;
      wrap.appendChild(row);
      if (hasChildren) {
        const childBox = document.createElement('div');
        childBox.className = 'tree-children';
        renderHierarchyNodes(node.children, childBox);
        wrap.appendChild(childBox);
        row.addEventListener('click', () => {
          childBox.hidden = !childBox.hidden;
          row.querySelector('.tree-toggle').textContent = childBox.hidden ? '▸' : '▾';
        });
      }
      container.appendChild(wrap);
    });
  }

  function renderUnityFS() {
    const u = state.unityfs;
    $('unityfs-bundle-count').textContent = String(u.bundles.length);
    $('menu-unityfs-count').textContent = String(u.bundles.length);
    $('utab-count-detected').textContent = String(u.detectedModels.length);
    $('utab-count-catalog').textContent = String(u.assets.length);

    const summaryBar = $('unityfs-summary-bar');
    if (u.bundles.length > 0) {
      summaryBar.hidden = false;
      const rev = u.bundles[0].unityRevision || u.bundles[0].signature;
      $('unityfs-summary-text').textContent = `${u.bundles.length} 个包 · ${u.assets.length} 项资产 (${rev})`;
    } else {
      summaryBar.hidden = true;
    }

    // Subtab state
    document.querySelectorAll('#unityfs-subtabs .inspector-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.utab === u.activeTab);
    });
    $('unityfs-pane-detected').hidden = u.activeTab !== 'detected';
    $('unityfs-pane-catalog').hidden = u.activeTab !== 'catalog';
    $('unityfs-pane-hierarchy').hidden = u.activeTab !== 'hierarchy';

    // 1. Detected models pane
    const detBox = $('unityfs-detected-list');
    detBox.innerHTML = '';
    if (u.detectedModels.length === 0) {
      detBox.className = 'empty-mini';
      detBox.textContent = u.bundles.length > 0
        ? '当前 Bundle 中未检测到完整的 Live2D (.moc3) 或 Spine (.atlas) 模型，可在「目录」中查看/导出单项资产。'
        : t('unityNoModels');
    } else {
      detBox.className = '';
      u.detectedModels.forEach((m) => {
        const card = document.createElement('div');
        card.className = 'detected-model-card';
        const statsText = m.engine === 'live2d'
          ? `贴图 ${m.summary.textures} · 动作 ${m.summary.motions} · 表情 ${m.summary.expressions}${m.summary.hasPhysics ? ' · 物理' : ''}`
          : `贴图 ${m.summary.textures}/${m.summary.pagesExpected || m.summary.textures} · ${m.summary.binary ? 'Binary .skel' : 'JSON'}`;
        card.innerHTML = `
          <div class="detected-model-top">
            <span class="detected-model-name" title="${escapeHtml(m.name)}">${escapeHtml(m.name)}</span>
            <span class="badge ${m.engine === 'spine' ? 'badge-spine' : 'badge-l2d'}">${escapeHtml(m.format)}</span>
          </div>
          <div class="detected-model-stats">${escapeHtml(statsText)}</div>
          <div class="detected-model-actions">
            <button class="btn btn-primary" data-act="import" type="button">导入并预览</button>
            <a class="btn btn-outline" style="text-decoration:none;" href="/api/unityfs/export-zip?detectedId=${encodeURIComponent(m.id)}" download>导出 ZIP</a>
          </div>
        `;
        card.querySelector('[data-act="import"]').addEventListener('click', () => importDetectedUnityModel(m.id));
        detBox.appendChild(card);
      });
    }

    // 2. Catalog pane
    const catBox = $('unityfs-catalog-list');
    catBox.innerHTML = '';
    const q = u.search.trim().toLowerCase();
    const filtered = u.assets.filter((a) => {
      if (u.filter === 'Texture2D' && a.className !== 'Texture2D') return false;
      if (u.filter === 'TextAsset' && a.className !== 'TextAsset') return false;
      if (u.filter === 'other' && (a.className === 'Texture2D' || a.className === 'TextAsset')) return false;
      if (q) {
        const hay = `${a.name} ${a.className} ${a.subType || ''} ${a.containerPath || ''} ${a.bundleName || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      catBox.innerHTML = `<div class="empty-mini">${u.assets.length === 0 ? '尚未加载任何 UnityFS 资产' : '没有匹配的资产'}</div>`;
    } else {
      const visible = filtered.slice(0, 200);
      visible.forEach((a, index) => {
        const row = document.createElement('div');
        row.className = 'file-item';
        const pillText = a.className === 'Texture2D' ? 'TEX' : a.className === 'TextAsset' ? (a.subType === 'live2d-moc3' ? 'MOC3' : 'TXT') : a.className.slice(0, 4).toUpperCase();
        const extra = a.className === 'Texture2D' && a.width ? `${a.width}×${a.height}` : formatBytes(a.size);
        row.innerHTML = `
          <span class="file-kind-pill">${escapeHtml(pillText)}</span>
          <span class="file-path-text" title="${escapeHtml(a.containerPath || a.name)}">${escapeHtml(a.name)}</span>
          <span class="file-size-text">${escapeHtml(extra)}</span>
        `;
        row.addEventListener('click', () => openPreviewList(visible, index, openUnityAssetPreview));
        catBox.appendChild(row);
      });
    }

    // 3. Hierarchy pane
    const hBox = $('unityfs-hierarchy-tree');
    hBox.innerHTML = '';
    if (u.hierarchy.length === 0) {
      hBox.innerHTML = `<div class="empty-mini">${t('unityNoHierarchy')}</div>`;
    } else {
      renderHierarchyNodes(u.hierarchy, hBox);
    }
  }

  // Upload / Drop / Local File Parsing
  function uploadModelFiles(files) {
    if (window.NativeOffline) return Promise.reject(new Error('请使用「选择目录」或「选择文件」导入本机模型。'));
    const form = new FormData();
    for (const file of files) {
      form.append('files', file, file.name);
      form.append('relativePath', file.webkitRelativePath || file._relativePath || file.name);
    }
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open('POST', '/api/upload');
      request.responseType = 'json';
      request.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          setLoading(true, t('uploadingFiles'), {
            pct: event.loaded / event.total * 100,
            detail: `${formatBytes(event.loaded)} / ${formatBytes(event.total)}`,
          });
        }
      };
      request.upload.onload = () => setLoading(true, t('finalizingModelImport'));
      request.onload = () => resolve({ ok: request.status >= 200 && request.status < 300, data: request.response || {} });
      request.onerror = request.onabort = () => reject(new Error(t('modelUploadInterrupted')));
      request.send(form);
    });
  }

  async function handleIncomingFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    // Upload to Node.js backend if persistUpload is enabled (handles ZIP extraction, Live2D, Spine cleanly!)
    if (prefs.persistUpload) {
      setLoading(true, t('uploadingFiles'));
      try {
        if (explainUploadLimit(await checkUploadLimits(files), false)) return;
        const { ok, data } = await uploadModelFiles(files);
        if (!ok) {
          if (explainUploadLimit(data, false)) return;
          throw new Error(data.error || '导入失败');
        }

        state.libraryModels = data.models || [];
        renderModelLists();
        const added = data.added || [];
        if (added.length > 0) {
          showToast(`成功导入 ${added.length} 个模型`, 'success');
          await loadModel(added[0]);
        } else {
          showToast('文件已上传，但未识别到有效模型入口 (.model3.json / .model.json / Spine .atlas)', 'error');
        }
      } catch (err) {
        showToast(err.message || '导入失败', 'error');
      } finally {
        setLoading(false);
      }
      return;
    }

    // In-memory browser loading fallback for Live2D files / ZIP (without saving to disk)
    setLoading(true, t('uploadingFiles'));
    try {
      let allFiles = files;
      if (files.length === 1 && files[0].name.toLowerCase().endsWith('.zip') && window.JSZip) {
        const zip = await window.JSZip.loadAsync(files[0]);
        const extracted = [];
        for (const [rel, entry] of Object.entries(zip.files)) {
          if (entry.dir || rel.includes('__MACOSX/')) continue;
          const blob = await entry.async('blob');
          const f = new File([blob], rel.split('/').pop(), { type: blob.type });
          Object.defineProperty(f, 'webkitRelativePath', { value: rel });
          extracted.push(f);
        }
        allFiles = extracted;
      }
      const settingsFile = allFiles.find((f) => /\.model3?\.json$/i.test(f.name));
      if (!settingsFile) {
        showToast('内存预览模式目前仅支持 Live2D，Spine 模型请开启「上传持久化到本地库」', 'error');
        return;
      }
      const isC4 = settingsFile.name.toLowerCase().endsWith('.model3.json');
      const memModel = {
        id: `mem-${Date.now()}`,
        name: settingsFile.name.replace(/\.model3?\.json$/i, ''),
        engine: 'live2d',
        format: isC4 ? 'Live2D Cubism 4' : 'Live2D Cubism 2',
        source: 'memory',
        localFiles: allFiles,
      };
      state.sessionModels.unshift(memModel);
      renderModelLists();
      await loadModel(memModel);
    } catch (err) {
      showToast(err.message || '解析失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  async function readDroppedEntries(dataTransfer) {
    const items = Array.from(dataTransfer.items || []);
    const collected = [];

    async function traverse(entry, prefix = '') {
      if (entry.isFile) {
        await new Promise((resolve) => {
          entry.file((file) => {
            file._relativePath = prefix ? `${prefix}/${file.name}` : file.name;
            collected.push(file);
            resolve();
          }, () => resolve());
        });
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        const readBatch = () =>
          new Promise((resolve) => {
            reader.readEntries(async (entries) => {
              if (!entries.length) return resolve();
              for (const child of entries) {
                await traverse(child, prefix ? `${prefix}/${entry.name}` : entry.name);
              }
              await readBatch();
              resolve();
            }, () => resolve());
          });
        await readBatch();
      }
    }

    const entries = items
      .map((it) => (typeof it.webkitGetAsEntry === 'function' ? it.webkitGetAsEntry() : null))
      .filter(Boolean);

    if (entries.length > 0) {
      for (const e of entries) {
        await traverse(e, '');
      }
      return collected;
    }
    return Array.from(dataTransfer.files || []);
  }

  // Remote URL Scan
  async function handleRemoteScan() {
    const url = $('remote-url-input').value.trim();
    if (!url) {
      showToast('请输入远程模型 JSON 或目录 URL', 'error');
      return;
    }
    setLoading(true, t('scanningRemote'));
    try {
      const res = await fetch('/api/remote/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '远程扫描失败');
      const found = data.models || [];
      found.forEach((m) => {
        if (!state.sessionModels.some((x) => x.id === m.id)) {
          state.sessionModels.unshift(m);
        }
      });
      renderModelLists();
      showToast(`远程扫描成功，发现 ${found.length} 个模型`, 'success');
      if (found[0]) {
        await loadModel(found[0]);
      }
    } catch (err) {
      showToast(err.message || '远程扫描失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  // GitHub Private Repos & Cache Management
  function openSettingsTab(tab) {
    $('settings-modal').hidden = false;
    document.querySelectorAll('#settings-nav .settings-nav-item').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    document.querySelectorAll('.settings-pane').forEach((p) => {
      p.hidden = p.dataset.pane !== tab;
    });
    if (window.NativeOffline) {
      document.querySelector('#settings-nav .active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    if (tab === 'github') {
      refreshGitHubStatus();
    }
  }

  async function refreshGitHubStatus() {
    try {
      const res = await fetch('/api/github/repos');
      const data = await res.json();
      if (res.ok) {
        state.githubRepos = data.repos || [];
        state.githubCache = data.cache || { fileCount: 0, totalBytes: 0 };
        renderGitHubRepos();
      }
    } catch {
      // ignore
    }
  }

  async function downloadCompleteGitHubModel(model, report) {
    const response = await fetch(`/api/models/${encodeURIComponent(model.id)}/prefetch?all=1`, { method: 'POST' });
    if (!response.ok) {
      const error = await response.json();
      throw Object.assign(new Error(error.error || `HTTP ${response.status}`), { rateLimited: response.status === 429 });
    }
    if (window.NativeOffline) {
      const data = await response.json();
      if (!data.model?.cached) throw new Error('模型下载未完成');
      Object.assign(model, data.model);
      return;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '', completed = null;
    const consume = (line) => {
      if (!line.trim()) return;
      const event = JSON.parse(line);
      report(event.file || '', event.done || 0, event.total || 0);
      if (event.type === 'done') completed = event;
    };
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n'); buffer = lines.pop();
        lines.forEach(consume);
      }
      buffer += decoder.decode(); consume(buffer);
    } finally { reader.releaseLock(); }
    if (!completed) throw new Error('下载连接已中断，请重试');
    if (completed.rateLimit) throw Object.assign(new Error(completed.rateLimit.error), { rateLimited: true });
    if (completed.failedFiles?.length || completed.failed) throw new Error(completed.failedFiles?.join('; ') || '部分资源下载失败');
    model.cached = true;
  }

  let nativeDownloadTimer;
  let nativeDownloadFinished;
  function applyNativeDownloadStatus(status, { initial = false } = {}) {
    if (!status || status.mode !== 'repository') return;
    repoDownload = { ...status, stop: status.stopRequested };
    $('gh-download-progress').hidden = false;
    $('gh-download-meter').max = Math.max(1, status.total);
    $('gh-download-meter').value = status.processed;
    $('gh-download-stop').hidden = !status.running;
    $('gh-download-stop').disabled = Boolean(status.stopRequested);
    $('btn-add-gh-repo').disabled = Boolean(status.running);
    const failed = Array.isArray(status.failed) ? status.failed : [];
    const summary = t('ghDownloadResult').replace('{done}', status.done).replace('{total}', status.total).replace('{failed}', failed.length);
    $('gh-download-status').textContent = status.running
      ? t('ghDownloadRunning').replace('{done}', status.processed).replace('{total}', status.total)
      : summary;
    $('gh-download-detail').textContent = status.running
      ? [status.stopRequested ? t('ghDownloadStop') : '', status.currentName, status.filesTotal ? `${status.filesDone}/${status.filesTotal}` : '', status.file].filter(Boolean).join(' · ')
      : [status.message, status.status === 'stopped' ? t('ghDownloadStopped') : '', ...failed].filter(Boolean).join('\n');
    renderGitHubRepos();
    clearTimeout(nativeDownloadTimer);
    if (status.running && !document.hidden) nativeDownloadTimer = setTimeout(refreshNativeDownload, 1500);
    if (!status.running && nativeDownloadFinished !== status.id) {
      nativeDownloadFinished = status.id;
      if (initial) {
        if (status.status === 'interrupted') showToast(status.message || summary, 'error');
        return;
      }
      showToast(status.message || summary, failed.length || status.status === 'interrupted' ? 'error' : 'success');
      void Promise.all([refreshGitHubStatus(), fetchLibrary(false)]);
    }
  }
  async function refreshNativeDownload(options = {}) {
    if (!window.NativeOffline?.backgroundDownloads) return;
    try {
      const response = await fetch('/api/github/download/status');
      if (response.ok) applyNativeDownloadStatus(await response.json(), options);
    } catch (error) { console.warn('读取后台下载状态失败', error); }
  }

  async function downloadGitHubRepository(repo) {
    if (repoDownload?.running || repoDownloadPromptPending) return;
    const models = state.libraryModels.filter((model) => model.source === 'github' && model.githubRepoId === repo.id);
    if (!models.length) return;
    repoDownloadPromptPending = true;
    let confirmed;
    try {
      confirmed = await openConfirmDialog({
        title: t('ghDownloadAll'),
        message: t('ghDownloadPrompt').replace('{repo}', `${repo.owner}/${repo.repo}`).replace('{count}', models.length),
        confirmText: t('ghDownloadAll'),
        cancelText: t('ghDownloadLater'),
      });
    } finally { repoDownloadPromptPending = false; }
    if (!confirmed) return;
    if (window.NativeOffline?.backgroundDownloads) {
      try {
        const response = await fetch('/api/github/download/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ repoId: repo.id }),
        });
        const status = await response.json();
        if (!response.ok) throw new Error(status.error || '无法启动后台下载');
        applyNativeDownloadStatus(status);
      } catch (error) {
        showToast(error.message || '无法启动后台下载', 'error');
      }
      return;
    }
    const batch = { running: true, stop: false, done: 0, failed: [], currentId: null };
    repoDownload = batch;
    $('gh-download-progress').hidden = false;
    $('gh-download-progress').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    $('gh-download-stop').hidden = false;
    $('gh-download-stop').disabled = false;
    $('gh-download-meter').max = models.length;
    $('gh-download-meter').value = 0;
    $('gh-download-detail').textContent = '';
    $('btn-add-gh-repo').disabled = true;
    renderGitHubRepos();
    try {
      for (const model of models) {
        if (batch.stop || batch.rateLimit) break;
        batch.currentId = model.id;
        $('gh-download-status').textContent = t('ghDownloadRunning').replace('{done}', batch.done + batch.failed.length).replace('{total}', models.length);
        $('gh-download-detail').textContent = model.name;
        try {
          await downloadCompleteGitHubModel(model, (file, done, total) => {
            $('gh-download-detail').textContent = `${model.name} · ${done}/${total} · ${file}`;
          });
          batch.done++;
        } catch (error) {
          batch.failed.push(`${model.name}: ${error.message}`);
          if (error.rateLimited) batch.rateLimit = error.message;
        }
        $('gh-download-meter').value = batch.done + batch.failed.length;
        renderModelLists();
      }
    } finally {
      batch.running = false;
      batch.currentId = null;
      $('gh-download-stop').hidden = true;
      await refreshGitHubStatus();
      await fetchLibrary(false);
      const summary = t('ghDownloadResult').replace('{done}', batch.done).replace('{total}', models.length).replace('{failed}', batch.failed.length);
      $('gh-download-status').textContent = summary;
      $('gh-download-detail').textContent = [batch.stop ? t('ghDownloadStopped') : '', ...batch.failed].filter(Boolean).join('\n');
      $('btn-add-gh-repo').disabled = false;
      showToast(batch.rateLimit || summary, batch.failed.length ? 'error' : 'success');
    }
  }

  function renderGitHubRepos() {
    const statsEl = $('gh-cache-stats');
    if (statsEl) {
      const c = state.githubCache || { fileCount: 0, totalBytes: 0 };
      statsEl.textContent = `已缓存 ${c.fileCount} 个文件 · ${formatBytes(c.totalBytes)}`;
    }

    const list = $('gh-repos-list');
    if (!list) return;
    list.innerHTML = '';

    if (!state.githubRepos || state.githubRepos.length === 0) {
      list.innerHTML = '<div class="empty-mini">尚未配置任何 GitHub 仓库</div>';
      return;
    }

    state.githubRepos.forEach((r) => {
      const card = document.createElement('div');
      card.className = 'gh-repo-card';
      const subParts = [repositoryProviderLabel(r.provider), `@${r.branch}`];
      if (r.subPath) subParts.push(`/${r.subPath}`);
      subParts.push(r.hasToken ? `Token: ${r.tokenPreview}` : '无 Token (公开)');
      card.innerHTML = `
        <div class="gh-repo-info">
          <div class="gh-repo-title">
            <span>${escapeHtml(r.owner)}/${escapeHtml(r.repo)}</span>
            <span class="badge ${r.isPrivate ? 'badge-spine' : 'badge-neutral'}">${r.isPrivate ? 'Private' : 'Public'}</span>
            <span class="badge badge-l2d">${r.modelCount || 0} 个模型</span>
          </div>
          <div class="gh-repo-sub" title="${escapeHtml(subParts.join(' · '))}">${escapeHtml(subParts.join(' · '))}</div>
        </div>
        <div class="gh-repo-actions">
          <button class="btn-mini-outline" data-act="rescan" type="button">重扫</button>
          <button class="btn-mini-outline" data-act="download" type="button">${escapeHtml(t('ghDownloadAll'))}</button>
          <button class="btn-mini-outline" data-act="delete" style="color:var(--danger);" type="button">移除</button>
        </div>
      `;

      card.querySelectorAll('button').forEach((button) => { button.disabled = Boolean(repoDownload?.running); });
      card.querySelector('[data-act="download"]').addEventListener('click', () => void downloadGitHubRepository(r));

      card.querySelector('[data-act="rescan"]').addEventListener('click', async () => {
        setLoading(true, `正在扫描 ${repositoryProviderLabel(r.provider)}: ${r.owner}/${r.repo}...`);
        try {
          const res = await fetch(`/api/github/repos/${encodeURIComponent(r.id)}/scan`, { method: 'POST' });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || '扫描失败');
          state.githubRepos = data.repos || [];
          state.githubCache = data.cache || state.githubCache;
          state.libraryModels = data.models || [];
          renderGitHubRepos();
          renderModelLists();
          showToast(`扫描完成：发现 ${data.discoveredCount} 个模型`, 'success');
        } catch (err) {
          showToast(err.message || '扫描失败', 'error');
        } finally {
          setLoading(false);
        }
      });

      card.querySelector('[data-act="delete"]').addEventListener('click', async () => {
        if (!confirm(`确定移除 GitHub 仓库 "${r.owner}/${r.repo}" 及其本地缓存吗？`)) return;
        const res = await fetch(`/api/github/repos/${encodeURIComponent(r.id)}`, { method: 'DELETE' });
        const data = await res.json();
        if (res.ok) {
          state.githubRepos = data.repos || [];
          state.githubCache = data.cache || { fileCount: 0, totalBytes: 0 };
          state.libraryModels = data.models || [];
          renderGitHubRepos();
          renderModelLists();
          showToast('已移除仓库及缓存', 'success');
        } else {
          showToast(data.error || '移除仓库失败', 'error');
        }
      });

      list.appendChild(card);
    });
  }

  function repositoryProviderLabel(provider) { return ({github:'GitHub',codeup:'Codeup',gitee:'Gitee'})[provider] || 'GitHub'; }

  function syncRepositoryProviderForm() {
    const provider = $('gh-provider')?.value, codeup = provider === 'codeup', gitee = provider === 'gitee';
    if (!$('codeup-fields')) return;
    $('codeup-fields').hidden = !codeup;
    $('gitee-fields').hidden = !gitee;
    $('gh-repo-input').placeholder = codeup ? 'Codeup 仓库 ID、完整仓库路径或 HTTPS 克隆地址' : gitee ? 'owner/repo 或 https://gitee.com/owner/repo' : 'owner/repo 或 https://github.com/owner/repo';
    $('gh-token-input').placeholder = codeup ? 'Codeup 个人访问令牌（必填，不是阿里云 AccessKey）' : gitee ? 'Gitee 私人令牌（公开库可留空）' : 'GitHub Token（公开库可留空）';
    $('gh-token-input').required = codeup;
    const desc = document.querySelector('[data-pane="github"] [data-i18n="ghAddDesc"]');
    if (desc) desc.textContent = codeup || gitee
      ? (window.NativeOffline ? `${repositoryProviderLabel(provider)} Token 通过 Android Keystore 加密保存在本机。` : `${repositoryProviderLabel(provider)} Token 保存在本机 data/state.json，请妥善保护该文件。`)
      : t('ghAddDesc');
  }

  async function handleAddGitHubRepo() {
    if (repoDownload?.running || repoDownloadPromptPending) return;
    const repo = $('gh-repo-input').value.trim();
    const branch = $('gh-branch-input').value.trim();
    const subPath = $('gh-subpath-input').value.trim();
    const token = $('gh-token-input').value.trim();
    const provider = $('gh-provider').value;
    const providerFields = provider === 'codeup' ? { apiEndpoint: $('codeup-endpoint').value.trim(), organizationId: $('codeup-org').value.trim(), gitUsername: $('codeup-username').value.trim() } : provider === 'gitee' ? { gitUsername: $('gitee-username').value.trim() } : {};
    if (provider === 'codeup' && !token) { showToast('请输入 Codeup 个人访问令牌', 'error'); return; }
    if (!repo) {
      showToast('请输入仓库标识或完整 HTTPS 克隆 URL', 'error');
      return;
    }
    const btn = $('btn-add-gh-repo');
    btn.disabled = true;
    setLoading(true, `正在连接 ${repositoryProviderLabel(provider)} 并扫描仓库...`);
    try {
      const res = await fetch('/api/github/repos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repo, branch, subPath, token, provider, ...providerFields }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '连接失败');

      $('gh-repo-input').value = '';
      $('gh-branch-input').value = '';
      $('gh-subpath-input').value = '';
      $('gh-token-input').value = '';

      state.githubRepos = data.repos || [];
      state.githubCache = data.cache || state.githubCache;
      state.libraryModels = data.models || [];
      renderGitHubRepos();
      renderModelLists();
      showToast(`已连接 ${data.repo.owner}/${data.repo.repo}，发现 ${data.discoveredCount} 个模型`, 'success');
      setLoading(false);
      await downloadGitHubRepository(data.repo);
    } catch (err) {
      showToast(err.message || '连接失败', 'error');
    } finally {
      btn.disabled = Boolean(repoDownload?.running);
      setLoading(false);
    }
  }

  // Mounted local directories in Settings
  function renderMountedDirs() {
    const list = $('mounted-dirs-list');
    list.innerHTML = '';
    if (state.customDirs.length === 0) {
      list.innerHTML = '<div class="empty-mini">尚未挂载额外目录（默认自动扫描项目内 ./models 目录）</div>';
      return;
    }
    state.customDirs.forEach((d) => {
      const row = document.createElement('div');
      row.className = 'mounted-dir-item';
      row.innerHTML = `
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(d.path)}">${escapeHtml(d.path)}</span>
        <button class="text-btn" style="color:var(--danger);" type="button">移除</button>
      `;
      row.querySelector('button').addEventListener('click', async () => {
        const res = await fetch('/api/library-dirs', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: d.path }),
        });
        const data = await res.json();
        if (res.ok) {
          state.customDirs = data.customDirs || [];
          state.libraryModels = data.models || [];
          renderMountedDirs();
          renderModelLists();
          showToast('已移除目录', 'success');
        }
      });
      list.appendChild(row);
    });
  }

  // --- Rendered Portrait Thumbnail System (160x160 WebP, ~6KB) ---
  function renderActiveCardThumb(model) {
    const thumbEl = $('active-thumb');
    if (!thumbEl || !model) return;
    thumbEl.innerHTML = '';
    const src = model.thumbUrl || (model.source !== 'github' ? model.previewUrl : null);
    if (src) {
      const img = document.createElement('img');
      img.src = src;
      img.onerror = () => {
        thumbEl.innerHTML = `<span class="thumb-badge">${model.engine === 'spine' ? 'SPINE' : 'L2D'}</span>`;
      };
      thumbEl.appendChild(img);
    } else {
      thumbEl.innerHTML = `<span class="thumb-badge">${model.engine === 'spine' ? 'SPINE' : 'L2D'}</span>`;
    }
  }

  function captureModelThumbnailDataUrl(mode = 'auto') {
    if (!state.activeModel) return null;
    const srcCanvas = state.activeEngine === 'live2d' ? live2dCanvas : spineCanvas;
    if (!srcCanvas || srcCanvas.width < 10 || srcCanvas.height < 10) return null;

    if (state.activeEngine === 'live2d' && live2dEngine && live2dEngine.app) {
      live2dEngine.app.renderer.render(live2dEngine.app.stage);
    }

    const srcW = srcCanvas.width;
    const srcH = srcCanvas.height;

    let cropX = 0;
    let cropY = 0;
    let cropSize = Math.min(srcW, srcH);

    if (mode === 'viewport') {
      cropSize = Math.min(srcW, srcH) * 0.84;
      cropX = (srcW - cropSize) / 2;
      cropY = (srcH - cropSize) / 2;
    } else {
      // Probe alpha bounding box on a fast downscaled canvas (< 1ms)
      const probeMax = 240;
      const scale = Math.min(probeMax / srcW, probeMax / srcH, 1);
      const pw = Math.max(16, Math.round(srcW * scale));
      const ph = Math.max(16, Math.round(srcH * scale));
      const probe = document.createElement('canvas');
      probe.width = pw;
      probe.height = ph;
      const pctx = probe.getContext('2d', { willReadFrequently: true });
      pctx.drawImage(srcCanvas, 0, 0, pw, ph);
      const imgData = pctx.getImageData(0, 0, pw, ph).data;

      let minX = pw;
      let minY = ph;
      let maxX = -1;
      let maxY = -1;
      for (let y = 0; y < ph; y++) {
        for (let x = 0; x < pw; x++) {
          if (imgData[(y * pw + x) * 4 + 3] > 20) {
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
          }
        }
      }

      if (maxX <= minX || maxY <= minY) {
        return null; // Canvas has no rendered pixels yet
      }

      const bx = minX / scale;
      const by = minY / scale;
      const bw = (maxX - minX + 1) / scale;
      const bh = (maxY - minY + 1) / scale;
      const cx = bx + bw / 2;

      if (bh > bw * 1.25) {
        // Tall full-body character: bias crop toward upper half (face/bust)
        cropSize = Math.min(bh, Math.max(bw * 1.15, bh * 0.56));
        cropX = cx - cropSize / 2;
        cropY = by - cropSize * 0.04;
      } else {
        cropSize = Math.max(bw, bh) * 1.08;
        cropX = cx - cropSize / 2;
        cropY = by + bh / 2 - cropSize / 2;
      }
    }

    const outSize = 160;
    const out = document.createElement('canvas');
    out.width = outSize;
    out.height = outSize;
    const octx = out.getContext('2d');
    octx.fillStyle = '#3c4050';
    octx.fillRect(0, 0, outSize, outSize);
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(srcCanvas, cropX, cropY, cropSize, cropSize, 0, 0, outSize, outSize);

    let dataUrl = out.toDataURL('image/webp', 0.86);
    if (!dataUrl.startsWith('data:image/webp')) {
      dataUrl = out.toDataURL('image/png');
    }
    return dataUrl;
  }

  async function saveModelThumbnail(model, mode = 'auto', silent = false) {
    if (clearingAllCache) return false;
    if (!model || !model.id || model.source === 'memory') return false;
    const dataUrl = captureModelThumbnailDataUrl(mode);
    if (!dataUrl) {
      if (!silent) showToast('当前画面无可截取的角色内容', 'error');
      return false;
    }
    try {
      const res = await fetch(`/api/models/${encodeURIComponent(model.id)}/thumbnail`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataUrl }),
      });
      const data = await res.json();
      if (!res.ok || !data.thumbUrl) {
        if (!silent) showToast(data.error || '保存缩略图失败', 'error');
        return false;
      }
      model.thumbUrl = data.thumbUrl;
      state.libraryModels.forEach((m) => { if (m.id === model.id) m.thumbUrl = data.thumbUrl; });
      state.sessionModels.forEach((m) => { if (m.id === model.id) m.thumbUrl = data.thumbUrl; });
      if (state.activeModel && state.activeModel.id === model.id) {
        renderActiveCardThumb(model);
      }
      renderModelLists();
      if (!silent) showToast('已更新模型缩略图', 'success');
      return true;
    } catch {
      if (!silent) showToast('保存缩略图失败', 'error');
      return false;
    }
  }

  async function runBatchThumbnails() {
    if (state.batchThumbRunning) {
      state.batchThumbAbort = true;
      return;
    }

    const targets = allAvailableModels().filter(
      (m) => !m.thumbUrl && m.source !== 'memory' && (m.source !== 'github' || m.cached)
    );
    if (targets.length === 0) {
      showToast('当前所有已缓存与本地模型均已有缩略图');
      return;
    }

    await generateThumbnails(targets);
  }

  async function generateThumbnails(targets, report) {
    const btn = $('btn-batch-thumbs');
    state.batchThumbRunning = true;
    syncStageModelNavigation();
    state.batchThumbAbort = false;
    let okCount = 0;

    const nextFrames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (window.NativeOffline) {
      document.body.classList.add('android-batch-thumbs');
      await nextFrames();
      live2dEngine?.resize();
      spineEngine?.resize();
    }

    try {
      for (let i = 0; i < targets.length; i++) {
        if (state.batchThumbAbort) break;
        const m = targets[i];
        report?.('正在生成缩略图', i, targets.length);
        btn.textContent = `停止 (${i + 1}/${targets.length})`;
        if (!await loadModel(m)) continue;
        await nextFrames();
        await new Promise((r) => setTimeout(r, 200));
        if (state.batchThumbAbort) break;
        if (state.activeModel?.id !== m.id) continue;
        let saved = await saveModelThumbnail(m, 'auto', true);
        if (!saved && !state.batchThumbAbort) {
          await nextFrames();
          await new Promise((r) => setTimeout(r, 280));
          if (state.activeModel?.id === m.id) saved = await saveModelThumbnail(m, 'auto', true);
        }
        if (saved) okCount += 1;
      }
      if (!report || state.batchThumbAbort) showToast(
        state.batchThumbAbort
          ? `已停止批量生成，本次生成 ${okCount} 张缩略图`
          : `批量生成完成：已保存 ${okCount} 张角色缩略图`,
        okCount > 0 ? 'success' : 'error'
      );
      return !state.batchThumbAbort;
    } finally {
      state.batchThumbRunning = false;
      syncStageModelNavigation();
      state.batchThumbAbort = false;
      if (window.NativeOffline) {
        document.body.classList.remove('android-batch-thumbs');
        if (document.body.dataset.mobilePanel === 'library') {
          unloadCurrentModel();
        }
      }
      btn.textContent = t('genThumbsBtn');
    }
  }

  // Screenshot Export
  function exportScreenshot() {
    if (!state.activeModel) return;
    const bgMap = {
      mist: '#454959',
      dark: '#111827',
      light: '#f8fafc',
      chroma: '#00b140',
      checker: 'transparent',
      custom: prefs.customBg,
    };
    const bg = bgMap[prefs.bg] || 'transparent';
    const dataUrl = state.activeEngine === 'live2d'
      ? live2dEngine.capturePng(bg)
      : spineEngine.capturePng(bg);
    if (!dataUrl) {
      showToast('截图导出失败', 'error');
      return;
    }
    if (window.NativeOffline) {
      window.NativeOffline.savePng(`${state.activeModel.name}_${Date.now()}.png`, dataUrl);
      return;
    }
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `${state.activeModel.name}_${Date.now()}.png`;
    a.click();
    showToast('已导出 PNG 截图', 'success');
  }

  const favoritesThumbnailPath = /^thumbnails\/[1-9]\d*\.(webp|png|jpg)$/;
  const projectThumbnailPath = /^thumbnails\/[^/]+\.(webp|png|jpg)$/;
  const backupModelPath = /^models\/.+/;

  const projectIconPath = /^icon\.(png|webp|jpg)$/;

  async function availableProjectFolderName(parent, name) {
    for (let i = 1; ; i++) {
      const candidate = i === 1 ? name : name + ' (' + i + ')';
      try {
        await parent.getDirectoryHandle(candidate);
      } catch (error) {
        if (error.name === 'NotFoundError') return candidate;
        if (error.name !== 'TypeMismatchError') throw error;
      }
    }
  }

  async function writeBackupFolder(parent, archive, projectName, report) {
    const zip = await window.JSZip.loadAsync(archive);
    const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
    const folderName = projectName
      ? await availableProjectFolderName(parent, projectName)
      : 'AssetViewer-favorites-' + stamp + '-' + crypto.randomUUID().slice(0, 8);
    const folder = await parent.getDirectoryHandle(folderName, { create: true });
    const entries = [...zip.file(projectName ? projectThumbnailPath : favoritesThumbnailPath), ...zip.file(backupModelPath)];
    // Write the manifest last so an interrupted export cannot be imported as complete.
    if (projectName) entries.push(...zip.file(projectIconPath), zip.file('project.json'));
    else entries.push(zip.file('favorites.txt'), zip.file('favorites.json'));
    let done = 0;
    report?.('正在写入项目目录', done, entries.length);
    const write = async (directory, name, entry) => {
      const data = await entry.async('uint8array');
      const file = await directory.getFileHandle(name, { create: true });
      const stream = await file.createWritable();
      try {
        await stream.write(data);
        await stream.close();
      } catch (error) {
        await stream.abort().catch(() => {});
        throw error;
      }
    };

    const directories = new Map([['', folder]]);
    for (const entry of entries) {
      const parts = entry.name.split('/');
      const filename = parts.pop();
      let prefix = '';
      let directory = folder;
      for (const part of parts) {
        prefix += part + '/';
        if (!directories.has(prefix)) directories.set(prefix, await directory.getDirectoryHandle(part, { create: true }));
        directory = directories.get(prefix);
      }
      await write(directory, filename, entry);
      report?.('正在写入项目目录', ++done, entries.length);
    }
    return folderName;
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function exportFavorites(format) {
    const button = $('btn-export-favorites');
    const asFolder = $('favorites-export-format').value === 'folder';
    $('favorites-export-dialog').close();
    button.disabled = true;
    try {
      let counts;
      if (asFolder && window.assetViewerFavorites) {
        const result = await window.assetViewerFavorites.exportFolder(format);
        if (!result) return;
        if (result.error) throw new Error(result.detail || t(result.error));
        counts = result;
      } else {
        const parent = asFolder ? await window.showDirectoryPicker({ mode: 'readwrite', id: 'assetviewer-favorites' }) : null;
        const response = await fetch(`/api/favorites/export?format=${format}`);
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          throw new Error(response.status === 404 ? t('exportFavoritesEmpty') : data.error || t('exportFavoritesFailed'));
        }
        const archive = await response.blob();
        if (parent) {
          await writeBackupFolder(parent, archive);
        } else {
          downloadBlob(archive, `AssetViewer-favorites-${format}.zip`);
        }
        counts = {
          models: response.headers.get('X-Favorites-Count'),
          images: response.headers.get('X-Favorites-Thumbnails'),
        };
      }
      showToast(t('exportFavoritesDone')
        .replace('{models}', counts.models)
        .replace('{images}', counts.images), 'success');
    } catch (error) {
      if (error.name !== 'AbortError') {
        showToast(error.message || t('exportFavoritesFailed'), 'error');
      }
    } finally {
      button.disabled = false;
    }
  }

  async function packBackupFolder(files, manifest, report) {
    const project = manifest === 'project.json';
    const thumbnailPath = project ? projectThumbnailPath : favoritesThumbnailPath;
    const limit = (project ? 1024 : 256) * 1024 * 1024;
    const zip = new window.JSZip();
    let size = 0;
    for (const file of files) {
      const relative = file.webkitRelativePath.split('/').slice(1).join('/');
      if (relative !== manifest && !thumbnailPath.test(relative) && !backupModelPath.test(relative) &&
          !(project && projectIconPath.test(relative))) continue;
      size += file.size;
      if (size > limit) throw new Error(project ? '项目文件超过 1 GiB' : t('favoritesBackupTooLarge'));
      zip.file(relative, file, { createFolders: false });
    }
    if (!zip.file(manifest)) throw new Error(project ? '请选择根目录含有 project.json 的项目文件夹' : 'Favorites manifest missing');
    let lastPercent = -1;
    return zip.generateAsync({ type: 'blob' }, report && (({ percent }) => {
      const done = Math.floor(percent);
      if (done !== lastPercent) report('正在读取项目目录', done, 100);
      lastPercent = done;
    }));
  }

  async function importFavorites(source) {
    const button = $('btn-import-favorites');
    button.disabled = true;
    try {
      const archive = Array.isArray(source) ? await packBackupFolder(source, 'favorites.json') : source;
      const response = await fetch('/api/favorites/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip' },
        body: archive,
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || t('importFavoritesFailed'));
      }
      const data = await response.json();
      state.libraryModels = data.models;
      state.favorites = new Set(data.favorites);
      if (state.activeModel) {
        const updated = state.libraryModels.find((model) => model.id === state.activeModel.id);
        if (updated) {
          state.activeModel.thumbUrl = updated.thumbUrl;
          renderActiveCardThumb(state.activeModel);
        }
        $('st-favorite').classList.toggle('favorited', state.favorites.has(state.activeModel.id));
      }
      renderModelLists();
      showToast(t('importFavoritesDone')
        .replace('{models}', data.restored)
        .replace('{images}', data.thumbnailCount)
        .replace('{unmatched}', data.unmatched), data.restored ? 'success' : 'info');
    } catch (error) {
      showToast(error.message || t('importFavoritesFailed'), 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function toggleFavoriteCurrent() {
    if (!state.activeModel) return;
    const id = state.activeModel.id;
    try {
      const res = await fetch('/api/favorites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      const data = await res.json();
      if (res.ok) {
        state.favorites = new Set(data.favorites || []);
        $('st-favorite').classList.toggle('favorited', state.favorites.has(id));
        renderModelLists();
        syncAndroidStageUI();
        showToast(data.favorited ? '已添加到收藏' : '已取消收藏');
      }
    } catch {
      // ignore
    }
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Quick Panel drag & vertical resize
  function initQuickPanelInteractions() {
    const panel = $('quick-panel');
    const handle = $('quick-panel-drag-handle');
    const resizer = $('quick-panel-resize');

    let dragging = false;
    let startX = 0;
    let startY = 0;
    let startRight = 16;
    let startTop = 16;

    handle.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      const stageRect = stageCard.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      startRight = stageRect.right - panelRect.right;
      startTop = panelRect.top - stageRect.top;
      handle.setPointerCapture(e.pointerId);
    });

    handle.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const nextRight = Math.max(8, startRight - dx);
      const nextTop = Math.max(8, startTop + dy);
      panel.style.right = `${nextRight}px`;
      panel.style.top = `${nextTop}px`;
    });

    handle.addEventListener('pointerup', (e) => {
      dragging = false;
      if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
    });

    let resizing = false;
    let startH = 390;
    resizer.addEventListener('pointerdown', (e) => {
      resizing = true;
      startY = e.clientY;
      startH = panel.getBoundingClientRect().height;
      resizer.setPointerCapture(e.pointerId);
    });
    resizer.addEventListener('pointermove', (e) => {
      if (!resizing) return;
      const nextH = Math.max(220, Math.min(stageCard.clientHeight - 32, startH + (e.clientY - startY)));
      panel.style.height = `${nextH}px`;
    });
    resizer.addEventListener('pointerup', (e) => {
      resizing = false;
      if (resizer.hasPointerCapture(e.pointerId)) resizer.releasePointerCapture(e.pointerId);
    });
  }

  // Event wiring
  function bindUI() {
    syncRepositoryProviderForm();
    $('gh-provider').addEventListener('change', syncRepositoryProviderForm);
    $('btn-clear-all-cache').addEventListener('click', async () => {
      if (clearingAllCache) return;
      if (repoDownload?.running || repoDownloadPromptPending || state.batchThumbRunning || !$('stage-loading').hidden) {
        showToast(t('clearAllCacheBusy')); return;
      }
      const confirmed = await openConfirmDialog({
        title: t('clearAllCache'), message: t('clearAllCachePrompt'),
        confirmText: t('clearAllCache'), cancelText: t('clearAllCacheCancel'),
      });
      if (!confirmed) return;
      if (repoDownload?.running || state.batchThumbRunning || !$('stage-loading').hidden) {
        showToast(t('clearAllCacheBusy')); return;
      }
      clearingAllCache = true;
      $('btn-clear-all-cache').disabled = true;
      ++state.loadSeq;
      unloadCurrentModel();
      try {
        const response = await fetch('/api/cache/clear-all', { method: 'POST' });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || '清除缓存失败');
        state.sessionModels.forEach((model) => { delete model.thumbUrl; });
        state.ghAssetRev = Date.now().toString(36);
        applyUnityFSData({});
        await fetchLibrary(false);
        await refreshGitHubStatus();
        $('gh-download-progress').hidden = true;
        showToast(t('clearAllCacheDone'), 'success');
      } catch (error) {
        showToast(error.message || '清除缓存失败', 'error');
      } finally {
        clearingAllCache = false;
        $('btn-clear-all-cache').disabled = false;
      }
    });
    $('gh-download-stop').addEventListener('click', () => {
      if (!repoDownload?.running) return;
      if (window.NativeOffline?.backgroundDownloads) {
        void fetch('/api/github/download/stop', { method: 'POST' }).then((response) => response.json()).then(applyNativeDownloadStatus).catch((error) => showToast(error.message, 'error'));
        return;
      }
      repoDownload.stop = true;
      $('gh-download-stop').disabled = true;
      $('gh-download-detail').textContent = t('ghDownloadStop');
    });
    // Left Vertical Navigation Rail (l2d.su style)
    const rail = $('left-nav-rail');
    if (rail) {
      const tooltip = document.createElement('div');
      tooltip.className = 'nav-rail-tooltip';
      tooltip.hidden = true;
      document.body.appendChild(tooltip);

      rail.addEventListener('pointerover', (e) => {
        const btn = e.target.closest('.nav-rail-btn[data-tooltip]');
        if (!btn) return;
        const rect = btn.getBoundingClientRect();
        tooltip.textContent = btn.dataset.tooltip;
        tooltip.style.left = `${rect.right + 10}px`;
        tooltip.style.top = `${rect.top + rect.height / 2}px`;
        tooltip.hidden = false;
      });
      rail.addEventListener('pointerout', (e) => {
        if (!e.relatedTarget || !rail.contains(e.relatedTarget) || !e.relatedTarget.closest('.nav-rail-btn[data-tooltip]')) {
          tooltip.hidden = true;
        }
      });

      $('btn-toggle-sidebar')?.addEventListener('click', () => {
        document.body.classList.toggle('sidebar-collapsed');
        setTimeout(() => {
          if (state.activeEngine === 'live2d') live2dEngine?.resize();
          if (state.activeEngine === 'spine') spineEngine?.resize();
        }, 60);
      });

      rail.querySelectorAll('[data-rail-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          document.body.classList.remove('sidebar-collapsed');
          if (btn.dataset.railMode === 'library') {
            state.activeProjectId = '';
          }
          switchMode(btn.dataset.railMode);
          if (btn.dataset.railMode === 'library') renderModelLists();
        });
      });

      $('btn-add-project')?.addEventListener('click', () => openProjectModal(null));
    }

    // Active project banner actions
    $('btn-edit-active-project')?.addEventListener('click', () => {
      const proj = state.projects.find((p) => p.id === state.activeProjectId);
      if (proj) openProjectModal(proj);
    });
    $('btn-clear-dir-filter')?.addEventListener('click', () => {
      state.activeProjectId = '';
      state.libraryRenderLimit = window.NativeOffline ? 30 : 60;
      renderModelLists();
    });

    // Project Modal bindings
    $('btn-close-project-modal')?.addEventListener('click', () => { $('project-modal').hidden = true; });
    $('btn-project-cancel')?.addEventListener('click', () => { $('project-modal').hidden = true; });
    $('project-modal')?.addEventListener('click', (e) => {
      if (e.target === $('project-modal')) $('project-modal').hidden = true;
    });
    $('project-name-input')?.addEventListener('input', renderProjectIconPreview);
    $('project-short-input')?.addEventListener('input', renderProjectIconPreview);
    $('btn-project-icon-upload')?.addEventListener('click', () => $('project-icon-input')?.click());
    $('project-icon-input')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      if (file.size > 2 * 1024 * 1024) {
        showToast('图标文件不能超过 2 MB', 'error');
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        editingProjectIconDataUrl = String(reader.result || '');
        editingProjectClearIcon = false;
        renderProjectIconPreview();
      };
      reader.readAsDataURL(file);
    });
    $('btn-project-icon-clear')?.addEventListener('click', () => {
      editingProjectIconDataUrl = '';
      editingProjectClearIcon = true;
      renderProjectIconPreview();
    });
    $('btn-project-save')?.addEventListener('click', saveProjectFromModal);
    $('btn-project-import')?.addEventListener('click', () => $('project-folder-input').click());
    $('project-folder-input')?.addEventListener('change', (event) => {
      const files = Array.from(event.target.files);
      event.target.value = '';
      if (files.length) void importLibraryProject(files);
    });
    $('btn-project-import-zip')?.addEventListener('click', () => $('project-backup-input').click());
    $('project-backup-input')?.addEventListener('change', (event) => {
      const [file] = event.target.files;
      event.target.value = '';
      if (file) void importLibraryProject(file);
    });
    $('btn-project-delete')?.addEventListener('click', () => {
      const proj = state.projects.find((p) => p.id === editingProjectId);
      if (proj) void deleteProject(proj);
    });

    $('project-export-dialog').addEventListener('keydown', e => e.stopPropagation());
    $('project-progress').addEventListener('keydown', e => e.stopPropagation());
    // Close context menu on outside click / scroll / Escape
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#app-context-menu')) hideContextMenu();
    });
    document.addEventListener('scroll', hideContextMenu, true);
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        hideContextMenu();
        if ($('project-modal') && !$('project-modal').hidden) $('project-modal').hidden = true;
      }
    });

    // Mode switcher dropdown
    $('mode-switcher-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      const dd = $('mode-dropdown');
      dd.hidden = !dd.hidden;
    });
    document.querySelectorAll('#mode-dropdown .dropdown-item').forEach((btn) => {
      btn.addEventListener('click', () => switchMode(btn.dataset.mode));
    });

    // Close dropdowns on outside click
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.sidebar-header')) $('mode-dropdown').hidden = true;
      if (!e.target.closest('.lang-dropdown-wrap')) $('lang-dropdown').hidden = true;
    });

    // Dropzone & pickers
    const dropzone = $('dropzone');
    dropzone.addEventListener('click', () => $('input-files').click());
    $('btn-pick-folder').addEventListener('click', () => $('input-folder').click());
    $('btn-pick-files').addEventListener('click', () => $('input-files').click());
    $('btn-empty-pick').addEventListener('click', () => $('input-files').click());
    $('btn-empty-library').addEventListener('click', () => {
      switchMode('library');
      document.querySelector('.android-nav [data-panel="library"]')?.click();
    });
    $('btn-open-library-inline').addEventListener('click', () => switchMode('library'));
    $('btn-open-github-inline').addEventListener('click', () => openSettingsTab('github'));

    $('input-folder').addEventListener('change', (e) => {
      handleIncomingFiles(e.target.files);
      e.target.value = '';
    });
    $('input-files').addEventListener('change', (e) => {
      handleIncomingFiles(e.target.files);
      e.target.value = '';
    });

    // UnityFS (AssetsStudio) controls
    $('unityfs-dropzone').addEventListener('click', () => $('input-unityfs-files').click());
    $('btn-unityfs-pick-folder').addEventListener('click', () => $('input-unityfs-folder').click());
    $('btn-unityfs-pick-files').addEventListener('click', () => $('input-unityfs-files').click());
    $('btn-stage-unity-folder').addEventListener('click', () => {
      if (window.assetViewerBatch) void runBundleBatchAction('pick');
      else focusBundleBatch();
    });
    $('btn-stage-unity-file').addEventListener('click', () => $('input-unityfs-files').click());
    $('btn-unityfs-reset').addEventListener('click', resetUnityFSSession);
    $('bundle-batch-form').addEventListener('submit', (event) => {
      event.preventDefault();
      void runBundleBatchAction('pick');
    });
    $('bundle-batch-cancel').addEventListener('click', () => void runBundleBatchAction('cancel'));
    $('bundle-batch-reveal').addEventListener('click', () => void runBundleBatchAction('reveal'));

    $('input-unityfs-folder').addEventListener('change', (e) => {
      handleUnityFSFiles(e.target.files);
      e.target.value = '';
    });
    $('input-unityfs-files').addEventListener('change', (e) => {
      handleUnityFSFiles(e.target.files);
      e.target.value = '';
    });

    document.querySelectorAll('#unityfs-subtabs .inspector-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.unityfs.activeTab = btn.dataset.utab;
        renderUnityFS();
      });
    });
    $('unityfs-search').addEventListener('input', (e) => {
      state.unityfs.search = e.target.value;
      renderUnityFS();
    });
    document.querySelectorAll('[data-ufilter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.unityfs.filter = btn.dataset.ufilter;
        document.querySelectorAll('[data-ufilter]').forEach((b) => b.classList.toggle('active', b === btn));
        renderUnityFS();
      });
    });

    // Global drag & drop onto window
    let dragCounter = 0;
    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragCounter += 1;
      $('drag-overlay').hidden = false;
      dropzone.classList.add('drag-over');
      $('unityfs-dropzone').classList.add('drag-over');
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('dragleave', (e) => {
      e.preventDefault();
      dragCounter = Math.max(0, dragCounter - 1);
      if (dragCounter === 0) {
        $('drag-overlay').hidden = true;
        dropzone.classList.remove('drag-over');
        $('unityfs-dropzone').classList.remove('drag-over');
      }
    });
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      dragCounter = 0;
      $('drag-overlay').hidden = true;
      dropzone.classList.remove('drag-over');
      $('unityfs-dropzone').classList.remove('drag-over');
      const files = await readDroppedEntries(e.dataTransfer);
      if (files.length === 0) return;
      const isBundleDrop = prefs.mode === 'unityfs' || files.every((f) => /\.(bundle|ab|unity3d|assets)$/i.test(f.name));
      if (isBundleDrop) {
        handleUnityFSFiles(files);
      } else {
        handleIncomingFiles(files);
      }
    });

    // Remote scan
    $('btn-scan-remote').addEventListener('click', handleRemoteScan);
    $('remote-url-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') handleRemoteScan();
    });

    // Rescan buttons
    $('btn-rescan-mini').addEventListener('click', () => fetchLibrary(true));
    $('btn-rescan-lib').addEventListener('click', () => fetchLibrary(true));
    $('btn-rescan-settings').addEventListener('click', () => fetchLibrary(true));
    $('btn-prev-stage-model').addEventListener('click', () => getStageModelNeighbors()[0]?.click());
    $('btn-next-stage-model').addEventListener('click', () => getStageModelNeighbors()[1]?.click());
    $('btn-export-favorites').addEventListener('click', () => {
      if (state.libraryModels.some((model) => state.favorites.has(model.id))) {
        const select = $('favorites-export-format');
        const canExportFolder = Boolean(window.assetViewerFavorites || window.showDirectoryPicker);
        select.querySelector('[value="folder"]').disabled = !canExportFolder;
        if (!canExportFolder) select.value = 'zip';
        $('favorites-export-dialog').showModal();
      } else {
        showToast(t('exportFavoritesEmpty'));
      }
    });
    $('btn-export-favorites-names').addEventListener('click', () => exportFavorites('filenames'));
    $('btn-export-favorites-paths').addEventListener('click', () => exportFavorites('paths'));
    $('btn-import-favorites').addEventListener('click', () => $('favorites-import-dialog').showModal());
    $('btn-import-favorites-zip').addEventListener('click', () => {
      $('favorites-import-dialog').close();
      $('favorites-import-file').click();
    });
    $('btn-import-favorites-folder').addEventListener('click', () => {
      $('favorites-import-dialog').close();
      $('favorites-import-folder').click();
    });
    $('favorites-import-file').addEventListener('change', (event) => {
      const [file] = event.target.files;
      event.target.value = '';
      if (file) importFavorites(file);
    });
    $('favorites-import-folder').addEventListener('change', (event) => {
      const files = Array.from(event.target.files);
      event.target.value = '';
      if (files.length) importFavorites(files);
    });

    // Library search, filters & folder tree view
    $('library-search').addEventListener('input', (e) => {
      state.librarySearch = e.target.value;
      state.libraryRenderLimit = window.NativeOffline ? 30 : 60;
      renderModelLists();
    });
    document.querySelectorAll('.filter-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.libraryFilter = btn.dataset.filter;
        state.libraryRenderLimit = window.NativeOffline ? 30 : 60;
        document.querySelectorAll('.filter-pill').forEach((b) => b.classList.toggle('active', b === btn));
        renderModelLists();
      });
    });
    document.querySelectorAll('#library-view-switch .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        prefs.libraryView = btn.dataset.view;
        savePrefs();
        renderModelLists();
      });
    });
    $('btn-tree-expand-all').addEventListener('click', () => {
      if (state._lastTreeRoots) {
        collectAllFolderKeys(state._lastTreeRoots).forEach((k) => state.expandedFolders.add(k));
        renderModelLists();
      }
    });
    $('btn-tree-collapse-all').addEventListener('click', () => {
      state.expandedFolders.clear();
      renderModelLists();
    });
    $('btn-batch-thumbs').addEventListener('click', runBatchThumbnails);

    // Inspector search & collapse
    $('btn-clear-active-cache').addEventListener('click', () => {
      if (state.activeModel) clearSingleModelCache(state.activeModel);
    });
    $('btn-remove-active-local').addEventListener('click', () => {
      if (state.activeModel) removeLocalModel(state.activeModel);
    });
    $('btn-restore-hidden-models').addEventListener('click', async () => {
      const res = await fetch('/api/models/restore-hidden', { method: 'POST' });
      const data = await res.json();
      if (res.ok) {
        state.libraryModels = data.models || [];
        state.hiddenLocalCount = 0;
        syncRestoreHiddenBtn();
        renderModelLists();
        showToast('已恢复所有隐藏的本地模型', 'success');
      }
    });
    $('btn-toggle-inspector').addEventListener('click', () => {
      $('inspector-dock').classList.toggle('collapsed');
      setTimeout(() => {
        if (state.activeEngine === 'live2d') live2dEngine.resize();
        if (state.activeEngine === 'spine') spineEngine.resize();
      }, 220);
    });
    $('sidebar-inspector-search').addEventListener('input', (e) => {
      state.sidebarSearch = e.target.value;
      renderInspectorUI();
    });
    $('quick-panel-search').addEventListener('input', (e) => {
      state.quickSearch = e.target.value;
      renderInspectorUI();
    });
    $('btn-close-quick-panel').addEventListener('click', () => {
      prefs.quickPanel = false;
      savePrefs();
      applyLayoutAndSettingsUI();
    });

    // Topbar actions
    $('bg-select').addEventListener('change', (e) => {
      prefs.bg = e.target.value;
      savePrefs();
      applyBackground();
    });
    $('bg-custom-color').addEventListener('input', (e) => {
      prefs.customBg = e.target.value;
      savePrefs();
      applyBackground();
    });
    $('btn-fullscreen').addEventListener('click', () => {
      document.body.classList.toggle('web-fullscreen');
      setTimeout(() => {
        if (state.activeEngine === 'live2d') live2dEngine.resize();
        if (state.activeEngine === 'spine') spineEngine.resize();
      }, 60);
    });
    $('btn-theme').addEventListener('click', () => {
      prefs.theme = prefs.theme === 'dark' ? 'light' : 'dark';
      savePrefs();
      applyTheme();
    });
    $('btn-lang').addEventListener('click', (e) => {
      e.stopPropagation();
      $('lang-dropdown').hidden = !$('lang-dropdown').hidden;
    });
    document.querySelectorAll('#lang-dropdown [data-lang], #settings-lang-cards [data-lang]').forEach((btn) => {
      btn.addEventListener('click', () => {
        prefs.lang = btn.dataset.lang;
        savePrefs();
        $('lang-dropdown').hidden = true;
        applyI18n();
        applyLayoutAndSettingsUI();
      });
    });

    $('zoom-chip').addEventListener('click', () => {
      if (state.activeEngine === 'live2d') live2dEngine.resetView();
      if (state.activeEngine === 'spine') spineEngine.resetView();
    });

    // Stage vertical toolbar
    $('st-reset').addEventListener('click', () => {
      if (state.activeEngine === 'live2d') live2dEngine.resetView();
      if (state.activeEngine === 'spine') spineEngine.resetView();
    });
    $('st-hitboxes').addEventListener('click', () => {
      prefs.showHitboxes = !prefs.showHitboxes;
      savePrefs();
      applyLayoutAndSettingsUI();
      if (state.activeEngine === 'live2d' && live2dEngine && prefs.showHitboxes) {
        const count = typeof live2dEngine.getActiveHitboxCount === 'function' ? live2dEngine.getActiveHitboxCount() : 0;
        showStageBanner(count > 0 ? `已显示 ${count} 个可点击触发区，点击框内播放动画` : '当前模型未检测到可见的触发区');
      }
    });
    $('st-drag').addEventListener('click', () => {
      prefs.modelDrag = !prefs.modelDrag;
      savePrefs();
      applyLayoutAndSettingsUI();
    });
    $('st-mouse-follow').addEventListener('click', () => {
      prefs.mouseFollow = !prefs.mouseFollow;
      savePrefs();
      applyLayoutAndSettingsUI();
    });
    $('st-quick-panel').addEventListener('click', () => {
      prefs.quickPanel = !prefs.quickPanel;
      savePrefs();
      applyLayoutAndSettingsUI();
    });
    $('st-screenshot').addEventListener('click', exportScreenshot);
    $('st-set-thumb').addEventListener('click', () => {
      if (state.activeModel) saveModelThumbnail(state.activeModel, 'viewport', false);
    });
    $('st-favorite').addEventListener('click', toggleFavoriteCurrent);

    // Settings Modal
    $('btn-settings').addEventListener('click', () => {
      $('settings-modal').hidden = false;
    });
    $('btn-close-settings').addEventListener('click', () => {
      $('settings-modal').hidden = true;
    });
    $('settings-modal').addEventListener('click', (e) => {
      if (e.target === $('settings-modal')) $('settings-modal').hidden = true;
    });

    document.querySelectorAll('#settings-nav .settings-nav-item').forEach((btn) => {
      btn.addEventListener('click', () => openSettingsTab(btn.dataset.tab));
    });

    // Confirm dialog bindings
    $('btn-confirm-ok').addEventListener('click', () => closeConfirmDialog(true));
    $('btn-confirm-cancel').addEventListener('click', () => closeConfirmDialog(false));
    $('btn-close-confirm').addEventListener('click', () => closeConfirmDialog(false));
    $('confirm-modal').addEventListener('click', (e) => {
      if (e.target === $('confirm-modal')) closeConfirmDialog(false);
    });

    $('btn-add-gh-repo').addEventListener('click', handleAddGitHubRepo);
    $('btn-clear-gh-cache').addEventListener('click', async () => {
      const c = state.githubCache || { fileCount: 0, totalBytes: 0 };
      const sizeHint = c.totalBytes > 0 ? `（共 ${c.fileCount} 个文件，${formatBytes(c.totalBytes)}）` : '';
      const ok = await openConfirmDialog({
        title: '清空全部 GitHub 缓存',
        message: `确定要清空所有 GitHub 模型的本地缓存吗${sizeHint}？清空后再次预览需要重新下载。`,
        confirmText: '确认清空',
      });
      if (!ok) return;
      const res = await fetch('/api/github/cache/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (res.ok) {
        state.githubCache = data.cache || { fileCount: 0, totalBytes: 0 };
        state.libraryModels.forEach((m) => { if (m.source === 'github') m.cached = false; });
        if (state.activeModel && state.activeModel.source === 'github') {
          state.activeModel.cached = false;
        }
        syncActiveCardCacheBtn();
        renderGitHubRepos();
        renderModelLists();
        showToast('已清空 GitHub 本地缓存', 'success');
      } else {
        showToast(data.error || '清空缓存失败', 'error');
      }
    });

    // Settings controls
    const updateRenderScale = (val) => {
      prefs.renderScale = Math.min(3, Math.max(0.5, Math.round((parseFloat(val) || 1.5) * 10) / 10));
      savePrefs();
      applyLayoutAndSettingsUI();
    };
    $('set-render-scale').addEventListener('input', (e) => updateRenderScale(e.target.value));
    $('set-render-scale-num').addEventListener('change', (e) => updateRenderScale(e.target.value));
    $('btn-reset-render-scale').addEventListener('click', () => updateRenderScale(1.5));

    const updateMaxZoom = (val) => {
      prefs.maxZoomPct = Math.min(2000, Math.max(200, Math.round((parseFloat(val) || 1000) / 100) * 100));
      savePrefs();
      applyLayoutAndSettingsUI();
    };
    $('set-max-zoom').addEventListener('input', (e) => updateMaxZoom(e.target.value));
    $('set-max-zoom-num').addEventListener('change', (e) => updateMaxZoom(e.target.value));
    $('btn-reset-max-zoom').addEventListener('click', () => updateMaxZoom(1000));

    const updateZoomSpeed = (val) => {
      prefs.zoomSpeed = Math.min(20, Math.max(1, Math.round(parseFloat(val) || 4)));
      savePrefs();
      applyLayoutAndSettingsUI();
    };
    $('set-zoom-speed').addEventListener('input', (e) => updateZoomSpeed(e.target.value));
    $('set-zoom-speed-num').addEventListener('change', (e) => updateZoomSpeed(e.target.value));
    $('btn-reset-zoom-speed').addEventListener('click', () => updateZoomSpeed(4));

    const bindSwitch = (id, key) => {
      $(id).addEventListener('change', (e) => {
        prefs[key] = e.target.checked;
        savePrefs();
        applyLayoutAndSettingsUI();
      });
    };
    bindSwitch('set-quick-panel', 'quickPanel');
    bindSwitch('set-partition-layout', 'partitioned');
    bindSwitch('set-persist-upload', 'persistUpload');
    bindSwitch('set-mouse-follow', 'mouseFollow');
    bindSwitch('set-breathing', 'breathing');
    bindSwitch('set-blinking', 'blinking');
    bindSwitch('set-model-drag', 'modelDrag');
    bindSwitch('set-hitboxes', 'showHitboxes');
    $('set-spine-pma').addEventListener('change', (event) => setSpinePma(event.target.checked));
    $('stage-pma-button').addEventListener('click', () => setSpinePma(!$('set-spine-pma').checked));

    // Mount local directory
    $('btn-mount-dir').addEventListener('click', async () => {
      const dirPath = $('mount-dir-path').value.trim();
      if (!dirPath) return;
      const res = await fetch('/api/library-dirs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: dirPath }),
      });
      const data = await res.json();
      if (res.ok) {
        $('mount-dir-path').value = '';
        state.customDirs = data.customDirs || [];
        state.libraryModels = data.models || [];
        renderMountedDirs();
        renderModelLists();
        showToast('目录挂载并扫描成功', 'success');
      } else {
        showToast(data.error || '目录挂载失败', 'error');
      }
    });

    $('btn-prev-file-preview').addEventListener('click', () => showPreviewItem(filePreview.index - 1));
    $('btn-next-file-preview').addEventListener('click', () => showPreviewItem(filePreview.index + 1));
    $('btn-close-file-preview').addEventListener('click', closeFilePreview);
    $('file-preview-modal').addEventListener('click', (e) => {
      if (e.target === $('file-preview-modal')) closeFilePreview();
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if ($('favorites-export-dialog').open || $('favorites-import-dialog').open) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
      if (e.key === 'Escape') {
        if (!$('confirm-modal').hidden) {
          closeConfirmDialog(false);
          return;
        }
        $('settings-modal').hidden = true;
        closeFilePreview();
        document.body.classList.remove('web-fullscreen');
        return;
      }
      if (e.key === 'r' || e.key === 'R') {
        if (state.activeEngine === 'live2d') live2dEngine.resetView();
        if (state.activeEngine === 'spine') spineEngine.resetView();
      } else if (e.key === 'h' || e.key === 'H') {
        prefs.showHitboxes = !prefs.showHitboxes;
        savePrefs();
        applyLayoutAndSettingsUI();
      } else if (e.key === 's' || e.key === 'S') {
        if (state.activeModel) exportScreenshot();
      } else if (e.key === 'f' || e.key === 'F') {
        document.body.classList.toggle('web-fullscreen');
      } else if (e.code === 'Space' && state.activeEngine === 'spine') {
        e.preventDefault();
        spineEngine.setPaused(!spineEngine.paused);
        renderInspectorUI();
      }
    });
  }

  // Bootstrap
  async function boot() {
    applyTheme();
    applyBackground();
    applyI18n();
    initEngines();
    bindUI();
    initQuickPanelInteractions();
    applyLayoutAndSettingsUI();
    if (window.NativeOffline) {
      window.NativeOffline.stageActions = {
        playLive2DMotion(group, index) {
          if (!live2dEngine) return;
          live2dEngine.playMotion(group, index, { repeat: true });
          renderInspectorUI();
        },
        playSpineAnimation(name) {
          if (!spineEngine) return;
          spineEngine.playAnimation(name);
          renderInspectorUI();
        },
        openInspectorTab(tabId) {
          state.sidebarTab = tabId;
          renderInspectorUI();
        },
        setBackground(bg) {
          prefs.bg = bg;
          savePrefs();
          applyBackground();
        },
        resizeEngines() {
          if (state.activeEngine === 'live2d' && live2dEngine) live2dEngine.resize();
          if (state.activeEngine === 'spine' && spineEngine) spineEngine.resize();
        },
      };
      window.addEventListener('android-download-state', ({ detail }) => applyNativeDownloadStatus(detail));
      document.addEventListener('visibilitychange', () => { if (!document.hidden) void refreshNativeDownload(); });
      void refreshNativeDownload({ initial: true });
      window.NativeOffline.bindGestures(live2dCanvas, live2dEngine);
      window.NativeOffline.bindGestures(spineCanvas, spineEngine);
      window.addEventListener('android-github-progress', ({ detail }) => {
        if (repoDownload?.running && repoDownload.currentId === detail.id) {
          $('gh-download-detail').textContent = `${detail.done}/${detail.total} · ${detail.file} · ${formatBytes(detail.bytes)}`;
          return;
        }
        if (state.activeModel?.id !== detail.id) return;
        setLoading(true, `正在下载离线资源 (${detail.done}/${detail.total})`, {
          pct: detail.total ? detail.done / detail.total * 100 : 0,
          detail: `${detail.file} · ${formatBytes(detail.bytes)}`,
        });
      });
      window.addEventListener('offline-import-start', () => setLoading(true, '正在导入到本机离线库…'));
      window.addEventListener('offline-import-done', async ({ detail }) => {
        setLoading(false);
        if (detail.error) { showToast(detail.error, 'error'); return; }
        await fetchLibrary(false);
        const added = detail.added || [];
        showToast(`已保存 ${added.length} 个离线模型`, 'success');
        if (added.length) {
          document.querySelector('.android-nav [data-panel="stage"]')?.click();
          await loadModel(added[0]);
        }
      });
    }
    if (prefs.mode === 'unityfs') void pollBundleBatch();
    await fetchLibrary(false);
  }

  boot();
})();
