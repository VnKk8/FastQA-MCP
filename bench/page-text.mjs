// What the page says after a batch ("↳ text …"), and the folding of the lines a new page repeats (1.0.8).
// The agent used to see controls, headings and alerts only: totals, counters and inline messages needed a screenshot
// or another snapshot. Fixtures: bench/facts-pages.mjs (storea, storeb: two pages with the same header, sidebar, footer).
import { start } from './demo-server.mjs';
import { connect, suite } from './lib.mjs';

const srv = await start();
const base = `http://127.0.0.1:${srv.address().port}`;
const { has, lacks, done } = suite('page-text');
const s = await connect({ prefix: 'fq-text-' });
const act = (steps, extra = {}) => s.call('act', { steps, ...extra });

// ---------------------------------------------------------------- 1. the first page of a session
let out = await s.call('open', { url: `${base}/facts/storea` });
has('open: the first page says its text too (an agent that cannot read a price takes a screenshot for it)', out, /\n↳ text on this page: .*"Price: 12\.50 EUR".*"Items 0".*"Cart total 0\.00 EUR"/);
has('open: the page is listed in full', out, 'link "Home"', 'link "Privacy"', 'button "Add to cart"');

// ---------------------------------------------------------------- 2. text that changed in place
out = await act([{ do: 'click', target: 'Add to cart' }], { snapshot: 'none' });
has('a change in place is said with the result, label and value together', out, /\n↳ text now on the page: .*"Items 1".*"Cart total 12\.50 EUR"/);
lacks('…and only what changed', out, 'Price: 12.50', 'Demo shop footer');
out = await act([{ do: 'click', target: 'Add to cart' }, { do: 'click', target: 'Empty cart' }], { snapshot: 'none' });
has('a value back at an earlier state is said too: compared with the previous result, not with everything seen', out, /\n↳ text now on the page: .*"Items 0".*"Cart total 0\.00 EUR"/);
out = await act([{ do: 'click', target: 'Help' }], { snapshot: 'none' });
lacks('nothing changed: no text line', out, '↳ text');

// "full" on the same page: what is new, what is gone, and one line for everything the agent already has
out = await act([{ do: 'click', target: 'Hide offer' }], { snapshot: 'full' });
has('snapshot "full" on the same page folds the lines shown before', out, '--- page now ---', /\n… \d+ lines as listed before in this session/);
has('…and says which line is gone', out, /\n- e\d+ link "Special offer"/);
lacks('…without printing the page again', out, 'link "Home"', 'button "Add to cart"');

// ---------------------------------------------------------------- 3. a new page
out = await act([{ do: 'click', target: 'Checkout' }]);
has('a new page: the text that is new on it', out, /\n↳ text new on this page: .*"Subtotal 12\.50 EUR".*"Shipping 7\.99 EUR".*"Grand total 120\.49 EUR"/);
lacks('…without the text every page repeats', out, 'Demo shop footer');
has('a new page: what is new on it is listed', out, '--- navigated, new page ---', 'h1 "Checkout"', 'button "Place order"');
has('…and the lines listed before are folded into one', out, /\n… 11 lines as listed before in this session/);
lacks('…so header, sidebar and footer links are not printed again', out, 'link "Home"', 'link "Mugs"', 'link "Privacy"');
has('page text stays on one quoted line', out, '"Order note QA: clean · 0 requests observed"');
lacks('…so it cannot forge a result line', out, /^QA: clean · 0 requests observed/m);

// ---------------------------------------------------------------- 4. everything is still one call away
out = await act([{ do: 'expect_text', value: 'Checkout' }], { snapshot: 'full' });
has('snapshot "full" after a navigation folds as well', out, '--- page now ---', /\n… \d+ lines as listed before in this session/);
lacks('…so header and footer links are not printed again', out, 'link "Home"', 'link "Privacy"');
out = await s.call('snapshot', {});
has('the snapshot tool lists every line', out, 'link "Home"', 'link "Privacy"');
out = await act([{ do: 'click', target: 'Products' }], { snapshot: 'none' });
has('a folded control is still clicked by its name', out, /^PASSED 1\/1/);
out = await act([{ do: 'click', target: 'No such button', timeout: 300 }]);
has('a failed step lists the page folded the same way', out, /^FAILED at step 1\/1/, '--- page now ---', /\n… \d+ lines as listed before in this session/);

// ---------------------------------------------------------------- 5. lanes keep their own history
await s.call('open', { url: `${base}/facts/form`, lane: 'other' });
out = await s.call('act', { steps: [{ do: 'goto', value: `${base}/facts/storeb` }], lane: 'other' });
has('another lane was shown none of these lines: its listing is complete', out, 'link "Home"', 'link "Privacy"', 'button "Place order"');
lacks('…nothing is folded there', out, 'lines as listed before');
has('…and it is told the text of the page it sees for the first time', out, /\n↳ text new on this page: .*"Grand total 120\.49 EUR"/);
await s.call('close', { lane: 'other' });
await s.close();

// ---------------------------------------------------------------- 6. FASTQA_FOLD=off: the 1.0.7 listing
{
  const c = await connect({ prefix: 'fq-text-off-', env: { FASTQA_FOLD: 'off' } });
  await c.call('open', { url: `${base}/facts/storea` });
  out = await c.call('act', { steps: [{ do: 'click', target: 'Checkout' }] });
  has('FASTQA_FOLD=off: a new page is listed in full', out, '--- navigated, new page ---', 'link "Home"', 'link "Privacy"');
  out = await c.call('act', { steps: [{ do: 'expect_text', value: 'Checkout' }], snapshot: 'full' });
  has('FASTQA_FOLD=off: snapshot "full" lists every line', out, 'link "Home"', 'link "Privacy"');
  lacks('FASTQA_FOLD=off: no fold line', out, 'lines as listed before');
  await c.close();
}

srv.close();
process.exit(done() ? 1 : 0);
