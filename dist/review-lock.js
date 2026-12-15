import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync, existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
// Publish a nonempty directory atomically. Only the exact owner's marker
// can be unlinked. rmdir cannot remove a new, nonempty successor.
// A foreign/legacy lock or a reused pid is conservatively treated as busy.
function remove(dir, marker) {
    try {
        unlinkSync(path.join(dir, marker));
        rmdirSync(dir);
    }
    catch { /* another process won */ }
}
function recover(dir) {
    let names;
    try {
        names = readdirSync(dir);
    }
    catch {
        return;
    }
    if (!names.length) {
        try {
            rmdirSync(dir);
        }
        catch { /* raced */ }
        return;
    }
    const m = /^(\d+)-[a-f0-9-]{36}$/.exec(names[0]);
    if (!m || names.length !== 1)
        return;
    try {
        process.kill(Number(m[1]), 0);
    }
    catch (e) {
        if (e.code === 'ESRCH')
            remove(dir, names[0]);
    }
}
export async function underLock(file, change, signal) {
    const lock = file + '.lock';
    const token = process.pid + '-' + randomUUID();
    const staging = lock + '.' + token;
    const deadline = performance.now() + 2000;
    let owned = false;
    try {
        mkdirSync(path.dirname(file), { recursive: true });
        mkdirSync(staging);
        writeFileSync(path.join(staging, token), '', { flag: 'wx' });
        for (;;) {
            if (signal?.aborted)
                return 'cancelled';
            try {
                renameSync(staging, lock);
                owned = true;
                break;
            }
            catch (e) {
                const code = e.code;
                if (!['EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EPERM', 'EACCES'].includes(code ?? '') || (!existsSync(lock) && (code === 'EPERM' || code === 'EACCES')))
                    throw e;
            }
            if (performance.now() >= deadline)
                return 'the review file is held by another process';
            recover(lock);
            await delay(15, undefined, { signal });
        }
        return change();
    }
    catch (e) {
        return e.code ?? 'review write failed';
    }
    finally {
        remove(owned ? lock : staging, token);
    }
}
