'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../src/Lib');
const {
  createMemorySheet,
  createProperties,
  createScriptApp,
  createSpreadsheet,
  secretIn,
} = require('./support/fakes');

const KEY_A = 'mts_sub_userA_1234567890_abcdefghijklmnopqrstuvwxyz0123456789ABC';
const KEY_B = 'mts_sub_userB_1234567890_zyxwvutsrqponmlkjihgfedcba9876543210XYZ';
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const T0 = Date.parse('2026-11-07T14:05:00.000Z');

function jsonBody(reason, active) {
  return JSON.stringify({
    active: Boolean(active),
    plan: active ? 'pro' : 'free',
    reason,
  });
}

function activeCache(key, atMs) {
  return {
    key,
    checkedAtMs: atMs,
    validActiveAtMs: atMs,
    access: { active: true, plan: 'pro', reason: 'active Pro subscription verified' },
  };
}

test('licence cache is stored per Google user and never in document properties', () => {
  const sharedDoc = createProperties();
  const userA = createProperties();
  const userB = createProperties();
  const storeA = lib.createStore(userA, sharedDoc);
  const storeB = lib.createStore(userB, sharedDoc);
  storeA.setLicenceKey(KEY_A);

  let fetchesA = 0;
  const resultA = lib.getLicenceAccessForKey(KEY_A, {
    store: storeA,
    clock: () => new Date(T0),
    fetchLicence: () => {
      fetchesA += 1;
      return { status: 200, body: jsonBody('active Pro subscription verified', true) };
    },
  });

  assert.equal(resultA.access.active, true);
  assert.equal(fetchesA, 1);
  assert.ok(userA.getProperty(lib.USER_LICENCE_CACHE_PROPERTY));
  assert.equal(secretIn(sharedDoc.getProperties(), KEY_A), false);
  assert.equal(sharedDoc.getProperty(lib.USER_LICENCE_CACHE_PROPERTY), null);
  assert.equal(storeB.getLicenceKey(), '');
  assert.equal(storeB.getLicenceCache(), null);

  let fetchesB = 0;
  const resultBNoKey = lib.getLicenceAccessForKey(storeB.getLicenceKey(), {
    store: storeB,
    clock: () => new Date(T0 + 1000),
    fetchLicence: () => {
      fetchesB += 1;
      return { status: 200, body: jsonBody('active Pro subscription verified', true) };
    },
  });
  assert.equal(resultBNoKey.access.active, false);
  assert.equal(resultBNoKey.access.plan, 'free');
  assert.equal(fetchesB, 0);

  const resultBSameKey = lib.getLicenceAccessForKey(KEY_A, {
    store: storeB,
    clock: () => new Date(T0 + 1000),
    fetchLicence: () => {
      fetchesB += 1;
      return { status: 200, body: jsonBody('subscription is not active', false) };
    },
  });
  assert.equal(fetchesB, 1);
  assert.equal(resultBSameKey.access.active, false);
  assert.equal(storeA.getLicenceCache().access.active, true);
});

test('valid active and inactive responses are cached for 24 hours', () => {
  assert.equal(lib.LICENCE_CONFIG.cacheMs, DAY_MS);

  for (const active of [true, false]) {
    const user = createProperties();
    const store = lib.createStore(user, createProperties());
    store.setLicenceKey(KEY_A);
    let nowMs = T0;
    let fetches = 0;
    const services = {
      store,
      clock: () => new Date(nowMs),
      fetchLicence: () => {
        fetches += 1;
        return {
          status: 200,
          body: jsonBody(active ? 'active Pro subscription verified' : 'subscription is not active', active),
        };
      },
    };

    const first = lib.getLicenceAccessForKey(KEY_A, services);
    assert.equal(first.access.active, active);
    assert.equal(fetches, 1);

    nowMs = T0 + DAY_MS - 1;
    const cached = lib.getLicenceAccessForKey(KEY_A, services);
    assert.equal(cached.access.active, active);
    assert.equal(fetches, 1);

    nowMs = T0 + DAY_MS;
    const refreshed = lib.getLicenceAccessForKey(KEY_A, services);
    assert.equal(refreshed.access.active, active);
    assert.equal(fetches, 2);
    assert.equal(store.getLicenceCache().checkedAtMs, T0 + DAY_MS);
    assert.equal(store.getLicenceCache().validActiveAtMs, active ? T0 + DAY_MS : 0);
  }
});

test('unreachable and malformed responses reuse the last valid active result for at most 7 days without moving its timestamp', () => {
  assert.equal(lib.LICENCE_CONFIG.fallbackMs, WEEK_MS);

  const cases = [
    { name: 'network error', fetch: () => ({ status: 0, body: '', networkError: true }) },
    { name: 'thrown fetch error', fetch: () => { throw new Error('network down'); } },
    { name: '503 licence check failed', fetch: () => ({ status: 503, body: jsonBody('licence check failed', false) }) },
    { name: '502 html', fetch: () => ({ status: 502, body: '<html>bad gateway</html>' }) },
    { name: 'empty body', fetch: () => ({ status: 200, body: '' }) },
    { name: 'invalid json', fetch: () => ({ status: 200, body: '{broken' }) },
    { name: 'array json', fetch: () => ({ status: 200, body: '[]' }) },
    { name: 'missing fields', fetch: () => ({ status: 200, body: '{}' }) },
    { name: 'wrong active type', fetch: () => ({ status: 200, body: '{"active":"yes","plan":"pro","reason":"ok"}' }) },
    { name: 'active without pro plan', fetch: () => ({ status: 200, body: '{"active":true,"plan":"free","reason":"ok"}' }) },
  ];

  for (const item of cases) {
    const user = createProperties();
    const store = lib.createStore(user, createProperties());
    store.setLicenceKey(KEY_A);
    store.setLicenceCache(activeCache(KEY_A, T0));
    let writes = 0;
    const origSet = store.setLicenceCache;
    store.setLicenceCache = (value) => {
      writes += 1;
      return origSet.call(store, value);
    };

    const atLimit = lib.getLicenceAccessForKey(KEY_A, {
      store,
      clock: () => new Date(T0 + WEEK_MS),
      fetchLicence: item.fetch,
    });
    assert.equal(atLimit.access.active, true, item.name + ' at 7d');
    assert.equal(atLimit.access.plan, 'pro', item.name + ' at 7d');
    assert.equal(atLimit.access.stale, true, item.name + ' at 7d');
    assert.equal(writes, 0, item.name + ' should not write cache');
    assert.equal(store.getLicenceCache().validActiveAtMs, T0);
    assert.equal(store.getLicenceCache().checkedAtMs, T0);

    const pastLimit = lib.getLicenceAccessForKey(KEY_A, {
      store,
      clock: () => new Date(T0 + WEEK_MS + 1),
      fetchLicence: item.fetch,
    });
    assert.equal(pastLimit.access.active, false, item.name + ' past 7d');
    assert.equal(pastLimit.access.plan, 'free', item.name + ' past 7d');
    assert.equal(pastLimit.access.unavailable, true, item.name + ' past 7d');
    assert.equal(writes, 0, item.name + ' past 7d should not write cache');
    assert.equal(store.getLicenceCache().validActiveAtMs, T0);
  }
});

test('explicit inactive and configuration responses revoke Pro immediately', () => {
  const revocations = [
    { status: 200, body: jsonBody('subscription is not active', false), reason: 'subscription is not active' },
    { status: 200, body: jsonBody('subscription is not for this product', false), reason: 'subscription is not for this product' },
    { status: 200, body: jsonBody('invalid licence key', false), reason: 'invalid licence key' },
    { status: 200, body: jsonBody('licence key does not match the subscription', false), reason: 'licence key does not match the subscription' },
    { status: 400, body: jsonBody('invalid licence key', false), reason: 'invalid licence key' },
    { status: 503, body: jsonBody('licensing not configured', false), reason: 'licensing not configured' },
  ];

  for (const response of revocations) {
    const store = lib.createStore(createProperties(), createProperties());
    store.setLicenceKey(KEY_A);
    store.setLicenceCache(activeCache(KEY_A, T0));

    const revoked = lib.getLicenceAccessForKey(KEY_A, {
      store,
      clock: () => new Date(T0 + DAY_MS + 1000),
      fetchLicence: () => response,
    });
    assert.equal(revoked.access.active, false, response.reason);
    assert.equal(revoked.access.plan, 'free', response.reason);
    assert.equal(revoked.access.reason, response.reason);
    assert.equal(store.getLicenceCache().validActiveAtMs, 0);

    const laterOutage = lib.getLicenceAccessForKey(KEY_A, {
      store,
      clock: () => new Date(T0 + (3 * DAY_MS)),
      fetchLicence: () => ({ status: 0, body: '', networkError: true }),
    });
    assert.equal(laterOutage.access.active, false, response.reason + ' after later outage');
  }
});

test('changing or clearing the licence key deletes the old cache', () => {
  const user = createProperties();
  const doc = createProperties();
  const store = lib.createStore(user, doc);
  store.setLicenceKey(KEY_A);
  store.setLicenceCache(activeCache(KEY_A, T0));

  store.setLicenceKey(KEY_A);
  assert.equal(store.getLicenceCache().key, KEY_A);

  store.setLicenceKey(KEY_B);
  assert.equal(user.getProperty(lib.USER_LICENCE_CACHE_PROPERTY), null);
  assert.equal(store.getLicenceCache(), null);

  store.setLicenceCache(activeCache(KEY_B, T0));
  assert.equal(store.getLicenceCache().key, KEY_B);

  store.setLicenceKey('');
  assert.equal(user.getProperty(lib.USER_LICENCE_KEY_PROPERTY), null);
  assert.equal(user.getProperty(lib.USER_LICENCE_CACHE_PROPERTY), null);
  assert.equal(store.getLicenceCache(), null);

  store.setApiKey('mb_test_key_123456');
  store.setLicenceKey(KEY_A);
  store.setLicenceCache(activeCache(KEY_A, T0));
  const sheet = createMemorySheet('Results', [], { sheetId: 1 });
  const saved = lib.saveSettingsForUser({
    baseUrl: 'https://example.metabaseapp.com',
    apiKey: '',
    cardId: '42',
    sheetName: 'Results',
    schedule: 'daily',
    licenceKey: '',
    removeLicenceKey: true,
  }, {
    store,
    spreadsheet: createSpreadsheet([sheet], 'Results'),
    scriptApp: createScriptApp(),
    clock: () => new Date(T0),
    fetchLicence: () => { throw new Error('should not call licence endpoint on removal'); },
  });
  assert.equal(saved.ok, true);
  assert.equal(user.getProperty(lib.USER_LICENCE_KEY_PROPERTY), null);
  assert.equal(user.getProperty(lib.USER_LICENCE_CACHE_PROPERTY), null);
  assert.equal(saved.state.hasLicenceKey, false);
  assert.equal(saved.state.licencePlan, 'free');
});
