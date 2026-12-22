// ============================================================
// JAVA EDITION (official server.jar)
// ============================================================
// The server folder (rootDir) contains server.jar, the world and the
// config files. A version change only replaces server.jar.
// Downgrades are refused by comparing data versions (world format).

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");
const { spawn, spawnSync } = require("child_process");
const config = require("./config");
const { backupServer } = require("./backup");
const platform = require("./platform");
const { pingJavaPlayerCount } = require("./ping");

const MANIFEST_URL = "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
const BACKUP_FILES = [
    "server.properties", "ops.json", "whitelist.json",
    "banned-players.json", "banned-ips.json", "usercache.json"
];

const jarPath = rootDir => path.join(path.resolve(rootDir), "server.jar");
const javaBin = () => config.JAVA_PATH || "java";

function levelName(rootDir) {
    try {
        const props = fs.readFileSync(path.join(rootDir, "server.properties"), "utf8");
        const m = props.match(/^level-name=(.*)$/m);
        if (m && m[1].trim()) return m[1].trim();
    } catch { /* not created yet */ }
    return "world";
}

/** Read version.json from inside a server jar (a zip), or null. */
function readJarInfo(file) {
    try {
        const zip = fs.readFileSync(file);
        const end = zip.lastIndexOf(Buffer.from("504b0506", "hex"));
        let pos = zip.readUInt32LE(end + 16);
        for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
            const nameLen = zip.readUInt16LE(pos + 28);
            if (zip.toString("utf8", pos + 46, pos + 46 + nameLen) === "version.json") {
                const local = zip.readUInt32LE(pos + 42);
                const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
                const raw = zip.subarray(start, start + zip.readUInt32LE(pos + 20));
                const json = JSON.parse(zip.readUInt16LE(pos + 10) === 8 ? zlib.inflateRawSync(raw) : raw);
                return { id: json.id, dataVersion: json.world_version, java: json.java_version };
            }
            pos += 46 + nameLen + zip.readUInt16LE(pos + 30) + zip.readUInt16LE(pos + 32);
        }
    } catch { /* missing or unreadable jar */ }
    return null;
}

/** DataVersion stored in the world's level.dat, or 0 if there is no world. */
function worldDataVersion(rootDir) {
    const file = path.join(rootDir, levelName(rootDir), "level.dat");
    if (!fs.existsSync(file)) return 0;
    const data = zlib.gunzipSync(fs.readFileSync(file));
    const tag = Buffer.from("\x03\x00\x0bDataVersion", "latin1");
    const at = data.indexOf(tag);
    return at < 0 ? 0 : data.readInt32BE(at + tag.length);
}

/** Major version of the installed Java, or 0 if Java is missing. */
function installedJava() {
    const out = spawnSync(javaBin(), ["-version"], { encoding: "utf8" });
    const m = `${out.stderr}${out.stdout}`.match(/version "(\d+)(?:\.(\d+))?/);
    if (!m) return 0;
    return Number(m[1] === "1" ? m[2] : m[1]);
}

function javaProblem(required) {
    const found = installedJava();
    if (found && (!required || found >= required)) return null;
    return `Java ${required || ""} is required but ${found ? `Java ${found} was found` : "Java was not found"}. ` +
        "Install it yourself (or set JAVA_PATH in config.js).";
}

/** Checks before a start. Returns { ok, message } or { ok: true, spawn }. */
function prepareStart({ label, rootDir, port, memory, acceptEula }) {
    const jar = jarPath(rootDir);
    if (!fs.existsSync(jar)) {
        return { ok: false, message: ` No server.jar for ${label}: run !update first.` };
    }

    const problem = javaProblem(readJarInfo(jar)?.java);
    if (problem) return { ok: false, message: problem };

    const eula = path.join(rootDir, "eula.txt");
    const accepted = fs.existsSync(eula) && /^eula=true/m.test(fs.readFileSync(eula, "utf8"));
    if (!accepted) {
        if (!acceptEula) {
            return { ok: false, message: `The Minecraft EULA is not accepted: set acceptEula: true for ${label} in config.js.` };
        }
        fs.writeFileSync(eula, "eula=true\n");
    }

    const props = path.join(rootDir, "server.properties");
    if (!fs.existsSync(props)) fs.writeFileSync(props, `server-port=${port}\n`);

    return {
        ok: true,
        spawn: () => spawn(javaBin(), [`-Xmx${memory || "2G"}`, "-jar", jar, "nogui"], { cwd: rootDir })
    };
}

async function getJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Mojang API returned ${res.status}`);
    return res.json();
}

/** choice: "latest", "snapshot" or a version id. Returns the manifest entry or null. */
async function resolveVersion(choice) {
    const manifest = await getJson(MANIFEST_URL);
    const id = choice === "latest" ? manifest.latest.release
        : choice === "snapshot" ? manifest.latest.snapshot
        : choice;
    return manifest.versions.find(v => v.id === id) || null;
}

/**
 * Install or change the version of one Java server. Returns
 * { updated, from, to } or { updated: false, reason, refused?, skipped? }.
 */
async function updateJavaServer({ manager, choice, notify }) {
    if (manager.updateLocked) {
        return { updated: false, skipped: true, reason: "an update is already in progress" };
    }
    manager.lockForUpdate();

    const { rootDir, label } = manager;
    const jar = jarPath(rootDir);
    const newJar = `${jar}.new`;
    const wasRunning = manager.isRunning();
    let result;

    try {
        const target = await resolveVersion(choice);
        if (!target) return { updated: false, refused: true, reason: `version "${choice}" does not exist` };

        const installed = readJarInfo(jar);
        if (installed?.id === target.id) return { updated: false, reason: `already on ${target.id}` };

        // Guard against a server the bot could not recognize
        if (!wasRunning && await pingJavaPlayerCount(manager.port) !== null) {
            return { updated: false, refused: true, reason: `another server is answering on port ${manager.port}` };
        }

        const download = (await getJson(target.url)).downloads?.server;
        if (!download) return { updated: false, refused: true, reason: `${target.id} has no server download` };

        const res = await fetch(download.url);
        if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
        const bytes = Buffer.from(await res.arrayBuffer());
        if (crypto.createHash("sha1").update(bytes).digest("hex") !== download.sha1) {
            throw new Error("Downloaded server.jar is corrupted (SHA-1 mismatch)");
        }
        await fs.promises.mkdir(rootDir, { recursive: true });
        await fs.promises.writeFile(newJar, bytes);

        const next = readJarInfo(newJar);
        const current = Math.max(installed?.dataVersion || 0, worldDataVersion(rootDir));
        // Unknown versions are refused too, whenever there is something to lose
        const hasData = fs.existsSync(jar) || current > 0;
        if (hasData && (!current || !next?.dataVersion || next.dataVersion < current)) {
            return { updated: false, refused: true, reason: `${target.id} would be a downgrade (or cannot be verified)` };
        }
        const problem = javaProblem(next?.java);
        if (problem) return { updated: false, refused: true, reason: problem };

        if (wasRunning) {
            if (manager.process) {
                manager.process.stdin.write(`say The server is updating to ${target.id}. Saving...\n`);
                if (notify) await notify(` ${label}: updating to ${target.id}.`);
                await new Promise(r => setTimeout(r, config.UPDATE_KICK_WARNING_SECONDS * 1000));
            }
            const pid = manager.process?.pid ?? manager.adoptedPid;
            manager.stop({ reason: `update to ${target.id}` });
            // Wait for the real exit: the world may still be saving
            for (let i = 0; i < 60 && await platform.isPidAlive(pid); i++) await new Promise(r => setTimeout(r, 1000));
            if (await platform.isPidAlive(pid)) throw new Error("The server did not stop: update aborted");
        }

        await backupServer({
            type: "java", key: manager.name, sourceDir: rootDir,
            items: [levelName(rootDir), ...BACKUP_FILES]
        });
        await fs.promises.rename(newJar, jar);
        result = { updated: true, from: installed?.id || null, to: target.id };
    } finally {
        await fs.promises.rm(newJar, { force: true });
        manager.unlockAfterUpdate();
    }

    if (wasRunning) manager.start();
    return result;
}

module.exports = { prepareStart, updateJavaServer, readJarInfo, jarPath, javaProblem };
