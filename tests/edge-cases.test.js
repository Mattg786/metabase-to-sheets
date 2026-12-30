'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const lib = require('../src/Lib');
const { writeTable, protectLargeIntegersInJson, parseJsonExport, interpretQueryResponse } = lib;
const {
  createMemorySheet,
  createProperties,
  createScriptApp,
  createSpreadsheet,
} = require('./support/fakes');

test('string cells that look like formulas stay literal text with @ number format', () => {
  const sheet = createMemorySheet('Results', [], { sheetId: 21 });
  writeTable(sheet, {
    headers: ['Label', 'Code'],
    rows: [
      ['=1+1', '00123'],
      ['+hello', '00456'],
      ['-456', 'text'],
      ['@mention', 'ok'],
    ],
  });
  assert.deepEqual(sheet.readGrid(5, 2), [
    ['Label', 'Code'],
    ['=1+1', '00123'],
    ['+hello', '00456'],
    ['-456', 'text'],
    ['@mention', 'ok'],
  ]);
  assert.equal(sheet.readNumberFormat(2, 1), '@');
  assert.equal(sheet.readNumberFormat(2, 2), '@');
  assert.equal(sheet.readNumberFormat(1, 1), '@');

  const ops = sheet.writeOps();
  const firstFormat = ops.findIndex((item) => item.op === 'setNumberFormat');
  const firstWrite = ops.findIndex((item) => item.op === 'setValues');
  assert.notEqual(firstFormat, -1);
  assert.notEqual(firstWrite, -1);
  assert.ok(firstFormat < firstWrite, 'text format must be applied before setValues');

  const written = ops.find((item) => item.op === 'setValues');
  assert.equal(written.values[1][0], "'=1+1");
  assert.equal(written.values[2][0], "'+hello");
  assert.equal(written.values[3][0], "'-456");
  assert.equal(written.values[4][0], "'@mention");
});

test('mixed-type columns keep string cells literal and numbers as numbers', () => {
  const sheet = createMemorySheet('Results', [], { sheetId: 23 });
  writeTable(sheet, {
    headers: ['Value'],
    rows: [
      ['=1+1'],
      [2],
      ['-456'],
      ['00123'],
    ],
  });
  assert.deepEqual(sheet.readGrid(5, 1), [
    ['Value'],
    ['=1+1'],
    [2],
    ['-456'],
    ['00123'],
  ]);
  assert.equal(typeof sheet.readGrid(5, 1)[2][0], 'number');
  assert.equal(sheet.readNumberFormat(2, 1), '@');
  assert.equal(sheet.readNumberFormat(3, 1), '');
  assert.equal(sheet.readNumberFormat(4, 1), '@');
  assert.equal(sheet.readNumberFormat(5, 1), '@');

  const ops = sheet.writeOps();
  const firstFormat = ops.findIndex((item) => item.op === 'setNumberFormat');
  const firstWrite = ops.findIndex((item) => item.op === 'setValues');
  assert.ok(firstFormat < firstWrite);
  const written = ops.find((item) => item.op === 'setValues');
  assert.equal(written.values[1][0], "'=1+1");
  assert.equal(written.values[2][0], 2);
  assert.equal(written.values[3][0], "'-456");
  assert.equal(written.values[4][0], '00123');
});

test('needsLiteralPrefix covers = + - @ only', () => {
  assert.equal(lib.needsLiteralPrefix('=1+1'), true);
  assert.equal(lib.needsLiteralPrefix('+hello'), true);
  assert.equal(lib.needsLiteralPrefix('-456'), true);
  assert.equal(lib.needsLiteralPrefix('@x'), true);
  assert.equal(lib.needsLiteralPrefix('00123'), false);
  assert.equal(lib.needsLiteralPrefix(''), false);
  assert.equal(lib.toLiteralSheetValue('=1+1'), "'=1+1");
  assert.equal(lib.toLiteralSheetValue('plain'), 'plain');
});

test('number columns stay numbers and are not forced to text format', () => {
  const sheet = createMemorySheet('Results', [], { sheetId: 22 });
  writeTable(sheet, {
    headers: ['City', 'Total'],
    rows: [['London', 3], ['York', 4]],
  });
  assert.equal(typeof sheet.readGrid(2, 2)[1][1], 'number');
  assert.equal(sheet.readNumberFormat(2, 2), '');
  assert.equal(sheet.readNumberFormat(2, 1), '@');
});

test('integers beyond Number.MAX_SAFE_INTEGER are kept as exact text', () => {
  const raw = '[{"id":9007199254740993,"ok":1}]';
  const protectedRaw = protectLargeIntegersInJson(raw);
  assert.match(protectedRaw, /"9007199254740993"/);
  const parsed = JSON.parse(protectedRaw);
  assert.equal(parsed[0].id, '9007199254740993');
  const table = parseJsonExport(parsed);
  assert.equal(table.rows[0][0], '9007199254740993');

  const interpreted = interpretQueryResponse({ status: 200, body: raw }, 'key');
  assert.equal(interpreted.ok, true);
  assert.equal(interpreted.table.rows[0][0], '9007199254740993');
  assert.equal(interpreted.table.rows[0][1], 1);
});

test('a later sync does not wipe cells typed outside the synced block', () => {
  const sheet = createMemorySheet('Results', [
    ['A', 'B'],
    ['1', '2'],
    ['user note', ''],
  ], { sheetId: 30, maxColumns: 10 });
  // Pretend only the 2x2 block was previously synced; row 3 is user data.
  writeTable(sheet, {
    headers: ['A'],
    rows: [['only']],
  }, { previousRange: { sheetId: 30, rows: 2, cols: 2 } });
  assert.deepEqual(sheet.readGrid(3, 2), [
    ['A', ''],
    ['only', ''],
    ['user note', ''],
  ]);
});

test('a zero-row sync clears only the last synced block and never calls getDataRange', () => {
  const sheet = createMemorySheet('Results', [
    ['City', 'Total'],
    ['London', 3],
    ['keep below', 'keep'],
  ], { sheetId: 31, maxColumns: 10 });
  let dataRangeCalls = 0;
  const original = sheet.getDataRange.bind(sheet);
  sheet.getDataRange = () => {
    dataRangeCalls += 1;
    return original();
  };
  const written = writeTable(sheet, { headers: [], rows: [] }, {
    previousRange: { sheetId: 31, rows: 2, cols: 2 },
  });
  assert.deepEqual(written.range, { sheetId: 31, rows: 0, cols: 0 });
  assert.deepEqual(sheet.readGrid(3, 2), [
    ['', ''],
    ['', ''],
    ['keep below', 'keep'],
  ]);
  assert.equal(dataRangeCalls, 0);
});

test('refuses a sync that would push the spreadsheet past the cell budget', () => {
  assert.equal(lib.MAX_SPREADSHEET_CELLS, 10000000);
  const sheet = createMemorySheet('Results', [], {
    sheetId: 40,
    maxRows: 5_000_000,
    maxColumns: 2,
  });
  const other = createMemorySheet('Notes', [], {
    sheetId: 41,
    maxRows: 1,
    maxColumns: 1,
  });
  const spreadsheet = createSpreadsheet([sheet, other], 'Results');
  assert.throws(
    () => writeTable(sheet, {
      headers: ['A', 'B', 'C'],
      rows: [[1, 2, 3]],
    }, { spreadsheet }),
    (error) => {
      assert.match(error.message, /cell limit/);
      assert.equal(/\d/.test(error.message), false, 'error should not claim a specific Google number');
      return true;
    },
  );
  assert.deepEqual(sheet.readGrid(1, 1), [['']]);
});

test('JSON object keys collapse duplicate column names, keep blank names, and README notes the limit', () => {
  const table = parseJsonExport([
    { '': 'unnamed', A: 1, B: 2 },
  ]);
  assert.deepEqual(table.headers, ['', 'A', 'B']);
  assert.deepEqual(table.rows, [['unnamed', 1, 2]]);
  const collapsed = JSON.parse('[{"A":1,"A":9,"B":2}]');
  assert.equal(collapsed[0].A, 9);
  assert.deepEqual(Object.keys(collapsed[0]), ['A', 'B']);
  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
  assert.match(readme, /Duplicate column names collapse/);
});

test('a large multi-chunk sync writes all rows and a second sync does not duplicate them', () => {
  const totalRows = 18760;
  const payloadRows = [];
  for (let i = 1; i <= totalRows; i += 1) {
    payloadRows.push({ ID: i, Total: i * 2 });
  }
  const body = JSON.stringify(payloadRows);
  const sheet = createMemorySheet('Orders', [], { sheetId: 43, maxRows: 1000, maxColumns: 4 });
  const store = lib.createStore(createProperties(), createProperties());
  const services = {
    store,
    spreadsheet: createSpreadsheet([sheet], 'Orders'),
    scriptApp: createScriptApp(),
    fetch: () => ({ status: 200, body }),
    clock: () => new Date('2026-11-09T14:05:00.000Z'),
  };
  const form = {
    baseUrl: 'https://example.metabaseapp.com',
    apiKey: 'mb_large_sync_key_123',
    cardId: '43',
    sheetName: 'Orders',
    schedule: 'manual',
  };

  const first = lib.syncNowForUser(form, services);
  assert.equal(first.ok, true);
  assert.equal(first.rowsWritten, totalRows);
  assert.equal(sheet.getRange(1, 1, 1, 2).getValues()[0][0], 'ID');
  assert.equal(sheet.getRange(totalRows + 1, 1, 1, 2).getValues()[0][0], totalRows);
  assert.equal(sheet.getRange(totalRows + 2, 1, 1, 2).getValues()[0][0], '');

  const second = lib.syncNowForUser(Object.assign({}, form, { apiKey: '' }), services);
  assert.equal(second.ok, true);
  assert.equal(second.rowsWritten, totalRows);
  assert.equal(sheet.getRange(totalRows + 1, 1, 1, 2).getValues()[0][0], totalRows);
  assert.equal(sheet.getRange(totalRows + 2, 1, 1, 2).getValues()[0][0], '');
  assert.deepEqual(store.getLastRange(), { sheetId: 43, rows: totalRows + 1, cols: 2 });
});

test('schema shrink from 3 to 2 columns clears column 3 inside the synced block and keeps outside cells', () => {
  const sheet = createMemorySheet('Results', [], { sheetId: 46, maxRows: 10, maxColumns: 6 });
  const store = lib.createStore(createProperties(), createProperties());
  let call = 0;
  const services = {
    store,
    spreadsheet: createSpreadsheet([sheet], 'Results'),
    scriptApp: createScriptApp(),
    fetch: () => {
      call += 1;
      if (call === 1) {
        return {
          status: 200,
          body: JSON.stringify([
            { A: 1, B: 2, C: 3 },
            { A: 4, B: 5, C: 6 },
          ]),
        };
      }
      return {
        status: 200,
        body: JSON.stringify([
          { A: 10, B: 20 },
          { A: 30, B: 40 },
        ]),
      };
    },
    clock: () => new Date('2026-11-09T14:05:00.000Z'),
  };
  const form = {
    baseUrl: 'https://example.metabaseapp.com',
    apiKey: 'mb_shrink_key_123',
    cardId: '46',
    sheetName: 'Results',
    schedule: 'manual',
  };

  assert.equal(lib.syncNowForUser(form, services).ok, true);
  sheet.getRange(1, 4, 1, 1).setValues([['side note']]);
  sheet.getRange(4, 1, 1, 3).setValues([['bottom note', '', 'keep col 3 below']]);

  assert.equal(lib.syncNowForUser(Object.assign({}, form, { apiKey: '' }), services).ok, true);
  assert.deepEqual(sheet.readGrid(4, 4), [
    ['A', 'B', '', 'side note'],
    [10, 20, '', ''],
    [30, 40, '', ''],
    ['bottom note', '', 'keep col 3 below', ''],
  ]);
});

test('a renamed target tab rejects the old name and syncs cleanly under the new name', () => {
  const sheet = createMemorySheet('Results', [], { sheetId: 55, maxRows: 10, maxColumns: 6 });
  const store = lib.createStore(createProperties(), createProperties());
  let fetchCount = 0;
  let responseRows = [{ A: 1, B: 2, C: 3 }];
  const services = {
    store,
    spreadsheet: createSpreadsheet([sheet], 'Results'),
    scriptApp: createScriptApp(),
    fetch: () => {
      fetchCount += 1;
      return { status: 200, body: JSON.stringify(responseRows) };
    },
    clock: () => new Date('2026-11-09T14:05:00.000Z'),
  };
  const baseForm = {
    baseUrl: 'https://example.metabaseapp.com',
    apiKey: 'mb_rename_key_123',
    cardId: '42',
    sheetName: 'Results',
    schedule: 'manual',
  };

  assert.equal(lib.syncNowForUser(baseForm, services).ok, true);
  sheet.getRange(1, 5, 1, 1).setValues([['keep']]);
  sheet.setName('Renamed Results');

  const staleName = lib.syncNowForUser(Object.assign({}, baseForm, { apiKey: '' }), services);
  assert.equal(staleName.ok, false);
  assert.match(staleName.error, /not in this spreadsheet/);
  assert.equal(fetchCount, 1);

  responseRows = [{ A: 9, B: 8 }];
  const renamed = lib.syncNowForUser(Object.assign({}, baseForm, {
    apiKey: '',
    sheetName: 'Renamed Results',
  }), services);
  assert.equal(renamed.ok, true);
  assert.equal(fetchCount, 2);
  assert.deepEqual(sheet.readGrid(2, 5), [
    ['A', 'B', '', '', 'keep'],
    [9, 8, '', '', ''],
  ]);
});

test('missing question ID fails before any request and leaves the sheet unchanged', () => {
  const sheet = createMemorySheet('Results', [['Keep']], { sheetId: 56 });
  let fetched = 0;
  const result = lib.syncNowForUser({
    baseUrl: 'https://example.metabaseapp.com',
    apiKey: 'mb_missing_card_key_123',
    cardId: '',
    sheetName: 'Results',
    schedule: 'manual',
  }, {
    store: lib.createStore(createProperties(), createProperties()),
    spreadsheet: createSpreadsheet([sheet], 'Results'),
    scriptApp: createScriptApp(),
    fetch: () => {
      fetched += 1;
      return { status: 200, body: '[]' };
    },
    clock: () => new Date('2026-11-09T14:05:00.000Z'),
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /question ID/);
  assert.equal(fetched, 0);
  assert.deepEqual(sheet.readGrid(1, 1), [['Keep']]);
});

test('store remembers the last written range per configuration', () => {
  const userProperties = createProperties();
  const documentProperties = createProperties();
  const store = lib.createStore(userProperties, documentProperties);
  assert.equal(store.getLastRange(), null);
  store.setLastRange({ sheetId: 11, rows: 21, cols: 3 });
  assert.deepEqual(store.getLastRange(), { sheetId: 11, rows: 21, cols: 3 });
  store.setLastRange({ sheetId: 11, rows: 0, cols: 0 });
  assert.equal(store.getLastRange(), null);
});
