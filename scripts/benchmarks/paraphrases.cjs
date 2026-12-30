// Run after npm run build. Each word alone appears in at least 20 notes.
const assert = require('node:assert/strict');
const { matchProjectNotes } = require('../../dist/notes');
const topics = 'login encryption customer invoice deployment database retry refund notification cache timeout removal subscription delivery warehouse shipping stock tracking configuration folder'.split(' ');
const issues = 'failure latency quota expiration recovery permission cancellation concurrency credentials location webhook team owner review documentation region channel domain audit server pricing partner contact ledger schedule'.split(' ');
const notes = topics.flatMap(topic => issues.map(issue => {
  const text = `${topic} ${issue}`;
  return { text, id: text, date: '2026-12-29' };
}));
assert.equal(new Set(notes.map(note => note.id)).size, 500);

const cases = [
  ['login failure', 'What causes authentication errors?'],
  ['encryption latency', 'cipher delay'],
  ['customer quota', 'client limit'],
  ['invoice expiration', 'billing expiry'],
  ['deployment recovery', 'restore rollout'],
  ['database permission', 'datastore authorization'],
  ['retry cancellation', 'cancel reattempt'],
  ['refund concurrency', 'parallel reimbursement'],
  ['notification credentials', 'alert password'],
  ['cache location', 'memoization address'],
  ['timeout webhook', 'webhook deadline'],
  ['removal team', 'deletion team'],
  ['subscription owner', 'membership owner'],
  ['delivery review', 'review dropoff'],
  ['warehouse documentation', 'depot documentation'],
  ['shipping region', 'dispatch region'],
  ['stock channel', 'inventory channel'],
  ['tracking domain', 'trace domain'],
  ['configuration audit', 'settings audit'],
  ['folder server', 'directory server'],
];
const controls = [
  'signin', 'invoice', 'remove delete', 'rollout', 'sitemap translations',
  'directory folder', 'database', 'deadline', 'authentication signin', 'reimbursement',
];
console.log('target,query,first,within_five,returned');
for (const [target, query] of cases) {
  assert(notes.some(note => note.id === target));
  const hits = matchProjectNotes(notes, query);
  console.log([target, query, Number(hits[0]?.id === target), Number(hits.some(note => note.id === target)), hits.length].join(','));
}
for (const query of controls) {
  console.log(['', query, '', '', matchProjectNotes(notes, query).length].join(','));
}
