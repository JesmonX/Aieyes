'use strict';

// The stock Electron runtime is fetched only on the first explicit desktop launch.
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const version = '44.9.1';
const hashes = {
  arm64:'ff597552c9c7b0b16c39a7fb93a346ee7148afbd372ebcf0c18415482c49fbea',
  x64:'27afc06d37b32b637d27fb20730a4ae7c2ce5a4d9351d84b9faf42f1f9dd6017',
};
const arch = process.arch;
if (process.platform !== 'darwin' || !hashes[arch]) throw new Error('Unsupported desktop platform');
const root = process.argv[2];
const runtime = path.join(root,'electron-' + version + '-' + arch);
const exe = path.join(runtime,'Electron.app/Contents/MacOS/Electron');
if (!fs.existsSync(exe)) {
  const temp = fs.mkdtempSync(path.join(root,'.install-'));
  try {
    const archive = path.join(temp,'electron.zip');
    const url = 'https://github.com/electron/electron/releases/download/v' + version + '/electron-v' + version + '-darwin-' + arch + '.zip';
    console.error('Aieyes: downloading Electron ' + version + ' for Antigravity Desktop');
    execFileSync('/usr/bin/curl',['-q','--proto','=https','-fsSL','--retry','2','--max-time','360',url,'-o',archive],{stdio:'inherit'});
    if (createHash('sha256').update(fs.readFileSync(archive)).digest('hex') !== hashes[arch]) throw new Error('Invalid Electron checksum');
    const staging = path.join(temp,'runtime');
    execFileSync('/usr/bin/ditto',['-x','-k',archive,staging]);
    if (!fs.existsSync(exe)) fs.renameSync(staging,runtime);
  } finally { fs.rmSync(temp,{recursive:true,force:true}); }
}
fs.accessSync(exe,fs.constants.X_OK);
console.log(exe);
