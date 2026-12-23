// Backup before a version change:
//   BACKUP_DIR/<bedrock|java>/<server key>/<YYYY-MM-DD>[_n]/
const fs = require("fs");
const path = require("path");
const config = require("./config");

const NAME_RE = /^(\d{4}-\d{2}-\d{2})(?:_(\d+))?$/;

function today() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Oldest first. */
function listBackups(dir) {
    const key = n => { const m = n.match(NAME_RE); return [m[1], Number(m[2] || 1)]; };
    return fs.readdirSync(dir).filter(n => NAME_RE.test(n)).sort((a, b) => {
        const [da, na] = key(a), [db, nb] = key(b);
        return da.localeCompare(db) || na - nb;
    });
}

/** Copies the existing items of sourceDir. Throws if the copy fails. */
async function backupServer({ type, key, sourceDir, items }) {
    const present = items.filter(i => fs.existsSync(path.join(sourceDir, i)));
    if (present.length === 0) return null; // nothing to save yet

    const base = path.join(config.BACKUP_DIR || path.join(__dirname, "backups"), type, key);
    await fs.promises.mkdir(base, { recursive: true });

    // Always above the highest number used today: a number freed by the
    // rotation must not be reused, or the new backup would count as the oldest
    const date = today();
    const last = listBackups(base).filter(n => n.startsWith(date)).pop();
    const name = last ? `${date}_${Number(last.split("_")[1] || 1) + 1}` : date;

    // Copy into a ".partial" folder: an incomplete copy is never counted as a backup
    const dest = path.join(base, name);
    const partial = `${dest}.partial`;
    await fs.promises.rm(partial, { recursive: true, force: true });
    for (const item of present) {
        await fs.promises.cp(path.join(sourceDir, item), path.join(partial, item), { recursive: true });
    }
    await fs.promises.rename(partial, dest);
    console.log(` Backup saved: ${dest}`);

    const max = config.MAX_BACKUPS ?? 5;
    if (max > 0) {
        for (const old of listBackups(base).slice(0, -max)) {
            try {
                await fs.promises.rm(path.join(base, old), { recursive: true, force: true });
            } catch (err) {
                console.warn(` Could not delete old backup ${old}: ${err.message}`);
            }
        }
    }
    return dest;
}

module.exports = { backupServer };
