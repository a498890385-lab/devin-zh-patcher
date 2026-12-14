import { buildAll } from './lib.mjs';

try {
  const result = buildAll();
  console.log('Build complete:');
  console.log('  translation chunk:', result.files.translation);
  console.log('  review chunk:     ', result.files.review);
  console.log('  translated strings:', result.translated);
  console.log('  untranslated (fallback to English):', result.missing);
  if (result.warnings.length > 0) console.log('  warnings:', result.warnings.length);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
