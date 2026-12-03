'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fromFile } = require('../src/main/oauth-client');

test('reads the client from the JSON file Google gives for a Desktop app', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-oc-'));
  const file = path.join(dir, 'client_secret_x.json');
  fs.writeFileSync(file, JSON.stringify({ installed: { client_id: 'abc.apps.googleusercontent.com', client_secret: 'GOCSPX-1' } }));
  assert.deepEqual(fromFile(file), { clientId: 'abc.apps.googleusercontent.com', clientSecret: 'GOCSPX-1' });
  fs.writeFileSync(file, '{"foo":1}');
  assert.equal(fromFile(file), null);
  assert.equal(fromFile(path.join(dir, 'missing.json')), null);
});

test('a "Web application" client is refused with a clear message (Google answers 400 invalid_request)', () => {
  const { parse } = require('../src/main/oauth-client');
  assert.throws(() => parse(JSON.stringify({ web: { client_id: 'w.apps.googleusercontent.com', client_secret: 's' } })), /Desktop app/);
  assert.throws(() => parse('{"foo":1}'), /Desktop app/);
  assert.deepEqual(parse(JSON.stringify({ installed: { client_id: 'd', client_secret: 's' } })), { clientId: 'd', clientSecret: 's' });
});
