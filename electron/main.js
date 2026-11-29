const { app, BrowserWindow, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { startServer } = require('../server');

let mainWindow = null;
let serverHandle = null;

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

app.on('before-quit', () => {
  if (serverHandle && serverHandle.server) {
    try {
      serverHandle.server.close();
    } catch {
      // ignore
    }
  }
});
