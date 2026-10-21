// ============================================================
// PLATFORM LAYER
// ============================================================
// Everything that differs between Windows and Linux lives here, so the
// rest of the bot never needs to know which OS it runs on:
//
//   - spawnServer(folder)      start the Bedrock server in a folder
//   - killPid(pid, opts)       kill a process we did not spawn ("adopted")
//   - findBedrockProcesses()   list running Bedrock server processes
//   - isPidAlive(pid)          check that a PID still exists
//   - extractZip(zip, dest)    extract the downloaded server zip
//   - downloadType(preview)    Mojang API "downloadType" for this OS
//   - exeName                  server executable name (for log messages)
//
// The platform is detected with process.platform. It can be forced with
// PLATFORM in config.js ("auto" | "windows" | "linux").

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

let configured = "auto";
try {
    configured = String(require("./config").PLATFORM || "auto").toLowerCase();
} catch {
    // config.js not loadable here: fall back to auto-detection
}

function resolvePlatform() {
    if (configured === "windows" || configured === "linux") return configured;
    if (process.platform === "win32") return "windows";
    if (process.platform === "linux") return "linux";
    throw new Error(
        `Unsupported platform "${process.platform}". Supported: Windows and Linux ` +
        `(you can force one with PLATFORM in config.js).`
    );
}

const PLATFORM = resolvePlatform();
const IS_WINDOWS = PLATFORM === "windows";

//------------------------------------------------------
// WINDOWS IMPLEMENTATION
//------------------------------------------------------

function runPowerShell(script) {
    return new Promise((resolve, reject) => {
        const ps = spawn("powershell.exe", [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            script
        ]);

        let stdout = "";
        let stderr = "";

        ps.stdout.on("data", d => stdout += d.toString());
        ps.stderr.on("data", d => stderr += d.toString());

        ps.on("close", code => {
            if (code !== 0 && !stdout) {
                return reject(new Error(stderr || `PowerShell exited with code ${code}`));
            }
            resolve(stdout.trim());
        });

        ps.on("error", reject);
    });
}

const windows = {
    exeName: "bedrock_server.exe",

    spawnServer(versionFolder) {
        return spawn("bedrock_server.exe", [], {
            cwd: versionFolder,
            shell: true,
            windowsHide: false
        });
    },

    killPid(pid) {
        spawn("taskkill", ["/PID", String(pid), "/T", "/F"]);
    },

    async findBedrockProcesses() {
        const script =
            "Get-CimInstance Win32_Process -Filter \"Name='bedrock_server.exe'\" " +
            "| Select-Object ProcessId, ExecutablePath | ConvertTo-Json -Compress";

        let out;
        try {
            out = await runPowerShell(script);
        } catch (err) {
            console.error(" Error while searching for bedrock_server.exe processes:", err.message);
            return [];
        }

        if (!out) return [];

        let parsed;
        try {
            parsed = JSON.parse(out);
        } catch {
            return [];
        }

        // ConvertTo-Json returns a single object (not an array) for one result
        const list = Array.isArray(parsed) ? parsed : [parsed];

        return list
            .filter(p => p && p.ProcessId)
            .map(p => ({
                pid: p.ProcessId,
                executablePath: p.ExecutablePath || ""
            }));
    },

    async isPidAlive(pid) {
        if (!pid) return false;
        const script = `Get-Process -Id ${pid} -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id`;
        try {
            const out = await runPowerShell(script);
            return out.trim() === String(pid);
        } catch {
            return false;
        }
    },

    async extractZip(zipPath, destDir) {
        await fs.promises.mkdir(destDir, { recursive: true });
        // -Force overwrites files; -Path/-DestinationPath require quotes for paths with spaces
        const script = `Expand-Archive -Path "${zipPath}" -DestinationPath "${destDir}" -Force`;
        await runPowerShell(script);
    },

    downloadType(preview) {
        return preview ? "serverBedrockPreviewWindows" : "serverBedrockWindows";
    }
};

//------------------------------------------------------
// LINUX IMPLEMENTATION
//------------------------------------------------------

const LINUX_EXE = "bedrock_server";

/** Resolve /proc/<pid>/exe, or null if it cannot be read (gone / not ours). */
function readExePath(pid) {
    try {
        // A replaced/deleted binary is reported with a " (deleted)" suffix
        return fs.readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, "");
    } catch {
        return null;
    }
}

const linux = {
    exeName: LINUX_EXE,

    spawnServer(versionFolder) {
        const exePath = path.join(versionFolder, LINUX_EXE);
        try {
            fs.chmodSync(exePath, 0o755); // the zip may not keep the executable bit
        } catch {
            // missing file: spawn below reports the real error
        }

        const ld = process.env.LD_LIBRARY_PATH;
        // "trap '' PIPE" makes the server ignore SIGPIPE (ignored signals survive
        // exec). Without it, if the bot stops while the server is running, the
        // server would be killed on its next write to the closed stdout pipe, and
        // could not be re-adopted by the bot at the next start.
        return spawn("sh", ["-c", `trap '' PIPE; exec ./${LINUX_EXE}`], {
            cwd: versionFolder,
            env: { ...process.env, LD_LIBRARY_PATH: ld ? `.:${ld}` : "." }
        });
    },

    killPid(pid, { force = false } = {}) {
        try {
            process.kill(pid, force ? "SIGKILL" : "SIGTERM");
        } catch (err) {
            if (err.code !== "ESRCH") {
                console.error(` Could not kill PID ${pid}:`, err.message);
            }
        }
    },

    async findBedrockProcesses() {
        let entries;
        try {
            entries = fs.readdirSync("/proc");
        } catch (err) {
            console.error(" Error while reading /proc:", err.message);
            return [];
        }

        const found = [];
        for (const entry of entries) {
            if (!/^\d+$/.test(entry)) continue;
            const exe = readExePath(entry);
            if (exe && path.basename(exe) === LINUX_EXE) {
                found.push({ pid: Number(entry), executablePath: exe });
            }
        }
        return found;
    },

    async isPidAlive(pid) {
        if (!pid) return false;
        try {
            process.kill(pid, 0);
        } catch (err) {
            if (err.code !== "EPERM") return false; // ESRCH: no such process
        }
        // Guard against PID reuse: if we can read the executable, it must still be the server
        const exe = readExePath(pid);
        return exe === null || path.basename(exe) === LINUX_EXE;
    },

    extractZip(zipPath, destDir) {
        return new Promise((resolve, reject) => {
            fs.promises.mkdir(destDir, { recursive: true }).then(() => {
                const proc = spawn("unzip", ["-o", "-q", zipPath, "-d", destDir]);

                let stderr = "";
                proc.stderr.on("data", d => stderr += d.toString());

                proc.on("error", err => {
                    if (err.code === "ENOENT") {
                        return reject(new Error(
                            "\"unzip\" not found. Install it (e.g. sudo apt install unzip, sudo pacman -S unzip)."
                        ));
                    }
                    reject(err);
                });

                proc.on("close", code => {
                    if (code !== 0) {
                        return reject(new Error(stderr.trim() || `unzip exited with code ${code}`));
                    }
                    resolve();
                });
            }, reject);
        });
    },

    downloadType(preview) {
        return preview ? "serverBedrockPreviewLinux" : "serverBedrockLinux";
    }
};

module.exports = {
    PLATFORM,
    IS_WINDOWS,
    ...(IS_WINDOWS ? windows : linux)
};
