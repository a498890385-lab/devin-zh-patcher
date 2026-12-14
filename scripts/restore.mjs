import fs from 'node:fs';
import path from 'node:path';
import {
  STATE_DIR,
  MANIFEST_PATH,
  PATCHER_VERSION,
  sha256,
} from './lib.mjs';

function main() {
  if (!fs.existsSync(MANIFEST_PATH)) {
    console.log('No patch manifest found at ' + MANIFEST_PATH + ' — nothing to restore.');
    return;
  }
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const assetsDir = manifest.assetsDir;
  if (!assetsDir || !fs.existsSync(assetsDir)) {
    throw new Error('Assets directory recorded in manifest no longer exists: ' + assetsDir);
  }

  let restored = 0;
  for (const [fileName, info] of Object.entries(manifest.files || {})) {
    const target = path.join(assetsDir, fileName);
    const backup = info.backup;
    if (!fs.existsSync(backup)) {
      throw new Error('Backup missing for ' + fileName + ': ' + backup);
    }
    const backupBuf = fs.readFileSync(backup);
    const backupSha = sha256(backupBuf);
    if (backupSha !== info.originalSha) {
      throw new Error('Backup hash mismatch for ' + fileName + ' — refusing to restore a corrupted backup.');
    }
    fs.writeFileSync(target, backupBuf);
    restored++;
    console.log('Restored ' + target);
  }

  for (const chunkName of Object.keys(manifest.chunks || {})) {
    const p = path.join(assetsDir, chunkName);
    if (fs.existsSync(p)) {
      fs.unlinkSync(p);
      console.log('Removed ' + p);
    }
  }

  fs.rmSync(STATE_DIR, { recursive: true, force: true });
  console.log(`Restore complete (${restored} file(s) restored). State directory removed.`);
}

try {
  main();
} catch (err) {
  console.error('ERROR: ' + err.message);
  process.exit(1);
}
