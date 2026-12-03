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

function fromFile(file) {
  try {
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    const c = json.installed || json.web || json;
    if (c && c.client_id) return { clientId: String(c.client_id), clientSecret: String(c.client_secret || '') };
  } catch {}
  return null;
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
