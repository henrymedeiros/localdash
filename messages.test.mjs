import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MESSAGES, t, pickLang } from './messages.mjs';

const holes = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();

test('every language has the same keys and the same {placeholders} as English', () => {
  for (const [lang, dict] of Object.entries(MESSAGES)) {
    assert.deepEqual(Object.keys(dict).sort(), Object.keys(MESSAGES.en).sort(), `${lang}: keys`);
    for (const k of Object.keys(dict)) assert.equal(holes(dict[k]), holes(MESSAGES.en[k]), `${lang}.${k}: placeholders`);
  }
});

test('every key the page and the server use exists', () => {
  const used = new Set();
  for (const file of ['index.html', 'server.mjs', 'lib.mjs']) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const m of src.matchAll(/\b(?:t|tr|UserError|userError)\(\s*(?:lang,\s*)?'(\w+)'\s*[,)]/g)) used.add(m[1]);
    for (const m of src.matchAll(/data-i18n(?:-\w+)?="(\w+)"/g)) used.add(m[1]);
  }
  for (const state of ['on', 'off', 'starting', 'error']) used.add('state_' + state); // built as 'state_' + a.state
  const missing = [...used].filter((k) => !(k in MESSAGES.en));
  assert.deepEqual(missing, []);
  assert.ok(used.size > 40, `found only ${used.size} keys: the scan is broken`);
});

test('t fills placeholders and falls back to English', () => {
  assert.equal(t('pt', 'portTaken', { port: 3000, name: 'X' }), 'A porta 3000 já é do app "X".');
  assert.equal(t('xx', 'portTaken', { port: 3000, name: 'X' }), 'Port 3000 is already used by "X".');
});

test('pickLang: explicit choice, then Accept-Language, then English', () => {
  assert.equal(pickLang('pt', 'en-US'), 'pt');
  assert.equal(pickLang(undefined, 'pt-BR,pt;q=0.9,en;q=0.8'), 'pt');
  assert.equal(pickLang(undefined, 'de-DE'), 'en');
  assert.equal(pickLang('xx', undefined), 'en');
});
