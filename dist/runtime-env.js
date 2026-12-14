/**
 * The same environment on Node and on Bun (FQA-205). Bun reads .env files of the working directory by itself (.env,
 * .env.<NODE_ENV>, .env.local) and Node does not; `bunx --bun --no-env-file` does not pass the flag on. A project's .env
 * would then set what FastQA reads (FASTQA_*, {{variables}}) and what Playwright reads (PLAYWRIGHT_DOWNLOAD_HOST: where
 * the browser FastQA runs is downloaded from), on Bun only. Loaded first (index.ts imports it before anything else): on
 * Bun, unless --no-env-file was given, a variable whose value is the one such a file gives is removed, and stderr says
 * which ones, once. On Node it does nothing.
 *
 * Also on Bun only: fs.promises.rm honours `maxRetries` as Node does. Playwright removes the browser's profile folder with
 * rm({ maxRetries: 10 }); on Windows a file another program holds for a moment (antivirus, indexer) fails the first try,
 * and Node tries again with a linear backoff. Bun 1.4.5 ignores the option and gives up at once (EBUSY), so every such
 * close left a profile folder in the temp folder.
 */
import fs, { readFileSync } from 'node:fs';
import path from 'node:path';
/** KEY=VALUE lines as dotenv writes them (comments, `export `, quotes); no expansion. */
function parse(text) {
    const out = new Map();
    for (const raw of text.split(/\r?\n/)) {
        const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*?)\s*$/.exec(raw);
        if (!m)
            continue;
        let v = m[2];
        const q = v[0];
        if ((q === '"' || q === "'" || q === '`') && v.endsWith(q) && v.length >= 2)
            v = v.slice(1, -1);
        else
            v = v.replace(/\s+#.*$/, '');
        if (q === '"')
            v = v.replace(/\\n/g, '\n');
        out.set(m[1], v);
    }
    return out;
}
const bun = process.versions.bun;
if (bun) {
    // Node's documented behaviour: these errors are tried again, each wait retryDelay (100 ms) longer than the one before.
    // Like Node's, the retries are per entry: a file is unlinked with its own retries, and a folder that is not empty yet
    // has its contents removed again before each retry of its own removal, so a file held for longer than one entry's
    // retries still lets its folders go once it is released (measured: Node removes a folder whose file is held 8 s).
    const AGAIN = new Set(['EBUSY', 'EMFILE', 'ENFILE', 'ENOTEMPTY', 'EPERM']);
    const code = (e) => e?.code ?? '';
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const P = fs.promises;
    const rm = P.rm.bind(P);
    const retrying = async (tries, delay, fn, before) => {
        for (let i = 0;; i++) {
            try {
                if (i > 0 && before)
                    await before();
                return await fn();
            }
            catch (e) {
                if (code(e) === 'ENOENT')
                    return;
                if (i >= tries || !AGAIN.has(code(e)))
                    throw e;
                await sleep(delay * (i + 1));
            }
        }
    };
    const contents = async (dir, tries, delay, own) => {
        let names = [];
        try {
            names = await P.readdir(dir);
        }
        catch (e) {
            if (code(e) === 'ENOENT')
                return;
            throw e;
        }
        for (const n of names) {
            try {
                await entry(path.join(dir, n), own ? tries : 0, delay);
            }
            catch { /* the folder's own retries go on */ }
        }
    };
    const entry = async (p, tries, delay) => {
        let st;
        try {
            st = await P.lstat(p);
        }
        catch (e) {
            if (code(e) === 'ENOENT')
                return;
            throw e;
        }
        if (!st.isDirectory())
            return retrying(tries, delay, () => P.unlink(p));
        await contents(p, tries, delay, true);
        await retrying(tries, delay, () => P.rmdir(p), () => contents(p, tries, delay, false));
    };
    P.rm = async (p, o) => {
        const tries = Math.max(0, Math.floor(o?.maxRetries ?? 0));
        try {
            return await rm(p, o);
        }
        catch (e) {
            // without maxRetries, or an error Node does not retry, it is Bun's own answer
            if (!tries || !AGAIN.has(code(e)) || !o?.recursive)
                throw e;
            await entry(String(p), tries, o.retryDelay ?? 100);
        }
    };
}
if (bun && !process.execArgv.includes('--no-env-file')) {
    const env = process.env.NODE_ENV || 'development';
    const removed = [];
    for (const name of ['.env', `.env.${env}`, ...(env === 'test' ? [] : ['.env.local'])]) {
        let text = '';
        try {
            text = readFileSync(path.join(process.cwd(), name), 'utf8');
        }
        catch {
            continue;
        }
        for (const [k, v] of parse(text))
            if (process.env[k] === v) {
                delete process.env[k];
                if (!removed.includes(k))
                    removed.push(k);
            }
    }
    if (removed.length) {
        const shown = removed.slice(0, 8).join(', ') + (removed.length > 8 ? ` and ${removed.length - 8} more` : '');
        console.error(`fastqa: on Bun, ${removed.length} variable${removed.length === 1 ? '' : 's'} that Bun loaded from .env files of ${process.cwd()} ${removed.length === 1 ? 'is' : 'are'} ignored (${shown}): Bun reads .env by itself and Node does not. Give FastQA what it needs in the MCP client's env.`);
    }
}
