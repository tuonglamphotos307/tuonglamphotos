'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ErrorLog, buildReport, redact } = require('../src/main/diagnostics');

test('redacts tokens, keys and the home directory', () => {
  const out = redact('GET https://x/y?access_token=ya29.abc&key=AIzaSyA1234567890123456789012 failed; Bearer ya29.zzz; /home/lam/Downloads; GOCSPX-abcDEF_12', '/home/lam');
  assert.ok(!/ya29|AIzaSy|GOCSPX-abc|\/home\/lam/.test(out), out);
  assert.match(out, /~\/Downloads/);
});

test('report never contains credentials and keeps the useful facts', () => {
  const settings = { clientId: 'SECRET-ID.apps.googleusercontent.com', clientSecret: 'GOCSPX-supersecret', apiKey: 'AIzaSyA1234567890123456789012', concurrency: 3, conflict: 'rename' };
  const log = new ErrorLog(2);
  log.add('drive:list', Object.assign(new Error('Không tìm thấy file'), { status: 404 }));
  log.add('queue', new Error('a'));
  log.add('queue', new Error('b'));
  const report = buildReport({
    version: '0.1.0',
    versions: { electron: '44', chrome: '140', node: '22' },
    settings,
    auth: { loggedIn: true },
    stats: { running: 1, queued: 2, errors: 0, total: 3 },
    jobs: [{ type: 'sync', enabled: true, lastResult: { ok: false, message: 'Hết dung lượng' } }],
    errors: log.items,
    home: '/home/lam',
  });
  assert.ok(!/SECRET-ID|supersecret|AIzaSy/.test(report));
  assert.match(report, /OAuth Client: đã nhập/);
  assert.match(report, /concurrency: 3/);
  assert.match(report, /lần trước: lỗi: Hết dung lượng/);
  assert.equal(log.items.length, 2, 'ring buffer keeps the newest');
  assert.ok(!/Không tìm thấy file/.test(report));
});
