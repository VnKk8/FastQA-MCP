import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
/** Where flows, reports, artifacts, sessions and config.json live. */
export const FLOW_DIR = () => path.resolve(process.env.FASTQA_DIR || path.join(process.cwd(), '.fastqa'));
/** File-system safe name: no separators, no traversal. */
export const safe = (n) => n.replace(/[^\w.-]+/g, '-').slice(0, 80);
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
 * Failure screenshots are bounded: keeps the newest `max` files that fastqa wrote into artifacts/ (fail-<time>.jpg and
 * <flow>-<run id or time>.jpg). Anything else in that directory is never touched.
 */
export async function pruneScreenshots(max) {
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
    files.sort((a, b) => b.t - a.t);
    for (const f of files.slice(max))
        await fs.rm(path.join(dir, f.n), { force: true }).catch(() => { });
}
/** Resolve a user-supplied relative path inside the fastqa dir (or the project dir). Rejects traversal and absolute escapes. */
export function inside(base, p) {
    const full = path.resolve(base, p);
    const relp = path.relative(base, full);
    if (relp.startsWith('..') || path.isAbsolute(relp))
        throw new Error(`Path "${p}" is outside ${base}`);
    return full;
}
