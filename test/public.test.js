'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DriveClient, parsePublicFolder } = require('../src/main/drive');
const { createRunners } = require('../src/main/transfers');

const ID1 = '1AaaaaaaaaaaaaaaaaaaaaaaaaaaaaAAA';
const ID2 = '1BbbbbbbbbbbbbbbbbbbbbbbbbbbbbBBB';
const ID3 = '1CccccccccccccccccccccccccccccCCC';

// Both attribute orders Google has used for the entry tag; entities and a Google Doc entry included.
const FOLDER_HTML = `<!DOCTYPE html><html><head><title>TRẢ BÀI &amp; NHA CÁC SHOP - Google Drive</title></head><body>
<div class="flip-entries" id="folder-list">
<div class="flip-entry" id="entry-${ID1}" tabindex="0">
  <a href="https://drive.google.com/file/d/${ID1}/view?usp=embed_facebook" target="_blank">
  <div class="flip-entry-info"><div class="flip-entry-title">Bài 1 &#38; ảnh.jpg</div></div></a></div>
<div id="entry-${ID2}" class="flip-entry">
  <a href="https://drive.google.com/drive/folders/${ID2}?usp=embed_facebook" target="_blank">
  <div class="flip-entry-info"><div class="flip-entry-title">Thư mục con</div></div></a></div>
<div class="flip-entry" id="entry-${ID3}">
  <a href="https://docs.google.com/document/d/${ID3}/edit?usp=embed_facebook">
  <div class="flip-entry-title">Phiếu điểm</div></a></div>
</div></body></html>`;

function withFetch(t, handler) {
  const real = global.fetch;
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    calls.push(String(url));
    return handler(String(url), opts);
  };
  t.after(() => { global.fetch = real; });
  return calls;
}
const client = (exportFormat = 'office') => new DriveClient({ auth: { isLoggedIn: () => false }, settings: { get: (k) => ({ maxRetries: 0, exportFormat })[k] } });
const html = (body, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });

test('parses names, ids, folders and Google Docs from the folder page', () => {
  const p = parsePublicFolder(FOLDER_HTML);
  assert.equal(p.name, 'TRẢ BÀI & NHA CÁC SHOP');
  assert.deepEqual(p.entries, [
    { id: ID1, name: 'Bài 1 & ảnh.jpg', isFolder: false, kind: 'file' },
    { id: ID2, name: 'Thư mục con', isFolder: true, kind: 'file' },
    { id: ID3, name: 'Phiếu điểm', isFolder: false, kind: 'document' },
  ]);
  assert.deepEqual(parsePublicFolder('<html><title>x</title></html>').entries, []);
});

test('publicFolder: lists, reports private folders, and tells an empty folder from a wrong page', async (t) => {
  const calls = withFetch(t, (url) => {
    if (url.includes('id=empty')) return html('<html><div class="flip-entries"></div></html>');
    if (url.includes('id=weird')) return html('<html>Sign in to continue</html>');
    if (url.includes('id=gone')) return html('nope', 404);
    return html(FOLDER_HTML);
  });
  const d = client();
  assert.equal((await d.publicFolder(ID1, { resourceKey: '0-rk' })).entries.length, 3);
  assert.match(calls[0], /embeddedfolderview\?id=1Aaaa.*resourcekey=0-rk/);
  assert.deepEqual((await d.publicFolder('empty')).entries, []);
  await assert.rejects(d.publicFolder('weird'), /không được chia sẻ công khai/);
  await assert.rejects(d.publicFolder('gone'), (e) => e.status === 404 && /không tồn tại/.test(e.message));
});

test('publicExport builds the right URL per kind/format and detects the sign-in page', async (t) => {
  const calls = withFetch(t, (url) => (url.includes('/private/') ? html('<html>login</html>') : new Response('BIN', { headers: { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="B.xlsx"; filename*=UTF-8''${encodeURIComponent('Bảng.xlsx')}` } })));
  const d = client();
  await d.publicExport('document', 'D1', { format: 'office' });
  await d.publicExport('spreadsheet', 'S1', { format: 'pdf' });
  await d.publicExport('presentation', 'P1', { format: 'office' });
  assert.equal(calls[0], 'https://docs.google.com/document/d/D1/export?format=docx');
  assert.equal(calls[1], 'https://docs.google.com/spreadsheets/d/S1/export?format=pdf');
  assert.equal(calls[2], 'https://docs.google.com/presentation/d/P1/export/pptx');
  const probe = await d.publicExportProbe('spreadsheet', 'S1');
  assert.equal(probe.name, 'Bảng.xlsx');
  assert.equal(probe.publicKind, 'spreadsheet');
  await assert.rejects(d.publicExport('document', 'private'), /không được chia sẻ công khai/);
});

function ctxFor(task) {
  const enqueued = [];
  return {
    enqueued,
    signal: new AbortController().signal,
    progress: (b, size) => Object.assign(task, { transferred: b, ...(size !== undefined ? { size } : {}) }),
    update: (p) => Object.assign(task, p),
    enqueue: (s) => enqueued.push(...s),
  };
}
const settings = { get: (k) => ({ conflict: 'rename', verifyMd5: true, exportFormat: 'office' })[k] };

test('a public folder task creates its directory and queues each entry', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-pub-'));
  const drive = { publicFolder: async () => parsePublicFolder(FOLDER_HTML) };
  const { runners } = createRunners({ drive, settings });
  const task = { type: 'download', public: true, isFolder: true, fileId: 'F', name: 'TRẢ BÀI: SHOP?', destDir: dir, source: 'Link công khai/x' };
  const ctx = ctxFor(task);
  const r = await runners.download(task, ctx);
  assert.ok(fs.statSync(path.join(dir, 'TRẢ BÀI_ SHOP_')).isDirectory());
  assert.equal(ctx.enqueued.length, 3);
  assert.equal(ctx.enqueued[0].destDir, path.join(dir, 'TRẢ BÀI_ SHOP_'));
  assert.equal(ctx.enqueued[1].isFolder, true);
  assert.equal(ctx.enqueued[2].publicKind, 'document');
  assert.match(r.note, /2 file, 1 thư mục con/);
});

test('a public Google Doc is exported and named from the response', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-pub-'));
  const drive = {
    publicExport: async (kind, id, o) => {
      assert.equal(o.format, 'office');
      return new Response('DOCX-BYTES', { headers: { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="P.docx"; filename*=UTF-8''${encodeURIComponent('Phiếu điểm.docx')}` } });
    },
  };
  const { runners } = createRunners({ drive, settings });
  const task = { type: 'download', public: true, publicKind: 'document', fileId: ID3, name: ID3, destDir: dir };
  await runners.download(task, ctxFor(task));
  assert.equal(fs.readFileSync(path.join(dir, 'Phiếu điểm.docx'), 'utf8'), 'DOCX-BYTES');
});

const crypto = require('crypto');
const BIG = crypto.randomBytes(24 * 1024 * 1024);
const bigSettings = { get: (k) => ({ conflict: 'rename', verifyMd5: true, exportFormat: 'office', connectionsPerFile: 4 })[k] };
const headersFor = (extra = {}) => ({ 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="big.bin"; filename*=UTF-8''big.bin`, ...extra });

function publicDrive({ honourRange }) {
  const calls = [];
  return {
    calls,
    publicMedia: async (_id, { start = 0, end = null }) => {
      calls.push([start, end]);
      if (honourRange && (start > 0 || end != null)) {
        const last = end == null ? BIG.length - 1 : end;
        return new Response(BIG.subarray(start, last + 1), { status: 206, headers: headersFor({ 'content-range': `bytes ${start}-${last}/${BIG.length}` }) });
      }
      return new Response(BIG.subarray(start), { status: 200, headers: headersFor({ 'content-length': String(BIG.length - start) }) });
    },
  };
}

test('a large public file is fetched over 2 connections (Google counts each one as a download)', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-pub-'));
  const drive = publicDrive({ honourRange: true });
  const { runners } = createRunners({ drive, settings: bigSettings });
  const task = { type: 'download', public: true, fileId: 'F', name: 'F', destDir: dir };
  const r = await runners.download(task, ctxFor(task));
  assert.match(r.note, /2 kết nối/);
  assert.ok(fs.readFileSync(path.join(dir, 'big.bin')).equals(BIG));
  assert.ok(drive.calls.filter(([, e]) => e != null).length >= 2, 'ranged requests were used');
});

test('public download falls back to one stream when Google ignores Range', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-pub-'));
  const drive = publicDrive({ honourRange: false });
  const { runners } = createRunners({ drive, settings: bigSettings });
  const task = { type: 'download', public: true, fileId: 'F', name: 'F', destDir: dir };
  await runners.download(task, ctxFor(task));
  assert.equal(task.noSegments, true);
  assert.ok(fs.readFileSync(path.join(dir, 'big.bin')).equals(BIG));
});

test('a file that already exists is skipped, overwritten or kept beside the new one, as chosen', async () => {
  const drive = {
    publicProbe: async () => ({ name: 'a.jpg', size: 3 }),
    publicMedia: async () => new Response('NEW', { headers: { 'content-type': 'image/jpeg', 'content-length': '3', 'content-disposition': 'attachment; filename="a.jpg"' } }),
  };
  const { runners } = createRunners({ drive, settings });
  const run = async (conflict) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-pub-'));
    fs.writeFileSync(path.join(dir, 'a.jpg'), 'OLD');
    const task = { type: 'download', public: true, fileId: ID3, name: 'a.jpg', destDir: dir, conflict };
    const r = await runners.download(task, ctxFor(task));
    return { r, files: fs.readdirSync(dir).sort().map((f) => `${f}=${fs.readFileSync(path.join(dir, f), 'utf8')}`) };
  };
  const skip = await run('skip');
  assert.equal(skip.r.status, 'skipped');
  assert.deepEqual(skip.files, ['a.jpg=OLD']);
  assert.deepEqual((await run('overwrite')).files, ['a.jpg=NEW']);
  assert.deepEqual((await run('rename')).files, ['a (1).jpg=NEW', 'a.jpg=OLD']);
});
