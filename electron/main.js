const { app, BrowserWindow, dialog, ipcMain, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { startServer } = require('../server');
const { BundleBatchExport } = require('../lib/unityfs/batch-export');
const { writeFavoritesBackupFolder } = require('../lib/favorites-backup');

let mainWindow = null;
let serverHandle = null;
const batchScripts = path.join(__dirname, '..', 'scripts');
const batchExport = new BundleBatchExport(batchScripts, app.isPackaged
  ? path.join(process.resourcesPath, 'batch', 'export-bundle-assets.py')
  : undefined);

function bindBatchExport() {
  const handlers = {
    status: () => batchExport.state,
    async pick() {
      if (batchExport.task) return { error: 'busy' };
      const result = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] });
      return result.canceled ? {} : batchExport.start(result.filePaths[0]);
    },
    cancel: () => batchExport.cancel(),
    async reveal() {
      const output = batchExport.state?.output;
      if (!output || !fs.existsSync(output)) return { error: 'selectDirectory' };
      const error = await shell.openPath(output);
      return error ? { error: 'workerError', diagnostics: error } : {};
    },
  };
  for (const [name, handler] of Object.entries(handlers)) {
    ipcMain.handle(`bundle-batch:${name}`, (event) => {
      if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame ||
          new URL(event.senderFrame.url).origin !== serverHandle?.url) throw new Error('Invalid batch export request');
      return handler();
    });
  }
}

function bindFavoritesExport() {
  ipcMain.handle('favorites:export-folder', async (event, format) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame ||
        new URL(event.senderFrame.url).origin !== serverHandle?.url ||
        (format !== 'filenames' && format !== 'paths')) throw new Error('Invalid favorites export request');
    const selection = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory', 'createDirectory'] });
    if (selection.canceled) return null;
    const response = await fetch(`${serverHandle.url}/api/favorites/export?format=${format}`);
    if (!response.ok) {
      if (response.status === 404) return { error: 'exportFavoritesEmpty' };
      const data = await response.json().catch(() => ({}));
      return { error: 'exportFavoritesFailed', detail: data.error };
    }
    const archive = Buffer.from(await response.arrayBuffer());
    writeFavoritesBackupFolder(archive, selection.filePaths[0]);
    return {
      models: response.headers.get('X-Favorites-Count'),
      images: response.headers.get('X-Favorites-Thumbnails'),
    };
  });
}

function resolveRuntimeDirs() {
  if (!app.isPackaged) {
    const rootDir = path.resolve(__dirname, '..');
    return {
      rootDir,
      publicDir: path.join(rootDir, 'public'),
      modelsDir: path.join(rootDir, 'models'),
      samplesDir: path.join(rootDir, 'models', 'samples'),
      uploadsDir: path.join(rootDir, 'models', 'uploads'),
      dataDir: path.join(rootDir, 'data'),
    };
  }

  // Packaged desktop mode:
  // On Windows portable .exe, store uploads & data right next to the portable exe if writable!
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
  let writableBase = app.getPath('userData');
  if (portableDir) {
    const candidate = path.join(portableDir, 'AssetViewerData');
    try {
      fs.mkdirSync(candidate, { recursive: true });
      writableBase = candidate;
    } catch {
      writableBase = app.getPath('userData');
    }
  }

  return {
    rootDir: path.resolve(__dirname, '..'),
    publicDir: path.join(__dirname, '..', 'public'),
    modelsDir: path.join(writableBase, 'models'),
    samplesDir: path.join(process.resourcesPath, 'samples'),
    uploadsDir: path.join(writableBase, 'models', 'uploads'),
    dataDir: path.join(writableBase, 'data'),
  };
}

function buildAppMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac
      ? [{
          label: app.name,
          submenu: [
            { role: 'about' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' },
          ],
        }]
      : []),
    {
      label: '文件',
      submenu: [
        {
          label: '打开本地数据目录',
          click: () => {
            const dirs = resolveRuntimeDirs();
            fs.mkdirSync(dirs.uploadsDir, { recursive: true });
            shell.openPath(dirs.modelsDir);
          },
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createMainWindow() {
  const dirs = resolveRuntimeDirs();
  fs.mkdirSync(dirs.modelsDir, { recursive: true });
  fs.mkdirSync(dirs.uploadsDir, { recursive: true });
  fs.mkdirSync(dirs.dataDir, { recursive: true });

  serverHandle = await startServer({
    port: 0, // pick an available local port automatically
    host: '127.0.0.1',
    ...dirs,
    desktop: true,
  });

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 620,
    title: 'AssetViewer · Live2D / Spine 模型预览',
    backgroundColor: '#eef2f7',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  await mainWindow.loadURL(serverHandle.url);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  buildAppMenu();
  bindBatchExport();
  bindFavoritesExport();
  await createMainWindow();

  app.on('activate', async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      await createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

let stoppingForQuit = false;
app.on('before-quit', (event) => {
  if (batchExport.task) {
    event.preventDefault();
    if (!stoppingForQuit) {
      stoppingForQuit = true;
      const { finished } = batchExport.task;
      void batchExport.cancel().catch((error) => console.error(error)).then(() => finished).then(() => app.quit());
    }
    return;
  }
  if (serverHandle && serverHandle.server) {
    try {
      serverHandle.server.close();
    } catch {
      // ignore
    }
  }
});
