import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_ASSETS_DIR,
  ZH_TRANSLATION_FILE,
  ZH_REVIEW_FILE,
  EN_I18N_PATH,
  MANIFEST_PATH,
  discoverEntries,
  parseExportMap,
  isPlainObject,
} from './lib.mjs';

const GATE_RE =
  /(?:if\([A-Za-z_$][\w$]*\)return;)?if\(![A-Za-z_$][\w$]*\)\{([A-Za-z_$][\w$]*)\(`en`\);return\}[\s\S]{0,400}?\1\(null\)/g;

function parseArgs(argv) {
  let assetsDir = DEFAULT_ASSETS_DIR;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--assets' && argv[i + 1]) assetsDir = argv[++i];
  }
  return { assetsDir: path.resolve(assetsDir) };
}

function assert(cond, msg) {
  if (!cond) throw new Error('ASSERT FAILED: ' + msg);
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function installBrowserStubs() {
  globalThis.document = {
    getElementsByTagName: () => [],
    querySelector: () => null,
    createElement: () => ({
      dataset: {},
      setAttribute() {},
      addEventListener() {},
    }),
    head: { appendChild() {} },
    documentElement: {},
  };
  globalThis.window = { dispatchEvent: () => true };
  globalThis.Event = class Event {
    constructor(type, options) {
      this.type = type;
      Object.assign(this, options || {});
      this.defaultPrevented = false;
    }
    preventDefault() {
      this.defaultPrevented = true;
    }
  };
}

function findPlainFallbackKey(zhBundle) {
  const en = JSON.parse(fs.readFileSync(EN_I18N_PATH, 'utf8'));
  function walk(node, zhNode, prefix) {
    for (const [k, v] of Object.entries(node || {})) {
      if (k.includes('.')) continue;
      const p = prefix ? `${prefix}.${k}` : k;
      if (typeof v === 'string') {
        if (isPlainObject(zhNode) && typeof zhNode[k] === 'string') continue;
        if (!v.includes('{{') && !v.includes('$t(') && v.length > 2 && v !== 'true' && v !== 'false') {
          return { path: p, en: v };
        }
      } else if (v && typeof v === 'object') {
        const r = walk(v, isPlainObject(zhNode) ? zhNode[k] : undefined, p);
        if (r) return r;
      }
    }
    return null;
  }
  for (const [sectionName, section] of Object.entries(en)) {
    if (sectionName === 'review') continue;
    const r = walk(section, isPlainObject(zhBundle) ? zhBundle[sectionName] : undefined, sectionName);
    if (r) return r;
  }
  return null;
}

function detectInternalSymbols(src) {
  const exportMap = parseExportMap(src);
  const internal = {};

  // Lazy init IIFE that sets up the locale subsystem (contains the pseudo locale marker).
  const xxxIdx = src.indexOf('code:`xxx`');
  assert(xxxIdx !== -1, 'pseudo locale marker found in standalone entry');
  const preXxx = src.slice(Math.max(0, xxxIdx - 700), xxxIdx);
  const initMatches = [...preXxx.matchAll(/function ([\w$]+)\(\)\{return\(\1=e\(\(\(\)=>\{/g)];
  assert(initMatches.length > 0, 'locale/i18n init function found');
  internal.init = initMatches[initMatches.length - 1][1];

  // i18n initialization function: function X({pseudoLocale:e=!1}={}){ ... }
  const kfMatch = src.match(/function ([\w$]+)\(\{pseudoLocale:e=!1\}=\{\}\)\{/);
  assert(kfMatch, 'i18n init function found');
  internal.i18nInit = kfMatch[1];

  // setLanguage: async function X(e){let t=++N;try{ ... changeLanguage(e) ... `applied` }
  const appliedIdx = src.indexOf('`applied`');
  assert(appliedIdx !== -1, 'setLanguage `applied` marker found');
  const preApplied = src.slice(Math.max(0, appliedIdx - 5000), appliedIdx);
  const setMatches = [...preApplied.matchAll(/async function ([\w$]+)\(e\)\{let t=\+\+\w+;try\{/g)];
  assert(setMatches.length > 0, 'setLanguage function found');
  internal.setLanguage = setMatches[setMatches.length - 1][1];

  // Locale list getter: function X(){return Y?[...Z,Q]:Z}
  const getterMatch = src.match(/function ([\w$]+)\(\)\{return ([\w$]+)\?\[\.\.\.([\w$]+),([\w$]+)\]:\3\}/);
  assert(getterMatch, 'locale list getter found');
  internal.localeList = getterMatch[1];

  // Locale validator: function X(e){return GETTER().some(t=>t.code===e)}
  const validatorRe = new RegExp(
    'function ([\\w$]+)\\(e\\)\\{return ' + escapeRe(internal.localeList) + '\\(\\)\\.some\\(t=>t\\.code===e\\)\\}'
  );
  const validatorMatch = src.match(validatorRe);
  assert(validatorMatch, 'locale validator function found');
  internal.validateLocale = validatorMatch[1];

  const external = {};
  for (const [key, name] of Object.entries(internal)) {
    const ext = exportMap.get(name);
    assert(ext, `export alias found for internal symbol ${name} (${key})`);
    external[key] = ext;
  }
  return { internal, external };
}

async function main() {
  const { assetsDir } = parseArgs(process.argv.slice(2));
  const { standaloneEntry, indexEntry } = discoverEntries(assetsDir);
  const standalonePath = path.join(assetsDir, standaloneEntry);
  const indexPath = path.join(assetsDir, indexEntry);

  for (const [name, p] of [
    [standaloneEntry, standalonePath],
    [indexEntry, indexPath],
    [ZH_TRANSLATION_FILE, path.join(assetsDir, ZH_TRANSLATION_FILE)],
    [ZH_REVIEW_FILE, path.join(assetsDir, ZH_REVIEW_FILE)],
  ]) {
    assert(fs.existsSync(p), `${name} exists`);
  }

  // 1) Static check of the forced-locale startup patch.
  const indexSrc = fs.readFileSync(indexPath, 'utf8');
  let setter = null;
  if (fs.existsSync(MANIFEST_PATH)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
      if (path.resolve(manifest.assetsDir).toLowerCase() === assetsDir.toLowerCase()) {
        setter = manifest.patchMeta?.index?.setter || null;
      }
    } catch {
      /* ignore */
    }
  }
  if (!setter) {
    const m = indexSrc.match(/([A-Za-z_$][\w$]*)\(`zh`\)/);
    assert(m, 'index entry contains a zh locale setter call');
    setter = m[1];
  }
  const zhCall = `${setter}(\`zh\`)`;
  assert(indexSrc.includes(zhCall), `index entry sets locale to zh via ${zhCall}`);
  assert([...indexSrc.matchAll(GATE_RE)].length === 0, 'index entry old/feature-gated locale switch is gone');

  // 2) Dynamic check: load the patched standalone entry as a browser-like module in Node.
  const src = fs.readFileSync(standalonePath, 'utf8');
  const symbols = detectInternalSymbols(src);
  const modUrl = pathToFileURL(standalonePath).href + '?verify=' + Date.now();
  const m = await import(modUrl);

  const initFn = m[symbols.external.init];
  const i18nInitFn = m[symbols.external.i18nInit];
  const localeListFn = m[symbols.external.localeList];
  const validateLocaleFn = m[symbols.external.validateLocale];
  const setLanguageFn = m[symbols.external.setLanguage];
  for (const [key, fn] of [
    ['init', initFn],
    ['i18nInit', i18nInitFn],
    ['localeList', localeListFn],
    ['validateLocale', validateLocaleFn],
    ['setLanguage', setLanguageFn],
  ]) {
    assert(typeof fn === 'function', `export for ${key} is a function`);
  }

  initFn();
  const inst = i18nInitFn();
  assert(inst && typeof inst.t === 'function', 'i18n instance initialized');

  const locales = localeListFn();
  assert(locales.some((l) => l.code === 'zh' && l.label === '简体中文'), 'locale list contains zh / 简体中文');
  assert(validateLocaleFn('zh') === true, 'locale validator accepts zh');

  installBrowserStubs();
  const result = await setLanguageFn('zh');
  assert(result === 'applied', `setLanguage('zh') returned "applied" (got ${result})`);

  assert(inst.language === 'zh', `i18next language is zh (got ${inst.language})`);
  assert(inst.hasResourceBundle('zh', 'translation'), 'zh translation bundle loaded');
  assert(inst.hasResourceBundle('zh', 'review'), 'zh review bundle loaded');

  const zhT = inst.getFixedT('zh', 'translation');
  assert(zhT('common.cancel') === '取消', `zh translation common.cancel = 取消 (got ${zhT('common.cancel')})`);
  assert(zhT('nav.settings') === '设置', `zh translation nav.settings = 设置 (got ${zhT('nav.settings')})`);
  assert(zhT('sidebar.newSession') === '新建会话', `zh translation sidebar.newSession = 新建会话 (got ${zhT('sidebar.newSession')})`);
  assert(zhT('settingsHub.sidebarSettings') === '设置', `zh translation settingsHub.sidebarSettings = 设置`);
  assert(zhT('transcript.typingBubble', { botName: 'Devin' }) === 'Devin 正在输入…', 'zh transcript translation loaded');

  const zhBundle = inst.getResourceBundle('zh', 'translation');
  const fallback = findPlainFallbackKey(zhBundle);
  if (fallback) {
    const got = zhT(fallback.path);
    assert(got === fallback.en, `untranslated key falls back to English (${fallback.path}): ${JSON.stringify(got)} vs ${JSON.stringify(fallback.en)}`);
    console.log(`Fallback OK: ${fallback.path} -> ${JSON.stringify(got)}`);
  } else {
    console.log('Fallback check skipped: every plain key is translated.');
  }

  console.log('Verification OK:');
  console.log(`  standalone: ${standaloneEntry}`);
  console.log(`  index:      ${indexEntry}`);
  console.log(`  locales: ${locales.map((l) => l.code).join(', ')}`);
  console.log(`  zh translation keys loaded: ${Object.keys(inst.getResourceBundle('zh', 'translation')).length} sections`);
  console.log('  common.cancel -> 取消');
  console.log('  sidebar.newSession -> 新建会话');
  console.log(`  forced startup locale gate -> zh (${zhCall})`);
}

try {
  await main();
} catch (err) {
  console.error('VERIFY ERROR: ' + (err?.stack || err));
  process.exit(1);
}
