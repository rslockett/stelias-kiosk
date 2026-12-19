/* ============================================================================
   signup.test.js — the rules a sign-up has to obey in the Sheet
   ----------------------------------------------------------------------------
   Code.gs runs inside Google, where nothing can reach it to check it. These
   checks load it here instead, against a stand-in Sheet that behaves the way
   the real one does, so the part that decides *where a name lands* can be
   exercised without a parishioner being the one to discover it is wrong.

       node tests/signup.test.js

   Run it after changing anything in sheet/Code.gs, and remember that passing
   here is not deployed: Apps Script serves the version you last pushed with
   Deploy -> Manage deployments -> pencil -> New version.
   ========================================================================== */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

/** A stand-in for one tab: rows in, rows out, 1-based ranges like the real one. */
function FakeSheet(rows) {
  this.rows = rows.map(r => r.slice());
  this.appends = 0;
  this.writes = 0;
}
FakeSheet.prototype.getDataRange = function () {
  const rows = this.rows;
  return { getValues: () => rows.map(r => r.slice()) };
};
FakeSheet.prototype.getRange = function (row, col, numRows, numCols) {
  const self = this;
  return {
    getValues: () => {
      const out = [];
      for (let r = 0; r < numRows; r++) {
        const src = self.rows[row - 1 + r] || [];
        out.push(src.slice(col - 1, col - 1 + numCols));
      }
      return out;
    },
    setValues: values => {
      self.writes++;
      values.forEach((vals, r) => {
        const target = row - 1 + r;
        while (self.rows.length <= target) self.rows.push([]);
        vals.forEach((v, c) => { self.rows[target][col - 1 + c] = v; });
      });
    },
  };
};
FakeSheet.prototype.appendRow = function (row) {
  this.appends++;
  this.rows.push(row.slice());
};

function load(sheetsByName) {
  const sandbox = {
    SpreadsheetApp: { getActive: () => ({ getSheetByName: n => sheetsByName[n] || null }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ContentService: {
      createTextOutput: t => ({ setMimeType: () => ({ text: t }) }),
      MimeType: { JSON: 'json' },
    },
    Utilities: { formatDate: (d) => String(d) },
    console: console,
  };
  sandbox.global = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'sheet', 'Code.gs'), 'utf8'),
                  sandbox, { filename: 'Code.gs' });
  return sandbox;
}

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed++; console.log('  \u2713 ' + name); }
  catch (err) { failures.push(name); console.log('  \u2717 ' + name + '\n      ' + err.message); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'expected true'); }

const HEADERS = ['Date', 'Name', 'Signed Up At'];

/** Sign somebody up against a tab holding `rows`, and hand back the tab. */
function signUp(rows, date, name) {
  const sheet = new FakeSheet([HEADERS].concat(rows));
  const sandbox = load({ 'Holy Bread': sheet });
  const out = sandbox.handleSignup({ type: 'bread', date: date, name: name });
  return { sheet: sheet, reply: JSON.parse(out.text) };
}

/** What the kiosk and the sign-up page would show, by their own rules: skip
 *  the empty names, and let the last row for a date win. */
function shownFor(sheet, date) {
  let name = null;
  sheet.rows.slice(1).forEach(r => {
    if (String(r[0]).trim() !== date) return;
    if (String(r[1] || '').trim() === '') return;
    name = String(r[1]).trim();
  });
  return name;
}

console.log('\nSign-up checks\n');

test('an open Sunday takes the first person to ask for it', () => {
  const r = signUp([], '2027-01-10', 'Jessica Slockett');
  assert(r.reply.ok === true, 'the sign-up was refused: ' + r.reply.error);
  assert(shownFor(r.sheet, '2027-01-10') === 'Jessica Slockett',
    'the screens would not show her');
});

test('a Sunday somebody already has is refused', () => {
  const r = signUp([['2027-01-10', 'Jessica Slockett', '2026-12-17T18:58:56.434Z']],
                   '2027-01-10', 'Somebody Else');
  assert(r.reply.ok === false, 'a taken Sunday was handed out twice');
  assert(shownFor(r.sheet, '2027-01-10') === 'Jessica Slockett', 'the first name was overwritten');
});

/*
 * The one that bit: a name rubbed out by hand leaves the row behind, holding
 * its date and nobody. The next person to sign up used to be appended at the
 * bottom, so the tab carried two rows for one Sunday -- the blank one first.
 * The screens were right, because they skip the blank; the person who opened
 * the tab to check was the one misled.
 */
test('a name rubbed out by hand frees the Sunday', () => {
  const r = signUp([['2027-01-10', '', '']], '2027-01-10', 'Jessica Slockett');
  assert(r.reply.ok === true, 'the freed Sunday was refused: ' + r.reply.error);
  assert(shownFor(r.sheet, '2027-01-10') === 'Jessica Slockett', 'the screens would not show her');
});

test('taking a freed Sunday fills its row instead of adding a second one', () => {
  const r = signUp([['2027-01-10', '', '']], '2027-01-10', 'Jessica Slockett');
  const forThatDay = r.sheet.rows.slice(1).filter(row => String(row[0]).trim() === '2027-01-10');
  assert(forThatDay.length === 1,
    'the tab now holds ' + forThatDay.length + ' rows for one Sunday; open it to ' +
    'check who has January 10th and the first row you find is blank');
  assert(r.sheet.appends === 0, 'a row was appended when one was standing empty');
  assert(String(forThatDay[0][2]).trim() !== '', 'the row was filled without a timestamp');
});

test('a stale timestamp left behind by hand is replaced, not kept', () => {
  const r = signUp([['2026-10-04', '', '2026-09-10T15:58:43.705Z']], '2026-10-04', 'Gail Dickinson');
  const row = r.sheet.rows.slice(1).find(x => String(x[0]).trim() === '2026-10-04');
  assert(row[1] === 'Gail Dickinson', 'the name did not land in the freed row');
  assert(String(row[2]).indexOf('2026-09-10') === -1,
    'the previous signer\u2019s timestamp is still sitting beside the new name');
});

/*
 * Order is not guaranteed: the tab is in the order people signed up, not in
 * date order, so an empty row for a date can sit above a filled one for the
 * same date. Stopping at the first empty row would hand out a Sunday that is
 * already spoken for.
 */
test('an empty row above a taken one does not hand the Sunday out twice', () => {
  const r = signUp([['2027-01-10', '', ''],
                    ['2027-01-03', 'Taylor Matchok', '2026-12-13T16:37:41.856Z'],
                    ['2027-01-10', 'Jessica Slockett', '2026-12-17T18:58:56.434Z']],
                   '2027-01-10', 'Somebody Else');
  assert(r.reply.ok === false, 'a Sunday held further down the tab was handed out again');
  assert(shownFor(r.sheet, '2027-01-10') === 'Jessica Slockett', 'Jessica lost her Sunday');
});

test('a date written as 2027-1-3 is the same Sunday as 2027-01-03', () => {
  const r = signUp([['2027-1-3', 'Taylor Matchok', '2026-12-13T16:37:41.856Z']],
                   '2027-01-03', 'Somebody Else');
  assert(r.reply.ok === false, 'the same Sunday spelled two ways was handed out twice');
});

test('a sign-up with no name is refused', () => {
  const r = signUp([], '2027-01-10', '   ');
  assert(r.reply.ok === false, 'an empty name was written into the tab');
});

console.log('\n' + (failures.length
  ? failures.length + ' of ' + (passed + failures.length) + ' checks failed'
  : 'All ' + passed + ' checks passed') + '\n');
process.exit(failures.length ? 1 : 0);
