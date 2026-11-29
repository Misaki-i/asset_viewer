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
  function savePrefs() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  }

  const state = {
    libraryModels: [],
    sessionModels: [],
    favorites: new Set(),
    customDirs: [],
    activeModel: null,
    activeEngine: null, // 'live2d' | 'spine'
    inspectorData: null,
    sidebarTab: 'motions',
    quickTab: 'motions',
    sidebarSearch: '',
    quickSearch: '',
    libraryFilter: 'all',
    librarySearch: '',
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

  function setLoading(visible, text) {
    $('stage-loading').hidden = !visible;
    if (text) $('stage-loading-text').textContent = text;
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

  function applyI18n() {
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      el.textContent = t(key);
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      const key = el.getAttribute('data-i18n-placeholder');
      el.setAttribute('placeholder', t(key));
    });
    updateModeHeader();
    renderInspectorUI();
  }

  function applyTheme() {
    document.documentElement.setAttribute('data-theme', prefs.theme);
    const isDark = prefs.theme === 'dark';
    const moon = document.querySelector('#btn-theme .icon-moon');
    const sun = document.querySelector('#btn-theme .icon-sun');
    if (moon) moon.hidden = isDark;
    if (sun) sun.hidden = !isDark;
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
  }

  function applyLayoutAndSettingsUI() {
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
    $('set-spine-pma').checked = prefs.spinePma;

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
      });
    }
    if (spineEngine) {
      spineEngine.setOptions({
        renderScale: prefs.renderScale,
        modelDrag: prefs.modelDrag,
        showDebug: prefs.showHitboxes,
        pma: prefs.spinePma,
      });
    }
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
        const msg = group ? `触摸 ${area} → 播放动作 ${group} #${idx + 1}` : `触摸区域: ${area}`;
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
      }
      renderModelLists();
      renderMountedDirs();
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
    if (model.previewUrl) {
      const img = document.createElement('img');
      img.src = model.previewUrl;
      img.alt = model.name;
      img.loading = 'lazy';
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

    const meta = document.createElement('div');
    meta.className = 'model-row-meta';
    const fmtBadge = document.createElement('span');
    fmtBadge.className = `badge ${model.engine === 'spine' ? 'badge-spine' : 'badge-l2d'}`;
    fmtBadge.textContent = model.format || (model.engine === 'spine' ? 'Spine' : 'Live2D');
    meta.appendChild(fmtBadge);

    if (model.source === 'remote') {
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

    if (model.deletable) {
      const del = document.createElement('button');
      del.className = 'row-delete-btn';
      del.type = 'button';
      del.title = '删除已导入模型';
      del.innerHTML = '✕';
      del.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        if (!confirm(`确定删除已上传的模型 "${model.name}" 吗？`)) return;
        const res = await fetch(`/api/models/${encodeURIComponent(model.id)}`, { method: 'DELETE' });
        const data = await res.json();
        if (res.ok) {
          state.libraryModels = data.models || [];
          if (state.activeModel && state.activeModel.id === model.id) {
            unloadCurrentModel();
          }
          renderModelLists();
          showToast('模型已删除', 'success');
        } else {
          showToast(data.error || '删除失败', 'error');
        }
      });
      div.appendChild(del);
    }

    div.addEventListener('click', () => loadModel(model));
    return div;
  }

  function renderModelLists() {
    const all = allAvailableModels();
    $('session-count').textContent = String(all.length);
    $('menu-library-count').textContent = String(state.libraryModels.length);

    // Compact list in Viewer mode
    const viewerList = $('viewer-model-list');
    viewerList.innerHTML = '';
    if (all.length === 0) {
      viewerList.innerHTML = `<div class="empty-mini">暂无模型，可拖入 ZIP / 文件夹或粘贴远程链接</div>`;
    } else {
      all.slice(0, 12).forEach((m) => viewerList.appendChild(renderModelRow(m, true)));
    }

    // Full Library list
    const libList = $('library-list');
    libList.innerHTML = '';
    const q = state.librarySearch.trim().toLowerCase();
    const filtered = all.filter((m) => {
      if (state.libraryFilter === 'live2d' && m.engine !== 'live2d') return false;
      if (state.libraryFilter === 'spine' && m.engine !== 'spine') return false;
      if (state.libraryFilter === 'favorite' && !state.favorites.has(m.id)) return false;
      if (q) {
        const hay = `${m.name} ${m.format || ''} ${m.relDir || ''} ${m.rootLabel || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      libList.innerHTML = `<div class="empty-mini">没有匹配的模型</div>`;
    } else {
      filtered.forEach((m) => libList.appendChild(renderModelRow(m, false)));
    }
  }

  function unloadCurrentModel() {
    if (live2dEngine) live2dEngine.unload();
    if (spineEngine) spineEngine.unload();
    live2dCanvas.hidden = true;
    spineCanvas.hidden = true;
    state.activeModel = null;
    state.activeEngine = null;
    state.inspectorData = null;
    $('stage-empty').hidden = false;
    $('stage-toolbar').hidden = true;
    $('stage-status-pill').hidden = true;
    $('inspector-dock').hidden = true;
    $('quick-panel').hidden = true;
  }

  async function loadModel(model) {
    setLoading(true, t('loadingModel'));
    try {
      if (live2dEngine) live2dEngine.unload();
      if (spineEngine) spineEngine.unload();

      state.activeModel = model;
      state.activeEngine = model.engine;
      state.sidebarSearch = '';
      state.quickSearch = '';
      $('sidebar-inspector-search').value = '';
      $('quick-panel-search').value = '';

      $('inspector-dock').hidden = false;
      $('inspector-dock').classList.remove('collapsed');

      let inspectorData;
      if (model.engine === 'live2d') {
        spineCanvas.hidden = true;
        live2dCanvas.hidden = false;
        const source = model.localFiles || model.entryUrl;
        inspectorData = await live2dEngine.load(source);
        state.sidebarTab = 'motions';
        state.quickTab = 'motions';
      } else if (model.engine === 'spine') {
        live2dCanvas.hidden = true;
        spineCanvas.hidden = false;
        inspectorData = await spineEngine.load(model);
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

      // Update active model card
      $('active-model-tag').textContent = (model.format || model.engine).toUpperCase();
      $('active-model-name').textContent = model.name;
      $('active-model-sub').textContent = model.relDir || model.remoteUrl || model.rootLabel || 'Local Session';
      const thumbEl = $('active-thumb');
      thumbEl.innerHTML = '';
      if (model.previewUrl) {
        const img = document.createElement('img');
        img.src = model.previewUrl;
        img.onerror = () => {
          thumbEl.innerHTML = `<span class="thumb-badge">${model.engine === 'spine' ? 'SPINE' : 'L2D'}</span>`;
        };
        thumbEl.appendChild(img);
      } else {
        thumbEl.innerHTML = `<span class="thumb-badge">${model.engine === 'spine' ? 'SPINE' : 'L2D'}</span>`;
      }

      // Sync favorite icon & Quick Panel visibility
      $('st-favorite').classList.toggle('favorited', state.favorites.has(model.id));
      $('quick-panel').hidden = !prefs.quickPanel;

      renderModelLists();
      renderInspectorUI();
      if (prefs.mode === 'files') {
        loadModelFileTree(model);
      }
      showStageBanner(`已加载 ${model.name} (${model.format})`);
    } catch (err) {
      console.error(err);
      showToast(`模型加载失败: ${err.message || err}`, 'error');
    } finally {
      setLoading(false);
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
        const list = (data.motions || []).filter((m) => !q || `${m.name} ${m.group}`.toLowerCase().includes(q));
        if (list.length === 0) {
          contentContainer.innerHTML = `<div class="empty-mini">${t('noItems')}</div>`;
          return;
        }
        list.forEach((m, idx) => {
          const isActive = live2dEngine && live2dEngine.activeMotionKey === m.key;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `motion-item${isActive ? ' active' : ''}`;
          btn.dataset.motionKey = m.key;
          btn.innerHTML = `
            ${isActive ? '<span class="motion-wave"><span></span><span></span><span></span></span>' : `<span class="motion-index">${String(idx + 1).padStart(2, '0')}</span>`}
            <span class="motion-name" title="${escapeHtml(m.name)}">${escapeHtml(m.name)}</span>
            ${m.group ? `<span class="motion-group-tag">${escapeHtml(m.group)}</span>` : ''}
            ${isActive ? '<span class="motion-progress-bar"><span class="motion-progress-fill"></span></span>' : ''}
          `;
          btn.addEventListener('click', () => {
            live2dEngine.playMotion(m.group, m.index);
            renderInspectorUI();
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

  function updateActiveMotionHighlight() {
    if (state.sidebarTab === 'motions' || state.quickTab === 'motions') {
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
    if (!model || !model.rootKey) {
      $('files-count').textContent = '0';
      container.innerHTML = `<div class="empty-mini">仅本地库模型支持文件结构检视</div>`;
      return;
    }
    try {
      const res = await fetch(`/api/models/${encodeURIComponent(model.id)}/files`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '读取文件清单失败');
      const files = data.files || [];
      $('files-count').textContent = String(files.length);
      container.innerHTML = '';
      files.forEach((f) => {
        const row = document.createElement('div');
        row.className = 'file-item';
        row.innerHTML = `
          <span class="file-kind-pill">${escapeHtml(f.kind)}</span>
          <span class="file-path-text" title="${escapeHtml(f.relPath)}">${escapeHtml(f.relPath)}</span>
          <span class="file-size-text">${formatBytes(f.size)}</span>
        `;
        row.addEventListener('click', () => openFilePreview(f));
        container.appendChild(row);
      });
    } catch (err) {
      container.innerHTML = `<div class="empty-mini">${escapeHtml(err.message)}</div>`;
    }
  }

  async function openFilePreview(file) {
    const modal = $('file-preview-modal');
    const body = $('file-preview-body');
    $('file-preview-title').textContent = file.relPath;
    body.innerHTML = '<div class="empty-mini">加载中...</div>';
    modal.hidden = false;

    if (file.kind === 'image') {
      body.innerHTML = `<img src="${file.url}" alt="${escapeHtml(file.name)}" />`;
    } else if (file.kind === 'json' || file.kind === 'text') {
      try {
        const res = await fetch(file.url);
        const txt = await res.text();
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
        body.innerHTML = `<div class="empty-mini">读取失败: ${escapeHtml(err.message)}</div>`;
      }
    } else {
      body.innerHTML = `<div class="empty-mini">二进制文件 (${formatBytes(file.size)}) · <a href="${file.url}" download="${escapeHtml(file.name)}" style="color:var(--accent);">下载文件</a></div>`;
    }
  }

  // --- UnityFS (AssetsStudio) Module ---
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
      const form = new FormData();
      files.forEach((f) => form.append('files', f, f.name));
      const res = await fetch('/api/unityfs/load', { method: 'POST', body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'UnityFS 解析失败');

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

  async function openUnityAssetPreview(asset) {
    const modal = $('file-preview-modal');
    const body = $('file-preview-body');
    $('file-preview-title').textContent = `${asset.className} · ${asset.name}`;
    body.innerHTML = '<div class="empty-mini">加载资产预览...</div>';
    modal.hidden = false;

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
        const res = await fetch(previewUrl);
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          body.innerHTML = `${barHtml}<div class="empty-mini">${escapeHtml(err.error || '无法解码该贴图格式')}</div>`;
          return;
        }
        const blob = await res.blob();
        const objUrl = URL.createObjectURL(blob);
        body.innerHTML = `${barHtml}<img src="${objUrl}" alt="${escapeHtml(asset.name)}" />`;
      } catch (err) {
        body.innerHTML = `${barHtml}<div class="empty-mini">${escapeHtml(err.message)}</div>`;
      }
      return;
    }

    try {
      const res = await fetch(previewUrl);
      const data = await res.json();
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
      filtered.slice(0, 200).forEach((a) => {
        const row = document.createElement('div');
        row.className = 'file-item';
        const pillText = a.className === 'Texture2D' ? 'TEX' : a.className === 'TextAsset' ? (a.subType === 'live2d-moc3' ? 'MOC3' : 'TXT') : a.className.slice(0, 4).toUpperCase();
        const extra = a.className === 'Texture2D' && a.width ? `${a.width}×${a.height}` : formatBytes(a.size);
        row.innerHTML = `
          <span class="file-kind-pill">${escapeHtml(pillText)}</span>
          <span class="file-path-text" title="${escapeHtml(a.containerPath || a.name)}">${escapeHtml(a.name)}</span>
          <span class="file-size-text">${escapeHtml(extra)}</span>
        `;
        row.addEventListener('click', () => openUnityAssetPreview(a));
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
  async function handleIncomingFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    // Upload to Node.js backend if persistUpload is enabled (handles ZIP extraction, Live2D, Spine cleanly!)
    if (prefs.persistUpload) {
      setLoading(true, t('uploadingFiles'));
      try {
        const form = new FormData();
        const relPaths = [];
        files.forEach((f) => {
          form.append('files', f, f.name);
          relPaths.push(f.webkitRelativePath || f._relativePath || f.name);
        });
        form.append('relativePaths', JSON.stringify(relPaths));

        const res = await fetch('/api/upload', { method: 'POST', body: form });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '导入失败');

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
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `${state.activeModel.name}_${Date.now()}.png`;
    a.click();
    showToast('已导出 PNG 截图', 'success');
  }

  // Favorite Toggle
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
    $('btn-empty-library').addEventListener('click', () => switchMode('library'));
    $('btn-open-library-inline').addEventListener('click', () => switchMode('library'));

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
    $('btn-stage-unity-folder').addEventListener('click', () => $('input-unityfs-folder').click());
    $('btn-stage-unity-file').addEventListener('click', () => $('input-unityfs-files').click());
    $('btn-unityfs-reset').addEventListener('click', resetUnityFSSession);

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

    // Library search & filters
    $('library-search').addEventListener('input', (e) => {
      state.librarySearch = e.target.value;
      renderModelLists();
    });
    document.querySelectorAll('.filter-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.libraryFilter = btn.dataset.filter;
        document.querySelectorAll('.filter-pill').forEach((b) => b.classList.toggle('active', b === btn));
        renderModelLists();
      });
    });

    // Inspector search & collapse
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
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab;
        document.querySelectorAll('#settings-nav .settings-nav-item').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.settings-pane').forEach((p) => { p.hidden = p.dataset.pane !== tab; });
      });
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
    bindSwitch('set-spine-pma', 'spinePma');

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

    // File Preview Modal close
    $('btn-close-file-preview').addEventListener('click', () => { $('file-preview-modal').hidden = true; });
    $('file-preview-modal').addEventListener('click', (e) => {
      if (e.target === $('file-preview-modal')) $('file-preview-modal').hidden = true;
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
      if (e.key === 'Escape') {
        $('settings-modal').hidden = true;
        $('file-preview-modal').hidden = true;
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
    await fetchLibrary(false);
  }

  boot();
})();
