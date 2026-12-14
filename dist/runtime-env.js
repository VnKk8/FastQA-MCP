/**
 * The same environment on Node and on Bun (FQA-205). Bun reads .env files of the working directory by itself (.env,
 * .env.<NODE_ENV>, .env.local) and Node does not; `bunx --bun --no-env-file` does not pass the flag on. A project's .env
 * would then set what FastQA reads (FASTQA_*, {{variables}}) and what Playwright reads (PLAYWRIGHT_DOWNLOAD_HOST: where
 * the browser FastQA runs is downloaded from), on Bun only. Loaded first (index.ts imports it before anything else): on
 * Bun, unless --no-env-file was given (on the command line or in BUN_OPTIONS), a variable the process was not started
 * with is removed, and stderr says which ones (names only), once. Which ones it was started with is read from the
 * operating system, not guessed from values (FQA-223): Bun adds what it reads from .env files to its own view of the
 * environment only, never to the process's environment block, and a started-with variable keeps its value (Bun lets it
 * win over a file's). So a variable the MCP client set is kept even when a .env file gives the same value, and one a
 * file builds from another (${VAR}) is removed like any other. Where the system does not let FastQA read that, nothing
 * is removed and stderr says how to run as on Node (BUN_OPTIONS=--no-env-file). On Node it does nothing.
 *
 * Also on Bun only: fs.promises.rm honours `maxRetries` as Node does. Playwright removes the browser's profile folder with
 * rm({ maxRetries: 10 }); on Windows a file another program holds for a moment (antivirus, indexer) fails the first try,
 * and Node tries again with a linear backoff. Bun 1.4.5 ignores the option and gives up at once (EBUSY), so every such
 * close left a profile folder in the temp folder.
 */
import fs, { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
/**
 * The names of the variables this process was started with, as the operating system holds them (Bun's process.env
 * also holds what it read from .env files): Linux /proc/self/environ, Windows the process's environment block, macOS
 * the C library's environment (bun:ffi). Upper case on Windows, where names are case-insensitive. undefined when it
 * cannot be read here.
 */
function startedWith() {
    try {
        if (process.platform === 'linux') {
            const names = new Set();
            for (const e of readFileSync('/proc/self/environ', 'utf8').split('\0')) {
                const i = e.indexOf('=');
                if (i > 0)
                    names.add(e.slice(0, i));
            }
            return names;
        }
        const req = import.meta.require;
        if (!req)
            return undefined;
        const ffi = req('bun:ffi');
        if (process.platform === 'win32') {
            const k = ffi.dlopen('kernel32.dll', { GetEnvironmentStringsW: { args: [], returns: 'ptr' }, FreeEnvironmentStringsW: { args: ['ptr'], returns: 'i32' } });
            const p = k.symbols.GetEnvironmentStringsW();
            if (!p) {
                k.close();
                return undefined;
            }
            const names = new Set();
            let cur = '';
            // NUL-terminated UTF-16 entries, the block ending in an empty one ("=C:=C:\\x" entries have no name)
            for (let off = 0; off < 1 << 23; off += 2) {
                const ch = ffi.read.u16(p, off);
                if (ch) {
                    cur += String.fromCharCode(ch);
                    continue;
                }
                if (!cur)
                    break;
                const i = cur.indexOf('=', 1);
                if (i > 0)
                    names.add(cur.slice(0, i).toUpperCase());
                cur = '';
            }
            k.symbols.FreeEnvironmentStringsW(p);
            k.close();
            return names;
        }
        if (process.platform === 'darwin') {
            const c = ffi.dlopen('/usr/lib/libSystem.B.dylib', { getenv: { args: ['cstring'], returns: 'ptr' } });
            const names = new Set(Object.keys(process.env).filter((n) => !!c.symbols.getenv(Buffer.from(`${n}\0`))));
            c.close();
            return names;
        }
    }
    catch { /* not readable here */ }
    return undefined;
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
/** Bun was told not to read .env files, or to read the ones named: what it loaded is then what was asked for. */
const flag = (re) => process.execArgv.some((a) => re.test(a)) || re.test(` ${process.env.BUN_OPTIONS ?? ''} `.replace(/\s+/g, '  '));
const envFilesAsked = bun ? flag(/(^|\s)--(no-env-file|env-file)(=|\s|$)/) : true;
// only when a .env file is here at all: an ordinary start reads nothing more
let envFiles = [];
if (bun && !envFilesAsked) {
    try {
        envFiles = readdirSync(process.cwd()).filter((n) => /^\.env(\.[\w.-]+)?$/.test(n));
    }
    catch {
        envFiles = [];
    }
}
if (envFiles.length) {
    const os = startedWith();
    if (os) {
        const win = process.platform === 'win32';
        const removed = Object.keys(process.env).filter((k) => !os.has(win ? k.toUpperCase() : k));
        for (const k of removed)
            delete process.env[k];
        if (removed.length) {
            const shown = removed.slice(0, 8).join(', ') + (removed.length > 8 ? ` and ${removed.length - 8} more` : '');
            console.error(`fastqa: on Bun, ${removed.length} variable${removed.length === 1 ? '' : 's'} that Bun loaded from .env files of ${process.cwd()} ${removed.length === 1 ? 'is' : 'are'} ignored (${shown}): Bun reads .env by itself and Node does not. Give FastQA what it needs in the MCP client's env.`);
        }
    }
    else {
        console.error(`fastqa: on Bun, FastQA cannot tell on this system which variables Bun took from ${envFiles.join(', ')} in ${process.cwd()}, so it keeps them (Node would not read them). To run as on Node, set BUN_OPTIONS=--no-env-file in the MCP client's env.`);
    }
}
