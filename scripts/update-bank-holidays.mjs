// Refreshes the UK bank holidays bundled into Important Dates from the official gov.uk feed.
// Run by .github/workflows/bank-holidays.yml each week; it commits only when gov.uk has changed something.
import { readFileSync, writeFileSync } from 'node:fs';

const source = 'https://www.gov.uk/bank-holidays.json';
const target = new URL('../modules/important-dates/src/bank-holidays.json', import.meta.url);
const regions = ['england-and-wales', 'scotland', 'northern-ireland'];

const response = await fetch(source, { headers: { accept: 'application/json' } });
if (!response.ok) throw new Error(`gov.uk returned ${response.status}`);
const feed = await response.json();

const data = {};
for (const region of regions) {
  const events = feed?.[region]?.events;
  if (!Array.isArray(events) || events.length < 8) throw new Error(`gov.uk feed is missing ${region}`);
  data[region] = events.map(({ date, title, notes }) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || typeof title !== 'string' || !title.trim()) {
      throw new Error(`Unexpected ${region} entry ${JSON.stringify({ date, title })}`);
    }
    return [date, notes ? `${title.trim()} (${String(notes).trim().toLowerCase()})` : title.trim()];
  }).sort(([a], [b]) => a.localeCompare(b));
}

const text = `{\n${regions.map(region => `  ${JSON.stringify(region)}: [\n${
  data[region].map(entry => `    ${JSON.stringify(entry)}`).join(',\n')}\n  ]`).join(',\n')}\n}\n`;
let previous = '';
try {
  previous = readFileSync(target, 'utf8');
} catch {
  // First run.
}
if (text === previous) console.log('Bank holidays are up to date.');
else {
  writeFileSync(target, text);
  console.log(`Updated bank holidays through ${regions.map(region => data[region].at(-1)[0]).sort().at(-1)}.`);
}
