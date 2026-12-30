#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// hindsight.mjs: the `npx hindsight-app` launcher. It holds no binary. On first run it
// installs Hindsight for the current user: it downloads the latest GitHub release's
// hindsight-setup.exe (the Inno Setup installer from tools\installer.iss), checks its
// SHA-256 against the digest GitHub publishes for the asset, and runs it silently
// (/VERYSILENT /CURRENTUSER), which puts the app in %LOCALAPPDATA%\Programs\Hindsight and
// registers it under Installed apps. A release without a setup asset (the older ones)
// falls back to downloading hindsight.exe into the install folder directly. Later runs
// start the installed copy: the app updates itself in place, so the launcher never
// downloads over an existing install unless asked to with --reinstall. Plain Node 18+,
// no dependencies.

import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const REPO = 'llampwall/hindsight';
const SETUP_ASSET = 'hindsight-setup.exe';
const EXE_ASSET = 'hindsight.exe';
const RELEASE_API = `https://api.github.com/repos/${REPO}/releases/latest`;
const USER_AGENT = 'hindsight-app-launcher';

const HELP = `Usage: npx hindsight-app [options]

Starts Hindsight. The first run installs it for this user: it downloads the latest
release's ${SETUP_ASSET} from github.com/${REPO}, checks its SHA-256 and runs the
installer silently, which puts the app in %LOCALAPPDATA%\\Programs\\Hindsight. Later
runs start the installed copy, which keeps itself up to date. A release without a
setup asset falls back to downloading ${EXE_ASSET} into the install folder.

Options:
  --no-launch   install and verify only, then print the exe's path
  --reinstall   install the latest release again over the installed copy
  --version     print the launcher's version
  --help        print this help

Environment:
  HINDSIGHT_HOME  install folder (default %LOCALAPPDATA%\\Programs\\Hindsight)`;

function launcherVersion() {
  const pkg = join(dirname(fileURLToPath(import.meta.url)), 'package.json');
  try {
    return JSON.parse(readFileSync(pkg, 'utf8')).version;
  } catch {
    return 'unknown';
  }
}

// installDir is HINDSIGHT_HOME, else the per-user folder the Inno Setup installer
// (tools\installer.iss) installs to, so the launcher and the installer never disagree
// about where the app lives.
function installDir() {
  if (process.env.HINDSIGHT_HOME) return process.env.HINDSIGHT_HOME;
  const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  return join(local, 'Programs', 'Hindsight');
}

// findAsset picks the named asset out of GitHub's release record, or undefined. Its address is
// browser_download_url, the file itself: the record's own `url` is the API's JSON about the asset.
function findAsset(release, name) {
  const a = (release.assets || []).find((x) => x.name === name);
  return a && { url: a.browser_download_url, size: a.size, digest: a.digest };
}

// latestRelease reads the latest release and finds the two assets the launcher knows.
async function latestRelease() {
  const res = await fetch(RELEASE_API, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/vnd.github+json' },
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for the latest release`);
  const release = await res.json();
  return { tag: release.tag_name, setup: findAsset(release, SETUP_ASSET), exe: findAsset(release, EXE_ASSET) };
}

// expectedSha256 reads the hex digest from the asset's `sha256:<hex>` digest field, or null.
// HINDSIGHT_LAUNCHER_TEST_DIGEST replaces the field; it exists only to test the refusal path.
function expectedSha256(digest) {
  const d = process.env.HINDSIGHT_LAUNCHER_TEST_DIGEST ?? digest;
  const m = /^sha256:([0-9a-f]{64})$/i.exec(d || '');
  return m ? m[1].toLowerCase() : null;
}

function mib(n) {
  return (n / 1048576).toFixed(1);
}

// download writes the asset to tmp while hashing it, printing progress, and returns the hex hash.
async function download(asset, tmp) {
  const res = await fetch(asset.url, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok || !res.body) throw new Error(`download answered ${res.status}`);
  const total = Number(res.headers.get('content-length')) || asset.size || 0;
  const hash = createHash('sha256');
  let done = 0;
  let lastPct = -1;
  const meter = new Transform({
    transform(chunk, _enc, cb) {
      hash.update(chunk);
      done += chunk.length;
      const pct = total ? Math.floor((done * 100) / total) : 0;
      if (pct !== lastPct) {
        lastPct = pct;
        process.stderr.write(`\r  ${mib(done)} of ${total ? mib(total) : '?'} MiB (${pct}%)`);
      }
      cb(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body), meter, createWriteStream(tmp));
  process.stderr.write('\n');
  if (asset.size && done !== asset.size) {
    throw new Error(`downloaded ${done} bytes, the release lists ${asset.size}`);
  }
  return hash.digest('hex');
}

function removeQuietly(file) {
  try {
    unlinkSync(file);
  } catch {
    // already gone
  }
}

// downloadVerified downloads the asset to tmp while hashing it, and keeps the file only
// when its SHA-256 is want; on a mismatch or a failed download the temp file is deleted.
async function downloadVerified(asset, want, tmp) {
  let got;
  try {
    got = await download(asset, tmp);
  } catch (err) {
    removeQuietly(tmp);
    throw err;
  }
  if (got !== want) {
    removeQuietly(tmp);
    throw new Error(`SHA-256 mismatch: got ${got}, the release lists ${want}; the download was deleted and not run`);
  }
  console.log(`SHA-256 verified: ${got}`);
}

// runAndWait spawns file with args and resolves with its exit code. windowsHide and not
// detached: the child must not open a console window of its own, and it stays in this
// process's job so nothing it leaves behind outlives the launcher.
function runAndWait(file, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true, stdio: 'ignore' });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (signal) reject(new Error(`${file} did not finish (killed by ${signal})`));
      else resolve(code);
    });
  });
}

// install gets the latest release into dir. A release carrying the setup asset is
// installed the way a user installs Hindsight by hand: download it, verify it, run it
// silently for the current user. Older releases carry no setup asset; those fall back to
// downloading the exe into dir directly.
async function install(dir, exe) {
  const release = await latestRelease();
  console.log(`Installing Hindsight ${release.tag} from github.com/${REPO}`);
  if (release.setup) {
    await installViaSetup(release.setup, release.tag, dir);
  } else if (release.exe) {
    await installExe(release.exe, release.tag, dir, exe);
  } else {
    throw new Error(`release ${release.tag} has no ${SETUP_ASSET} or ${EXE_ASSET} asset`);
  }
}

async function installViaSetup(asset, tag, dir) {
  const want = expectedSha256(asset.digest);
  if (!want) {
    throw new Error(`release ${tag} publishes no SHA-256 digest for ${SETUP_ASSET}; refusing to install it`);
  }
  const tmp = join(tmpdir(), `hindsight-setup-${process.pid}.exe`);
  await downloadVerified(asset, want, tmp);
  try {
    // The silent per-user install. /DIR only when HINDSIGHT_HOME overrides the folder;
    // otherwise the installer's own default is the same folder.
    const args = ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/CURRENTUSER'];
    if (process.env.HINDSIGHT_HOME) args.push(`/DIR=${dir}`);
    console.log('Running the installer...');
    const code = await runAndWait(tmp, args);
    if (code !== 0) {
      throw new Error(`the installer exited with code ${code}; Hindsight was not installed`);
    }
  } finally {
    removeQuietly(tmp);
  }
}

// installExe is the fallback for releases without a setup asset: the exe itself, into dir.
async function installExe(asset, tag, dir, exe) {
  const want = expectedSha256(asset.digest);
  if (!want) {
    throw new Error(`release ${tag} publishes no SHA-256 digest for ${EXE_ASSET}; refusing to install it`);
  }
  mkdirSync(dir, { recursive: true });
  const tmp = `${exe}.download-${process.pid}`;
  await downloadVerified(asset, want, tmp);
  try {
    renameSync(tmp, exe);
  } catch (err) {
    removeQuietly(tmp);
    if (err.code === 'EPERM' || err.code === 'EBUSY') {
      throw new Error(`could not replace ${exe}: close Hindsight and run this again`);
    }
    throw err;
  }
}

// launch starts the GUI exe so it outlives this launcher and npx returns at once.
// detached: libuv puts every non-detached Windows child in a job object that is killed when
// node exits, so without it the app would close with the launcher. The packaged exe is a GUI
// program (no console to inherit or pop) and starts its own console children with
// CREATE_NO_WINDOW (childproc_windows.go). windowsHide stays false on purpose: it starts the
// child with SW_HIDE, which Windows applies to the app's first ShowWindow, so its window would
// never appear (the app's own restart hit this, folderpick_windows.go restartChildAttr).
// cwd is the install folder so the app never mistakes the caller's folder for a source checkout
// when it picks its data folder (datadir.go).
function launch(exe, dir) {
  const child = spawn(exe, [], { cwd: dir, detached: true, stdio: 'ignore', windowsHide: false });
  child.on('error', (err) => {
    console.error(`hindsight-app: could not start ${exe}: ${err.message}`);
    process.exitCode = 1;
  });
  child.unref();
  console.log('Hindsight started.');
}

async function main(argv) {
  const known = new Set(['--no-launch', '--reinstall', '--version', '--help', '-h', '-v']);
  const unknown = argv.filter((a) => !known.has(a));
  if (unknown.length) {
    console.error(`hindsight-app: unknown option ${unknown[0]}\n\n${HELP}`);
    return 2;
  }
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(HELP);
    return 0;
  }
  if (argv.includes('--version') || argv.includes('-v')) {
    console.log(launcherVersion());
    return 0;
  }
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    console.error('Hindsight runs on Windows x64 only.');
    return 1;
  }
  const dir = installDir();
  const exe = join(dir, EXE_ASSET);
  if (argv.includes('--reinstall') || !existsSync(exe)) {
    await install(dir, exe);
  } else {
    console.log(`Using the installed Hindsight at ${exe}`);
  }
  if (argv.includes('--no-launch')) {
    console.log(exe);
    return 0;
  }
  launch(exe, dir);
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code) process.exitCode = code;
  },
  (err) => {
    console.error(`hindsight-app: ${err.message}`);
    process.exitCode = 1;
  },
);
