import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, rmdirSync, unlinkSync, writeFileSync, existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
// Exclusive mkdir never replaces a legacy file, even on Windows. Only the exact owner's marker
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
    // An empty directory may belong to a live writer between mkdir and marker creation.
    if (!names.length)
        return;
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
    const deadline = performance.now() + 2000;
    let owned = false;
    try {
        mkdirSync(path.dirname(file), { recursive: true });
        for (;;) {
            if (signal?.aborted)
                return 'cancelled';
            try {
                mkdirSync(lock);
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
        try {
            writeFileSync(path.join(lock, token), '', { flag: 'wx' });
        }
        catch (e) {
            owned = false;
            try {
                rmdirSync(lock);
            }
            catch { /* only remove our still-empty reservation */ }
            throw e;
        }
        return change();
    }
    catch (e) {
        return e.code ?? 'review write failed';
    }
    finally {
        if (owned)
            remove(lock, token);
    }
}
