/* Android's asynchronous local API. Desktop/browser behavior is unchanged. */
(() => {
  if (!window.AssetViewerAndroid) return;
  const native = window.AssetViewerAndroid;
  const pending = new Map();
  let sequence = 0;
  const originalFetch = window.fetch.bind(window);
  window.NativeOffline = {
    backgroundDownloads: typeof native.backgroundDownloads === 'function' && native.backgroundDownloads(),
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

  window.addEventListener('DOMContentLoaded', () => {
    const nav = document.createElement('nav');
    nav.className = 'android-nav';
    nav.innerHTML = '<button type="button" data-panel="stage" class="active">预览</button><button type="button" data-panel="library">资源库 / 导入</button><button type="button" data-panel="inspector">动作 / 参数</button>';
    document.body.appendChild(nav);
    document.body.dataset.mobilePanel = 'stage';
    nav.addEventListener('click', (event) => {
      const button = event.target.closest('[data-panel]');
      if (!button) return;
      document.body.dataset.mobilePanel = button.dataset.panel;
      nav.querySelectorAll('button').forEach((el) => el.classList.toggle('active', el === button));
      window.dispatchEvent(new Event('resize'));
    });
    const hint = document.createElement('p');
    hint.className = 'offline-hint';
    hint.textContent = '本机模型库 · 导入目录 / ZIP，或在 GitHub 私有库中连接仓库。打开 GitHub 模型时下载完整资源，之后可离线预览。';
    document.getElementById('view-viewer').prepend(hint);
    // Override the shared translations so language changes cannot restore desktop-only descriptions.
    const labels = {
      zh: { emptySub: '导入完整模型目录或 ZIP，即可离线预览 Live2D / Spine。', emptyLibraryBtn: '打开本机资源库', mountDirTitle: '手机离线模型库', mountDirDesc: '导入文件会复制到应用内部存储。移除模型可保留副本并在此恢复；同一导入包的全部模型移除后，勾选永久删除才会释放该包文件。卸载应用会删除离线库。' },
      en: { emptySub: 'Import a complete model folder or ZIP to preview Live2D / Spine offline.', emptyLibraryBtn: 'Open offline library', mountDirTitle: 'Offline model library', mountDirDesc: 'Imports are copied into app storage. Hidden models can be restored here. Shared package files are deleted only after all models in the package are removed and permanent deletion is selected. Uninstalling removes the library.' },
      ja: { emptySub: 'モデル一式のフォルダーまたは ZIP を読み込むと、オフラインで表示できます。', emptyLibraryBtn: '端末のライブラリを開く', mountDirTitle: 'オフラインライブラリ', mountDirDesc: 'モデルはアプリ内にコピーされます。非表示モデルはここで復元できます。同じパッケージの全モデルを削除対象にして完全削除を選ぶと、共有ファイルを削除します。アンインストールするとライブラリも削除されます。' },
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
      if (labels[lang][key]) el.textContent = labels[lang][key];
    });
    const mounted = document.getElementById('mounted-dirs-list');
    mounted.hidden = true;
    document.querySelector('[data-pane="about"] .setting-desc').textContent = 'Android 独立离线版。单指拖动，双指缩放，双击还原视图；通过舞台工具栏保存 PNG 截图。全部渲染运行时随安装包提供。';
    nav.querySelector('[data-panel="inspector"]').addEventListener('click', () => {
      if (document.getElementById('inspector-dock').hidden) {
        nav.querySelector('[data-panel="stage"]').click();
      }
    });
  });
})();
