// 1.0.5 unit checks: first-party site inference (FQA-13), step labels of dialogs (FQA-11), assertion counts (FQA-22).
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('FQA-13: sibling inference groups one owner, never tenants of a shared or cloud suffix', async () => {
  const { sameSite, siteOf } = await import('../dist/observation/observer.js');
  const table = [
    // [a, b, same site?, why]
    ['https://app.example.co.uk', 'https://api.example.co.uk', true, 'one name under a country second level'],
    ['https://a.co.uk', 'https://b.co.uk', false, 'two names under co.uk'],
    ['https://shop.example.com.au', 'https://api.example.com.au', true, 'com.au'],
    ['https://x.gob.es', 'https://y.gob.es', false, 'gob.es is a public second level'],
    ['https://user-a.github.io', 'https://user-b.github.io', false, 'two GitHub Pages users'],
    ['https://app.example.github.io', 'https://api.example.github.io', true, 'one GitHub Pages user'],
    ['https://bucket-a.s3.us-east-1.amazonaws.com', 'https://bucket-b.s3.us-east-1.amazonaws.com', false, 'two buckets in one region'],
    ['https://d1.cloudfront.net', 'https://d2.cloudfront.net', false, 'two distributions'],
    ['https://svc-a.run.app', 'https://svc-b.run.app', false, 'two Cloud Run services'],
    ['https://app.example.myshopify.com', 'https://checkout.example.myshopify.com', true, 'one shop'],
    ['http://127.0.0.1:3000', 'http://127.0.0.1:8080', true, 'one host, two ports'],
    ['http://127.0.0.1', 'http://127.0.0.2', false, 'two IPs'],
    ['http://[::1]:3000', 'http://[::1]:4000', true, 'IPv6 loopback, two ports'],
    ['http://[::1]', 'http://127.0.0.1', false, 'IPv6 and IPv4 are different hosts'],
    ['http://localhost:3000', 'http://localhost:9000', true, 'localhost'],
    ['https://example.com.', 'https://api.example.com', true, 'a trailing dot is the same name'],
    ['https://www.bücher.example', 'https://api.bücher.example', true, 'an IDN (punycode) name'],
    ['https://app.example.com', 'https://app.example.org', false, 'two registrable names'],
  ];
  for (const [a, b, want, why] of table) assert.equal(sameSite(a, b), want, `${a} vs ${b}: ${why}`);
  assert.equal(siteOf('Bucket.S3.amazonaws.com'), 'bucket.s3.amazonaws.com', 'a tenant host is its own site, lower case');
  assert.equal(siteOf('co.uk'), undefined, 'a bare public suffix is no site');
});

test('FQA-11: a dialog label never shows a literal prompt answer', async () => {
  const { labelOf } = await import('../dist/runner.js');
  assert.equal(labelOf({ do: 'dialog', value: 'accept:my answer' }), 'dialog "accept:•••"');
  assert.equal(labelOf({ do: 'dialog', value: 'accept:ab' }), 'dialog "accept:•••"', 'short answers too');
  assert.equal(labelOf({ do: 'dialog', value: 'accept:{{who}}' }), 'dialog "accept:{{who}}"', 'a placeholder is safe to show');
  assert.equal(labelOf({ do: 'dialog', value: 'accept:Mr {{who}}' }), 'dialog "accept:•••"', 'literal text around a placeholder is not');
  assert.equal(labelOf({ do: 'dialog', value: 'dismiss' }), 'dialog "dismiss"');
  assert.equal(labelOf({ do: 'dialog', value: 'garbage:secret' }), 'dialog "•••"', 'a malformed value is not shown either');
  assert.equal(labelOf({ do: 'dialog', target: 'Delete?', value: 'accept' }), 'dialog "Delete?" "accept"');
});

test('FQA-22: the assertion note counts what ran, failed and never ran', async () => {
  const { assertionNote } = await import('../dist/quality/summary.js');
  assert.equal(assertionNote({ passed: 2, failed: 0 }), ' · 2/2 assertions passed');
  assert.equal(assertionNote({ passed: 1, failed: 1 }), ' · 1 of 2 assertions failed');
  assert.equal(assertionNote({ passed: 1, failed: 0, notRun: 2 }), ' · 1/1 assertion passed, 2 not run');
  assert.equal(assertionNote({ passed: 0, failed: 0, notRun: 3 }), ' · no assertion ran (3 not run)');
  assert.equal(assertionNote({ passed: 0, failed: 0 }), ' · no assertions');
});

test('FQA-21: a new file is never written over an existing one, also when two writers race', async () => {
  const { writeNew, FileExistsError } = await import('../dist/dirs.js');
  const { mkdtempSync, readFileSync, readdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = (await import('node:path')).default;
  const dir = mkdtempSync(path.join(tmpdir(), 'fq-new-'));
  const f = path.join(dir, 'flow.json');
  const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => writeNew(f, `writer ${i}`)));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, 'exactly one writer wins');
  assert.ok(results.filter((r) => r.status === 'rejected').every((r) => r.reason instanceof FileExistsError), 'the others are told the file exists');
  assert.match(readFileSync(f, 'utf8'), /^writer \d$/, 'the file is one writer\'s complete content');
  assert.deepEqual(readdirSync(dir), ['flow.json'], 'no temp file is left behind');
});
