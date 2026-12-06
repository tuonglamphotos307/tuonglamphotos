'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { TransferQueue } = require('../src/main/queue');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await wait(10);
  }
  throw new Error('timeout');
}

// A runner that "transfers" until aborted or until the test releases it.
function controllable() {
  const gates = new Map();
  const runner = (task, ctx) =>
    new Promise((resolve, reject) => {
      gates.set(task.name, resolve);
      ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason));
      ctx.progress(1, 10);
    });
  return { runner, gates };
}

test('respects concurrency and runs in order', async () => {
  const { runner, gates } = controllable();
  const q = new TransferQueue({ runners: { download: runner }, getConcurrency: () => 2 });
  q.add(['a', 'b', 'c'].map((name) => ({ type: 'download', name })));
  await until(() => gates.size === 2);
  assert.deepEqual([...gates.keys()], ['a', 'b']);
  gates.get('a')();
  await until(() => gates.has('c'));
  const byName = Object.fromEntries([...q.tasks.values()].map((t) => [t.name, t.status]));
  assert.equal(byName.a, 'done');
  assert.equal(byName.c, 'running');
  q.cancel('all');
});

test('pause, resume and cancel', async () => {
  const { runner, gates } = controllable();
  const canceled = [];
  const q = new TransferQueue({ runners: { download: runner }, hooks: { onCancel: (t) => canceled.push(t.name) }, getConcurrency: () => 1 });
  const [a] = q.add([{ type: 'download', name: 'a' }]);
  await until(() => gates.has('a'));
  q.pause([a.id]);
  await until(() => q.tasks.get(a.id).status === 'paused' && !q.live.size);
  gates.clear();
  q.resume([a.id]);
  await until(() => gates.has('a'));
  assert.equal(q.tasks.get(a.id).status, 'running');
  q.cancel([a.id]);
  await until(() => canceled.includes('a'));
  assert.equal(q.tasks.get(a.id).status, 'canceled');
});

test('retries retryable errors, fails others', async () => {
  let calls = 0;
  const q = new TransferQueue({
    runners: {
      download: async (task) => {
        calls++;
        if (task.name === 'flaky' && calls < 2) throw Object.assign(new Error('reset'), { retryable: true });
        if (task.name === 'bad') throw new Error('nope');
      },
    },
    getConcurrency: () => 1,
  });
  const [flaky, bad] = q.add([{ type: 'download', name: 'flaky' }, { type: 'download', name: 'bad' }]);
  await until(() => q.tasks.get(flaky.id).status === 'done', 6000);
  await until(() => q.tasks.get(bad.id).status === 'error');
  assert.equal(q.tasks.get(bad.id).error, 'nope');
});

test('children are enqueued right after their folder', async () => {
  const order = [];
  const q = new TransferQueue({
    runners: {
      download: async (task, ctx) => {
        order.push(task.name);
        if (task.name === 'folder') ctx.enqueue([{ type: 'download', name: 'child1' }, { type: 'download', name: 'child2' }]);
      },
    },
    getConcurrency: () => 1,
  });
  q.add([{ type: 'download', name: 'folder' }, { type: 'download', name: 'later' }]);
  await until(() => order.length === 4);
  assert.deepEqual(order, ['folder', 'child1', 'child2', 'later']);
});

test('persists and restores unfinished tasks as paused', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-q-'));
  const file = path.join(dir, 'queue.json');
  const { runner, gates } = controllable();
  const q = new TransferQueue({ file, runners: { download: runner } });
  q.add([{ type: 'download', name: 'a' }]);
  await until(() => gates.has('a'));
  q.shutdown();
  const q2 = new TransferQueue({ file, runners: { download: runner } });
  assert.equal([...q2.tasks.values()][0].status, 'paused');
  const q3 = new TransferQueue({ file, runners: { download: runner }, getAutoResume: () => true });
  assert.equal([...q3.tasks.values()][0].status, 'queued');
});

test('time window gate: nothing starts outside it, running work stops and resumes when it opens', async () => {
  const { runner, gates } = controllable();
  let open = false;
  const q = new TransferQueue({ runners: { download: runner }, getConcurrency: () => 2, gate: () => open });
  const events = [];
  q.on('update', (u) => events.push(u.stats.gated));
  q.add([{ type: 'download', name: 'a' }, { type: 'download', name: 'b' }]);
  await wait(60);
  assert.equal(gates.size, 0, 'closed window starts nothing');
  assert.equal(q.stats().gated, true);

  open = true;
  q._schedule();
  await until(() => gates.size === 2);
  open = false;
  q._schedule();
  await until(() => [...q.tasks.values()].every((t) => t.status === 'queued') && !q.live.size);
  await until(() => events.includes(true));
  gates.clear();
  open = true;
  q._schedule();
  await until(() => gates.size === 2);
  q.cancel('all');
});

test('stats report paused items so the UI can offer to resume them', async () => {
  const { runner, gates } = controllable();
  const q = new TransferQueue({ runners: { download: runner }, getConcurrency: () => 1 });
  const [a] = q.add([{ type: 'download', name: 'a' }]);
  await until(() => gates.has('a'));
  q.pause([a.id]);
  await until(() => q.stats().paused === 1 && q.stats().running === 0);
  q.resume([a.id]);
  await until(() => q.stats().running === 1 && q.stats().paused === 0);
  q.cancel('all');
});

test('with resume-on-start, unfinished tasks come back queued instead of paused', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-q-'));
  const file = path.join(dir, 'queue.json');
  const { runner, gates } = controllable();
  const q = new TransferQueue({ file, runners: { download: runner } });
  q.add([{ type: 'download', name: 'a' }, { type: 'download', name: 'b' }]);
  await until(() => gates.has('a'));
  q.shutdown();
  const again = new TransferQueue({ file, runners: { download: runner }, getAutoResume: () => true });
  assert.deepEqual([...again.tasks.values()].map((t) => t.status).sort(), ['queued', 'queued']);
});

test('remove drops any task, including a running or stuck one, and cleans up its partial file', async () => {
  const { runner, gates } = controllable();
  const canceled = [];
  const q = new TransferQueue({ runners: { download: runner }, hooks: { onCancel: (t) => canceled.push(t.name) }, getConcurrency: () => 1 });
  const [a, b] = q.add([{ type: 'download', name: 'a' }, { type: 'download', name: 'b' }]);
  await until(() => gates.has('a'));
  q.pause([b.id]);
  q.remove('all');
  await until(() => canceled.includes('a') && canceled.includes('b') && !q.live.size);
  assert.equal(q.tasks.size, 0);
  assert.deepEqual(q.snapshot().tasks, []);
  await wait(50);
  assert.equal(gates.size, 1, 'nothing new starts after the list is cleared');
});

test('when Google rate limits, the task waits and retries later instead of failing', async () => {
  let calls = 0;
  const q = new TransferQueue({
    runners: {
      download: async () => {
        calls++;
        if (calls === 1) throw Object.assign(new Error('Google tạm giới hạn lượt tải'), { cooldown: true });
      },
    },
    getConcurrency: () => 1,
  });
  const [a] = q.add([{ type: 'download', name: 'a' }]);
  await until(() => q.tasks.get(a.id).cooldowns === 1);
  const t = q.tasks.get(a.id);
  assert.equal(t.status, 'queued');
  assert.match(t.note, /tự tải tiếp lúc \d\d:\d\d/);
  assert.ok(t.notBefore - Date.now() > 4 * 60_000, 'waits minutes, not seconds');
  t.notBefore = 0; // skip the wait
  q._schedule();
  await until(() => q.tasks.get(a.id).status === 'done');
  q.cancel('all');
});

test('files found inside a folder keep the folder task\'s "file already exists" choice', async () => {
  const seen = {};
  const q = new TransferQueue({
    runners: {
      download: async (task, ctx) => {
        seen[task.name] = task.conflict;
        if (task.name === 'folder') ctx.enqueue([{ type: 'download', name: 'child' }]);
      },
    },
    getConcurrency: () => 1,
  });
  q.add([{ type: 'download', name: 'folder', conflict: 'overwrite' }]);
  await until(() => 'child' in seen);
  assert.equal(seen.child, 'overwrite');
});
