// Safely creates any missing tabs of the normalized 7-tab wedding schema
// (Guests, Rooms, Events, Vendors, Expenses, Tasks, Notes) with headers,
// formatting, frozen header rows, dropdowns, and live Sheet formulas.
// Never modifies existing tabs.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { spreadsheetId: id } = JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'));

function gs(args, json = false) {
  const out = execFileSync('gsheets', args, { encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 16 * 1024 * 1024 });
  return json ? JSON.parse(out) : out;
}

const colLetter = n => {
  let s = '';
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
  return s;
};

const TABS = [
  {
    title: 'Guests',
    headers: ['ID', 'Name', 'Count', 'Age', 'Gender', 'Phone', 'ID Proof', 'ID Number', 'Side', 'Relation', 'Priority', 'Onward Mode', 'Onward Date', 'From', 'Berth', 'Onward PNR', 'Return Mode', 'Return Date', 'Return To', 'Return PNR', 'Stay', 'Room', 'Notes'],
    validations: {
      E: 'Male,Female',
      I: 'Bride,Groom,Common',
      K: 'VIP,Close Family,Family,Friend,General',
      L: 'Train,Bus,Van,Road,Car,Flight,Own,Local',
      O: 'Lower,Middle,Upper,Side Lower,Side Upper,No Preference',
      Q: 'Train,Bus,Van,Road,Car,Flight,Own',
      U: 'Needs Room,Room Assigned,Own Stay,Not Staying',
    },
  },
  {
    title: 'Rooms',
    headers: ['Hotel', 'Room No', 'Room Type', 'Floor', 'Beds', 'Check-in', 'Check-out', 'Elder Friendly', 'Status', 'Notes', 'Assigned Guests (Auto)', 'Occupancy (Auto)'],
    validations: {
      C: 'AC Double,AC Triple,AC Family,Non-AC Double,Mandapam Room,Suite',
      D: 'Ground Floor,Lift Available,1st Floor,2nd Floor+',
      H: 'Yes,No',
      I: 'To Book,Booked,Checked In',
    },
    formulas: row => ({
      K: `=IF(A${row}="","",IFERROR(TEXTJOIN(", ",TRUE,FILTER(Guests!$B$2:$B,LOWER(TRIM(Guests!$V$2:$V))=LOWER(TRIM(A${row}&IF(B${row}="",""," #"&B${row}))))),""))`,
      L: `=IF(A${row}="","",SUMIFS(Guests!$C$2:$C,Guests!$V$2:$V,TRIM(A${row}&IF(B${row}="",""," #"&B${row}))))`,
    }),
  },
  {
    title: 'Events',
    headers: ['Type', 'Date', 'Time', 'Name (English)', 'Name (Tamil)', 'Location', 'Dress / Menu', 'Expected Guests', 'Panthi Size', 'Coordinator', 'Status', 'Notes'],
    validations: {
      A: 'Ceremony,Meal',
      K: 'Planned,Confirmed,Done',
    },
  },
  {
    title: 'Vendors',
    headers: ['Category', 'Vendor Name', 'Contact Person', 'Phone', 'Quote (INR)', 'Due Date', 'Status', 'Notes', 'Paid (Auto)', 'Balance (Auto)'],
    validations: {
      A: 'Mandapam,Catering,Decor & Flowers,Photo & Video,Nadaswaram / Music,Vadhyar,Makeup / Draping,Travels / Cabs,Hotels,Other',
      G: 'Shortlisted,Booked,Advance Paid,Fully Paid',
    },
    formulas: row => ({
      I: `=IF(B${row}="","",SUMIFS(Expenses!$F$2:$F,Expenses!$C$2:$C,B${row}))`,
      J: `=IF(B${row}="","",MAX(0,N(E${row})-N(I${row})))`,
    }),
  },
  {
    title: 'Expenses',
    headers: ['Date', 'Category', 'Vendor', 'Item / Description', 'Estimated (INR)', 'Paid (INR)', 'Paid By', 'Mode', 'Notes'],
    validations: {
      B: 'Mandapam,Catering,Travel,Accommodation,Decor & Flowers,Photo & Video,Music / Vadhyar,Apparel & Gold,Thamboolam & Gifts,Cash Envelopes / Tips,Misc',
      H: 'UPI,Bank Transfer,Cash,Card',
    },
  },
  {
    title: 'Tasks',
    headers: ['Kind', 'Timeline', 'Category', 'Item / Task', 'Quantity', 'Source', 'Owner', 'Due Date', 'Priority', 'Status', 'Notes'],
    validations: {
      A: 'Task,Purchase',
      B: '60 Days Before,30 Days Before,14 Days Before,7 Days Before,1 Day Before,Wedding Day,Post Wedding',
      F: 'Chennai,Buy in Madurai,Vendor Provided',
      I: 'High,Medium,Low',
      J: 'Pending,In Progress,Done,To Buy,Ordered,Bought,Packed',
    },
  },
  {
    title: 'Notes',
    headers: ['Date / Time', 'Author', 'Category', 'Title', 'Message', 'Pinned', 'Status'],
    validations: {
      C: 'General,Urgent Issue,Decision,Travel,Rooms,Vendors,Rituals,Reminder',
      F: 'Yes,No',
      G: 'Open,Resolved',
    },
  },
];

const existing = new Set(gs(['readonly', 'list-sheets', id, '--json'], true).map(s => s.title));

for (const tab of TABS) {
  if (existing.has(tab.title)) {
    console.log(`Skipping "${tab.title}" (already exists)`);
    continue;
  }
  console.log(`Adding tab "${tab.title}"...`);
  gs(['mutate', 'add-sheet', id, '--title', `"${tab.title}"`]);
  const sheets = gs(['readonly', 'list-sheets', id, '--json'], true);
  const sheetId = sheets.find(s => s.title === tab.title)?.id;

  const endCol = colLetter(tab.headers.length);
  const rowStr = tab.headers.map(h => h.replace(/,/g, '\\,')).join(',');
  gs(['mutate', 'write', id, `"${tab.title}!A1:${endCol}1"`, `"${rowStr}"`]);

  if (sheetId != null) {
    gs(['mutate', 'format', id, '--sheet-id', String(sheetId), '--start-row', '0', '--end-row', '1', '--start-col', '0', '--end-col', String(tab.headers.length), '--bold', '--bg-color', '#7a1031', '--fg-color', '#ffffff']);
    gs(['mutate', 'freeze', id, '--sheet-id', String(sheetId), '--rows', '1']);
  }

  for (const [col, values] of Object.entries(tab.validations || {})) {
    gs(['mutate', 'data-validation', id, '--range', `"${tab.title}!${col}2:${col}200"`, '--values', `"${values}"`, '--strict=false']);
  }

  if (tab.formulas) {
    for (let r = 2; r <= 60; r++) {
      const f = tab.formulas(r);
      for (const [col, expr] of Object.entries(f)) {
        gs(['mutate', 'write', id, `"${tab.title}!${col}${r}"`, `"${expr.replace(/"/g, '\\"')}"`]);
      }
    }
  }
}

console.log('Done setting up normalized wedding tabs.');
