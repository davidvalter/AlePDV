import { app, BrowserWindow } from 'electron';
import { join } from 'path';
import { initStore } from './config/store';
import { registerIpcHandlers } from './ipc/handlers';
import { conciliarPendentes, pararTodos } from './fiscal/fiscalPoller';
import { getLogFilePath, logger } from './utils/logger';

let mainWindow: BrowserWindow | null = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 768,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#1a2e1a',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (process.env.NODE_ENV === 'development') {
    mainWindow.loadURL('http://localhost:5173');
  } else {
    mainWindow.loadFile(join(__dirname, '../../dist/renderer/index.html'));
  }
}

app.whenReady().then(async () => {
  logger.info('app.started', {
    version: app.getVersion(),
    platform: process.platform,
    logFile: getLogFilePath(),
  });
  initStore();
  registerIpcHandlers();
  createWindow();

  // Retoma as emissoes que ficaram sem resultado (app fechado no meio, ou
  // janela de consulta esgotada). Nao bloqueia a abertura da janela.
  const retomadas = await conciliarPendentes();
  if (retomadas > 0) {
    logger.info('app.conciliacao.concluida', { retomadas });
  }
}).catch((error) => {
  logger.error('app.startup.failed', error);
});

app.on('before-quit', () => {
  pararTodos();
});

app.on('window-all-closed', () => {
  pararTodos();
  if (process.platform !== 'darwin') app.quit();
});
