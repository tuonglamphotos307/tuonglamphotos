'use strict';

// Builds a plain-text report users can paste into a bug report. It never includes secrets:
// credentials are reported only as "set" / "not set", and home-directory paths are shortened.

const os = require('os');

const SECRET_KEYS = new Set(['clientId', 'clientSecret', 'apiKey']);

class ErrorLog {
  constructor(max = 30) {
    this.max = max;
    this.items = [];
  }

  add(where, err) {
    this.items.push({ at: Date.now(), where, message: (err && err.message) || String(err), code: (err && (err.code || err.reason || err.status)) || null });
    if (this.items.length > this.max) this.items.shift();
  }
}

function redact(text, home) {
  let out = String(text ?? '');
  if (home) out = out.split(home).join('~');
  // Bearer tokens, OAuth codes and API keys that might appear inside error messages
  return out
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, 'Bearer ***')
    .replace(/(access_token|refresh_token|code|key|client_secret)=([^&\s]+)/gi, '$1=***')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, 'AIza***')
    .replace(/GOCSPX-[0-9A-Za-z_-]+/g, 'GOCSPX-***');
}

function buildReport({ version, versions, settings, auth, stats, jobs, errors, now = Date.now(), home = os.homedir() }) {
  const lines = [];
  const add = (s = '') => lines.push(redact(s, home));
  add(`DriveDock ${version} · Electron ${versions.electron} · Chromium ${versions.chrome} · Node ${versions.node}`);
  add(`Hệ điều hành: ${process.platform} ${os.release()} (${os.arch()})`);
  add(`Thời điểm: ${new Date(now).toISOString()}`);
  add();
  add('[Kết nối]');
  add(`OAuth Client: ${settings.clientId ? 'đã nhập' : 'chưa nhập'} · Client secret: ${settings.clientSecret ? 'đã nhập' : 'chưa nhập'} · API key: ${settings.apiKey ? 'đã nhập' : 'chưa nhập'}`);
  add(`Đăng nhập: ${auth.loggedIn ? 'đã đăng nhập' : 'chưa đăng nhập'}`);
  add();
  add('[Cài đặt]');
  for (const [k, v] of Object.entries(settings)) if (!SECRET_KEYS.has(k)) add(`${k}: ${JSON.stringify(v)}`);
  add();
  add('[Hàng đợi]');
  add(`đang chạy ${stats.running} · chờ ${stats.queued} · lỗi ${stats.errors} · tổng ${stats.total}`);
  add();
  add(`[Lịch tự động] ${jobs.length} lịch`);
  for (const j of jobs) add(`- ${j.type} · ${j.enabled ? 'bật' : 'tắt'} · lần trước: ${j.lastResult ? (j.lastResult.ok ? 'OK' : `lỗi: ${j.lastResult.message}`) : 'chưa chạy'}`);
  add();
  add(`[Lỗi gần đây] ${errors.length}`);
  for (const e of errors) add(`${new Date(e.at).toISOString()} ${e.where} ${e.code ? `(${e.code}) ` : ''}${e.message}`);
  return lines.join('\n');
}

module.exports = { ErrorLog, buildReport, redact };
