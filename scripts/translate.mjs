// Bulk machine-translation helper for the remaining Devin UI strings.
// Uses a local Ollama model to translate unique English source strings into
// Simplified Chinese, stores results in data/auto-zh-cache.json, and lets
// scripts/lib.mjs merge them into the generated zh language chunk.
import fs from 'node:fs';
import {
  EN_I18N_PATH,
  AUTO_CACHE_PATH,
  readJson,
  isPlainObject,
  loadSections,
  loadAutoCache,
  checkTranslationPair,
} from './lib.mjs';

const DEFAULT_SERVER = 'http://127.0.0.1:11435';
const DEFAULT_MODEL = 'qwen3.5-4b:latest';

const PRIORITY_SECTIONS = [
  'settings', 'settingsPages', 'automations', 'bots', 'worklog', 'codeScan',
  'boards', 'billing', 'analyticsRevamp', 'securityRedTeaming', 'workspace',
  'oncall', 'admin', 'enterprise', 'jira', 'readiness', 'progress', 'apps',
  'onboarding', 'consumption', 'scopedTriggers', 'usageAnalytics',
  'rolePermissions', 'notificationInbox', 'auth', 'ds', 'pluginMarketplace',
  'knowledge', 'compliance', 'gitPermissions', 'adminJobs', 'search',
  'integrations', 'mcpMarketplace', 'resourceCollections', 'skillsCoach',
  'billingTagsUi', 'environmentsSettings', 'userGroups', 'inbox', 'email',
  'notifications', 'home', 'homeCustomization', 'projects', 'wiki',
  'agentProfiles', 'customizeMcp', 'securityFindings', 'security',
  'agents', 'metrics', 'enterpriseNetworking', 'adminGovernance',
];

function parseArgs(argv) {
  const opts = {
    server: DEFAULT_SERVER,
    model: DEFAULT_MODEL,
    batchSize: 50,
    maxChars: 3200,
    maxLen: 0,
    sections: null,
    limit: 0,
    minutes: 0,
    dryRun: false,
    retries: 2,
    timeoutSec: 240,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--server') opts.server = next();
    else if (a === '--model') opts.model = next();
    else if (a === '--batch-size') opts.batchSize = Math.max(1, parseInt(next(), 10));
    else if (a === '--max-chars') opts.maxChars = Math.max(200, parseInt(next(), 10));
    else if (a === '--max-len') opts.maxLen = parseInt(next(), 10);
    else if (a === '--section') opts.sections = new Set(next().split(',').map((s) => s.trim()).filter(Boolean));
    else if (a === '--limit') opts.limit = parseInt(next(), 10);
    else if (a === '--minutes') opts.minutes = parseFloat(next());
    else if (a === '--retries') opts.retries = Math.max(0, parseInt(next(), 10));
    else if (a === '--timeout') opts.timeoutSec = Math.max(10, parseInt(next(), 10));
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--help' || a === '-h') {
      console.log(`Usage: node scripts/translate.mjs [options]
  --server <url>       Ollama server (default ${DEFAULT_SERVER})
  --model <name>       model name (default ${DEFAULT_MODEL})
  --batch-size <n>     max strings per request (default 50)
  --max-chars <n>      max source chars per request (default 3200)
  --max-len <n>        only strings with length <= n
  --section a,b        only these sections
  --limit <n>          stop after n newly translated strings this run
  --minutes <n>        stop after n minutes (graceful, after current batch)
  --retries <n>        retries per failed batch/string (default 2)
  --dry-run            print queue stats only`);
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  return opts;
}

function collectManualTm(enAll, manualSections) {
  const tm = new Map();
  function walk(zhNode, enNode) {
    if (!isPlainObject(zhNode)) return;
    for (const [k, zv] of Object.entries(zhNode)) {
      const ev = isPlainObject(enNode) ? enNode[k] : undefined;
      if (typeof zv === 'string' && typeof ev === 'string') {
        if (zv.trim() === '') continue;
        if (checkTranslationPair(ev, zv).some((e) => e.startsWith('placeholder'))) continue;
        if (tm.has(ev) && tm.get(ev) !== zv) tm.set(ev, null);
        else if (!tm.has(ev)) tm.set(ev, zv);
      } else if (isPlainObject(zv) && isPlainObject(ev)) {
        walk(zv, ev);
      }
    }
  }
  for (const [name, zh] of Object.entries(manualSections)) {
    if (name === 'review' || !enAll[name]) continue;
    walk(zh, enAll[name]);
  }
  return tm;
}

function collectSources(enAll) {
  const map = new Map(); // source -> { sections:Set, count }
  function walk(node, section, out) {
    for (const [, v] of Object.entries(node || {})) {
      if (typeof v === 'string') {
        let e = out.get(v);
        if (!e) {
          e = { sections: new Set(), count: 0 };
          out.set(v, e);
        }
        e.sections.add(section);
        e.count++;
      } else if (isPlainObject(v)) {
        walk(v, section, out);
      }
    }
  }
  for (const [name, section] of Object.entries(enAll)) {
    if (name === 'review') continue;
    walk(section, name, map);
  }
  return map;
}

function normalizeZh(s) {
  if (!s || !/[一-鿿]/.test(s)) return s;
  const parts = s.split(/(\{\{[^}]*\}\}|<[^>]*>|`[^`]*`|\$t\([^)]*\))/g);
  for (let i = 0; i < parts.length; i += 2) {
    let t = parts[i];
    if (!t) continue;
    t = t.replace(/([一-鿿])([A-Za-z0-9])/g, '$1 $2');
    t = t.replace(/([A-Za-z0-9])([一-鿿])/g, '$1 $2');
    t = t.replace(/[ \t]{2,}/g, ' ');
    parts[i] = t;
  }
  return parts.join('');
}

function extractJsonArray(content) {
  let t = String(content || '').trim();
  t = t.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const first = t.indexOf('[');
  const last = t.lastIndexOf(']');
  if (first !== -1 && last > first) {
    try {
      const arr = JSON.parse(t.slice(first, last + 1));
      if (Array.isArray(arr)) return arr;
    } catch {
      /* fall through */
    }
  }
  const arr = JSON.parse(t);
  if (!Array.isArray(arr)) throw new Error('model output is not a JSON array');
  return arr;
}

const IDENTITY_ALLOW = new Set(
  [
    'Devin', 'Devin AI', 'GitHub', 'GitLab', 'Bitbucket', 'Slack', 'Jira', 'Linear', 'Notion',
    'Sentry', 'PagerDuty', 'Okta', 'Azure', 'Google', 'Microsoft', 'Teams', 'Discord', 'Figma',
    'Datadog', 'New Relic', 'Grafana', 'Prometheus', 'Kubernetes', 'Docker', 'Terraform', 'AWS',
    'GCP', 'OpenAI', 'Anthropic', 'Claude', 'ChatGPT', 'Gemini', 'xAI', 'MCP', 'ACU', 'ACUs',
    'API', 'APIs', 'CLI', 'JSON', 'YAML', 'SQL', 'HTML', 'CSS', 'URL', 'URLs', 'URI', 'HTTP',
    'HTTPS', 'SSH', 'SAML', 'SSO', 'SCIM', 'CVE', 'CWE', 'CVSS', 'SARIF', 'LICENSE', 'README',
    'Markdown', 'Cursor', 'VS Code', 'JetBrains', 'IntelliJ', 'PyCharm', 'WebStorm', 'GoLand',
    'Rust', 'Python', 'JavaScript', 'TypeScript', 'Node.js', 'React', 'Go', 'Java', 'C++', 'C#',
    'PHP', 'Ruby', 'Bash', 'Zsh', 'PowerShell', 'Linux', 'macOS', 'Windows', 'Ubuntu', 'Debian',
    'Android', 'iOS', 'Stripe', 'Salesforce', 'Zendesk', 'HubSpot', 'Confluence', 'Trello',
    'Asana', 'Monday', 'Dropbox', 'Box', 'OneDrive', 'SharePoint', 'Segment', 'Amplitude',
    'Mixpanel', 'PostHog', 'Snowflake', 'BigQuery', 'Redshift', 'Databricks', 'Kafka',
    'RabbitMQ', 'Redis', 'Postgres', 'PostgreSQL', 'MySQL', 'MongoDB', 'Elasticsearch', 'S3', 'RDS',
    'EKS', 'ECS', 'EC2', 'IAM', 'VPC', 'CDN', 'DNS', 'VPN', 'TLS', 'SSL', 'OAuth', 'OpenID', 'JWT',
    'Webhook', 'Webhooks', 'Zapier', 'Temporal', 'Vercel', 'Netlify', 'Cloudflare', 'Nginx', 'Apache',
    'Safari', 'Firefox', 'Chrome', 'Edge', 'Chromium', 'Electron', 'Homebrew', 'npm', 'pnpm', 'yarn',
    'pip', 'uv', 'Cargo', 'Maven', 'Gradle', 'Turbo', 'Vite', 'Webpack', 'Rollup', 'Rolldown', 'Bun',
    'Deno', 'WASM', 'GraphQL', 'gRPC', 'REST', 'SOAP', 'WebSocket', 'Cron', 'TOML', 'INI', 'CSV',
    'PDF', 'PNG', 'JPG', 'SVG', 'GIF', 'MP4', 'ZIP', 'TAR', 'GZ', 'LOG', 'ENV', 'TODO', 'FIXME',
    'OK', 'ID', 'IDs', 'CPU', 'GPU', 'RAM', 'OS', 'UI', 'UX', 'QA', 'CI', 'CD', 'CI/CD', 'DevOps',
    'SRE', 'SLA', 'SLO', 'OKR', 'KPI', 'PII', 'GDPR', 'SOC 2', 'HIPAA', 'ISO 27001', 'RBAC', 'ABAC',
    'MFA', '2FA', 'TOTP', 'SMS', 'OTP', 'LDAP', 'AD', 'GPT', 'LLM', 'LLMs', 'AI', 'A11y', 'CVE',
    'SAML', 'PAT', 'PATs', 'OAuth', 'TXT', 'USD', 'APP', 'OR', 'MC', 'XXL', 'ms', 'acme',
  ].map((s) => s.toLowerCase())
);

function isAllowedIdentity(src, zh) {
  if (src.trim() !== zh.trim()) return false;
  const s = src.trim();
  if (s.length <= 2) return true; // single letters / short codes
  if (IDENTITY_ALLOW.has(s.toLowerCase())) return true;
  if (/^[A-Z0-9_.+/#&()\- ]+$/.test(s)) return true; // all-caps acronyms / codes
  if (/^[a-z0-9_.-]+$/.test(s)) return true; // lowercase identifiers / slugs
  if (/^[^\s]+\.(?:js|ts|tsx|jsx|json|md|yml|yaml|txt|py|go|rs|sh|exe|dll|zip|png|jpg|svg|pdf)$/i.test(s)) return true;
  return false;
}

function validatePair(src, zh) {
  // Keep exact-tag and placeholder validation, but accept model decisions to keep
  // proper names/brands unchanged. Untranslated common words are reviewed later.
  return checkTranslationPair(src, zh);
}

function buildPrompt(texts) {
  return (
    'You are a professional software UI localization translator. Translate the JSON array of English UI strings below into natural, concise Simplified Chinese for a desktop developer tool interface.\n' +
    'Rules:\n' +
    '- Translate EVERY string into Chinese, including single words. Leave a word in English ONLY if it is a product/brand name, technical acronym, code token, or file format.\n' +
    '- Return ONLY a valid JSON array of translated strings, UTF-8, same length and same order as the input.\n' +
    '- Preserve every {{placeholder}}, <tag>, HTML attribute, $t(...), URL, file path, code span, backslash escape and newline exactly.\n' +
    '- Keep product/technology names unchanged (Devin, GitHub, GitLab, Slack, Jira, Linear, Notion, MCP, ACU, PR, API, CLI, ChatGPT, Claude, Markdown, JSON, YAML, SQL, etc.).\n' +
    '- Use concise, natural Simplified Chinese UI wording. UI terms: Session = 会话, Workspace = 工作区, Repository = 仓库, Automation = 自动化, Trigger = 触发器, Integration = 集成, Settings = 设置.\n' +
    '- Do not add explanations or markdown fences.\n' +
    '/no_think\n' +
    'Input JSON:\n' +
    JSON.stringify(texts)
  );
}

async function chat(opts, texts, stricter = false) {
  let prompt = buildPrompt(texts);
  if (stricter) {
    prompt += '\nIMPORTANT: Do not leave English UI words untranslated. Double-check that every {{placeholder}} and <tag> appears exactly as in the input and the array length matches.';
  }
  const body = {
    model: opts.model,
    messages: [{ role: 'user', content: prompt }],
    stream: false,
    think: false,
    keep_alive: '30m',
    options: { temperature: 0, top_p: 0.9, num_predict: Math.min(8192, 300 + texts.join('').length * 2), num_ctx: 8192 },
  };
  let lastErr;
  for (let attempt = 0; attempt <= opts.retries; attempt++) {
    try {
      const res = await fetch(opts.server + '/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(opts.timeoutSec * 1000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const json = await res.json();
      const content = json?.message?.content;
      if (!content) throw new Error('empty model response');
      const arr = extractJsonArray(content);
      if (arr.length !== texts.length) throw new Error(`expected ${texts.length} items, got ${arr.length}`);
      if (!arr.every((x) => typeof x === 'string')) throw new Error('non-string item in output');
      return arr.map((x) => normalizeZh(x));
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('request failed');
}

function saveCache(cache) {
  const ordered = {};
  for (const k of Object.keys(cache).sort()) ordered[k] = cache[k];
  const tmp = AUTO_CACHE_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(ordered, null, 1), 'utf8');
  try {
    fs.renameSync(tmp, AUTO_CACHE_PATH);
  } catch {
    fs.copyFileSync(tmp, AUTO_CACHE_PATH);
    fs.unlinkSync(tmp);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function translateValidated(opts, pairs, cache, strictOnce = true) {
  // pairs: [{ src }], returns { ok: [[src, zh]...], failed: [src...] }
  let texts = pairs.map((p) => p.src);
  try {
    const out = await chat(opts, texts);
    const ok = [];
    const bad = [];
    for (let i = 0; i < pairs.length; i++) {
      const src = pairs[i].src;
      let zh = out[i].trim();
      const errs = validatePair(src, zh);
      if (!errs.length) ok.push([src, zh]);
      else bad.push({ src, zh, errs });
    }
    const failed = [];
    for (const b of bad) {
      const r = await translateSingle(opts, b.src, cache);
      if (r !== null) ok.push([b.src, r]);
      else failed.push(b.src);
    }
    return { ok, failed };
  } catch (err) {
    if (texts.length === 1) {
      const r = await translateSingle(opts, texts[0], cache);
      return { ok: r !== null ? [[texts[0], r]] : [], failed: r !== null ? [] : [texts[0]] };
    }
    // Split batch and retry halves.
    const mid = Math.floor(texts.length / 2);
    const left = await translateValidated(opts, pairs.slice(0, mid), cache, false);
    const right = await translateValidated(opts, pairs.slice(mid), cache, false);
    return { ok: [...left.ok, ...right.ok], failed: [...left.failed, ...right.failed] };
  }
}

async function translateSingle(opts, src, cache) {
  const singleOpts = { ...opts, retries: Math.max(2, opts.retries + 1), timeoutSec: Math.max(120, opts.timeoutSec) };
  for (let i = 0; i < 2; i++) {
    try {
      const out = await chat(singleOpts, [src], true);
      const zh = out[0].trim();
      if (!validatePair(src, zh).length) return zh;
    } catch {
      /* retry */
    }
  }
  console.warn('  FAILED:', JSON.stringify(src).slice(0, 160));
  return null;
}

function formatDuration(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '?';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  if (m >= 60) return `${Math.floor(m / 60)}h${m % 60}m`;
  return `${m}m${String(s).padStart(2, '0')}s`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const enAll = readJson(EN_I18N_PATH);
  const manualSections = loadSections();
  const manualTm = collectManualTm(enAll, manualSections);
  const cache = loadAutoCache();

  // Remove invalid cached entries so they can be retried.
  let invalidRemoved = 0;
  for (const [src, zh] of Object.entries(cache)) {
    if (typeof zh !== 'string' || validatePair(src, zh).length > 0) {
      delete cache[src];
      invalidRemoved++;
    }
  }

  const sourceMap = collectSources(enAll);
  const sectionCounts = new Map();
  for (const [, info] of sourceMap) {
    for (const s of info.sections) sectionCounts.set(s, (sectionCounts.get(s) || 0) + 1);
  }
  const priorityIndex = new Map(PRIORITY_SECTIONS.map((s, i) => [s, i]));
  const remainingSections = [...sectionCounts.keys()]
    .filter((s) => !priorityIndex.has(s))
    .sort((a, b) => sectionCounts.get(b) - sectionCounts.get(a) || a.localeCompare(b));
  remainingSections.forEach((s, i) => priorityIndex.set(s, PRIORITY_SECTIONS.length + i));

  const queue = [];
  let skippedNoLetters = 0;
  let skippedManual = 0;
  let skippedCached = 0;
  let skippedFilter = 0;
  for (const [src, info] of sourceMap) {
    if (!/[A-Za-z]/.test(src)) {
      skippedNoLetters++;
      continue;
    }
    if (manualTm.has(src) && typeof manualTm.get(src) === 'string') {
      skippedManual++;
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(cache, src)) {
      skippedCached++;
      continue;
    }
    if (opts.maxLen > 0 && src.length > opts.maxLen) {
      skippedFilter++;
      continue;
    }
    if (opts.sections) {
      let hit = false;
      for (const s of info.sections) if (opts.sections.has(s)) hit = true;
      if (!hit) {
        skippedFilter++;
        continue;
      }
    }
    const rank = Math.min(...[...info.sections].map((s) => priorityIndex.get(s) ?? 99999));
    const len = src.length;
    const bucket = len <= 24 ? 1 : len <= 48 ? 2 : len <= 80 ? 3 : len <= 160 ? 4 : 5;
    queue.push({ src, len, bucket, rank, sections: info.sections });
  }
  queue.sort((a, b) => a.bucket - b.bucket || a.len - b.len || a.rank - b.rank || a.src.localeCompare(b.src));

  const totalUnique = sourceMap.size;
  const doneCached = Object.keys(cache).length;
  console.log(`Unique English strings (non-review): ${totalUnique}`);
  console.log(
    `Already covered: ${skippedManual} manual TM, ${skippedCached} auto cache; skipped ${skippedNoLetters} no-letter strings, ${skippedFilter} by filters; invalid cache removed: ${invalidRemoved}`
  );
  console.log(`Queue: ${queue.length} strings (${queue.filter((q) => q.len <= 80).length} <=80 chars, ${queue.filter((q) => q.len <= 160).length} <=160 chars)`);
  console.log(`Model: ${opts.model} @ ${opts.server}; batch=${opts.batchSize}, maxChars=${opts.maxChars}`);

  if (opts.dryRun) {
    const top = new Map();
    for (const q of queue) {
      const s = [...q.sections][0];
      top.set(s, (top.get(s) || 0) + 1);
    }
    console.log('Top queue sections:', [...top.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([s, n]) => `${s}:${n}`).join(', '));
    return;
  }

  if (queue.length === 0) {
    console.log('Nothing to translate. Run node scripts/build.mjs to rebuild.');
    return;
  }

  const startedAt = Date.now();
  const deadline = opts.minutes > 0 ? startedAt + opts.minutes * 60000 : Infinity;
  let newTranslated = 0;
  let failedCount = 0;
  let batchNo = 0;
  let idx = 0;

  while (idx < queue.length) {
    if (Date.now() >= deadline) {
      console.log(`Time limit reached (${opts.minutes} min); stopping gracefully.`);
      break;
    }
    if (opts.limit > 0 && newTranslated >= opts.limit) {
      console.log(`String limit reached (${opts.limit}); stopping.`);
      break;
    }
    // Build a batch with bounded item count and source char count.
    const batch = [];
    let chars = 0;
    while (idx < queue.length && batch.length < opts.batchSize) {
      const q = queue[idx];
      const add = q.len + 4;
      if (batch.length > 0 && chars + add > opts.maxChars) break;
      batch.push(q);
      chars += add;
      idx++;
    }
    batchNo++;
    const t0 = Date.now();
    const { ok, failed } = await translateValidated(opts, batch, cache);
    for (const [src, zh] of ok) {
      cache[src] = zh;
      newTranslated++;
    }
    failedCount += failed.length;
    saveCache(cache);
    const dt = (Date.now() - t0) / 1000;
    const elapsed = (Date.now() - startedAt) / 1000;
    const rate = newTranslated / Math.max(elapsed, 0.001);
    const remaining = queue.length - idx;
    const eta = rate > 0 ? remaining / rate : NaN;
    console.log(
      `batch ${batchNo}: ${ok.length}/${batch.length} ok${failed.length ? `, ${failed.length} failed` : ''} in ${dt.toFixed(1)}s | total +${newTranslated} | cache=${Object.keys(cache).length} | ${rate.toFixed(1)} str/s | remaining queue=${remaining} | eta ${formatDuration(eta)}`
    );
    if (failed.length) await sleep(300);
  }

  const elapsed = (Date.now() - startedAt) / 1000;
  console.log(
    `Done: +${newTranslated} new translations in ${formatDuration(elapsed)} (${failedCount} failed, ${batchNo} batches). Auto cache now has ${Object.keys(cache).length} entries.`
  );
  console.log('Next: node scripts/build.mjs && node scripts/patch.mjs');
}

main().catch((err) => {
  console.error('TRANSLATE ERROR:', err?.stack || err);
  process.exit(1);
});
