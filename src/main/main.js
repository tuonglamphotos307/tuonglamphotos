'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, nativeTheme, Tray, Menu, nativeImage, Notification, clipboard } = require('electron');
const fs = require('fs');
const path = require('path');

const { Settings } = require('./settings');
const { Auth } = require('./auth');
const oauthClient = require('./oauth-client');
const { DriveClient, FOLDER_MIME } = require('./drive');
const { TransferQueue } = require('./queue');
const { createRunners, downloadSpec, uploadSpec } = require('./transfers');
const { parseManyLinks } = require('./links');
const local = require('./local');
const { sanitizeName } = require('./fsutil');
const { buildPlan } = require('./sync');
const { Scheduler, inWindow } = require('./schedule');
const { summarizeBatch, formatBatch } = require('./notify');
const { ErrorLog, buildReport } = require('./diagnostics');
const crypto = require('crypto');

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

nativeTheme.themeSource = 'system';

// Window background per theme (shown for a moment before the page paints).
const CHROME = {
  light: { color: '#efebe3', symbolColor: '#18171b' },
  dark: { color: '#111115', symbolColor: '#f2efe8' },
};


let win = null;
let settings;
let auth;
let drive;
let queue;
let scheduler;
let quitting = false;
const errorLog = new ErrorLog();
let tray = null;
let trayHintShown = false;
// Launched by the OS at sign-in (see applyRuntimeSettings): start without showing the window.
const startHidden = process.argv.includes('--hidden');

const dataDir = () => app.getPath('userData');

function createWindow() {
  const stateFile = path.join(dataDir(), 'window.json');
  let bounds = { width: 1400, height: 880 };
  try {
    bounds = { ...bounds, ...JSON.parse(fs.readFileSync(stateFile, 'utf8')) };
  } catch {
    // first launch
  }

  const chrome = CHROME[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'];
  win = new BrowserWindow({
    ...bounds,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: chrome.color,
    show: !(startHidden && settings.get('closeToTray')),
    autoHideMenuBar: true,
    title: 'DriveDock',
    icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  if (bounds.maximized) win.maximize();
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  // Open target=_blank / external links in the system browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  win.on('close', (e) => {
    const b = win.getNormalBounds();
    fs.writeFileSync(stateFile, JSON.stringify({ ...b, maximized: win.isMaximized() }));
    if (!quitting && tray && settings.get('closeToTray')) {
      // Keep running in the tray so schedules and transfers continue.
      e.preventDefault();
      win.hide();
      if (!trayHintShown) {
        trayHintShown = true;
        if (process.platform === 'win32') {
          tray.displayBalloon({ title: 'DriveDock vẫn đang chạy', content: 'Lịch tự động và hàng đợi vẫn hoạt động. Bấm vào biểu tượng ở khay để mở lại hoặc thoát.' });
        }
      }
      return;
    }
    if (!quitting && queue.hasActive()) {
      const choice = dialog.showMessageBoxSync(win, {
        type: 'question',
        buttons: ['Thoát', 'Ở lại'],
        defaultId: 1,
        cancelId: 1,
        title: 'Đang truyền file',
        message: 'Vẫn còn file đang tải. Thoát bây giờ?',
        detail: 'Các file dở dang sẽ được giữ lại và tiếp tục ở lần mở sau.',
      });
      if (choice === 1) {
        e.preventDefault();
        return;
      }
    }
    quitting = true;
  });
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function quitApp() {
  quitting = true;
  app.quit();
}

function trayMenu() {
  return Menu.buildFromTemplate([
    { label: 'Mở DriveDock', click: showWindow },
    { type: 'separator' },
    { label: 'Tạm dừng tất cả', click: () => queue.pause('all') },
    { label: 'Tiếp tục tất cả', click: () => queue.resume('all') },
    { type: 'separator' },
    { label: 'Thoát hẳn', click: quitApp },
  ]);
}

// Creates or removes the tray icon and the sign-in launch entry to match the settings.
function applyRuntimeSettings() {
  applyClipboardWatch();
  if (settings.get('closeToTray') && !tray) {
    const size = process.platform === 'darwin' ? 18 : 16;
    const image = nativeImage.createFromPath(path.join(__dirname, '..', '..', 'build', 'icon.png')).resize({ width: size, height: size });
    tray = new Tray(image);
    tray.setToolTip('DriveDock');
    tray.setContextMenu(trayMenu());
    tray.on('click', showWindow);
  } else if (!settings.get('closeToTray') && tray) {
    tray.destroy();
    tray = null;
    if (win && !win.isVisible()) showWindow(); // never leave the app running with no way back in
  }
  // Only a packaged app registers itself; in development this would register the Electron binary.
  if (app.isPackaged) {
    // The portable build runs from a temporary folder; PORTABLE_EXECUTABLE_FILE is the .exe the user actually started.
    const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
    app.setLoginItemSettings({ openAtLogin: Boolean(settings.get('startWithSystem')), path: exe, args: ['--hidden'] });
  }
}

// Shows an OS notification unless the user is looking at the app or turned notifications off.
function notify(title, body) {
  if (!settings.get('notifications') || !Notification.isSupported()) return;
  if (win && win.isVisible() && win.isFocused()) return;
  const n = new Notification({ title, body, icon: path.join(__dirname, '..', '..', 'build', 'icon.png') });
  n.on('click', showWindow);
  n.show();
}

// Tells the user once when a burst of transfers ends, instead of once per file.
let batchStart = 0;
let wasBusy = false;
function watchBatches(stats) {
  const busy = stats.running > 0 || (stats.queued > 0 && !stats.gated);
  if (busy && !wasBusy) batchStart = Date.now();
  if (!busy && wasBusy && !stats.gated) {
    const msg = formatBatch(summarizeBatch(queue.tasks.values(), batchStart));
    if (msg) notify(msg.title, msg.body);
  }
  wasBusy = busy || (wasBusy && stats.gated && stats.queued > 0);
}

function updateTray(stats) {
  if (!tray) return;
  const mb = (stats.speed / 1048576).toFixed(1);
  tray.setToolTip(stats.running ? `DriveDock — ${stats.running} file đang chạy · ${mb} MB/s` : stats.queued ? `DriveDock — ${stats.queued} file đang chờ` : 'DriveDock');
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// Every IPC handler returns { ok, data } / { ok: false, error, code } so the renderer gets clean messages.
function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      console.error(`[${channel}]`, err);
      errorLog.add(channel, err);
      return { ok: false, error: err.message || String(err), code: err.code || err.reason || null };
    }
  });
}

function tokenBox() {
  const encrypted = safeStorage.isEncryptionAvailable();
  return {
    encrypt: (s) => (encrypted ? safeStorage.encryptString(s) : Buffer.from(s, 'utf8')),
    decrypt: (b) => (encrypted ? safeStorage.decryptString(b) : b.toString('utf8')),
  };
}

function downloadSpecsFor(items, baseDir) {
  return items.map((it) => {
    // relDir: folders the user's selection sits in (e.g. ['Album', 'Day 1']), created under the chosen folder.
    const destDir = Array.isArray(it.relDir) && it.relDir.length ? path.join(baseDir, ...it.relDir.map(sanitizeName)) : baseDir;
    if (it.public) {
      return {
        type: 'download', public: true, isFolder: Boolean(it.isFolder), publicKind: it.publicKind || null,
        fileId: it.id, resourceKey: it.resourceKey || null, name: it.name, size: it.size ?? null,
        destDir, source: `Link công khai/${it.name}`, dest: destDir,
      };
    }
    return downloadSpec(it, destDir, { resolved: !(it.mimeType === 'application/vnd.google-apps.shortcut') });
  });
}

// Turns a sync plan into queue specs. direction: 'both' | 'up' | 'down'.
function planToSpecs(plan, label, { overwrite = false, direction = 'both' } = {}) {
  const up = direction !== 'down';
  const down = direction !== 'up';
  const specs = [];
  if (up) {
    for (const u of plan.upload) {
      const dir = path.posix.dirname(u.rel);
      specs.push(uploadSpec(u.localPath, u.isDir, { id: u.parentId, driveId: u.driveId, label: dir === '.' ? label : `${label}/${dir}` }));
    }
  }
  if (down) {
    for (const d of plan.download) specs.push({ ...downloadSpec(d.item, d.destDir, { sourcePrefix: label }), source: `${label}/${d.rel}` });
  }
  if (overwrite) {
    for (const d of plan.differ) {
      if (d.newer === 'local' && up) {
        specs.push({ ...uploadSpec(d.local.path, false, { id: d.parentId, driveId: d.driveId, label }), conflict: 'overwrite' });
      } else if (d.newer === 'remote' && down) {
        specs.push({ ...downloadSpec(d.remote, d.destDir, { sourcePrefix: label }), source: `${label}/${d.rel}`, conflict: 'overwrite' });
      }
    }
  }
  return specs;
}

// Executes one scheduled job; resolves to a short result message shown in the schedule list.
async function runScheduledJob(job) {
  const p = job.params || {};
  if (job.type === 'download') {
    const results = await resolveLinks(p.links);
    const items = results.filter((r) => r.ok).map((r) => r.item);
    if (!items.length) throw new Error(results.length ? results[0].error : 'Không có link hợp lệ.');
    queue.add(downloadSpecsFor(items, p.destDir));
    const bad = results.length - items.length;
    return `Đã thêm ${items.length} mục vào hàng đợi${bad ? `, ${bad} link lỗi` : ''}.`;
  }
  if (job.type === 'sync') {
    if (!drive.canUseApi) throw new Error('Chưa kết nối Google Drive.');
    if (!fs.existsSync(p.localDir)) throw new Error(`Không tìm thấy thư mục ${p.localDir}.`);
    const plan = await buildPlan({ drive, localDir: p.localDir, folder: p.folder });
    const specs = planToSpecs(plan, p.label || 'Drive', { overwrite: Boolean(p.overwrite), direction: p.direction || 'both' });
    if (specs.length) queue.add(specs);
    return specs.length ? `Đã thêm ${specs.length} mục vào hàng đợi.` : 'Hai thư mục đã khớp, không có gì để đồng bộ.';
  }
  throw new Error('Loại lịch không hợp lệ.');
}

// Resolves pasted links into downloadable items (metadata only, nothing is downloaded yet).
const DOC_KINDS = ['document', 'spreadsheet', 'presentation', 'drawing'];

// Resolves a link that is shared with "Anyone with the link" without any sign-in.
async function resolvePublicLink(link) {
  const asFolder = async () => {
    const f = await drive.publicFolder(link.id, { resourceKey: link.resourceKey });
    return { id: link.id, name: f.name || link.id, mimeType: FOLDER_MIME, isFolder: true, public: true, resourceKey: link.resourceKey || null, size: null };
  };
  if (link.kind === 'folder') return asFolder();
  if (DOC_KINDS.includes(link.kind)) return drive.publicExportProbe(link.kind, link.id, { resourceKey: link.resourceKey });
  try {
    return await drive.publicProbe(link.id, link.resourceKey);
  } catch (err) {
    if (link.kind !== 'unknown') throw err;
    return asFolder().catch(() => {
      throw err; // a bare ID or open?id= link: report the file error if it was not a folder either
    });
  }
}

async function resolveLinks(text) {
  const links = parseManyLinks(text);
  return Promise.all(
    links.map(async (link) => {
      try {
        if (drive.canUseApi) {
          let meta;
          try {
            meta = await drive.get(link.id, link.resourceKey);
          } catch (err) {
            // Some public links are not visible to the API (e.g. missing resource key): try the public endpoint.
            if (err.status !== 404) throw err;
            const pub = await resolvePublicLink(link).catch(() => null);
            if (!pub) throw err;
            return { input: link.input, ok: true, item: pub };
          }
          meta = await drive.resolveShortcut(meta);
          if (!meta.resourceKey && link.resourceKey) meta.resourceKey = link.resourceKey;
          return { input: link.input, ok: true, item: { ...meta, isFolder: meta.mimeType === FOLDER_MIME } };
        }
        return { input: link.input, ok: true, item: await resolvePublicLink(link) };
      } catch (err) {
        return { input: link.input, ok: false, error: err.message, code: err.code || null, id: link.id };
      }
    }),
  );
}

const LINK_HINT = /(drive|docs)\.google\.com|drive\.usercontent\.google\.com/i;

function defaultDest() {
  return settings.get('defaultDownloadDir') || app.getPath('downloads');
}

// Paste-and-go: resolve every link and queue it straight into the saved download folder.
async function quickAdd(text) {
  const destDir = defaultDest();
  const results = await resolveLinks(text);
  const items = results.filter((r) => r.ok).map((r) => r.item);
  const added = items.length ? queue.add(downloadSpecsFor(items, destDir)).length : 0;
  return { added, destDir, names: items.map((i) => i.name), failed: results.filter((r) => !r.ok).map((r) => ({ input: r.input, error: r.error })) };
}

// Optional: watch the clipboard and queue any Google Drive link the user copies elsewhere.
let clipTimer = null;
let lastClip = '';
function applyClipboardWatch() {
  if (settings.get('clipboardWatch') && !clipTimer) {
    lastClip = clipboard.readText(); // whatever is already copied is not ours to grab
    clipTimer = setInterval(async () => {
      let text;
      try {
        text = clipboard.readText();
      } catch {
        return;
      }
      if (!text || text === lastClip) return;
      lastClip = text;
      if (win && win.isFocused()) return; // copying inside DriveDock itself
      if (!LINK_HINT.test(text) || !parseManyLinks(text).length) return;
      try {
        if (!settings.get('autoDownloadOnPaste')) {
          // Default: bring the window up with the file list so the user chooses what to download.
          showWindow();
          send('links:preview', text);
          return;
        }
        const r = await quickAdd(text);
        send('links:captured', r);
        if (r.added) notify('Đã bắt link Google Drive', `${r.added} mục đã vào hàng đợi → ${r.destDir}`);
        else if (r.failed.length) notify('Không tải được link vừa copy', r.failed[0].error);
      } catch (e) {
        errorLog.add('clipboard', e);
      }
    }, 1200);
  } else if (!settings.get('clipboardWatch') && clipTimer) {
    clearInterval(clipTimer);
    clipTimer = null;
  }
}

function registerIpc() {
  handle('app:info', () => ({
    platform: process.platform,
    version: app.getVersion(),
    paths: {
      home: app.getPath('home'),
      desktop: app.getPath('desktop'),
      documents: app.getPath('documents'),
      downloads: app.getPath('downloads'),
      pictures: app.getPath('pictures'),
    },
  }));

  handle('app:diagnostics', () => buildReport({
    version: app.getVersion(),
    versions: process.versions,
    settings: settings.get(),
    auth: auth.status(),
    stats: queue.stats(),
    jobs: scheduler.list(),
    errors: errorLog.items,
  }));

  handle('window:theme', (theme) => {
    const c = CHROME[theme === 'dark' ? 'dark' : 'light'];
    nativeTheme.themeSource = theme === 'dark' ? 'dark' : 'light';
    if (!win) return;
    win.setBackgroundColor(c.color);
  });

  handle('settings:get', () => settings.get());
  handle('settings:set', (patch) => {
    const out = settings.set(patch);
    applyRuntimeSettings();
    queue._schedule();
    send('auth:changed', auth.status());
    return out;
  });
  // Google names the downloaded file client_secret_<id>.apps.googleusercontent.com.json: look for it in Downloads.
  handle('settings:findCredentials', () => {
    const dir = app.getPath('downloads');
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((n) => /^client_secret.*\.json$/i.test(n) || /^credentials\.json$/i.test(n));
    } catch {
      return [];
    }
    return names
      .map((n) => ({ name: n, path: path.join(dir, n), mtime: fs.statSync(path.join(dir, n)).mtimeMs }))
      .filter((f) => {
        try {
          return oauthClient.kindOf(JSON.parse(fs.readFileSync(f.path, 'utf8'))) === 'desktop';
        } catch {
          return false;
        }
      })
      .sort((a, b) => b.mtime - a.mtime)
      .map(({ name, path: p }) => ({ name, path: p }));
  });
  handle('settings:importCredentialsFrom', (file) => {
    const c = oauthClient.parse(fs.readFileSync(file, 'utf8'));
    return settings.set({ clientId: c.clientId, clientSecret: c.clientSecret, clientKind: 'desktop' });
  });
  handle('settings:importCredentials', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Chọn file credentials.json (OAuth client – Desktop app)',
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const c = oauthClient.parse(fs.readFileSync(r.filePaths[0], 'utf8'));
    return settings.set({ clientId: c.clientId, clientSecret: c.clientSecret, clientKind: 'desktop' });
  });

  handle('auth:status', () => auth.status());
  handle('auth:login', async () => {
    const s = await auth.login();
    queue.wakeWaiting(); // downloads waiting out Google's anonymous limit can go through the account now
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
    send('auth:changed', s);
    return s;
  });
  handle('auth:logout', async () => {
    const s = await auth.logout();
    send('auth:changed', s);
    return s;
  });

  handle('drive:about', () => drive.about());
  handle('drive:list', (where) => drive.list(where));
  handle('drive:search', (text) => drive.search(text));
  handle('drive:get', (id, resourceKey) => drive.get(id, resourceKey));
  handle('drive:mkdir', (parentId, name) => drive.createFolder(name, parentId));
  handle('drive:rename', (id, name) => drive.rename(id, name));
  handle('drive:trash', async (ids) => {
    for (const id of ids) await drive.trash(id);
  });

  // Resolves pasted links into downloadable items (metadata only, nothing is downloaded yet).
  handle('links:resolve', (text) => resolveLinks(text));
  handle('links:quickAdd', ({ text }) => quickAdd(text));
  // Children of a folder, for the "choose what to download" tree (public folders need no sign-in).
  handle('links:browse', async ({ item }) => {
    if (item.public) {
      const f = await drive.publicFolder(item.id, { resourceKey: item.resourceKey });
      return f.entries.map((e) => ({ id: e.id, name: e.name, isFolder: e.isFolder, public: true, publicKind: e.kind !== 'file' ? e.kind : null, mimeType: e.isFolder ? FOLDER_MIME : '', size: null }));
    }
    const files = await drive.list({ id: item.id, driveId: item.driveId, resourceKey: item.resourceKey });
    return files.map((f) => ({ ...f, size: f.size != null ? Number(f.size) : null, isFolder: f.mimeType === FOLDER_MIME }));
  });
  handle('clipboard:read', () => clipboard.readText());
  handle('transfer:download', ({ items, destDir, conflict }) => {
    const specs = downloadSpecsFor(items, destDir);
    // The choice made in the download dialog sticks to these tasks (and the files found inside folders).
    if (['rename', 'skip', 'overwrite'].includes(conflict)) for (const s of specs) s.conflict = conflict;
    return queue.add(specs).length;
  });

  handle('transfer:upload', ({ paths, parent }) => {
    const specs = paths.map((p) => uploadSpec(p, fs.statSync(p).isDirectory(), parent));
    return queue.add(specs).length;
  });

  // ---- folder sync: build a plan (read-only), then run it on confirmation
  const plans = new Map();
  handle('sync:plan', async ({ localDir, folder, label }) => {
    if (!drive.canUseApi) throw new Error('Cần kết nối Google Drive để đồng bộ.');
    const plan = await buildPlan({ drive, localDir, folder });
    const id = crypto.randomUUID();
    plans.set(id, { plan, label, localDir });
    if (plans.size > 5) plans.delete(plans.keys().next().value);
    const brief = (x) => ({ rel: x.rel, isDir: x.isDir, size: x.size });
    return {
      id,
      upload: plan.upload.map(brief),
      download: plan.download.map(brief),
      differ: plan.differ.map((d) => ({ rel: d.rel, newer: d.newer, localSize: d.local.size, remoteSize: d.remote.size })),
      same: plan.same,
      skipped: plan.skipped.length,
      conflicts: plan.conflicts,
      totals: plan.totals,
    };
  });
  handle('sync:run', ({ id, overwrite }) => {
    const entry = plans.get(id);
    if (!entry) throw new Error('Kế hoạch đồng bộ đã hết hạn, hãy quét lại.');
    plans.delete(id);
    const specs = planToSpecs(entry.plan, entry.label, { overwrite });
    return specs.length ? queue.add(specs).length : 0;
  });

  // ---- schedules
  handle('schedule:list', () => scheduler.list());
  handle('schedule:save', (job) => scheduler.save(job));
  handle('schedule:remove', (id) => scheduler.remove(id));
  handle('schedule:setEnabled', ({ id, enabled }) => scheduler.setEnabled(id, enabled));
  handle('schedule:runNow', (id) => scheduler.runNow(id));

  handle('queue:snapshot', () => queue.snapshot());
  handle('queue:action', ({ action, ids }) => {
    const target = ids || 'all';
    switch (action) {
      case 'pause': return queue.pause(target);
      case 'resume': return queue.resume(target);
      case 'retry': return queue.retry(target);
      case 'cancel': return queue.cancel(target);
      case 'remove': return queue.remove(target);
      case 'clearFinished': return queue.clearFinished();
      default: throw new Error(`Unknown action ${action}`);
    }
  });

  handle('local:roots', () => local.roots());
  handle('local:list', (dir) => local.list(dir));
  handle('local:freeSpace', (dir) => local.freeSpace(dir));
  handle('local:mkdir', (parent, name) => local.mkdir(parent, name));
  handle('local:rename', (p, name) => local.rename(p, name));
  handle('local:trash', async (paths) => {
    for (const p of paths) await shell.trashItem(p);
  });
  handle('local:open', async (p) => {
    const err = await shell.openPath(p);
    if (err) throw new Error(err);
  });
  handle('local:reveal', (p) => shell.showItemInFolder(p));
  handle('local:exists', (p) => fs.existsSync(p));

  handle('dialog:pickFolder', async (defaultPath) => {
    const r = await dialog.showOpenDialog(win, { title: 'Chọn thư mục lưu', defaultPath, properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });

  handle('shell:openExternal', (url) => {
    if (!/^https:\/\//.test(url)) throw new Error('Chỉ mở được link https');
    return shell.openExternal(url);
  });
}

app.whenReady().then(() => {
  settings = new Settings(dataDir());
  auth = new Auth({ dir: dataDir(), settings, openExternal: (u) => shell.openExternal(u), crypto: tokenBox() });
  drive = new DriveClient({ auth, settings });
  const { runners, hooks } = createRunners({ drive, settings });
  queue = new TransferQueue({
    file: path.join(dataDir(), 'queue.json'),
    runners,
    hooks,
    getConcurrency: () => settings.get('concurrency'),
    getMaxRetries: () => settings.get('maxRetries'),
    getAutoResume: () => settings.get('resumeOnStart'),
    gate: () => !settings.get('windowEnabled') || inWindow(Date.now(), settings.get('windowStart'), settings.get('windowEnd')),
  });
  queue.on('update', (u) => {
    send('queue:update', u);
    updateTray(u.stats);
    watchBatches(u.stats);
  });
  scheduler = new Scheduler({ file: path.join(dataDir(), 'schedule.json'), run: runScheduledJob,
    onChange: (jobs) => send('schedule:update', jobs),
    onResult: (job, result, { manual }) => {
      if (!result.ok && !manual) notify(`Lịch "${job.name}" bị lỗi`, result.message);
    },
  });

  registerIpc();
  applyRuntimeSettings();
  createWindow();
  queue._schedule();
  scheduler.start();
  // Re-evaluate the time window regularly so queued work starts when it opens and pauses when it closes.
  setInterval(() => queue._schedule(), 20_000);

  app.on('second-instance', showWindow);
});

app.on('before-quit', () => {
  quitting = true;
  scheduler?.stop();
  clearInterval(clipTimer);
  queue?.shutdown();
});

app.on('window-all-closed', () => app.quit());
