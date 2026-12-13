/**
 * The source of the page functions an exported spec carries (flows.ts), the same on every runtime. On Node a
 * function's toString is the text tsc wrote. Bun transpiles every module it loads, and its toString gives that text
 * instead (`false` as `!1`, consts merged, comments dropped): a spec exported on Bun differed from one exported on Node,
 * with the same behaviour. `npm run build` runs this module under Node, which writes the texts to helper-src.json next
 * to it, with a hash of each module they came from. On Node the export takes toString, which is that text; elsewhere it
 * takes the file, where its module is unchanged since the build, and toString otherwise (a build that skipped the step).
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findConsentButton } from './cookies.js';
import { uploadFiles } from './upload.js';
import { swipeGesture } from './gesture.js';
import { pointerAct } from './moving.js';
import { axeDocument } from './a11y.js';

const HELPERS = {
  findConsentButton: { fn: findConsentButton, file: 'cookies.js' },
  uploadFiles: { fn: uploadFiles, file: 'upload.js' },
  swipeGesture: { fn: swipeGesture, file: 'gesture.js' },
  pointerAct: { fn: pointerAct, file: 'moving.js' },
  axeDocument: { fn: axeDocument, file: 'a11y.js' },
} as const;
export type HelperName = keyof typeof HELPERS;

const here = path.dirname(fileURLToPath(import.meta.url));
const SAVED = path.join(here, 'helper-src.json');
const onNode = !(process.versions as Record<string, string | undefined>).bun;
const hashOf = (file: string) => createHash('sha256').update(readFileSync(path.join(here, file))).digest('hex');

let saved: Record<string, { text: string; hash: string }> | undefined;
/** The text of one page function as Node gives it. */
export function helperSource(name: HelperName): string {
  const h = HELPERS[name];
  if (onNode) return h.fn.toString();
  if (saved === undefined) { try { saved = JSON.parse(readFileSync(SAVED, 'utf8')); } catch { saved = {}; } }
  const s = saved![name];
  try { if (s && s.hash === hashOf(h.file)) return s.text; } catch { /* the module file is not there to compare */ }
  return h.fn.toString();
}

// npm run build: `node dist/helper-src.js` writes the texts
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!onNode) { console.error('helper-src: run with Node (it records the text Node gives)'); process.exit(1); }
  writeFileSync(SAVED, `${JSON.stringify(Object.fromEntries(Object.entries(HELPERS).map(([k, h]) => [k, { text: h.fn.toString(), hash: hashOf(h.file) }])))}\n`);
}
