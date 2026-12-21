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

test('an image the agent asked for is still there after it was kept, also with the bound full of failure screenshots', async () => {
  const { saveShot } = await import('../dist/dirs.js');
  const { mkdtempSync, mkdirSync, writeFileSync, readdirSync, existsSync, utimesSync } = await import('node:fs');
  const os = await import('node:os'); const path = await import('node:path');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fq-shots-')); const art = path.join(dir, 'artifacts'); mkdirSync(art);
  const before = process.env.FASTQA_DIR; process.env.FASTQA_DIR = dir;
  try {
    // five failure screenshots, the bound is five: the first of them is the oldest file
    for (let i = 0; i < 5; i++) { const f = path.join(art, `fail-${1700000000000 + i}.jpg`); writeFileSync(f, 'x'); utimesSync(f, new Date(1700000000000 + i * 1000), new Date(1700000000000 + i * 1000)); }
    const kept = await saveShot(Buffer.from('image'), undefined, 5);
    assert.ok(kept, 'a path is returned');
    assert.ok(existsSync(kept), 'the file of the path that the result names exists');
    const names = readdirSync(art).sort();
    assert.equal(names.length, 5, 'the bound holds');
    assert.ok(!names.includes('fail-1700000000000.jpg'), 'the oldest failure screenshot made room');
    // another lane keeps an image a moment later: the first one, whose result is still being read, is not what makes room
    const second = await saveShot(Buffer.from('image'), 'b', 5);
    assert.ok(second && existsSync(second), 'the second one is there');
    assert.ok(existsSync(kept), 'the image kept a moment ago is still there');
    assert.equal(readdirSync(art).length, 5, 'the bound holds');
    // once they are older than a minute, images the agent asked for go before failure screenshots, as documented
    for (const f of [kept, second]) utimesSync(f, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000));
    const third = await saveShot(Buffer.from('image'), undefined, 5);
    assert.ok(third && existsSync(third), 'the third one is there');
    assert.ok(!existsSync(kept) && existsSync(second), 'the oldest asked-for image went first');
    assert.equal(readdirSync(art).filter((n) => n.startsWith('fail-')).length, 3);
  } finally { if (before === undefined) delete process.env.FASTQA_DIR; else process.env.FASTQA_DIR = before; }
});

test('a connection that was closed before any answer is a failure of transport, whatever code the browser gives it', async () => {
  const { transportCode } = await import('../dist/navigation.js');
  // the browser reports a server that dropped the connection as "reset" most of the time, and by one of these when it
  // had reused a connection the server had already closed
  for (const code of ['ERR_CONNECTION_RESET', 'ERR_SOCKET_NOT_CONNECTED', 'ERR_CONNECTION_CLOSED', 'ERR_CONNECTION_ABORTED'])
    assert.equal(transportCode(`net::${code} at http://127.0.0.1:1/`), code, code);
  // an answer that came, however wrong, says something about the site: not transport
  assert.equal(transportCode('net::ERR_ABORTED at http://127.0.0.1:1/'), undefined);
  assert.equal(transportCode('net::ERR_CERT_AUTHORITY_INVALID at https://127.0.0.1:1/'), undefined);
});
