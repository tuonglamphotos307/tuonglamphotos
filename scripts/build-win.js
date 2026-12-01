'use strict';

// Builds the Windows .exe files into dist/ with one command: npm run dist:win
//   - on Windows: Setup (installer) + Portable (single file, no install)
//   - on Linux/macOS: Portable only (the installer needs Wine there)
//
// The icon and version info are written into DriveDock.exe with `resedit` (pure JavaScript), so no
// Wine, no code-signing tools and no admin rights are needed.

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const pkg = require('../package.json');
const builder = require.resolve('electron-builder/cli.js');
const dist = path.join(root, 'dist');
const unpacked = path.join(dist, 'win-unpacked');

function builderRun(args) {
  const r = spawnSync(process.execPath, [builder, ...args, '--publish', 'never', '-c.win.signAndEditExecutable=false'], { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) {
    console.error('\nBuild failed (electron-builder exit code ' + r.status + ').');
    process.exit(r.status || 1);
  }
}

async function patchExe(exePath, icoPath, version) {
  const ResEdit = await import('resedit');
  const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath));
  const res = ResEdit.NtExecutableResource.from(exe);

  const [mainGroup] = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const ico = ResEdit.Data.IconFile.from(fs.readFileSync(icoPath));
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, mainGroup.id, mainGroup.lang, ico.icons.map((i) => i.data));

  const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0];
  const [major, minor, patch] = version.split('.').map(Number);
  vi.setFileVersion(major, minor, patch, 0, 1033);
  vi.setProductVersion(major, minor, patch, 0, 1033);
  vi.setStringValues({ lang: 1033, codepage: 1200 }, {
    FileDescription: 'DriveDock - Google Drive download/upload manager',
    ProductName: 'DriveDock',
    InternalName: 'DriveDock',
    OriginalFilename: 'DriveDock.exe',
    CompanyName: pkg.author || 'DriveDock',
    LegalCopyright: 'MIT License',
  });
  vi.outputToResourceEntries(res.entries);
  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
}

(async () => {
  fs.rmSync(dist, { recursive: true, force: true });
  console.log('1/3  Packaging the app...');
  builderRun(['--win', 'dir', '--x64']);

  console.log('2/3  Writing icon and version info into DriveDock.exe...');
  await patchExe(path.join(unpacked, 'DriveDock.exe'), path.join(root, 'build', 'icon.ico'), pkg.version);

  const targets = process.platform === 'win32' ? ['nsis', 'portable'] : ['portable'];
  console.log('3/3  Building ' + targets.join(' + ') + '...');
  builderRun(['--win', ...targets, '--x64', '--prepackaged', unpacked]);

  console.log('\nDone. Files in dist/:');
  for (const f of fs.readdirSync(dist).filter((n) => n.endsWith('.exe'))) {
    console.log('  ' + f + '  (' + (fs.statSync(path.join(dist, f)).size / 1048576).toFixed(1) + ' MB)');
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
