'use strict';

// Run the installed Hub UI and language server in a separate Electron process.
// Keep the installed app, updates and protocol registration independent.
const {app} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const [resources, profile, version] = process.argv.slice(2);
const dist = path.join(resources,'app.asar','dist');
const endpoint = process.env.CLOUD_CODE_URL;
delete process.env.CLOUD_CODE_URL;
if (!/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{64}$/.test(endpoint)) throw new Error('Invalid AGY endpoint');
fs.mkdirSync(profile,{recursive:true,mode:0o700});
// The app's IDE migration wizard also reads os.homedir(), independently of
// Electron's userData path. Keep its entire home separate from the installed app.
const home = process.env.AIEYES_AGY_HOST_HOME || path.join(profile,'home');
fs.mkdirSync(home,{recursive:true,mode:0o700});
const gemini = path.join(home,'.gemini');
delete process.env.AIEYES_AGY_HOST_HOME;
process.env.HOME = home;
app.setPath('home',home);
app.setName('Antigravity Aieyes');
if (version) app.setVersion(version);
app.setPath('userData',profile);
app.setPath('sessionData',profile);
app.setAppLogsPath(path.join(profile,'logs'));
process.env.CODEIUM_LANGUAGE_SERVER_BIN = path.join(resources,'bin','language_server');
const defaults = require(path.join(dist,'lsDefaults.js'));
const paths = require(path.join(dist,'paths.js'));
const args = defaults.baseLsArgs;
defaults.baseLsArgs = opts => {
  const flags = args(opts);
  const index = flags.indexOf('--cloud_code_endpoint');
  if (index === -1 || flags[index+1] !== 'https://daily-cloudcode-pa.googleapis.com') {
    throw new Error('Unsupported Antigravity desktop endpoint');
  }
  flags[index+1] = endpoint;
  return [...flags, '--gemini_dir',gemini,'--config_dir','aieyes-hub-config'];
};
paths.getAppDataDirName = () => 'antigravity-aieyes';
paths.getAppDataDir = () => path.join(gemini,paths.getAppDataDirName());
paths.getSettingsPbPath = () => path.join(gemini,'aieyes-hub-config','config.json');
require(path.join(dist,'updater.js')).initAutoUpdater = () => {};
require(path.join(dist,'main.js'));
