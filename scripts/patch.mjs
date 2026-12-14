import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  ROOT,
  DEFAULT_ASSETS_DIR,
  ZH_TRANSLATION_FILE,
  ZH_REVIEW_FILE,
  STATE_DIR,
  BACKUP_DIR,
  MANIFEST_PATH,
  PATCHER_VERSION,
  buildAll,
  discoverEntries,
  sha256,
} from './lib.mjs';

// Matches the locale startup useEffect body in chunk-entry-host-index-*.js:
//   old: if(c)return;if(!i){to(`en`);return}...to(null)
//   new: if(!i){$s(`en`);return}...$s(null)
const GATE_RE =
  /(?:if\([A-Za-z_$][\w$]*\)return;)?if\(![A-Za-z_$][\w$]*\)\{([A-Za-z_$][\w$]*)\(`en`\);return\}[\s\S]{0,400}?\1\(null\)/g;

function parseArgs(argv) {
  let assetsDir = DEFAULT_ASSETS_DIR;
  let verify = true;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--assets' && argv[i + 1]) {
      assetsDir = argv[++i];
    } else if (argv[i] === '--no-verify') {
      verify = false;
    }
  }
  return { assetsDir: path.resolve(assetsDir), verify };
}

function patchStandalone(src) {
  if (src.includes(ZH_TRANSLATION_FILE)) {
    throw new Error('standalone entry already contains a zh locale patch; refusing to double-patch');
  }

  // 1) Append new zh chunk paths to the __vite__mapDeps array.
  const mapStart = src.indexOf('const __vite__mapDeps=');
  if (mapStart === -1) throw new Error('standalone entry: __vite__mapDeps declaration not found');
  const mfIdx = src.indexOf('m.f=[', mapStart);
  if (mfIdx === -1) throw new Error('standalone entry: mapDeps m.f array not found');
  const arrOpen = src.indexOf('[', mfIdx);
  const terminator = src.indexOf('=>i.map(i=>d[i]);', arrOpen);
  if (arrOpen === -1 || terminator === -1) throw new Error('standalone entry: mapDeps terminator not found');
  const arrClose = src.lastIndexOf(']', terminator);

  let entries;
  try {
    entries = JSON.parse('[' + src.slice(arrOpen + 1, arrClose) + ']');
  } catch (e) {
    throw new Error('standalone entry: could not parse mapDeps array: ' + e.message);
  }
  if (!Array.isArray(entries) || entries.length === 0) throw new Error('standalone entry: mapDeps array is empty');

  const runtimeIdx = entries.findIndex((e) => typeof e === 'string' && e.includes('rolldown-runtime'));
  if (runtimeIdx === -1) throw new Error('standalone entry: rolldown runtime chunk not found in mapDeps');

  const zhTransIdx = entries.length;
  const zhReviewIdx = entries.length + 1;
  const newEntries = [...entries, './' + ZH_TRANSLATION_FILE, './' + ZH_REVIEW_FILE];
  const mapPatched =
    src.slice(0, arrOpen + 1) + newEntries.map((e) => JSON.stringify(e)).join(',') + src.slice(arrClose);

  // 2) Insert the zh locale descriptor into the locale list (after the de entry).
  const enIdx = mapPatched.indexOf('{code:`en`,label:`English`}');
  if (enIdx === -1) throw new Error('standalone entry: locale list start not found');
  const deIdx = mapPatched.indexOf('{code:`de`,label:', enIdx);
  if (deIdx === -1) throw new Error('standalone entry: de locale entry not found');

  const deEntryRe =
    /^\{code:`de`,label:`[^`]*`,translation:\(\)=>([\w$]+)\(\(\)=>import\(`[^`]+`\)\.then\(e=>e\.default\),__vite__mapDeps\(\[[^\]]*\]\),import\.meta\.url\),review:\(\)=>\1\(\(\)=>import\(`[^`]+`\)\.then\(e=>e\.default\),__vite__mapDeps\(\[[^\]]*\]\),import\.meta\.url\)\}\]/;
  const deMatch = deEntryRe.exec(mapPatched.slice(deIdx));
  if (!deMatch) throw new Error('standalone entry: de locale entry format did not match expected pattern');
  const helper = deMatch[1];

  const zhEntry =
    `,{code:\`zh\`,label:\`简体中文\`,` +
    `translation:()=>${helper}(()=>import(\`./${ZH_TRANSLATION_FILE}\`).then(e=>e.default),__vite__mapDeps([${zhTransIdx},${runtimeIdx}]),import.meta.url),` +
    `review:()=>${helper}(()=>import(\`./${ZH_REVIEW_FILE}\`).then(e=>e.default),__vite__mapDeps([${zhReviewIdx},${runtimeIdx}]),import.meta.url)}`;

  const arrayCloseAt = deIdx + deMatch[0].length - 1; // the closing ']' of the locale array
  const out = mapPatched.slice(0, arrayCloseAt) + zhEntry + mapPatched.slice(arrayCloseAt);

  return {
    code: out,
    meta: { preloadHelper: helper, mapDepsCountBefore: entries.length, runtimeIdx, zhTransIdx, zhReviewIdx },
  };
}

function patchIndex(src) {
  if (/[A-Za-z_$][\w$]*\(`zh`\)/.test(src)) {
    throw new Error('index entry already contains a zh locale patch; refusing to double-patch');
  }
  const matches = [...src.matchAll(GATE_RE)];
  if (matches.length !== 1) {
    throw new Error(`index entry locale gate anchor not found exactly once (found ${matches.length})`);
  }
  const m = matches[0];
  const setter = m[1];
  const replacement = `${setter}(\`zh\`)`;
  const out = src.slice(0, m.index) + replacement + src.slice(m.index + m[0].length);
  return { code: out, meta: { setter, oldGate: m[0] } };
}

function main() {
  const { assetsDir, verify } = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(assetsDir)) {
    throw new Error(`Devin workbench assets directory not found: ${assetsDir}`);
  }

  const { standaloneEntry, indexEntry } = discoverEntries(assetsDir);
  const standalonePath = path.join(assetsDir, standaloneEntry);
  const indexPath = path.join(assetsDir, indexEntry);

  if (!fs.existsSync(standalonePath) || !fs.existsSync(indexPath)) {
    throw new Error(
      `Devin workbench entry files not found in ${assetsDir}.\n` +
        `Found standalone=${standaloneEntry}, index=${indexEntry}.\n` +
        `If Devin is installed elsewhere, pass --assets "<path to devin-webapp-host/assets>".`
    );
  }

  let existingManifest = null;
  if (fs.existsSync(MANIFEST_PATH)) {
    try {
      const m = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
      if (path.resolve(m.assetsDir).toLowerCase() === assetsDir.toLowerCase()) existingManifest = m;
    } catch {
      existingManifest = null;
    }
  }

  // Build & validate translations first (no disk changes to Devin yet).
  const build = buildAll();

  fs.mkdirSync(BACKUP_DIR, { recursive: true });

  function prepareSource(fileName, targetPath) {
    const current = fs.readFileSync(targetPath);
    const curSha = sha256(current);
    const backupPath = path.join(BACKUP_DIR, fileName);
    const prev = existingManifest?.files?.[fileName];

    if (prev && fs.existsSync(backupPath)) {
      const backup = fs.readFileSync(backupPath);
      const backupSha = sha256(backup);
      if (curSha === prev.patchedSha) {
        // Already patched by us: start again from the original backup (idempotent re-patch).
        return { source: backup.toString('utf8'), originalSha: backupSha, state: 'previously-patched' };
      }
      if (curSha === prev.originalSha) {
        return { source: current.toString('utf8'), originalSha: curSha, state: 'original' };
      }
      // The file changed outside this patcher (likely a Devin update). Back up the new version.
      console.warn(`WARN  ${fileName} changed since the last patch (Devin update?); backing up and patching the new version.`);
      fs.writeFileSync(backupPath, current);
      return { source: current.toString('utf8'), originalSha: curSha, state: 'updated' };
    }

    // First install (or a new file name after a Devin update).
    if (!fs.existsSync(backupPath)) fs.writeFileSync(backupPath, current);
    return { source: current.toString('utf8'), originalSha: curSha, state: 'first-install' };
  }

  const standaloneSrc = prepareSource(standaloneEntry, standalonePath);
  const indexSrc = prepareSource(indexEntry, indexPath);

  // Compute all patched outputs in memory before touching Devin files.
  const patchedStandalone = patchStandalone(standaloneSrc.source);
  const patchedIndex = patchIndex(indexSrc.source);

  const translationChunk = fs.readFileSync(build.files.translation);
  const reviewChunk = fs.readFileSync(build.files.review);

  // Write chunks first, then modified entries.
  for (const c of [
    { name: ZH_TRANSLATION_FILE, buf: translationChunk },
    { name: ZH_REVIEW_FILE, buf: reviewChunk },
  ]) {
    fs.writeFileSync(path.join(assetsDir, c.name), c.buf);
  }
  fs.writeFileSync(standalonePath, patchedStandalone.code, 'utf8');
  fs.writeFileSync(indexPath, patchedIndex.code, 'utf8');

  const manifest = {
    patcherVersion: PATCHER_VERSION,
    installedAt: new Date().toISOString(),
    assetsDir,
    standaloneEntry,
    indexEntry,
    translationStats: {
      sections: Object.keys(build.translation).length,
      translatedStrings: build.translated,
      untranslatedStrings: build.missing,
    },
    patchMeta: {
      standalone: patchedStandalone.meta,
      index: patchedIndex.meta,
    },
    files: {
      [standaloneEntry]: {
        originalSha: standaloneSrc.originalSha,
        patchedSha: sha256(Buffer.from(patchedStandalone.code, 'utf8')),
        backup: path.join(BACKUP_DIR, standaloneEntry),
      },
      [indexEntry]: {
        originalSha: indexSrc.originalSha,
        patchedSha: sha256(Buffer.from(patchedIndex.code, 'utf8')),
        backup: path.join(BACKUP_DIR, indexEntry),
      },
    },
    chunks: {
      [ZH_TRANSLATION_FILE]: sha256(translationChunk),
      [ZH_REVIEW_FILE]: sha256(reviewChunk),
    },
  };
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2), 'utf8');

  console.log('Patch applied to ' + assetsDir);
  console.log(`  standalone:     ${standaloneEntry}`);
  console.log(`  index:          ${indexEntry}`);
  console.log(`  state/manifest: ${MANIFEST_PATH}`);
  console.log(`  backups:        ${BACKUP_DIR}`);
  console.log(`  translated:     ${build.translated} strings in ${Object.keys(build.translation).length} sections (zh-CN with English fallback)`);

  if (verify) {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify.mjs'), '--assets', assetsDir], {
      stdio: 'inherit',
    });
    if (r.status !== 0) {
      throw new Error('Verification failed after patch! Run restore.mjs to revert.');
    }
  }
}

try {
  main();
} catch (err) {
  console.error('ERROR: ' + err.message);
  process.exit(1);
}
