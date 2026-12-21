import { promises as fs, statSync, mkdirSync, rmdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
/**
 * The project folder a client named as its root (MCP roots), taken when the server started outside any project
 * (outsideProject): Claude Desktop starts servers in its own folder or the home folder, where saved flows and a
 * project's config.json are not. Set once, by the server (index.ts); the command line never has one.
 */
let rootDir;
export const useRootDir = (dir) => { rootDir = dir; };
/**
 * A working folder outside any project where FastQA cannot keep its files, with no FASTQA_DIR and no root named: Claude
 * Desktop starts servers in C:\Windows\System32, and every screenshot, flow and report was lost there without a word.
 * The files then go to .fastqa in the home folder, and the first open says so. Checked once, by making a folder there
 * and removing it at once; a project folder is never checked (a write that fails there is said where it fails).
 */
let homeBase; // undefined: not checked yet; null: the working folder is used
let homeNote;
function usable(dir, parent) {
    try {
        return statSync(dir).isDirectory();
    }
    catch { /* not there yet */ }
    const probe = path.join(parent, `.fastqa-probe-${randomBytes(4).toString('hex')}`);
    try {
        mkdirSync(probe);
        rmdirSync(probe);
        return true;
    }
    catch {
        return false;
    }
}
function workingBase() {
    if (homeBase === undefined) {
        homeBase = null;
        const cwd = process.cwd();
        if (outsideProject(cwd) && !usable(path.join(cwd, '.fastqa'), cwd)) {
            homeBase = os.homedir();
            homeNote = `↳ files: ${path.join(homeBase, '.fastqa')} (this server started in ${cwd}, where it cannot write, and the client named no project folder)`;
        }
    }
    return homeBase ?? process.cwd();
}
/** Where flows, reports, artifacts, sessions and config.json live. */
export const FLOW_DIR = () => path.resolve(process.env.FASTQA_DIR || path.join(rootDir ?? workingBase(), '.fastqa'));
/** The line that says the files went to the home folder because the working folder cannot be written: once. */
export function takeHomeNote() { FLOW_DIR(); const n = homeNote; homeNote = undefined; return n; }
/** A working folder no project lives in: the home folder, a drive's root, an app's, a package cache's or the system's. */
export function outsideProject(cwd = process.cwd(), home = os.homedir()) {
    const c = path.resolve(cwd);
    if (c === path.resolve(home) || c === path.parse(c).root)
        return true;
    // AppData holds the apps' folders (Claude Desktop's own) but also the temp folder, where a scratch project may live
    return /[\\/](AppData(?![\\/]Local[\\/]Temp([\\/]|$))|Program Files( \(x86\))?|Applications|Library|_npx|node_modules|System32|Windows|\.npm|\.bun|\.cache)([\\/]|$)/i.test(c);
}
/**
 * File-system safe name: no separators, no traversal. The letters and digits of every alphabet stay as they are ("Вход"
 * is not "-"), written one way whichever way their accents were typed. 80 characters at most, and 180 bytes: a file
 * system counts 255 bytes, and an ending and a temporary name are added to it.
 */
export const safe = (n) => {
    let out = '';
    let bytes = 0;
    let chars = 0;
    for (const c of n.normalize('NFC').replace(/[^\w.\-\p{L}\p{N}\p{M}]+/gu, '-')) {
        bytes += Buffer.byteLength(c);
        if (++chars > 80 || bytes > 180)
            break;
        out += c;
    }
    return out;
};
/** The name 1.4.4 and earlier gave the same file: every letter outside a-z was a "-". */
export const safeBefore145 = (n) => n.replace(/[^\w.-]+/g, '-').slice(0, 80);
/** Path relative to the fastqa dir with forward slashes, for use inside artifacts (never absolute). */
export const rel = (file) => path.relative(FLOW_DIR(), file).split(path.sep).join('/');
/** Write to a temp file in the same directory, then rename: readers never see a half-written file. */
export async function writeAtomic(file, data) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
    await fs.writeFile(tmp, data);
    // On Windows a rename onto a file that another process is replacing at the same moment fails with EPERM/EBUSY.
    // Retry briefly, bounded; the last writer wins and the target is always a complete file.
    for (let attempt = 0;; attempt++) {
        try {
            await fs.rename(tmp, file);
            return;
        }
        catch (e) {
            if (attempt < 20 && ['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) {
                await new Promise((r) => setTimeout(r, 15 + attempt * 10));
                continue;
            }
            await fs.rm(tmp, { force: true });
            throw e;
        }
    }
}
/** A file that already exists (writeNew). */
export class FileExistsError extends Error {
}
/**
 * FQA-21: creates a file that must not exist yet, atomically and without ever replacing one: the content is written to a
 * temp file and hard-linked to its name, which fails when the name exists, also when another process creates it at the
 * same moment. Where hard links are not available (some network or FAT drives), an exclusive create is used instead.
 */
export async function writeNew(file, data) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
    await fs.writeFile(tmp, data);
    try {
        await fs.link(tmp, file);
    }
    catch (e) {
        if (e?.code === 'EEXIST') {
            await fs.rm(tmp, { force: true });
            throw new FileExistsError(`${path.basename(file)} exists`);
        }
        if (!['EPERM', 'ENOTSUP', 'EXDEV', 'ENOSYS', 'EINVAL'].includes(e?.code)) {
            await fs.rm(tmp, { force: true });
            throw e;
        }
        await fs.rm(tmp, { force: true });
        try {
            await fs.writeFile(file, data, { flag: 'wx' });
        }
        catch (e2) {
            if (e2?.code === 'EEXIST')
                throw new FileExistsError(`${path.basename(file)} exists`);
            throw e2;
        }
        return;
    }
    await fs.rm(tmp, { force: true });
}
/**
 * Screenshots are bounded: keeps the newest `max` files that fastqa wrote into artifacts/ (fail-<time>.jpg,
 * shot-<time>.jpg and <flow>-<run id or time>.jpg). Anything else in that directory is never touched.
 * `keep`: the file that was written just now and that a result is about to name: it is not the one that makes room.
 */
export async function pruneScreenshots(max, keep) {
    const dir = path.join(FLOW_DIR(), 'artifacts');
    const names = (await fs.readdir(dir).catch(() => [])).filter((n) => /^(fail-\d+|.+-(\d{8}T\d{6}Z-[0-9a-f]{8}|\d{13}))\.jpg$/.test(n));
    if (names.length <= max)
        return;
    const files = [];
    for (const n of names) {
        const st = await fs.lstat(path.join(dir, n)).catch(() => undefined);
        if (st?.isFile())
            files.push({ n, t: st.mtimeMs });
    }
    // the bound is shared: the oldest go first, and images the agent asked for (shot-…) go before failure screenshots.
    // One kept within the last minute is named by a result that is still being read (another lane may keep its own in
    // the same moment): it makes room only when nothing else is left, and the one written just now never does.
    files.sort((a, b) => a.t - b.t);
    const fresh = Date.now() - 60_000;
    const asked = files.filter((f) => f.n.startsWith('shot-'));
    const order = [...asked.filter((f) => f.t < fresh), ...files.filter((f) => !f.n.startsWith('shot-')), ...asked.filter((f) => f.t >= fresh)].filter((f) => f.n !== keep);
    for (const f of order.slice(0, Math.max(0, files.length - max)))
        await fs.rm(path.join(dir, f.n), { force: true }).catch(() => { });
}
/**
 * Keeps an image the agent asked for as artifacts/shot[-<lane>]-<ms>.jpg, within the same bound as failure screenshots.
 * Never replaces a file. The path, or undefined when the image could not be kept (the screenshot itself is still returned).
 */
export async function saveShot(buf, lane, max) {
    try {
        const dir = path.join(FLOW_DIR(), 'artifacts');
        for (let t = Date.now(), i = 0; i < 100; i++, t++) {
            const file = path.join(dir, lane ? `shot-${lane}-${t}.jpg` : `shot-${t}.jpg`);
            try {
                await writeNew(file, buf);
            }
            catch (e) {
                if (e instanceof FileExistsError)
                    continue;
                throw e;
            }
            await pruneScreenshots(max, path.basename(file)).catch(() => { });
            return file;
        }
    }
    catch { /* the image is still returned */ }
    return undefined;
}
/** Resolve a user-supplied relative path inside the fastqa dir (or the project dir). Rejects traversal and absolute escapes. */
export function inside(base, p) {
    const full = path.resolve(base, p);
    const relp = path.relative(base, full);
    if (relp.startsWith('..') || path.isAbsolute(relp))
        throw new Error(`Path "${p}" is outside ${base}`);
    return full;
}
