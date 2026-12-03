'use strict';

// The app's own Google OAuth client ("Desktop app" type). With one present, users only click
// "Connect" and approve in their browser; nobody has to touch Google Cloud.
//
// The publisher creates it once in Google Cloud and puts the downloaded JSON file in ONE of:
//   1. src/main/oauth-client.json  (built into the exe; the file is git-ignored)
//   2. next to DriveDock.exe, named oauth-client.json or client_secret*.json (no rebuild needed)
// For installed apps Google does not treat the client secret as confidential.

const fs = require('fs');
const path = require('path');

// Only "Desktop app" clients ({ installed: ... }) may use the loopback sign-in a desktop app needs.
// A "Web application" client makes Google answer "Error 400: invalid_request".
function kindOf(json) {
  if (json && json.installed && json.installed.client_id) return 'desktop';
  if (json && json.web && json.web.client_id) return 'web';
  return null;
}

function parse(text) {
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('File không phải JSON hợp lệ.');
  }
  const kind = kindOf(json);
  if (kind === 'web') {
    throw new Error('Đây là khoá loại "Web application", Google không cho app máy tính dùng (báo lỗi 400 invalid_request). Hãy tạo client mới loại "Desktop app" rồi tải file JSON của nó.');
  }
  if (kind !== 'desktop') throw new Error('File không phải khoá OAuth của Google. Hãy tải file JSON của client loại "Desktop app".');
  return { clientId: String(json.installed.client_id), clientSecret: String(json.installed.client_secret || '') };
}

function fromFile(file) {
  try {
    return parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function candidates() {
  const out = [path.join(__dirname, 'oauth-client.json')];
  const exeDirs = [process.env.PORTABLE_EXECUTABLE_DIR, process.env.PORTABLE_EXECUTABLE_FILE && path.dirname(process.env.PORTABLE_EXECUTABLE_FILE), path.dirname(process.execPath)];
  for (const dir of [...new Set(exeDirs.filter(Boolean))]) {
    out.push(path.join(dir, 'oauth-client.json'));
    try {
      for (const name of fs.readdirSync(dir)) if (/^client_secret.*\.json$/i.test(name)) out.push(path.join(dir, name));
    } catch {}
  }
  return out;
}

function load() {
  for (const file of candidates()) {
    const c = fromFile(file);
    if (c) return c;
  }
  return { clientId: '', clientSecret: '' };
}

module.exports = load();
module.exports.load = load;
module.exports.fromFile = fromFile;
module.exports.parse = parse;
module.exports.kindOf = kindOf;
