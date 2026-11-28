// Pulls the active ultra-lean schema tabs of the Google Sheet into data/sheet.json using `gsheets` CLI.
// Usage: node scripts/fetch.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'));
const id = config.spreadsheetId;
const activeTabs = config.activeTabs || ['Guests', 'Rooms', 'Events', 'Vendors', 'Expenses', 'Tasks', 'Notes'];

function gs(args) {
  const out = execFileSync('gsheets', args, { encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(out);
}

const info = gs(['readonly', 'info', id, '--json']);
const sheets = gs(['readonly', 'list-sheets', id, '--json']);
const sheetByTitle = new Map(sheets.map(s => [s.title.toLowerCase(), s]));

const tabs = [];
for (const title of activeTabs) {
  const s = sheetByTitle.get(title.toLowerCase());
  if (!s) { console.log(`  (missing tab: ${title})`); continue; }
  const range = `'${s.title.replace(/'/g, "''")}'!A1:Z1000`;
  const rows = gs(['readonly', 'read', id, `"${range}"`, '--json']) || [];
  tabs.push({ id: s.id, title: s.title, rows });
  console.log(`  ${s.title}: ${rows.length} rows`);
}

mkdirSync(join(root, 'data'), { recursive: true });
writeFileSync(join(root, 'data', 'sheet.json'), JSON.stringify({
  fetchedAt: new Date().toISOString(),
  title: info?.properties?.title || '',
  tabs,
}, null, 2));
console.log('Saved data/sheet.json');
