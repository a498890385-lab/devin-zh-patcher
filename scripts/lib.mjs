import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const PATCHER_VERSION = '1.0.0';
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = path.join(ROOT, 'data');
export const SECTIONS_DIR = path.join(DATA_DIR, 'zh-sections');
export const EN_I18N_PATH = path.join(DATA_DIR, 'en-i18n.json');
export const AUTO_CACHE_PATH = path.join(DATA_DIR, 'auto-zh-cache.json');
export const BUILD_DIR = path.join(ROOT, 'build');

export const ZH_TRANSLATION_FILE = 'chunk-zh-Bv3xK9Q2.js';
export const ZH_REVIEW_FILE = 'chunk-zh-review-B7r2W1qM.js';

export const DEFAULT_ASSETS_DIR = 'E:/Devin/resources/app/out/vs/workbench/devin-webapp-host/assets';

// Used only as a fallback when auto-discovery cannot find a unique file.
export const LEGACY_STANDALONE_ENTRY = 'chunk-entry-host-standalone-DcPYuJuW.js';
export const LEGACY_INDEX_ENTRY = 'chunk-entry-host-index-CGJzf7Z1.js';

export function discoverEntries(assetsDir) {
  const files = fs.readdirSync(assetsDir);
  const standaloneCandidates = files.filter((f) => /^chunk-entry-host-standalone-.*\.js$/.test(f));
  const indexCandidates = files.filter((f) => /^chunk-entry-host-index-.*\.js$/.test(f));

  let indexEntry = null;
  const indexJsPath = path.resolve(assetsDir, '..', 'index.js');
  if (fs.existsSync(indexJsPath)) {
    const indexJs = fs.readFileSync(indexJsPath, 'utf8');
    const m = indexJs.match(/\.\/assets\/(chunk-entry-host-index-[^"'`\s]+\.js)/);
    if (m && indexCandidates.includes(m[1])) indexEntry = m[1];
  }
  if (!indexEntry && indexCandidates.length > 0) {
    indexEntry = indexCandidates
      .map((f) => ({ f, mtime: fs.statSync(path.join(assetsDir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)[0].f;
  }
  if (!indexEntry && indexCandidates.length === 0) indexEntry = LEGACY_INDEX_ENTRY;

  let standaloneEntry = null;
  if (indexEntry && fs.existsSync(path.join(assetsDir, indexEntry))) {
    const idxSrc = fs.readFileSync(path.join(assetsDir, indexEntry), 'utf8');
    const m = idxSrc.match(/chunk-entry-host-standalone-[A-Za-z0-9_-]+\.js/);
    if (m && standaloneCandidates.includes(m[0])) standaloneEntry = m[0];
  }
  if (!standaloneEntry && standaloneCandidates.length > 0) {
    standaloneEntry = standaloneCandidates
      .map((f) => ({ f, mtime: fs.statSync(path.join(assetsDir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)[0].f;
  }
  if (!standaloneEntry && standaloneCandidates.length === 0) standaloneEntry = LEGACY_STANDALONE_ENTRY;

  return { indexEntry, standaloneEntry, indexCandidates, standaloneCandidates };
}

export function parseExportMap(src) {
  const i = src.lastIndexOf('export{');
  if (i === -1) throw new Error('export block not found');
  const end = src.indexOf('}', i);
  const block = src.slice(i + 'export{'.length, end);
  const map = new Map();
  for (const raw of block.split(',')) {
    const entry = raw.trim();
    if (!entry) continue;
    const m = entry.match(/^([\w$]+)\s+as\s+([\w$]+)$/);
    if (m) map.set(m[1], m[2]);
    else map.set(entry, entry);
  }
  return map;
}

export const STATE_DIR = path.join(process.env.LOCALAPPDATA || path.join(ROOT, '.state'), 'DevinZhPatch');
export const BACKUP_DIR = path.join(STATE_DIR, 'backup');
export const MANIFEST_PATH = path.join(STATE_DIR, 'manifest.json');

export function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function loadSections() {
  const files = fs.readdirSync(SECTIONS_DIR).filter((f) => f.endsWith('.json')).sort();
  const sections = {};
  for (const file of files) {
    const name = file.slice(0, -'.json'.length);
    sections[name] = readJson(path.join(SECTIONS_DIR, file));
  }
  return sections;
}

function placeholders(str) {
  const out = new Set();
  for (const m of str.matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)) {
    // Normalize i18next format options such as "{{paths, list}}" -> "paths"
    out.add(m[1].split(',')[0].trim());
  }
  return out;
}

function tags(str) {
  const out = new Set();
  for (const m of str.matchAll(/<\s*\/?\s*([A-Za-z][A-Za-z0-9-]*)[^>]*>/g)) out.add(m[1]);
  return out;
}

function sameSet(a, b) {
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

export function checkTranslationPair(en, zh) {
  const errors = [];
  if (typeof zh !== 'string' || zh.trim() === '') {
    errors.push('empty translation');
    return errors;
  }
  if (typeof en !== 'string') return errors;
  const ep = placeholders(en);
  const zp = placeholders(zh);
  if (!sameSet(zp, ep)) {
    errors.push(`placeholder mismatch: en={${[...ep].join(',')}} zh={${[...zp].join(',')}}`);
  }
  const et = tags(en);
  const zt = tags(zh);
  if (!sameSet(zt, et)) {
    errors.push(`tag mismatch: en={${[...et].join(',')}} zh={${[...zt].join(',')}}`);
  }
  return errors;
}

export function loadAutoCache() {
  if (!fs.existsSync(AUTO_CACHE_PATH)) return {};
  try {
    const obj = readJson(AUTO_CACHE_PATH);
    return isPlainObject(obj) ? obj : {};
  } catch {
    return {};
  }
}

function collectManualTranslations(section, enNode, out) {
  if (!isPlainObject(section)) return;
  for (const [k, zv] of Object.entries(section)) {
    const ev = isPlainObject(enNode) ? enNode[k] : undefined;
    if (typeof zv === 'string') {
      if (typeof ev !== 'string') continue;
      if (zv.trim() === '') continue;
      if (placeholders(ev).size !== placeholders(zv).size) continue;
      if (!sameSet(placeholders(ev), placeholders(zv))) continue;
      if (out.has(ev) && out.get(ev) !== zv) out.set(ev, null); // ambiguous -> don't reuse globally
      else if (!out.has(ev)) out.set(ev, zv);
    } else if (isPlainObject(zv)) {
      collectManualTranslations(zv, isPlainObject(ev) ? ev : {}, out);
    }
  }
}

function buildMergedSection(enNode, manualNode, resolve) {
  if (!isPlainObject(enNode)) return {};
  const out = {};
  for (const [k, ev] of Object.entries(enNode)) {
    if (typeof ev === 'string') {
      let zv = isPlainObject(manualNode) && typeof manualNode[k] === 'string' ? manualNode[k] : undefined;
      if (zv === undefined) zv = resolve(ev);
      if (typeof zv === 'string' && zv.trim() !== '') out[k] = zv;
    } else if (isPlainObject(ev)) {
      const child = buildMergedSection(ev, isPlainObject(manualNode) ? manualNode[k] : undefined, resolve);
      if (Object.keys(child).length > 0) out[k] = child;
    }
  }
  return out;
}

function countMergedSection(enNode, mergedNode) {
  let translated = 0;
  let missing = 0;
  if (!isPlainObject(enNode)) return { translated, missing };
  for (const [k, ev] of Object.entries(enNode)) {
    if (typeof ev === 'string') {
      if (isPlainObject(mergedNode) && typeof mergedNode[k] === 'string' && mergedNode[k].trim() !== '') translated++;
      else missing++;
    } else if (isPlainObject(ev)) {
      const r = countMergedSection(ev, isPlainObject(mergedNode) ? mergedNode[k] : undefined);
      translated += r.translated;
      missing += r.missing;
    }
  }
  return { translated, missing };
}

export function validateSection(sectionName, en, zh) {
  const errors = [];
  const warnings = [];
  let translated = 0;
  let missing = 0;

  if (!isPlainObject(zh)) {
    return { errors: [`section "${sectionName}" is not an object`], warnings, translated, missing };
  }

  function walk(zhNode, enNode, keyPath) {
    for (const [k, zv] of Object.entries(zhNode)) {
      const p = keyPath ? `${keyPath}.${k}` : k;
      const ev = isPlainObject(enNode) ? enNode[k] : undefined;
      if (ev === undefined) {
        errors.push(`unknown key: ${sectionName}.${p}`);
        continue;
      }
      if (typeof zv === 'string') {
        if (typeof ev !== 'string') {
          errors.push(`expected object at ${sectionName}.${p}, got string`);
          continue;
        }
        if (zv.trim() === '') {
          errors.push(`empty translation: ${sectionName}.${p}`);
          continue;
        }
        const zp = placeholders(zv);
        const ep = placeholders(ev);
        if (!sameSet(zp, ep)) {
          errors.push(`placeholder mismatch at ${sectionName}.${p}: en={${[...ep].join(',')}} zh={${[...zp].join(',')}}`);
        }
        const zt = tags(zv);
        const et = tags(ev);
        if (!sameSet(zt, et)) {
          // Some strings legitimately replace markup tags (e.g. <n> kept, but a link tag omitted).
          warnings.push(`tag mismatch at ${sectionName}.${p}: en={${[...et].join(',')}} zh={${[...zt].join(',')}}`);
        }
        translated++;
      } else if (isPlainObject(zv)) {
        if (!isPlainObject(ev)) {
          errors.push(`expected string at ${sectionName}.${p}, got object`);
          continue;
        }
        walk(zv, ev, p);
      } else {
        errors.push(`unsupported value at ${sectionName}.${p}: ${typeof zv}`);
      }
    }
  }

  walk(zh, isPlainObject(en) ? en : {}, '');

  function countMissing(enNode, zhNode) {
    for (const [k, ev] of Object.entries(enNode)) {
      const zv = isPlainObject(zhNode) ? zhNode[k] : undefined;
      if (typeof ev === 'string') {
        if (typeof zv !== 'string') missing++;
      } else if (isPlainObject(ev)) {
        countMissing(ev, isPlainObject(zv) ? zv : {});
      }
    }
  }
  countMissing(isPlainObject(en) ? en : {}, zh);

  return { errors, warnings, translated, missing };
}

export function buildAll({ quiet = false } = {}) {
  const enAll = readJson(EN_I18N_PATH);
  const sections = loadSections();
  const translation = {};

  let totalTranslated = 0;
  let totalMissing = 0;
  const allErrors = [];
  const allWarnings = [];

  // First validate all manually maintained sections.
  for (const [name, zh] of Object.entries(sections)) {
    if (name === 'review') continue;
    const en = enAll[name];
    if (!en) {
      allErrors.push(`unknown section file: ${name}.json`);
      continue;
    }
    const res = validateSection(name, en, zh);
    allErrors.push(...res.errors);
    allWarnings.push(...res.warnings);
  }
  if (allErrors.length > 0) {
    if (!quiet) {
      for (const e of allErrors) console.error('ERROR ' + e);
    }
    const err = new Error(`translation validation failed with ${allErrors.length} error(s)`);
    err.validationErrors = allErrors;
    throw err;
  }

  // Translation memory from manual sections (unambiguous source -> target only).
  const manualTm = new Map();
  for (const [name, zh] of Object.entries(sections)) {
    if (name === 'review' || !enAll[name]) continue;
    collectManualTranslations(zh, enAll[name], manualTm);
  }

  // Auto-translated cache (source string -> target string), validated before use.
  const autoCache = loadAutoCache();
  const autoValid = new Map();
  let autoSkippedInvalid = 0;
  for (const [src, dst] of Object.entries(autoCache)) {
    if (typeof src !== 'string' || typeof dst !== 'string') continue;
    if (checkTranslationPair(src, dst).length > 0) {
      autoSkippedInvalid++;
      continue;
    }
    autoValid.set(src, dst);
  }

  const resolve = (src) => {
    if (manualTm.has(src)) {
      const v = manualTm.get(src);
      if (typeof v === 'string' && v.trim() !== '') return v;
    }
    if (autoValid.has(src)) return autoValid.get(src);
    return undefined;
  };

  for (const [name, en] of Object.entries(enAll)) {
    if (name === 'review') continue;
    const manual = sections[name];
    const merged = buildMergedSection(en, manual, resolve);
    if (Object.keys(merged).length > 0) translation[name] = merged;
    const c = countMergedSection(en, merged);
    totalTranslated += c.translated;
    totalMissing += c.missing;
  }

  const review = isPlainObject(sections.review) ? sections.review : {};

  if (!quiet) {
    for (const w of allWarnings) console.warn('WARN  ' + w);
    const sectionsCount = Object.keys(translation).length;
    console.log(
      `Validated ${sectionsCount} translation sections: ${totalTranslated} translated strings, ${totalMissing} untranslated (English fallback). ` +
        `Auto cache: ${autoValid.size} entries${autoSkippedInvalid ? `, ${autoSkippedInvalid} invalid skipped` : ''}.`
    );
  }

  fs.mkdirSync(BUILD_DIR, { recursive: true });
  const translationJs = `export default ${JSON.stringify(translation)};\n`;
  const reviewJs = `export default ${JSON.stringify(review)};\n`;
  fs.writeFileSync(path.join(BUILD_DIR, ZH_TRANSLATION_FILE), translationJs, 'utf8');
  fs.writeFileSync(path.join(BUILD_DIR, ZH_REVIEW_FILE), reviewJs, 'utf8');

  return {
    translation,
    review,
    translated: totalTranslated,
    missing: totalMissing,
    autoCacheSize: autoValid.size,
    warnings: allWarnings,
    files: {
      translation: path.join(BUILD_DIR, ZH_TRANSLATION_FILE),
      review: path.join(BUILD_DIR, ZH_REVIEW_FILE),
    },
  };
}

export function filesEqual(a, b) {
  if (!fs.existsSync(a) || !fs.existsSync(b)) return false;
  const sa = fs.statSync(a);
  const sb = fs.statSync(b);
  if (sa.size !== sb.size) return false;
  return sha256(fs.readFileSync(a)) === sha256(fs.readFileSync(b));
}
