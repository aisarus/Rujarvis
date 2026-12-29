/** Окно урока: одно на приложение, страница — `ui/tutor/`, мост — `tutorPreload.ts`. */

import path from 'node:path';

import { BrowserWindow, ipcMain, type IpcMainEvent } from 'electron';

import { TUTOR_CHANNEL, type FromPage, type ToPage } from './tutorContract';
import { APP_ROOT } from './root';

export interface TutorWindowDeps {
  language: 'ru' | 'en';
  onMessage(message: FromPage): void;
  onMic(frame: Float32Array, playing: number): void;
  onClosed(): void;
  /** Не показывать окно — для проверки без экрана. */
  hidden?: boolean;
}

let window: BrowserWindow | null = null;
let deps: TutorWindowDeps | null = null;
let registered = false;

function register(): void {
  if (registered) return;
  registered = true;
  const own = (event: IpcMainEvent): boolean => window !== null && !window.isDestroyed() && event.sender === window.webContents;
  ipcMain.on(TUTOR_CHANNEL, (event, message: FromPage) => {
    if (own(event) && message && typeof message.type === 'string') deps?.onMessage(message);
  });
  ipcMain.on(`${TUTOR_CHANNEL}:mic`, (event, frame: unknown, playing: unknown) => {
    if (own(event) && frame instanceof Float32Array) deps?.onMic(frame, typeof playing === 'number' ? playing : 0);
  });
}

export function tutorWindow(): BrowserWindow | null {
  return window && !window.isDestroyed() ? window : null;
}

export function sendToTutor(message: ToPage): void {
  const target = tutorWindow();
  if (target && !target.webContents.isDestroyed()) target.webContents.send(TUTOR_CHANNEL, message);
}

/** Процесс страницы: звук и микрофон урока живут в нём. */
export function tutorPagePid(): number | undefined {
  return tutorWindow()?.webContents.getOSProcessId() || undefined;
}

export function focusTutorWindow(): boolean {
  const target = tutorWindow();
  if (!target) return false;
  if (!deps?.hidden) {
    if (target.isMinimized()) target.restore();
    target.show();
    target.focus();
  }
  return true;
}

export function openTutorWindow(options: TutorWindowDeps): void {
  register();
  deps = options;
  const opened = new BrowserWindow({
    width: 1220,
    height: 800,
    minWidth: 480,
    minHeight: 400,
    title: options.language === 'en' ? 'Lesson' : 'Урок',
    backgroundColor: '#1a2130',
    autoHideMenuBar: true,
    show: false,
    icon: path.join(APP_ROOT, 'resources', 'icon.png'),
    webPreferences: {
      preload: path.join(APP_ROOT, 'dist', 'app', 'tutorPreload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Свёрнутое окно продолжает говорить и слушать.
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  window = opened;
  if (!options.hidden) opened.once('ready-to-show', () => opened.show());
  opened.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  opened.webContents.on('will-navigate', (event) => event.preventDefault());
  opened.webContents.on('render-process-gone', () => {
    if (!opened.isDestroyed()) opened.destroy();
  });
  opened.on('closed', () => {
    if (window === opened) window = null;
    options.onClosed();
  });
  void opened.loadFile(path.join(APP_ROOT, 'dist', 'app', 'tutor', 'index.html'), { query: { lang: options.language } });
}
