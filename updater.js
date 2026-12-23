// ============================================================
// UPDATER
// ============================================================
// Every day, during the 02:00-05:00 window, check for a new Bedrock
// server version through the official Mojang API and, if available,
// update each server configured in config.js SERVERS:
//
//   1. if players are online, warn them in MC chat and Discord,
//      wait N seconds, then send "stop" (including the save)
//   2. download the official zip for the new version
//   3. extract it into a temporary folder
//   4. start the new server executable once (the first run may require
//      admin rights on Windows) to generate its default files, then stop it
//   5. copy worlds/, permissions.json, server.properties,
//      allowlist.json, resource_packs/, behavior_packs/, and the
//      world_resource_packs.json / world_behavior_packs.json manifests
//      (installed mods/texture packs) from the old installation to the new one
//   6. move the new folder into place and delete the old one
//   7. restart the server if it was running before the update
//
// If anything goes wrong midway, the old folder is NEVER deleted until
// the new one is ready and verified: leaving duplicates on disk is
// preferable to losing a world.

const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const {
    VERSION_API_URL,
    UPDATE_TMP_DIR,
    FILES_TO_PRESERVE,
    UPDATE_KICK_WARNING_SECONDS
} = require("./config");
const { findVersionFolder, extractVersionFromFolderName } = require("./serverFolder");
const platform = require("./platform");
const { backupServer } = require("./backup");

/**
 * Like fsp.rm(path, { recursive: true, force: true }), but retries on
 * EBUSY/EPERM/ENOTEMPTY. On Windows, LevelDB files inside worlds/ (e.g.
 * MANIFEST-*) can stay locked for a moment after the owning process
 * closes them or after a preceding fs.cp read, so an immediate rm can
 * fail even though the lock releases within a second or two.
 */
async function rmWithRetry(targetPath, { retries = 5, delayMs = 1000 } = {}) {
    for (let attempt = 1; attempt <= retries; attempt++) {
        try {
            await fsp.rm(targetPath, { recursive: true, force: true });
            return;
        } catch (err) {
            const retryable = err && (err.code === "EBUSY" || err.code === "EPERM" || err.code === "ENOTEMPTY");
            if (!retryable || attempt === retries) {
                throw err;
            }
            console.warn(` rm ${targetPath} failed (${err.code}), retry ${attempt}/${retries} in ${delayMs}ms...`);
            await new Promise(r => setTimeout(r, delayMs));
        }
    }
}

/** Query the official Mojang API and return { version, url } for this OS. */
async function fetchLatestVersion(preview) {
    const res = await fetch(VERSION_API_URL);
    if (!res.ok) {
        throw new Error(`Mojang version API returned ${res.status}`);
    }
    const data = await res.json();
    const links = data && data.result && data.result.links;
    if (!Array.isArray(links)) {
        throw new Error("Unexpected Mojang API response format");
    }

    const downloadType = platform.downloadType(preview);
    const link = links.find(l => l.downloadType === downloadType);
    if (!link) {
        throw new Error(`Download link not found in the API response (${downloadType})`);
    }

    const match = link.downloadUrl.match(/bedrock-server-(.+?)\.zip$/i);
    const version = match ? match[1] : null;

    return { version, url: link.downloadUrl };
}

async function downloadZip(url, destPath) {
    const res = await fetch(url);
    if (!res.ok) {
        throw new Error(`Download failed: HTTP ${res.status}`);
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    await fsp.writeFile(destPath, buffer);
}

/**
 * Start the newly extracted server once (to generate default files),
 * then stop it after a few seconds.
 * 
 * Note (Windows): admin elevation is not required because Windows Firewall
 * is already configured to allow bedrock_server.exe without prompts (see README).
 */
async function firstRunServer(versionFolderPath) {
    return new Promise((resolve) => {
        const proc = platform.spawnServer(versionFolderPath);

        // Let the server run for a few seconds, then stop it with "stop"
        setTimeout(() => {
            try {
                proc.stdin.write("stop\n");
            } catch {
                // If stdin is unavailable, force-kill the process
                proc.kill();
            }
            resolve();
        }, 10000); // 10 seconds to initialize

        proc.on("error", resolve);
        proc.on("close", resolve);
    });
}

async function copyPreservedFiles(oldVersionFolder, newVersionFolder) {
    for (const item of FILES_TO_PRESERVE) {
        const src = path.join(oldVersionFolder, item);
        const dest = path.join(newVersionFolder, item);

        const exists = await fsp.access(src).then(() => true).catch(() => false);
        if (!exists) {
            console.warn(` ${item} not found in ${oldVersionFolder}; skipping.`);
            continue;
        }

        // Remove the generated default counterpart from the new folder, if present
        await rmWithRetry(dest);
        await fsp.cp(src, dest, { recursive: true });
        console.log(` Copied ${item} to the new installation.`);
    }
}

/**
 * Run the complete update flow for ONE server (root directory).
 * `serverManager` is the corresponding ServerManager instance: it is
 * used to check whether the server was running, stop/restart it, and warn players.
 *
 * `newVersion` and `downloadUrl` are already resolved by the caller,
 * so the version check runs only once for both servers.
 */
async function updateServer({ rootDir, serverManager, newVersion, downloadUrl, notify, forceUpdate = false }) {
    const oldVersionFolder = findVersionFolder(rootDir);
    const oldVersion = oldVersionFolder ? extractVersionFromFolderName(oldVersionFolder) : null;
    const mode = serverManager.preview ? "preview" : "stable";

    // forceUpdate is set when the stable/preview channel changed since the
    // last install: version numbers between the two channels are not
    // comparable (preview is usually numerically ahead), so an equal or even
    // "lower" version number must still trigger a re-download in that case.
    if (oldVersion === newVersion && !forceUpdate) {
        return { updated: false, reason: "already up to date", mode };
    }

    if (serverManager.updateLocked) {
        return { updated: false, skipped: true, reason: "an update is already in progress", mode };
    }

    // Locked for the whole update (nightly or manual): !start is refused
    serverManager.lockForUpdate();
    const wasRunning = serverManager.isRunning();
    try {

    // 1. warn and kick players if necessary
    if (wasRunning && serverManager.playersOnline > 0 && serverManager.process) {
        const warnMsg = `The server will update in ${UPDATE_KICK_WARNING_SECONDS} seconds (v${newVersion}). Saving...`;
        try {
            serverManager.process.stdin.write(`say ${warnMsg}\n`);
        } catch { /* Ignore if stdin is unavailable. */ }
        if (notify) await notify(` ${serverManager.label}: ${warnMsg}`);
        await new Promise(r => setTimeout(r, UPDATE_KICK_WARNING_SECONDS * 1000));
    }

    // 2. gracefully stop the server if running (save the world before updating)
    if (wasRunning) {
        const pid = serverManager.process?.pid ?? serverManager.adoptedPid;
        serverManager.stop({ reason: `update to v${newVersion}` });
        // Wait until the process has actually closed
        await waitUntilStopped(serverManager, 60000);
        // An adopted process is forgotten at once: wait for its real exit
        for (let i = 0; i < 60 && pid && await platform.isPidAlive(pid); i++) await new Promise(r => setTimeout(r, 1000));
        if (pid && await platform.isPidAlive(pid)) throw new Error("The server did not stop: update aborted");
    }

    // 3. download
    await fsp.mkdir(UPDATE_TMP_DIR, { recursive: true });
    const zipPath = path.join(UPDATE_TMP_DIR, `bedrock-server-${newVersion}.zip`);
    console.log(` Downloading version ${newVersion}...`);
    await downloadZip(downloadUrl, zipPath);

    // Backup before changing version (a failure aborts the update)
    if (oldVersionFolder) {
        if (serverManager.isRunning()) throw new Error("The server did not stop: update aborted");
        await backupServer({
            type: "bedrock", key: serverManager.name,
            sourceDir: oldVersionFolder, items: FILES_TO_PRESERVE
        });
    }

    // 4. extract into a dedicated temporary folder
    const extractDir = path.join(UPDATE_TMP_DIR, `extract-${newVersion}-${Date.now()}`);
    console.log(" Extracting zip...");
    await platform.extractZip(zipPath, extractDir);

    // Final destination inside the server root
    const newVersionFolder = path.join(rootDir, `bedrock-server-${newVersion}`);
    await fsp.mkdir(rootDir, { recursive: true });

    // Same version again (channel switch): keep the installed folder, which
    // holds the worlds, under another name until the new one is complete
    let previousFolder = oldVersionFolder;
    if (oldVersionFolder === newVersionFolder) {
        previousFolder = path.join(rootDir, `previous-${path.basename(oldVersionFolder)}-${Date.now()}`);
        await fsp.rename(oldVersionFolder, previousFolder);
    }

    try {
    await rmWithRetry(newVersionFolder);
    await moveFolder(extractDir, newVersionFolder);

    // 5. first run to generate the default configuration, then stop
    console.log("First run to generate the configuration...");
    try {
        await firstRunServer(newVersionFolder);
        await new Promise(r => setTimeout(r, 3000)); // Give the process time to terminate
    } catch (err) {
        console.error("Error during first run:", err.message);
        if (notify) await notify(`First run error for ${serverManager.label}: ${err.message}. Check manually.`);
    }

    // 6. copy preserved files from the old installation
    if (previousFolder) {
        await copyPreservedFiles(previousFolder, newVersionFolder);
    }
    } catch (err) {
        // Put the installed folder back where it was
        if (previousFolder !== oldVersionFolder) {
            await rmWithRetry(newVersionFolder);
            await fsp.rename(previousFolder, oldVersionFolder);
        }
        throw err;
    }

    // 7. remove the old folder ONLY after the new one is ready
    if (previousFolder) {
        await rmWithRetry(previousFolder);
        console.log(` Removed old installation: ${previousFolder}`);
    }

    // Clean up the temporary zip
    await fsp.rm(zipPath, { force: true });

    } finally {
        serverManager.unlockAfterUpdate();
    }

    // 8. restart if it was running before (not reached if the update failed)
    if (wasRunning) {
        serverManager.start();
    }

    return { updated: true, from: oldVersion, to: newVersion, mode };
}

/** rename(), or copy when the two folders are on different disks. */
async function moveFolder(source, dest) {
    try {
        await fsp.rename(source, dest);
    } catch (err) {
        if (err.code !== "EXDEV") throw err;
        // The temporary name is not seen as an installation if the copy stops
        const partial = path.join(path.dirname(dest), `partial-${path.basename(dest)}`);
        await rmWithRetry(partial);
        await fsp.cp(source, partial, { recursive: true });
        await fsp.rename(partial, dest);
        await rmWithRetry(source);
    }
}

/** Owner DM for a failed update. */
function updateFailureMessage(label, rootDir, err) {
    let message = ` Update failed for ${label}: ${err.message}\nThe server was not restarted.`;
    let folders = [];
    try {
        folders = fs.readdirSync(rootDir).filter(n => /^bedrock-server-/i.test(n));
    } catch { /* root not readable: nothing to add */ }
    if (folders.length > 1) {
        message += `\nCheck these folders before !start (the new one may not contain your worlds): ${folders.join(", ")}`;
    }
    return message;
}

function waitUntilStopped(serverManager, timeoutMs) {
    return new Promise(resolve => {
        const start = Date.now();
        const interval = setInterval(() => {
            if (!serverManager.isRunning() || Date.now() - start > timeoutMs) {
                clearInterval(interval);
                resolve();
            }
        }, 1000);
    });
}

module.exports = { fetchLatestVersion, updateServer, updateFailureMessage };
