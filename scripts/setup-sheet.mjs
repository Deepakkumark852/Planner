// Safely adds planning tabs with headers and dropdowns to the Google Sheet.
// Never modifies existing tabs (Train, Hosur, Bus).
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

const TABS = [
  {
    title: 'Return',
    headers: ['Sl No', 'Passenger Name', 'Count', 'Mode', 'Date', 'From', 'To', 'Age', 'Gender', 'Train / Vehicle', 'PNR / Seat', 'Notes'],
    validations: { D: 'Train,Van,Bus,Car,Flight', I: 'Male,Female' },
  },
  {
    title: 'Events',
    headers: ['Date', 'Time', 'Event (English)', 'Event (Tamil)', 'Location', 'Dress Code', 'Coordinator', 'Status', 'Notes'],
    validations: { H: 'Planned,Confirmed,Done' },
  },
  {
    title: 'Rooms',
    headers: ['Hotel / Lodge', 'Room No', 'Room Type', 'Floor / Lift', 'Beds', 'Assigned To', 'Guests Count', 'Check-in', 'Check-out', 'Elder Friendly', 'Status', 'Contact / Notes'],
    validations: {
      C: 'AC Double,AC Triple,AC Family,Non-AC Double,Mandapam Room,Suite',
      D: 'Ground Floor,Lift Available,1st Floor,2nd Floor+',
      J: 'Yes,No',
      K: 'To Book,Booked,Checked In',
    },
  },
  {
    title: 'Vendors',
    headers: ['Category', 'Vendor Name', 'Contact Person', 'Phone', 'Quote (INR)', 'Advance Paid (INR)', 'Balance Due (INR)', 'Due Date', 'Status', 'Notes'],
    validations: {
      A: 'Mandapam,Catering,Decor & Flowers,Photo & Video,Nadaswaram / Music,Vadhyar,Makeup / Draping,Travels / Cabs,Hotels,Other',
      I: 'Shortlisted,Booked,Advance Paid,Fully Paid',
    },
  },
  {
    title: 'Budget',
    headers: ['Category', 'Item / Description', 'Estimated (INR)', 'Actual (INR)', 'Paid (INR)', 'Paid By', 'Payment Mode', 'Date', 'Notes'],
    validations: {
      A: 'Mandapam,Catering,Travel,Accommodation,Decor & Flowers,Photo & Video,Music / Vadhyar,Apparel & Gold,Thamboolam & Gifts,Cash Envelopes / Tips,Misc',
      G: 'UPI,Bank Transfer,Cash,Card',
    },
  },
  {
    title: 'Checklist',
    headers: ['Timeline', 'Area', 'Task', 'Owner', 'Due Date', 'Priority', 'Status', 'Notes'],
    validations: {
      A: '60 Days Before,30 Days Before,14 Days Before,7 Days Before,1 Day Before,Wedding Day,Post Wedding',
      B: 'Transport,Rooms,Hall & Stage,Catering,Rituals & Seer,Vendors,Guests & Invites,General',
      F: 'High,Medium,Low',
      G: 'Pending,In Progress,Done',
    },
  },
  {
    title: 'Catering',
    headers: ['Date', 'Meal', 'Time', 'Expected Guests', 'Panthi Capacity', 'Menu Highlights', 'Dietary / Elder Notes', 'Coordinator', 'Status'],
    validations: { I: 'Planned,Confirmed,Done' },
  },
  {
    title: 'Supplies',
    headers: ['Category', 'Item', 'Quantity', 'Bring From', 'Assigned To', 'Status', 'Notes'],
    validations: {
      A: 'Pooja / Vadhyar,Seer Varisai,Thamboolam / Gifts,Garlands & Flowers,Apparel,Invitations,General',
      D: 'Chennai,Buy in Madurai,Vendor Provided',
      F: 'To Buy,Ordered,Bought,Packed',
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

  const endCol = String.fromCharCode(64 + tab.headers.length);
  const rowStr = tab.headers.map(h => h.replace(/,/g, '\\,')).join(',');
  gs(['mutate', 'write', id, `"${tab.title}!A1:${endCol}1"`, `"${rowStr}"`]);

  if (sheetId != null) {
    gs(['mutate', 'format', id, '--sheet-id', String(sheetId), '--start-row', '0', '--end-row', '1', '--start-col', '0', '--end-col', String(tab.headers.length), '--bold', '--bg-color', '#7a1031', '--fg-color', '#ffffff']);
    gs(['mutate', 'freeze', id, '--sheet-id', String(sheetId), '--rows', '1']);
  }

  for (const [col, values] of Object.entries(tab.validations || {})) {
    gs(['mutate', 'data-validation', id, '--range', `"${tab.title}!${col}2:${col}200"`, '--values', `"${values}"`, '--strict=false']);
  }
}

console.log('Done setting up planning tabs.');

