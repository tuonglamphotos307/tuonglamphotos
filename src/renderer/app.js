'use strict';

// `api` is the global exposed by preload.js (contextBridge).
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';

const S = {
  info: null,
  settings: null,
  auth: { loggedIn: false, user: null, configured: false },
  quota: null,
};

const store = {
  get(k, d) {
    try {
      const v = localStorage.getItem(k);
      return v == null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      // storage unavailable: ignore
    }
  },
};

// ======================================================================= local pane

const localState = { path: null, history: [] };

const localAdapter = {
  name: 'local',
  acceptsOsFiles: false,
  key: (i) => i.path,
  isDir: (i) => i.isDir,
  label: (i) => i.name,
  mtime: (i) => i.mtime,
  size: (i) => i.size,
  type: (i) => (i.isRoot ? 'disk' : fileType({ name: i.name, isDir: i.isDir })),
  dim: (i) => i.unreadable,
  async load() {
    if (!localState.path) {
      const roots = await api.local.roots();
      return roots.map((r) => ({ name: r.name, path: r.path, isDir: true, isRoot: true, size: null, mtime: null }));
    }
    return api.local.list(localState.path);
  },
  crumbs() {
    const out = [{ label: 'Máy tính', icon: 'laptop', go: () => goLocal(null) }];
    for (const s of Paths.segments(localState.path)) {
      out.push({ label: s.label, go: () => goLocal(s.path), dropTarget: { path: s.path, isDir: true } });
    }
    return out;
  },
  canBack: () => localState.history.length > 0,
  back() {
    if (!localState.history.length) return;
    goLocal(localState.history.pop(), { push: false });
  },
  up() {
    if (localState.path) goLocal(Paths.parent(localState.path));
  },
  open(item) {
    if (item.isDir) goLocal(item.path);
    else api.local.open(item.path).catch((e) => toast(e.message, 'error'));
  },
  canTransfer: () => Boolean(localState.path),
  canMkdir: () => Boolean(localState.path),
  async mkdir() {
    const name = await promptDialog({ title: 'Thư mục mới', label: 'Tên thư mục', value: 'Thư mục mới', ok: 'Tạo' });
    if (!name) return;
    try {
      const p = await api.local.mkdir(localState.path, name);
      await paneLocal.reload();
      paneLocal.selectOnly(p);
    } catch (e) {
      toast(e.message, 'error');
    }
  },
  async rename(item) {
    if (item.isRoot) return;
    const name = await promptDialog({ title: 'Đổi tên', label: 'Tên mới', value: item.name, ok: 'Đổi tên' });
    if (!name || name === item.name) return;
    try {
      const p = await api.local.rename(item.path, name);
      await paneLocal.reload();
      paneLocal.selectOnly(p);
    } catch (e) {
      toast(e.message, 'error');
    }
  },
  async remove(items) {
    items = items.filter((i) => !i.isRoot);
    if (!items.length) return;
    const ok = await confirmDialog({
      title: 'Xoá vào Thùng rác',
      message: items.length === 1 ? `Chuyển "${items[0].name}" vào Thùng rác?` : `Chuyển ${items.length} mục vào Thùng rác?`,
      ok: 'Xoá',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.local.trash(items.map((i) => i.path));
    } catch (e) {
      toast(e.message, 'error');
    }
    paneLocal.reload();
  },
  async footerRight() {
    if (!localState.path) return '';
    const free = await api.local.freeSpace(localState.path).catch(() => null);
    return free == null ? '' : `${fmtSize(free)} trống`;
  },
};

function goLocal(p, { push = true } = {}) {
  if (push && localState.path !== p) localState.history.push(localState.path);
  if (localState.history.length > 100) localState.history.shift();
  localState.path = p;
  store.set('localPath', p);
  paneLocal.navigated();
}

// ======================================================================= drive pane

const DRIVE_PLACES = {
  root: { id: 'root', name: 'Drive của tôi', icon: 'hdd' },
  shared: { id: 'shared', name: 'Được chia sẻ', icon: 'users' },
  drives: { id: 'drives', name: 'Bộ nhớ dùng chung', icon: 'building' },
};

const driveState = { stack: [DRIVE_PLACES.root], history: [] };
const driveCur = () => driveState.stack[driveState.stack.length - 1];
const isRealFolder = (loc) => loc && loc.id !== 'shared' && loc.id !== 'drives' && loc.id !== 'search';

const isDriveDir = (i) => i.mimeType === FOLDER_MIME || (i.mimeType === SHORTCUT_MIME && i.shortcutDetails?.targetMimeType === FOLDER_MIME);

// Location object for navigating into / uploading into a Drive folder item.
function driveLoc(item) {
  const cur = driveCur();
  if (item.mimeType === SHORTCUT_MIME) {
    return { id: item.shortcutDetails.targetId, name: item.name, resourceKey: item.shortcutDetails.targetResourceKey || null, driveId: null };
  }
  return {
    id: item.id,
    name: item.name,
    resourceKey: item.resourceKey || null,
    driveId: item.driveId || (item.isSharedDrive ? item.id : cur.driveId) || null,
    icon: item.isSharedDrive ? 'building' : null,
  };
}

const driveAdapter = {
  name: 'drive',
  acceptsOsFiles: true,
  key: (i) => i.id,
  isDir: isDriveDir,
  label: (i) => i.name,
  mtime: (i) => (i.modifiedTime ? Date.parse(i.modifiedTime) : null),
  size: (i) => (i.size != null ? Number(i.size) : null),
  type: (i) => (i.isSharedDrive ? 'sharedDrive' : fileType({ name: i.name, mimeType: i.mimeType, isDir: isDriveDir(i) })),
  async load() {
    if (!S.auth.loggedIn) return [];
    const cur = driveCur();
    if (cur.id === 'search') return api.drive.search(cur.query);
    return api.drive.list({ id: cur.id, driveId: cur.driveId, resourceKey: cur.resourceKey });
  },
  overlay() {
    if (S.auth.loggedIn) return null;
    return `<div class="empty-card">
      <div class="empty-art"><i></i><i></i><i></i></div>
      <h3>Drive của anh</h3>
      <p>Kết nối để duyệt Drive, kéo thả để tải lên và đồng bộ thư mục.</p>
      <button class="btn accent" id="btn-connect"><span data-icon="cloud"></span>Kết nối Google Drive</button>
      <small><b>Chỉ muốn tải link thì không cần kết nối</b>: qua tab <b>Tải xuống từ link</b> và dán link vào là xong.</small>
    </div>`;
  },
  bindOverlay(el) {
    const b = $('#btn-connect', el);
    if (b) b.onclick = () => connect(b);
  },
  crumbs() {
    return driveState.stack.map((s, i) => ({
      label: s.name,
      icon: i === 0 ? s.icon || 'folder' : s.icon,
      go: () => goDrive(driveState.stack.slice(0, i + 1)),
      dropTarget: isRealFolder(s) ? { ...s, __loc: true } : null,
    }));
  },
  canBack: () => driveState.history.length > 0,
  back() {
    if (!driveState.history.length) return;
    goDrive(driveState.history.pop(), { push: false });
  },
  up() {
    if (driveState.stack.length > 1) goDrive(driveState.stack.slice(0, -1));
  },
  open(item) {
    if (isDriveDir(item)) goDrive(driveCur().id === 'search' ? [DRIVE_PLACES.root, driveLoc(item)] : [...driveState.stack, driveLoc(item)]);
    else if (item.webViewLink) api.openExternal(item.webViewLink);
  },
  canTransfer: () => S.auth.loggedIn,
  canMkdir: () => S.auth.loggedIn && isRealFolder(driveCur()),
  async mkdir() {
    const name = await promptDialog({ title: 'Thư mục mới trên Drive', label: 'Tên thư mục', value: 'Thư mục mới', ok: 'Tạo' });
    if (!name) return;
    try {
      const f = await api.drive.mkdir(driveCur().id, name);
      await paneDrive.reload();
      paneDrive.selectOnly(f.id);
    } catch (e) {
      toast(e.message, 'error');
    }
  },
  async rename(item) {
    if (item.isSharedDrive) return;
    const name = await promptDialog({ title: 'Đổi tên trên Drive', label: 'Tên mới', value: item.name, ok: 'Đổi tên' });
    if (!name || name === item.name) return;
    try {
      await api.drive.rename(item.id, name);
      paneDrive.reload();
    } catch (e) {
      toast(e.message, 'error');
    }
  },
  async remove(items) {
    items = items.filter((i) => !i.isSharedDrive);
    if (!items.length) return;
    const ok = await confirmDialog({
      title: 'Chuyển vào thùng rác Drive',
      message: items.length === 1 ? `Chuyển "${items[0].name}" vào thùng rác Google Drive?` : `Chuyển ${items.length} mục vào thùng rác Google Drive?`,
      ok: 'Chuyển vào thùng rác',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.drive.trash(items.map((i) => i.id));
      toast('Đã chuyển vào thùng rác. Có thể khôi phục trên drive.google.com trong 30 ngày.', 'ok');
    } catch (e) {
      toast(e.message, 'error');
    }
    paneDrive.reload();
  },
  footerRight() {
    if (!S.auth.loggedIn || !S.quota) return '';
    const used = Number(S.quota.usage || 0);
    const limit = S.quota.limit ? Number(S.quota.limit) : null;
    return limit ? `Đã dùng ${fmtSize(used)} / ${fmtSize(limit)}` : `Đã dùng ${fmtSize(used)}`;
  },
};

// Search results are a virtual folder; going back returns to wherever the user was.
function searchDrive(text) {
  if (!S.auth.loggedIn) return toast('Hãy kết nối Google Drive trước.', 'error');
  goDrive([DRIVE_PLACES.root, { id: 'search', query: text, name: `Tìm “${text}”`, icon: 'search' }]);
}

// From a search result, jump to the folder that contains it.
async function openContainingFolder(item) {
  const parent = item.parents && item.parents[0];
  if (!parent) return toast('Không xác định được thư mục chứa (mục này nằm trong "Được chia sẻ").', 'error');
  try {
    const f = await api.drive.get(parent);
    goDrive([DRIVE_PLACES.root, { id: f.id, name: f.name, driveId: f.driveId || null, resourceKey: f.resourceKey || null }]);
    setTimeout(() => paneDrive.selectOnly(item.id), 700);
  } catch (e) {
    toast(e.message, 'error');
  }
}

function goDrive(stack, { push = true } = {}) {
  if (push) driveState.history.push(driveState.stack);
  if (driveState.history.length > 100) driveState.history.shift();
  driveState.stack = stack;
  paneDrive.navigated();
}

// ======================================================================= transfers

async function downloadItems(items, destDir) {
  if (!destDir) {
    toast('Hãy mở một thư mục ở khung "Máy của anh" để làm nơi lưu.', 'error');
    return;
  }
  if (!S.auth.loggedIn) {
    toast('Hãy kết nối Google Drive trước.', 'error');
    return;
  }
  // A shared drive downloads like a folder whose id is also its driveId.
  const plain = items.map((i) => (i.isSharedDrive ? { ...i, mimeType: FOLDER_MIME, driveId: i.id } : i));
  try {
    const n = await api.transfer.download(plain, destDir);
    toast(`Đã thêm ${n} mục vào hàng đợi tải xuống.`, 'ok');
    expandQueue();
  } catch (e) {
    toast(e.message, 'error');
  }
}

function driveLabel(stack) {
  return stack.map((s) => s.name).join('/');
}

async function uploadPaths(paths, loc, labelStack) {
  if (!S.auth.loggedIn) {
    toast('Hãy kết nối Google Drive trước khi tải lên.', 'error');
    return;
  }
  if (!isRealFolder(loc)) {
    toast('Hãy mở một thư mục trong Drive (không phải danh sách "Được chia sẻ" / "Bộ nhớ dùng chung") để tải lên.', 'error');
    return;
  }
  const parent = { id: loc.id, driveId: loc.driveId || null, label: driveLabel(labelStack) };
  try {
    const n = await api.transfer.upload(paths, parent);
    toast(`Đã thêm ${n} mục vào hàng đợi tải lên.`, 'ok');
    expandQueue();
  } catch (e) {
    toast(e.message, 'error');
  }
}

// Upload target for a drop onto a folder row / crumb in the Drive pane (or the current folder).
function driveDropTarget(target) {
  if (!target) return { loc: driveCur(), stack: driveState.stack };
  if (target.__loc) {
    const idx = driveState.stack.findIndex((s) => s.id === target.id);
    return { loc: target, stack: driveState.stack.slice(0, idx + 1) };
  }
  const loc = driveLoc(target);
  return { loc, stack: [...driveState.stack, loc] };
}

// ======================================================================= queue panel

const Q = { tasks: new Map(), order: [], rows: new Map(), filter: 'all', stats: {} };

const STATUS_LABEL = {
  queued: 'Đang chờ',
  running: 'Đang chạy',
  paused: 'Tạm dừng',
  done: 'Hoàn tất',
  skipped: 'Bỏ qua',
  error: 'Lỗi',
  canceled: 'Đã huỷ',
};

function statusText(t) {
  if (t.isFolder && t.status === 'running') return 'Đang quét';
  if (t.isFolder && t.status === 'done') return 'Đã quét';
  if (t.status === 'running') return t.type === 'upload' ? 'Đang tải lên' : 'Đang tải xuống';
  if (t.status === 'queued' && t.note && t.note.startsWith('Thử lại')) return 'Chờ thử lại';
  return STATUS_LABEL[t.status] || t.status;
}

function qMatches(t) {
  switch (Q.filter) {
    case 'active': return t.status === 'queued' || t.status === 'running' || t.status === 'paused';
    case 'error': return t.status === 'error';
    case 'done': return t.status === 'done' || t.status === 'skipped' || t.status === 'canceled';
    default: return true;
  }
}

function qActions(t) {
  const b = (a, ic, title) => `<button data-a="${a}" data-id="${t.id}" title="${title}">${icon(ic, 14)}</button>`;
  switch (t.status) {
    case 'queued':
    case 'running': return b('pause', 'pause', 'Tạm dừng') + b('remove', 'x', 'Huỷ và xoá khỏi danh sách');
    case 'paused': return b('resume', 'play', 'Tiếp tục') + b('remove', 'x', 'Huỷ và xoá khỏi danh sách');
    case 'error': return b('retry', 'retry', 'Thử lại') + b('remove', 'trash', 'Xoá khỏi danh sách');
    case 'canceled':
    case 'skipped': return b('retry', 'retry', 'Chạy lại') + b('remove', 'trash', 'Xoá khỏi danh sách');
    case 'done':
      return (t.type === 'download' && t.localPath && !t.isFolder ? b('reveal', 'eye', 'Mở thư mục chứa') : '') + b('remove', 'trash', 'Xoá khỏi danh sách');
    default: return '';
  }
}

function qRow(t) {
  let row = Q.rows.get(t.id);
  if (!row) {
    row = document.createElement('div');
    row.className = 'q-row';
    row.innerHTML = `<span class="dir"></span>
      <div class="src"><div class="t1"></div><div class="t2"></div></div>
      <div class="st"><span class="pill"></span><small></small></div>
      <div class="num size"></div>
      <div class="bar"><div class="track"><div class="fill"></div></div><span class="pct"></span></div>
      <div class="num speed"></div>
      <div class="num eta"></div>
      <div class="acts"></div>`;
    row._ = {
      acts: $('.acts', row), dir: $('.dir', row), t1: $('.t1', row), t2: $('.t2', row),
      pill: $('.pill', row), note: $('.st small', row), size: $('.size', row),
      fill: $('.fill', row), pct: $('.pct', row), speed: $('.speed', row), eta: $('.eta', row),
    };
    Q.rows.set(t.id, row);
  }
  const r = row._;
  if (row.dataset.status !== t.status || row.dataset.lp !== String(Boolean(t.localPath))) {
    row.dataset.status = t.status;
    row.dataset.lp = String(Boolean(t.localPath));
    r.acts.innerHTML = qActions(t);
  }
  if (row.dataset.type !== t.type) {
    row.dataset.type = t.type;
    r.dir.className = `dir ${t.type === 'upload' ? 'up' : 'down'}`;
    r.dir.innerHTML = icon(t.type === 'upload' ? 'arrowUp' : 'arrowDown', 14);
    r.dir.title = t.type === 'upload' ? 'Tải lên Drive' : 'Tải về máy';
  }
  const src = t.source || t.name || '';
  r.t1.textContent = t.isFolder ? `${t.name || src}/` : t.name || src;
  r.t1.title = src;
  r.t2.textContent = t.dest ? `→ ${t.dest}` : '';
  r.t2.title = t.dest || '';
  r.pill.className = `pill ${t.status}`;
  r.pill.textContent = statusText(t);
  const note = t.error || t.note || '';
  r.note.textContent = note;
  r.note.title = note;
  r.note.hidden = !note;

  r.size.textContent = t.isFolder ? '–' : fmtSize(t.size);
  let pct = null;
  if (t.status === 'done' || t.status === 'skipped') pct = 100;
  else if (t.size > 0) pct = Math.min(100, (t.transferred / t.size) * 100);
  const indet = t.status === 'running' && (t.isFolder || pct == null);
  r.fill.classList.toggle('indet', indet);
  r.fill.classList.toggle('done', t.status === 'done');
  r.fill.classList.toggle('error', t.status === 'error');
  r.fill.classList.toggle('paused', t.status === 'paused');
  r.fill.style.width = `${pct ?? 0}%`;
  r.pct.textContent = indet ? (t.transferred ? fmtSize(t.transferred) : '') : pct == null ? '' : `${Math.floor(pct)}%`;
  r.speed.textContent = t.status === 'running' && !t.isFolder ? fmtSpeed(t.speed) : '–';
  r.eta.textContent = t.status === 'running' && !t.isFolder ? fmtEta(t.eta) : '–';
  row.hidden = !qMatches(t);
  return row;
}

function qRenderOrder() {
  const body = $('#q-body');
  body.replaceChildren(...Q.order.map((id) => Q.rows.get(id)).filter(Boolean));
  qRenderEmpty();
}

function qRenderEmpty() {
  const anyVisible = Q.order.some((id) => {
    const t = Q.tasks.get(id);
    return t && qMatches(t);
  });
  $('#q-empty').hidden = anyVisible;
  $('#q-body').hidden = !anyVisible;
}

function qRenderStats(stats) {
  Q.stats = stats || Q.stats;
  const s = Q.stats;
  const parts = [];
  if (s.running) parts.push(`${s.running} đang chạy`);
  if (s.queued) parts.push(`${s.queued} chờ`);
  if (s.errors) parts.push(`${s.errors} lỗi`);
  if (s.speed) parts.push(fmtSpeed(s.speed));
  $('#q-summary').textContent = parts.join(' · ');
  document.title = s.running && s.speed ? `DriveDock — ${fmtSpeed(s.speed)}` : 'DriveDock';
  const paused = $('#q-paused');
  paused.hidden = !(s.paused && !s.running && !s.queued);
  if (!paused.hidden) {
    paused.innerHTML = `${icon('pause', 14)}<span>${s.paused} mục đang tạm dừng, chưa tải.</span><button class="btn small" id="q-resume-all">Tiếp tục tất cả</button>`;
    $('#q-resume-all', paused).onclick = () => api.queue.action('resume').catch((err) => toast(err.message, 'error'));
  }
  const gated = $('#q-gated');
  gated.hidden = !s.gated;
  if (s.gated) gated.innerHTML = `${icon('clock', 14)}Đang chờ khung giờ ${esc(S.settings.windowStart)}–${esc(S.settings.windowEnd)}. Hàng đợi sẽ tự chạy khi đến giờ.`;
}

const refreshLocalSoon = debounce(() => paneLocal.reload(), 800);
const refreshDriveSoon = debounce(() => paneDrive.reload(), 1200);

function qApply(update) {
  let reorder = false;
  for (const t of update.changed) {
    const prev = Q.tasks.get(t.id);
    if (!prev) reorder = true;
    Q.tasks.set(t.id, t);
    qRow(t);
    if (t.status === 'done' && (!prev || prev.status !== 'done')) {
      if (t.type === 'download' && localState.path && (t.dest || '').startsWith(localState.path)) refreshLocalSoon();
      if (t.type === 'upload' && S.auth.loggedIn) refreshDriveSoon();
    }
  }
  for (const id of update.removed || []) {
    Q.tasks.delete(id);
    Q.rows.get(id)?.remove();
    Q.rows.delete(id);
  }
  if (update.order && (reorder || update.order.length !== Q.order.length)) {
    Q.order = update.order;
    qRenderOrder();
  } else {
    qRenderEmpty();
  }
  qRenderStats(update.stats);
}

function bindQueue() {
  $('#q-body').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-a]');
    if (!b) return;
    const { a, id } = b.dataset;
    const t = Q.tasks.get(id);
    if (a === 'reveal') {
      if (t && t.localPath) api.local.reveal(t.localPath);
      return;
    }
    api.queue.action(a, [id]).catch((err) => toast(err.message, 'error'));
  });
  $('#q-body').addEventListener('dblclick', (e) => {
    const row = e.target.closest('.q-row');
    if (!row) return;
    const id = [...Q.rows].find(([, r]) => r === row)?.[0];
    const t = id && Q.tasks.get(id);
    if (t && t.status === 'done' && t.localPath) api.local.reveal(t.localPath);
  });
  for (const b of $$('.queue-head [data-q]')) {
    b.onclick = async () => {
      const action = b.dataset.q;
      if (action === 'cancel' || action === 'remove') {
        const active = [...Q.tasks.values()].filter((t) => ['queued', 'running', 'paused', 'error'].includes(t.status)).length;
        if (!active && action === 'cancel') return;
        if (active) {
          const ok = action === 'remove'
            ? await confirmDialog({ title: 'Xoá cả danh sách', message: `Còn ${active} mục chưa xong. Dừng hết và xoá cả danh sách? File tải dở sẽ bị xoá, file đã tải xong vẫn giữ nguyên.`, ok: 'Xoá tất cả', danger: true })
            : await confirmDialog({ title: 'Huỷ tất cả', message: `Huỷ ${active} tiến trình chưa xong? File tải dở sẽ bị xoá.`, ok: 'Huỷ tất cả', danger: true });
          if (!ok) return;
        }
      }
      api.queue.action(action).catch((err) => toast(err.message, 'error'));
    };
  }
  api.queue.onUpdate(qApply);
  initQueueColumns();
}

// Column widths of the queue: drag the edge of a column title (double-click resets). Remembered per computer.
const Q_COL_DEFAULT = { src: 320, st: 220, size: 90, bar: 160, speed: 90, eta: 84 };
function initQueueColumns() {
  const head = $('.q-cols');
  const body = $('#q-body');
  const section = head.parentElement;
  const w = { ...Q_COL_DEFAULT };
  try {
    Object.assign(w, JSON.parse(localStorage.getItem('qCols') || '{}'));
  } catch {}
  const apply = () => {
    // The name column also takes any spare width; the others keep exactly what the user set.
    section.style.setProperty('--q-cols', `30px minmax(${w.src}px, 1fr) ${w.st}px ${w.size}px ${w.bar}px ${w.speed}px ${w.eta}px 62px`);
  };
  const save = () => {
    try {
      localStorage.setItem('qCols', JSON.stringify(w));
    } catch {}
  };
  for (const cell of $$('[data-col]', head)) {
    const key = cell.dataset.col;
    const grip = document.createElement('i');
    grip.className = 'q-resize';
    grip.title = 'Kéo để đổi độ rộng cột (bấm đúp để về mặc định)';
    cell.appendChild(grip);
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const x0 = e.clientX;
      const start = key === 'src' ? cell.getBoundingClientRect().width : w[key];
      grip.setPointerCapture(e.pointerId);
      grip.classList.add('drag');
      document.body.classList.add('col-dragging');
      grip.onpointermove = (ev) => {
        w[key] = Math.max(key === 'src' ? 120 : 50, Math.min(1600, Math.round(start + ev.clientX - x0)));
        apply();
      };
      grip.onpointerup = () => {
        grip.onpointermove = null;
        grip.onpointerup = null;
        grip.classList.remove('drag');
        document.body.classList.remove('col-dragging');
        save();
      };
    });
    grip.addEventListener('dblclick', () => {
      w[key] = Q_COL_DEFAULT[key];
      apply();
      save();
    });
  }
  // Wide columns scroll sideways: keep the titles over their columns.
  body.addEventListener('scroll', () => {
    head.scrollLeft = body.scrollLeft;
  });
  apply();
}

// The queue is always visible in both tabs, so there is nothing to reveal. Kept so callers stay simple.
function expandQueue() {}

// ======================================================================= link download dialog

// Folder tree with tick boxes: state is derived (1 = all, 0 = none, 2 = some) once children are loaded.
let treeSeq = 0;
const mkNode = (item, relDir = []) => ({ id: ++treeSeq, item, relDir, kids: null, loading: false, open: false, sel: true, err: null });

function nodeState(n) {
  if (!n.kids || !n.kids.length) return n.sel ? 1 : 0;
  let on = 0;
  let off = 0;
  for (const k of n.kids) {
    const st = nodeState(k);
    if (st === 2) return 2;
    if (st === 1) on++;
    else off++;
  }
  return on && off ? 2 : on ? 1 : 0;
}

function setNodeSel(n, v) {
  n.sel = v;
  if (n.kids) n.kids.forEach((k) => setNodeSel(k, v));
}

// What to send to the queue: whole folders when everything inside is ticked, otherwise the ticked items.
function collectSelection(n, out) {
  const st = nodeState(n);
  if (st === 0) return;
  if (!n.item.isFolder || st === 1) {
    out.push({ ...n.item, relDir: n.relDir });
    return;
  }
  n.kids.forEach((k) => collectSelection(k, out));
}

function tallySelection(n, acc) {
  const st = nodeState(n);
  if (st === 0) return;
  if (!n.item.isFolder) {
    acc.files++;
    acc.bytes += Number(n.item.size) || 0;
  } else if (n.kids) n.kids.forEach((k) => tallySelection(k, acc));
  else acc.folders++; // not opened: it will be downloaded whole
}

function openLinkModal(prefill = '') {
  let roots = [];
  let failed = [];
  let seq = 0;
  const byId = new Map();

  const { modal, close } = openModal(`
    <div class="modal-head">
      <span class="pane-icon drive" data-icon="link"></span>
      <div><h3>Chọn những gì cần tải</h3><p>Dán link Google Drive (mỗi link một dòng). Với thư mục, anh tick chọn file hoặc thư mục con muốn tải; mặc định là chọn hết.</p></div>
    </div>
    <div class="modal-body">
      <textarea class="input" id="lk-text" placeholder="https://drive.google.com/drive/folders/…&#10;https://drive.google.com/file/d/…/view?usp=sharing" spellcheck="false"></textarea>
      <div id="lk-tools" class="tree-tools" hidden>
        <span id="lk-sum" class="tree-sum"></span>
        <span><button class="link-btn" id="lk-all">Chọn tất cả</button><button class="link-btn" id="lk-none">Bỏ chọn tất cả</button></span>
      </div>
      <div class="tree" id="lk-tree" hidden></div>
      <div class="resolved" id="lk-bad"></div>
      <label class="field"><span>Lưu vào</span>
        <div class="inline">
          <input class="input" id="lk-dest" spellcheck="false" />
          <button class="btn" id="lk-pick">Chọn…</button>
        </div>
      </label>
      <label class="field"><span>Nếu trong thư mục đã có file trùng tên</span>
        <select class="select" id="lk-conflict">
          <option value="skip">Bỏ qua, không tải lại file đó</option>
          <option value="overwrite">Chép đè lên file cũ</option>
          <option value="rename">Giữ cả hai: lưu bản mới thành “tên (1).jpg”</option>
        </select>
      </label>
    </div>
    <div class="modal-foot">
      <small id="lk-note" style="color:var(--muted)"></small>
      <div class="spacer"></div>
      <button class="btn" data-close>Huỷ</button>
      <button class="btn primary" id="lk-go" disabled><span data-icon="download"></span>Tải xuống</button>
    </div>`);

  const text = $('#lk-text', modal);
  const tree = $('#lk-tree', modal);
  const tools = $('#lk-tools', modal);
  const bad = $('#lk-bad', modal);
  const dest = $('#lk-dest', modal);
  const go = $('#lk-go', modal);
  dest.value = currentDest();
  $('#lk-note', modal).textContent = S.auth.loggedIn ? '' : 'Chưa kết nối Drive: tải được file và thư mục chia sẻ công khai.';

  const flatten = (nodes, depth, out) => {
    for (const n of nodes) {
      out.push({ n, depth });
      if (n.open && n.loading) out.push({ depth: depth + 1, info: 'Đang đọc thư mục…' });
      if (n.open && n.err) out.push({ depth: depth + 1, info: n.err, error: true });
      if (n.open && n.kids) {
        if (!n.kids.length) out.push({ depth: depth + 1, info: 'Thư mục trống' });
        flatten(n.kids, depth + 1, out);
      }
    }
    return out;
  };

  const render = () => {
    const rows = flatten(roots, 0, []);
    byId.clear();
    tree.hidden = tools.hidden = !rows.length;
    tree.innerHTML = rows
      .map(({ n, depth, info, error }) => {
        const pad = `style="padding-left:${12 + depth * 22}px"`;
        if (!n) return `<div class="tr info${error ? ' err' : ''}" ${pad}>${esc(info)}</div>`;
        byId.set(String(n.id), n);
        const it = n.item;
        const st = nodeState(n);
        const type = it.isFolder ? 'folder' : fileType({ name: it.name, mimeType: it.mimeType });
        const size = it.isFolder ? '' : it.size != null ? fmtSize(Number(it.size)) : it.publicKind || String(it.mimeType || '').startsWith('application/vnd.google-apps') ? 'Docs → Office' : '';
        return `<div class="tr${it.isFolder ? ' fold' : ''}" data-id="${n.id}" ${pad}>
          <button class="tw" data-a="open" ${it.isFolder ? '' : 'disabled'}>${it.isFolder ? icon(n.open ? 'chevronDown' : 'chevronRight', 14) : ''}</button>
          <input type="checkbox" class="tk" data-a="sel" data-st="${st}" ${st === 1 ? 'checked' : ''} />
          ${typeTile(type, 16)}
          <span class="nm" title="${esc(it.name)}">${esc(it.name)}</span>
          <span class="sz">${esc(size)}</span>
        </div>`;
      })
      .join('');
    for (const c of $$('.tk[data-st="2"]', tree)) c.indeterminate = true;

    const acc = { files: 0, folders: 0, bytes: 0 };
    roots.forEach((r) => tallySelection(r, acc));
    $('#lk-sum', modal).textContent = `Đã chọn ${acc.files} file${acc.bytes ? ` (${fmtSize(acc.bytes)})` : ''}${acc.folders ? ` + ${acc.folders} thư mục chưa mở (tải trọn bộ)` : ''}`;
    go.disabled = acc.files + acc.folders === 0;
    go.innerHTML = `${icon('download', 16)}Tải xuống${acc.files ? ` ${acc.files} file` : ''}`;

    bad.innerHTML = failed
      .map((r, i) => {
        const needLogin = !S.auth.loggedIn && (r.code === 'NEED_LOGIN' || /chia sẻ công khai/i.test(r.error));
        return `<div class="res-item bad">${icon('alert', 18, 'style="color:var(--danger)"')}
          <div style="min-width:0"><div class="nm">${esc(r.input)}</div><div class="meta">${esc(r.error)}</div></div>
          ${needLogin ? `<button class="btn small" data-login="${i}">Kết nối Drive</button>` : '<span></span>'}</div>`;
      })
      .join('');
    for (const b of $$('[data-login]', bad)) b.onclick = () => connect(b).then(() => resolveNow());
  };

  const load = async (n) => {
    if (!n.item.isFolder || n.kids || n.loading) return;
    n.loading = true;
    n.err = null;
    render();
    try {
      const entries = await api.links.browse(n.item);
      entries.sort((x, y) => (y.isFolder - x.isFolder) || collator.compare(x.name, y.name));
      n.kids = entries.map((e) => {
        const k = mkNode(e, [...n.relDir, n.item.name]);
        k.sel = n.sel; // children start as ticked as their folder was
        return k;
      });
      if (entries.length === 50 && n.item.public) n.err = 'Google chỉ cho xem 50 mục của thư mục công khai này. Nếu còn nhiều hơn, hãy kết nối tài khoản để thấy đủ.';
    } catch (e) {
      n.err = e.message;
    } finally {
      n.loading = false;
      render();
    }
  };

  tree.onclick = (e) => {
    const row = e.target.closest('.tr[data-id]');
    if (!row) return;
    const n = byId.get(row.dataset.id);
    if (!n) return;
    const onBox = e.target.closest('.tk');
    if (onBox) {
      setNodeSel(n, nodeState(n) !== 1); // ticking a half-ticked folder selects everything
      render();
    } else if (n.item.isFolder) {
      n.open = !n.open;
      if (n.open) load(n);
      else render();
    } else {
      setNodeSel(n, !n.sel);
      render();
    }
  };
  $('#lk-all', modal).onclick = () => { roots.forEach((r) => setNodeSel(r, true)); render(); };
  $('#lk-none', modal).onclick = () => { roots.forEach((r) => setNodeSel(r, false)); render(); };

  const resolveNow = async () => {
    const my = ++seq;
    const value = text.value.trim();
    roots = [];
    failed = [];
    if (!value) return render();
    go.disabled = true;
    bad.innerHTML = '<div class="res-item"><div class="spinner" style="width:18px;height:18px"></div><div class="meta">Đang kiểm tra link…</div><span></span></div>';
    let out;
    try {
      out = await api.links.resolve(value);
    } catch (e) {
      out = [{ ok: false, input: value.slice(0, 80), error: e.message }];
    }
    if (my !== seq) return;
    if (!out.length) out = [{ ok: false, input: value.slice(0, 80), error: 'Không nhận ra link Google Drive nào.' }];
    roots = out.filter((r) => r.ok).map((r) => mkNode(r.item));
    failed = out.filter((r) => !r.ok);
    render();
    for (const r of roots) if (r.item.isFolder) { r.open = true; load(r); } // show what is inside straight away
  };
  const resolveSoon = debounce(resolveNow, 450);
  text.addEventListener('input', resolveSoon);
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !go.disabled) go.click();
  });
  $('#lk-conflict', modal).value = S.settings.conflict || 'rename';
  $('#lk-pick', modal).onclick = async () => {
    const p = await api.pickFolder(dest.value || undefined);
    if (p) dest.value = p;
  };

  go.onclick = async () => {
    const items = [];
    roots.forEach((r) => collectSelection(r, items));
    const target = dest.value.trim();
    if (!target) return toast('Chọn thư mục lưu trước đã.', 'error');
    if (!items.length) return;
    try {
      const conflict = $('#lk-conflict', modal).value;
      const n = await api.transfer.download(items, target, conflict);
      S.settings = await api.settings.set({ defaultDownloadDir: target, conflict });
      renderDest();
      close();
      toast(`Đã thêm ${n} mục vào hàng đợi. Lưu vào ${target}`, 'ok');
    } catch (e) {
      toast(e.message, 'error');
    }
  };

  text.value = prefill;
  text.focus();
  if (prefill) resolveNow();
}

// ======================================================================= folder sync dialog

async function openSyncModal() {
  const loc = driveCur();
  if (!S.auth.loggedIn) return toast('Hãy kết nối Google Drive trước.', 'error');
  if (!localState.path) return toast('Hãy mở một thư mục ở khung "Máy của anh".', 'error');
  if (!isRealFolder(loc)) return toast('Hãy mở một thư mục trong Drive (không phải danh sách "Được chia sẻ").', 'error');

  const label = driveLabel(driveState.stack);
  const { modal, close } = openModal(`
    <div class="modal-head"><span class="pane-icon drive" data-icon="refresh"></span>
      <div><h3>Đồng bộ thư mục</h3><p>${esc(localState.path)} ⇄ ${esc(label)}<br />Chỉ copy phần còn thiếu ở mỗi bên. Không xoá gì cả.</p></div></div>
    <div class="modal-body" id="sy-body"><div style="display:flex;gap:12px;align-items:center;color:var(--muted)"><div class="spinner"></div>Đang so sánh hai thư mục…</div></div>
    <div class="modal-foot"><small id="sy-note" style="color:var(--muted)"></small><div class="spacer"></div>
      <button class="btn" data-close>Đóng</button><button class="btn primary" id="sy-go" disabled>Đồng bộ</button></div>`);

  let plan;
  try {
    plan = await api.sync.plan({ localDir: localState.path, folder: { id: loc.id, driveId: loc.driveId || null, resourceKey: loc.resourceKey || null }, label });
  } catch (e) {
    $('#sy-body', modal).innerHTML = `<div class="res-item bad"><span></span><div class="meta">${esc(e.message)}</div><span></span></div>`;
    return;
  }
  const body = $('#sy-body', modal);
  const go = $('#sy-go', modal);
  const rows = [
    ...plan.upload.map((x) => ['up', 'arrowUp', x]),
    ...plan.download.map((x) => ['down', 'arrowDown', x]),
    ...plan.differ.map((x) => ['differ', 'alert', { rel: x.rel, size: null, note: x.newer === 'local' ? 'bản máy mới hơn' : 'bản Drive mới hơn' }]),
  ];
  const total = plan.upload.length + plan.download.length;
  body.innerHTML = `
    <div class="sync-chips">
      <div class="sync-chip up"><b>${plan.upload.length}</b><span>tải lên · ${fmtSize(plan.totals.uploadBytes)}</span></div>
      <div class="sync-chip down"><b>${plan.download.length}</b><span>tải về · ${fmtSize(plan.totals.downloadBytes)}</span></div>
      <div class="sync-chip"><b>${plan.differ.length}</b><span>khác nhau</span></div>
      <div class="sync-chip"><b>${plan.same}</b><span>giống nhau</span></div>
    </div>
    ${rows.length ? `<div class="sync-list">${rows.slice(0, 300).map(([cls, ic, x]) => `<div class="sync-row ${cls}">${icon(ic, 14)}<span class="nm" title="${esc(x.rel)}">${esc(x.rel)}${x.isDir ? '/' : ''}</span><span class="sz">${esc(x.note || (x.isDir ? 'thư mục' : fmtSize(x.size)))}</span></div>`).join('')}${rows.length > 300 ? `<div class="sync-row"><span></span><span class="nm">… và ${rows.length - 300} mục nữa</span><span></span></div>` : ''}</div>` : '<div class="help">Hai thư mục đã giống nhau, không có gì cần đồng bộ.</div>'}
    ${plan.differ.length ? `<label class="check"><input type="checkbox" id="sy-over" /> Với ${plan.differ.length} file khác nhau: thay bản cũ bằng bản mới hơn (bản Drive cũ được giữ trong lịch sử phiên bản)</label>` : ''}
    ${plan.conflicts.length ? `<small style="color:var(--warn)">${plan.conflicts.length} mục bị bỏ qua vì một bên là file, bên kia là thư mục.</small>` : ''}
    ${plan.skipped ? `<small style="color:var(--muted)">${plan.skipped} file Google Docs/Sheets/Slides và shortcut không được đồng bộ.</small>` : ''}`;
  const over = $('#sy-over', modal);
  const refresh = () => {
    const n = total + (over && over.checked ? plan.differ.length : 0);
    go.disabled = n === 0;
    go.textContent = n ? `Đồng bộ ${n} mục` : 'Đồng bộ';
  };
  if (over) over.onchange = refresh;
  refresh();
  go.onclick = async () => {
    try {
      const n = await api.sync.run({ id: plan.id, overwrite: Boolean(over && over.checked) });
      close();
      toast(`Đã thêm ${n} mục vào hàng đợi.`, 'ok');
      expandQueue();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
}

// ======================================================================= settings dialog

function openSettings() {
  const s = S.settings;
  const sel = (v, cur) => (String(v) === String(cur) ? 'selected' : '');
  const { modal, close } = openModal(`
    <div class="modal-head"><span class="pane-icon" data-icon="sliders"></span><div><h3>Cài đặt</h3><p>Lưu trên máy này. Token đăng nhập được mã hoá bởi hệ điều hành.</p></div></div>
    <div class="modal-body">
      <div class="section-title">Kết nối Google</div>
      ${S.auth.builtin
        ? '<div class="help">Ứng dụng đã được cấu hình sẵn. Anh chỉ cần bấm <b>Kết nối Google</b> ở góc trên bên phải.</div>'
        : `<div class="help">Chỉ cần khi muốn duyệt Drive, tải lên hoặc đồng bộ. Tải link công khai thì không cần.
             <button class="btn small" id="st-setup" style="margin-left:8px">Hướng dẫn thiết lập (3 phút)</button></div>
           <details><summary>Nhập tay Client ID / Secret (nâng cao)</summary>
             <div class="grid2" style="margin-top:12px">
               <label class="field"><span>Client ID</span><input class="input" id="st-cid" spellcheck="false" placeholder="xxxx.apps.googleusercontent.com" /></label>
               <label class="field"><span>Client secret</span><input class="input" id="st-csec" type="password" spellcheck="false" placeholder="GOCSPX-…" /></label>
             </div>
             <div class="inline" style="margin-top:10px"><button class="btn" id="st-import"><span data-icon="upload"></span>Nhập từ credentials.json</button></div>
           </details>`}
      <label class="field"><span>API key (tuỳ chọn)</span><input class="input" id="st-key" spellcheck="false" placeholder="AIza…" />
        <small>Cho phép liệt kê thư mục công khai bằng API chính thức của Google.</small></label>

      <div class="section-title">Truyền file</div>
      <div class="grid2">
        <label class="field"><span>Số file chạy song song</span>
          <select class="select" id="st-conc">${[1, 2, 3, 4, 5, 6, 8].map((n) => `<option ${sel(n, s.concurrency)}>${n}</option>`).join('')}</select></label>
        <label class="field"><span>Số kết nối cho mỗi file lớn (≥ 16 MB)</span>
          <select class="select" id="st-conn">${[1, 2, 4, 6, 8].map((n) => `<option value="${n}" ${sel(n, s.connectionsPerFile)}>${n === 1 ? '1 (tắt tăng tốc)' : n}</option>`).join('')}</select></label>
        <label class="field"><span>Kích thước mỗi phần khi tải lên</span>
          <select class="select" id="st-chunk">${[8, 16, 32, 64, 128].map((n) => `<option value="${n}" ${sel(n, s.uploadChunkMB)}>${n} MB</option>`).join('')}</select></label>
        <label class="field"><span>Khi trùng tên</span>
          <select class="select" id="st-conflict">
            <option value="rename" ${sel('rename', s.conflict)}>Tự đổi tên: “ảnh (1).jpg”</option>
            <option value="skip" ${sel('skip', s.conflict)}>Bỏ qua file đã có</option>
            <option value="overwrite" ${sel('overwrite', s.conflict)}>Ghi đè (trên Drive: tạo phiên bản mới)</option>
          </select></label>
        <label class="field"><span>Google Docs / Sheets / Slides tải về dạng</span>
          <select class="select" id="st-export">
            <option value="office" ${sel('office', s.exportFormat)}>Microsoft Office (.docx .xlsx .pptx)</option>
            <option value="pdf" ${sel('pdf', s.exportFormat)}>PDF</option>
            <option value="open" ${sel('open', s.exportFormat)}>OpenDocument (.odt .ods .odp)</option>
          </select></label>
      </div>
      <div class="grid2">
        <label class="field"><span>Giới hạn tốc độ tải xuống (KB/s)</span><input class="input" id="st-dl" type="number" min="0" step="100" placeholder="0 = không giới hạn" /></label>
        <label class="field"><span>Giới hạn tốc độ tải lên (KB/s)</span><input class="input" id="st-ul" type="number" min="0" step="100" placeholder="0 = không giới hạn" /></label>
      </div>
      <label class="field"><span>Thư mục tải mặc định cho “Tải từ link”</span>
        <div class="inline"><input class="input" id="st-dir" spellcheck="false" placeholder="${esc(S.info.paths.downloads)}" /><button class="btn" id="st-pick">Chọn…</button></div></label>
      <div class="section-title">Khung giờ chạy hàng đợi</div>
      <label class="check"><input type="checkbox" id="st-win" ${s.windowEnabled ? 'checked' : ''} /> Chỉ truyền file trong khung giờ này (ví dụ ban đêm khi mạng rảnh)</label>
      <div class="grid2">
        <label class="field"><span>Từ</span><input class="input" id="st-ws" type="time" /></label>
        <label class="field"><span>Đến</span><input class="input" id="st-we" type="time" /></label>
      </div>
      <small style="color:var(--muted);margin-top:-8px">Ngoài khung giờ, file đang chạy được tạm dừng (giữ nguyên tiến độ) và không bắt đầu file mới. Có thể qua nửa đêm, ví dụ 23:00 đến 06:00.</small>
      <div class="section-title">Tải bằng link</div>
      <label class="check"><input type="checkbox" id="st-go" ${s.autoDownloadOnPaste ? 'checked' : ''} /> Dán link là tải ngay, không hỏi (không khuyên dùng: mặc định app hiện danh sách để anh chọn file trước khi tải)</label>
      <label class="check"><input type="checkbox" id="st-clip" ${s.clipboardWatch ? 'checked' : ''} /> Tự bắt link Google Drive anh copy ở bất cứ đâu (Bắt clipboard)</label>
      <div class="section-title">Chạy nền và thông báo</div>
      <label class="check"><input type="checkbox" id="st-notify" ${s.notifications ? 'checked' : ''} /> Hiện thông báo của hệ điều hành khi tải xong một đợt hoặc khi lịch bị lỗi (chỉ khi cửa sổ không đang được xem)</label>
      <label class="check"><input type="checkbox" id="st-tray" ${s.closeToTray ? 'checked' : ''} /> Bấm nút đóng cửa sổ thì thu vào khay hệ thống, không thoát (để lịch tự động vẫn chạy)</label>
      <label class="check"><input type="checkbox" id="st-boot" ${s.startWithSystem ? 'checked' : ''} /> Tự mở DriveDock (chạy ẩn) khi đăng nhập máy tính</label>
      <label class="check"><input type="checkbox" id="st-md5" ${s.verifyMd5 ? 'checked' : ''} /> Kiểm tra MD5 sau khi tải xuống (phát hiện file hỏng)</label>
      <label class="check"><input type="checkbox" id="st-auto" ${s.resumeOnStart ? 'checked' : ''} /> Tự tiếp tục các file đang tải dở khi mở app</label>
    </div>
    <div class="modal-foot"><small style="color:var(--muted)">DriveDock ${esc(S.info.version)}</small><button class="btn small" id="st-diag" title="Sao chép báo cáo (không chứa mật khẩu hay token) để gửi khi cần hỗ trợ">Sao chép thông tin chẩn đoán</button><div class="spacer"></div><button class="btn" data-close>Huỷ</button><button class="btn primary" id="st-save">Lưu</button></div>
  `);

  if ($('#st-cid', modal)) {
    $('#st-cid', modal).value = s.clientId || '';
    $('#st-csec', modal).value = s.clientSecret || '';
  }
  if ($('#st-setup', modal)) $('#st-setup', modal).onclick = () => { close(); openGoogleSetup(); };
  $('#st-key', modal).value = s.apiKey || '';
  $('#st-dir', modal).value = s.defaultDownloadDir || '';
  $('#st-dl', modal).value = s.downloadLimitKBps || '';
  $('#st-ul', modal).value = s.uploadLimitKBps || '';
  $('#st-ws', modal).value = s.windowStart;
  $('#st-we', modal).value = s.windowEnd;
  for (const a of $$('a[data-url]', modal)) a.onclick = () => api.openExternal(a.dataset.url);

  $('#st-diag', modal).onclick = async () => {
    try {
      await navigator.clipboard.writeText(await api.diagnostics());
      toast('Đã sao chép. Dán vào tin nhắn khi báo lỗi (báo cáo không chứa mật khẩu hay token).', 'ok', 6000);
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  if ($('#st-import', modal)) $('#st-import', modal).onclick = async () => {
    try {
      const out = await api.settings.importCredentials();
      if (!out) return;
      S.settings = out;
      $('#st-cid', modal).value = out.clientId;
      $('#st-csec', modal).value = out.clientSecret;
      toast('Đã nhập Client ID/Secret.', 'ok');
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  $('#st-pick', modal).onclick = async () => {
    const p = await api.pickFolder($('#st-dir', modal).value || S.info.paths.downloads);
    if (p) $('#st-dir', modal).value = p;
  };
  $('#st-save', modal).onclick = async () => {
    try {
      S.settings = await api.settings.set({
        ...($('#st-cid', modal) ? { clientId: $('#st-cid', modal).value.trim(), clientSecret: $('#st-csec', modal).value.trim() } : {}),
        ...($('#st-cid', modal) && $('#st-cid', modal).value.trim() !== (S.settings.clientId || '') ? { clientKind: 'manual' } : {}),
        apiKey: $('#st-key', modal).value.trim(),
        concurrency: Number($('#st-conc', modal).value),
        uploadChunkMB: Number($('#st-chunk', modal).value),
        connectionsPerFile: Number($('#st-conn', modal).value),
        downloadLimitKBps: Number($('#st-dl', modal).value) || 0,
        uploadLimitKBps: Number($('#st-ul', modal).value) || 0,
        autoDownloadOnPaste: $('#st-go', modal).checked,
        clipboardWatch: $('#st-clip', modal).checked,
        notifications: $('#st-notify', modal).checked,
        closeToTray: $('#st-tray', modal).checked,
        startWithSystem: $('#st-boot', modal).checked,
        windowEnabled: $('#st-win', modal).checked,
        windowStart: $('#st-ws', modal).value || '23:00',
        windowEnd: $('#st-we', modal).value || '06:00',
        conflict: $('#st-conflict', modal).value,
        exportFormat: $('#st-export', modal).value,
        defaultDownloadDir: $('#st-dir', modal).value.trim(),
        verifyMd5: $('#st-md5', modal).checked,
        resumeOnStart: $('#st-auto', modal).checked,
      });
      $('#tg-clip').checked = S.settings.clipboardWatch;
      renderDest();
      S.auth = await api.auth.status();
      renderAccount();
      paneDrive.render();
      close();
      toast('Đã lưu cài đặt.', 'ok');
    } catch (e) {
      toast(e.message, 'error');
    }
  };
}

// ======================================================================= account

// One-time Google setup. Skipped entirely when the app was built with its own OAuth client (src/main/oauth-client.js).
// problem: why the current Google client does not work (shown above the steps, which open by default).
async function openGoogleSetup(problem) {
  const { modal, close } = openModal(`
    <div class="modal-head"><span class="pane-icon" data-icon="cloud"></span>
      <div><h3>${problem ? 'Khoá Google hiện tại không dùng được' : 'Bản này chưa gắn khoá Google'}</h3>
      <p><b>Tải link công khai thì không cần kết nối</b>: dán link vào tab Tải xuống từ link là xong.</p></div></div>
    <div class="modal-body">
      ${problem ? `<div class="help error-box">${esc(problem)}</div>` : ''}
      <p class="help">Google chỉ cho ứng dụng mở trang đăng nhập khi ứng dụng có "khoá" riêng. Người phát hành app gắn khoá <b>một lần</b>; từ đó mọi người chỉ bấm <b>Kết nối</b>, trình duyệt (Chrome, Edge, Firefox…) tự mở trang của Google, bấm <b>Cho phép</b> là xong, không phải điền gì.</p>
      <details class="publisher"${problem ? ' open' : ''}>
      <summary>Tôi là người phát hành: gắn khoá (khoảng 5 phút, làm một lần)</summary>
      <ol class="steps">
        <li>Mở <a data-url="https://console.cloud.google.com/projectcreate">Google Cloud</a>, đăng nhập và tạo một project (tên gì cũng được).</li>
        <li>Bật <a data-url="https://console.cloud.google.com/apis/library/drive.googleapis.com">Google Drive API</a> cho project đó.</li>
        <li>Vào <a data-url="https://console.cloud.google.com/auth/overview">Google Auth Platform</a>, chọn <i>External</i>, rồi thêm email của anh vào <i>Test users</i>.</li>
        <li>Vào <a data-url="https://console.cloud.google.com/auth/clients">Clients</a>, bấm <i>Create client</i>, loại <b>Desktop app</b>, rồi <b>Download JSON</b>.</li>
        <li>Quay lại đây: app tự tìm file đó (bên dưới). Muốn mọi máy dùng luôn, đặt file đó cạnh DriveDock.exe.</li>
      </ol>
      <div class="help" id="gs-found">Đang tìm file trong thư mục Tải xuống…</div>
      <div class="row-btns"><button class="btn small" id="gs-rescan">Tìm lại</button>
      <button class="btn small" id="gs-pick">Chọn file khác…</button></div>
      </details>
    </div>
    <div class="modal-foot"><div class="spacer"></div>
      <button class="btn accent" data-close>Đã hiểu</button></div>`);
  for (const a of $$('a[data-url]', modal)) a.onclick = () => api.openExternal(a.dataset.url);
  const found = $('#gs-found', modal);

  const useFile = async (file) => {
    try {
      S.settings = await api.settings.importCredentialsFrom(file);
      S.auth = await api.auth.status();
      close();
      connect();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const scan = async () => {
    found.textContent = 'Đang tìm file trong thư mục Tải xuống…';
    const files = await api.settings.findCredentials().catch(() => []);
    if (!files.length) {
      found.innerHTML = 'Chưa thấy file <b>client_secret…json</b> loại <b>Desktop app</b> trong thư mục Tải xuống (file loại Web application không dùng được). Làm xong bước 4 rồi bấm <b>Tìm lại</b>, hoặc <b>Chọn file khác…</b>.';
      return;
    }
    $('details.publisher', modal).open = true;
    found.innerHTML = `Tìm thấy <b>${esc(files[0].name)}</b>. <button class="btn small accent" id="gs-use">Dùng file này và kết nối</button>`;
    $('#gs-use', modal).onclick = () => useFile(files[0].path);
  };
  $('#gs-rescan', modal).onclick = scan;
  $('#gs-pick', modal).onclick = async () => {
    try {
      const out = await api.settings.importCredentials();
      if (!out) return;
      S.settings = out;
      S.auth = await api.auth.status();
      close();
      connect();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  scan();
}

async function connect(btn) {
  if (!S.auth.configured) return openGoogleSetup();
  const old = btn ? btn.innerHTML : null;
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<div class="spinner" style="width:14px;height:14px"></div>Đang chờ trình duyệt…';
  }
  try {
    S.auth = await api.auth.login();
    toast(`Đã kết nối ${S.auth.user?.emailAddress || 'Google Drive'}.`, 'ok');
    afterAuthChange();
  } catch (e) {
    const m = /(Khoá|Google không tìm thấy|Project Google|Google từ chối)[\s\S]*Google báo:[\s\S]*\)/.exec(e.message || '');
    if (m) openGoogleSetup(m[0]);
    else toast(e.message, 'error');
  } finally {
    if (btn && btn.isConnected) {
      btn.disabled = false;
      btn.innerHTML = old;
    }
  }
}

function afterAuthChange() {
  renderAccount();
  S.quota = null;
  driveState.history = [];
  goDrive([DRIVE_PLACES.root], { push: false });
  if (S.auth.loggedIn) {
    api.drive.about().then((a) => {
      S.quota = a.storageQuota;
      paneDrive.renderFooter();
    }).catch(() => {});
  }
}

function renderAccount() {
  const el = $('#account');
  if (S.auth.loggedIn) {
    const u = S.auth.user || {};
    el.innerHTML = `<span class="who" title="${esc(u.emailAddress || '')}">${esc(u.emailAddress || u.displayName || 'Đã kết nối')}</span>
      <button class="btn" id="btn-logout">Đăng xuất</button>`;
    $('#btn-logout', el).onclick = async () => {
      const ok = await confirmDialog({ title: 'Đăng xuất', message: 'Ngắt kết nối Google Drive khỏi DriveDock?', ok: 'Đăng xuất' });
      if (!ok) return;
      S.auth = await api.auth.logout();
      afterAuthChange();
    };
  } else {
    el.innerHTML = `<button class="btn" id="btn-login" title="Chỉ cần khi muốn duyệt Drive của anh, tải lên hoặc đồng bộ. Tải link công khai thì không cần.">Kết nối Google (tuỳ chọn)</button>`;
    $('#btn-login', el).onclick = (e) => connect(e.currentTarget);
  }
}

// ======================================================================= top bar, tabs and paste-to-download

async function buildLocalNav() {
  const sel = $('#loc-local');
  const p = S.info.paths;
  const places = [
    ['Máy tính (các ổ đĩa)', null],
    ['Desktop', p.desktop],
    ['Tải xuống', p.downloads],
    ['Tài liệu', p.documents],
    ['Ảnh', p.pictures],
  ];
  const roots = await api.local.roots().catch(() => []);
  for (const r of roots.slice(0, 8)) places.push([Paths.win ? `Ổ ${r.name}` : r.name, r.path]);
  sel.innerHTML = '<option value="" disabled selected>Đi nhanh tới…</option>';
  places.forEach(([label, path], i) => {
    if (i && !path) return;
    const o = document.createElement('option');
    o.value = path === null ? '__roots' : path;
    o.textContent = label;
    sel.appendChild(o);
  });
  sel.onchange = () => {
    goLocal(sel.value === '__roots' ? null : sel.value);
    sel.selectedIndex = 0;
    paneLocal.el.focus();
  };
}

const currentDest = () => S.settings.defaultDownloadDir || S.info.paths.downloads;

function renderDest() {
  const el = $('#dest-path');
  el.textContent = currentDest();
  el.title = `Mở thư mục này: ${currentDest()}`;
}

async function pickDest() {
  const dir = await api.pickFolder(currentDest());
  if (!dir) return;
  S.settings = await api.settings.set({ defaultDownloadDir: dir });
  renderDest();
}

function showTab(tab) {
  store.set('tab', tab);
  $('#view-dl').hidden = tab !== 'dl';
  $('#view-ex').hidden = tab !== 'ex';
  for (const b of $$('#tabs .tab')) b.classList.toggle('on', b.dataset.tab === tab);
  $(tab === 'dl' ? '#queue-slot-dl' : '#queue-slot-ex').appendChild($('#queue'));
}

// One entry point for every pasted / typed / captured link. Default: queue it straight away.
async function handleLinkText(text, { preview = false } = {}) {
  text = String(text || '').trim();
  if (!text) return;
  if (preview || !S.settings.autoDownloadOnPaste) return openLinkModal(text);
  const bar = $('#linkbar');
  bar.classList.add('busy');
  try {
    const r = await api.links.quickAdd(text);
    if (r.added) {
      toast(`Đã thêm ${r.added} mục vào hàng đợi → ${r.destDir}${r.failed.length ? ` · ${r.failed.length} link lỗi` : ''}`, 'ok', 5000);
      $('#linkbar-input').value = '';
    }
    if (r.failed.length) toast(r.failed[0].error, 'error', 8000);
    if (!r.added && !r.failed.length) toast('Không thấy link Google Drive nào trong nội dung vừa dán.', 'error');
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    bar.classList.remove('busy');
  }
}

function openMoreMenu(e) {
  const r = e.currentTarget.getBoundingClientRect();
  const dark = document.documentElement.dataset.theme === 'dark';
  showMenu(r.right - 230, r.bottom + 6, [
    { label: 'Cài đặt…', icon: 'sliders', run: () => openSettings() },
    { label: 'Lịch tự động…', icon: 'clock', run: () => openScheduleModal() },
    { label: 'Đồng bộ thư mục…', icon: 'refresh', run: () => openSyncModal() },
    '-',
    { label: dark ? 'Giao diện sáng' : 'Giao diện tối', icon: dark ? 'sun' : 'moon', run: () => setTheme(dark ? 'light' : 'dark', true) },
    { label: 'Sao chép thông tin chẩn đoán', icon: 'copy', run: async () => {
      try {
        await navigator.clipboard.writeText(await api.diagnostics());
        toast('Đã sao chép. Dán vào tin nhắn khi báo lỗi (không chứa mật khẩu hay token).', 'ok', 6000);
      } catch (err) {
        toast(err.message, 'error');
      }
    } },
  ]);
}

function bindTopbar() {
  for (const b of $$('#tabs .tab')) b.onclick = () => showTab(b.dataset.tab);
  $('#btn-more').onclick = openMoreMenu;
  setTheme(document.documentElement.dataset.theme, false);

  const input = $('#linkbar-input');
  $('#linkbar').onsubmit = (e) => {
    e.preventDefault();
    handleLinkText(input.value);
  };
  // Shift+Enter: look at what the links are before downloading.
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.shiftKey) {
      e.preventDefault();
      handleLinkText(input.value, { preview: true });
    }
  });
  input.addEventListener('paste', () => {
    // Pasting a link is the whole gesture: no extra click needed.
    setTimeout(() => {
      if (LINK_HINT.test(input.value)) handleLinkText(input.value);
    }, 0);
  });
  $('#btn-paste').onclick = async () => {
    try {
      const text = await api.readClipboard();
      if (!text || !LINK_HINT.test(text)) return toast('Clipboard chưa có link Google Drive. Hãy copy link trước rồi bấm Dán.', 'error');
      handleLinkText(text);
    } catch (e) {
      toast(e.message, 'error');
    }
  };

  renderDest();
  $('#dest-pick').onclick = pickDest;
  $('#dest-path').onclick = () => api.local.open(currentDest()).catch((e) => toast(e.message, 'error'));
  const clip = $('#tg-clip');
  clip.checked = Boolean(S.settings.clipboardWatch);
  clip.onchange = async () => {
    S.settings = await api.settings.set({ clipboardWatch: clip.checked });
    if (clip.checked) toast('Đã bật: link Google Drive nào anh copy ở bất cứ đâu sẽ tự vào hàng đợi.', 'ok', 5000);
  };
  api.links.onPreview((text) => openLinkModal(text));
  api.links.onCaptured((r) => {
    if (r.added) toast(`Đã bắt ${r.added} mục từ clipboard → ${r.destDir}`, 'ok', 5000);
    else if (r.failed.length) toast(r.failed[0].error, 'error', 7000);
  });

  $('#spine-up').onclick = () => paneLocal.transferSelection();
  $('#spine-down').onclick = () => paneDrive.transferSelection();
  $('#loc-drive').onchange = (e) => {
    goDrive([DRIVE_PLACES[e.target.value]]);
    e.target.selectedIndex = 0;
    paneDrive.el.focus();
  };
}

function setTheme(theme, save) {
  document.documentElement.dataset.theme = theme;
  if (save) store.set('theme', theme);
  api.setTheme && api.setTheme(theme).catch(() => {});
}

// Spine arrows are live only when there is something to send and somewhere to send it.
function updateSpine() {
  if (!paneLocal || !paneDrive) return;
  const upOk = S.auth.loggedIn && isRealFolder(driveCur()) && paneLocal.sel.size > 0 && Boolean(localState.path);
  const downOk = S.auth.loggedIn && Boolean(localState.path) && paneDrive.sel.size > 0;
  $('#spine-up').disabled = !upOk;
  $('#spine-down').disabled = !downOk;
  const nUp = paneLocal.sel.size;
  const nDown = paneDrive.sel.size;
  $('#spine-up').title = nUp ? `Tải ${nUp} mục đã chọn lên Google Drive` : 'Chọn file bên trái để tải lên Drive';
  $('#spine-down').title = nDown ? `Tải ${nDown} mục đã chọn về máy` : 'Chọn file bên phải để tải về máy';
}

// ======================================================================= context menus

function localMenu(e, items) {
  const one = items.length === 1 ? items[0] : null;
  const menu = [];
  if (items.length) {
    if (one) menu.push({ label: one.isDir ? 'Mở' : 'Mở bằng ứng dụng mặc định', icon: 'open', kbd: 'Enter', run: () => localAdapter.open(one) });
    menu.push({ label: 'Tải lên Google Drive', icon: 'upload', disabled: !S.auth.loggedIn || !isRealFolder(driveCur()), run: () => paneLocal.onTransfer(items) });
    if (one && !one.isRoot) menu.push({ label: 'Hiện trong thư mục', icon: 'eye', run: () => api.local.reveal(one.path) });
    menu.push('-');
    if (one && !one.isRoot) menu.push({ label: 'Đổi tên', icon: 'edit', kbd: 'F2', run: () => localAdapter.rename(one) });
    menu.push({ label: 'Xoá vào Thùng rác', icon: 'trash', kbd: 'Del', danger: true, disabled: items.some((i) => i.isRoot), run: () => localAdapter.remove(items) });
    menu.push('-');
  }
  menu.push({ label: 'Thư mục mới', icon: 'folderPlus', disabled: !localState.path, run: () => localAdapter.mkdir() });
  menu.push({ label: 'Làm mới', icon: 'refresh', kbd: 'F5', run: () => paneLocal.reload() });
  showMenu(e.clientX, e.clientY, menu);
}

function driveMenu(e, items) {
  if (!S.auth.loggedIn) return;
  const one = items.length === 1 ? items[0] : null;
  const menu = [];
  if (items.length) {
    if (one && driveCur().id === 'search') menu.push({ label: 'Mở thư mục chứa', icon: 'folder', run: () => openContainingFolder(one) });
    if (one && isDriveDir(one)) menu.push({ label: 'Mở', icon: 'open', kbd: 'Enter', run: () => driveAdapter.open(one) });
    else if (one && one.webViewLink) menu.push({ label: 'Mở trên trình duyệt', icon: 'open', run: () => api.openExternal(one.webViewLink) });
    menu.push({ label: 'Tải xuống máy', icon: 'download', disabled: !localState.path, run: () => paneDrive.onTransfer(items) });
    if (one && one.webViewLink) {
      menu.push({
        label: 'Sao chép link',
        icon: 'copy',
        run: () => navigator.clipboard.writeText(one.webViewLink).then(() => toast('Đã sao chép link.', 'ok')),
      });
    }
    menu.push('-');
    if (one && !one.isSharedDrive) menu.push({ label: 'Đổi tên', icon: 'edit', kbd: 'F2', disabled: one.capabilities && !one.capabilities.canRename, run: () => driveAdapter.rename(one) });
    menu.push({ label: 'Chuyển vào thùng rác', icon: 'trash', kbd: 'Del', danger: true, disabled: items.some((i) => i.isSharedDrive), run: () => driveAdapter.remove(items) });
    menu.push('-');
  }
  menu.push({ label: 'Thư mục mới', icon: 'folderPlus', disabled: !isRealFolder(driveCur()), run: () => driveAdapter.mkdir() });
  menu.push({ label: 'Làm mới', icon: 'refresh', kbd: 'F5', run: () => paneDrive.reload() });
  showMenu(e.clientX, e.clientY, menu);
}

// ======================================================================= layout splitters

function bindSplitters() {
  const panes = $('#panes');
  const main = $('#view-ex');
  const setRatio = (r) => {
    r = Math.min(0.8, Math.max(0.2, r));
    panes.style.setProperty('--left', `${r}fr`);
    panes.style.setProperty('--right', `${1 - r}fr`);
    return r;
  };
  const setQueueH = (h) => {
    h = Math.min(innerHeight - 260, Math.max(120, h));
    main.style.setProperty('--queue-h', `${h}px`);
    return h;
  };
  setRatio(store.get('paneRatio', 0.5));
  setQueueH(store.get('queueH', 260));

  const drag = (el, onMove, onEnd) => {
    el.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return;
      e.preventDefault();
      const move = (ev) => onMove(ev);
      const up = (ev) => {
        removeEventListener('mousemove', move);
        removeEventListener('mouseup', up);
        document.body.style.cursor = '';
        onEnd(ev);
      };
      document.body.style.cursor = getComputedStyle(el).cursor;
      addEventListener('mousemove', move);
      addEventListener('mouseup', up);
    });
  };
  let ratio = store.get('paneRatio', 0.5);
  drag($('#spine'), (e) => {
    const r = panes.getBoundingClientRect();
    ratio = setRatio((e.clientX - r.left) / r.width);
  }, () => store.set('paneRatio', ratio));
  let qh = store.get('queueH', 260);
  drag($('#hsplit'), (e) => {
    qh = setQueueH(innerHeight - e.clientY - 4);
  }, () => store.set('queueH', qh));
}

// ======================================================================= global keys

const LINK_HINT = /(drive|docs)\.google\.com|drive\.usercontent\.google\.com/i;

function bindGlobalKeys() {
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l' && !$('#modal-root').children.length) {
      e.preventDefault();
      $('#linkbar-input').focus();
    }
  });
  document.addEventListener('paste', (e) => {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    if ($('#modal-root').children.length) return;
    const text = e.clipboardData.getData('text');
    if (LINK_HINT.test(text)) {
      e.preventDefault();
      handleLinkText(text);
    }
  });
  document.addEventListener('mousedown', (e) => {
    if (!e.target.closest('#menu')) hideMenu();
  });
  addEventListener('blur', hideMenu);
  addEventListener('resize', hideMenu);
}

// ======================================================================= boot

let paneLocal;
let paneDrive;

async function boot() {
  hydrateIcons();
  S.info = await api.info();
  Paths.init(S.info.platform);
  [S.settings, S.auth] = await Promise.all([api.settings.get(), api.auth.status()]);

  paneLocal = new Pane($('#pane-local'), localAdapter);
  paneDrive = new Pane($('#pane-drive'), driveAdapter);
  const focus = (p) => {
    paneLocal.el.classList.toggle('focused', p === paneLocal);
    paneDrive.el.classList.toggle('focused', p === paneDrive);
  };
  paneLocal.onFocus = focus;
  paneDrive.onFocus = focus;

  paneLocal.onTransfer = (items) => uploadPaths(items.map((i) => i.path), driveCur(), driveState.stack);
  paneDrive.onTransfer = (items) => downloadItems(items, localState.path);
  paneLocal.onDropItems = (_from, items, target) => downloadItems(items, target ? target.path : localState.path);
  paneDrive.onDropItems = (_from, items, target) => {
    const { loc, stack } = driveDropTarget(target);
    uploadPaths(items.map((i) => i.path), loc, stack);
  };
  paneDrive.onDropFiles = (paths, target) => {
    const { loc, stack } = driveDropTarget(target);
    uploadPaths(paths, loc, stack);
  };
  paneDrive.onSearchEnter = searchDrive;
  paneLocal.onSelect = updateSpine;
  paneDrive.onSelect = updateSpine;
  paneLocal.onContext = localMenu;
  paneDrive.onContext = driveMenu;

  bindTopbar();
  bindSplitters();
  bindQueue();
  bindGlobalKeys();
  renderAccount();

  api.auth.onChange((s) => {
    const was = S.auth.loggedIn;
    S.auth = s;
    renderAccount();
    if (was !== s.loggedIn) afterAuthChange();
  });

  let start = store.get('localPath', null);
  if (start && !(await api.local.exists(start).catch(() => false))) start = null;
  localState.path = start || S.info.paths.downloads;
  paneLocal.navigated();
  afterAuthChange();
  buildLocalNav();
  initSchedule().catch((e) => console.error(e));

  const snap = await api.queue.snapshot();
  qApply({ changed: snap.tasks, removed: [], order: snap.tasks.map((t) => t.id), stats: snap.stats });
  showTab(store.get('tab', 'dl'));
}

boot().catch((e) => {
  console.error(e);
  toast(`Lỗi khởi động: ${e.message}`, 'error', 15000);
});
