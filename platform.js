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
//   - checkRequirements()      { ok, message }: is this machine able to run the server?
//
// On Linux ARM64 the (x86_64) Bedrock server is run through box64. The bot
// never installs box64: it only checks that it exists and, if not, reports it.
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

    checkRequirements() {
        return { ok: true, message: "" };
    },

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

    // Windows does not expose the working folder: only servers started with
    // the full path of server.jar can be recognized (the bot always does).
    async findJavaProcesses() {
        const script =
            "Get-CimInstance Win32_Process -Filter \"Name='java.exe' OR Name='javaw.exe'\" " +
            "| Select-Object ProcessId, CommandLine | ConvertTo-Json -Compress";
        try {
            const out = await runPowerShell(script);
            if (!out) return [];
            return [].concat(JSON.parse(out)).flatMap(p => {
                const m = (p.CommandLine || "").match(/-jar\s+(?:"([^"]*server\.jar)"|(\S*server\.jar))/i);
                const jar = m && (m[1] || m[2]);
                return jar && path.isAbsolute(jar) ? [{ pid: p.ProcessId, executablePath: jar }] : [];
            });
        } catch (err) {
            console.error(" Error while searching for Java processes:", err.message);
            return [];
        }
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

// Linux on ARM64: the Bedrock build is x86_64 only, so it needs box64.
const IS_ARM64 = process.arch === "arm64";

/** Full path of the box64 executable, or null if it is not installed. */
function findBox64() {
    const dirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
    // systemd services may have a shorter PATH: also try the usual install folders
    for (const extra of ["/usr/local/bin", "/usr/bin"]) {
        if (!dirs.includes(extra)) dirs.push(extra);
    }
    for (const dir of dirs) {
        const candidate = path.join(dir, "box64");
        try {
            fs.accessSync(candidate, fs.constants.X_OK);
            return candidate;
        } catch {
            // not here: try the next folder
        }
    }
    return null;
}

/**
 * Path of the Bedrock server executable behind a PID, or null if the PID is
 * not a Bedrock server. Handles both a native process (exe = bedrock_server)
 * and one run through box64 (exe = box64, cmdline = "box64 ./bedrock_server").
 */
function bedrockPathOfPid(pid) {
    const exe = readExePath(pid);
    if (!exe) return null;
    if (path.basename(exe) === LINUX_EXE) return exe;

    if (!path.basename(exe).startsWith("box64")) return null;
    try {
        const args = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
        const target = args.slice(1).find(a => path.basename(a) === LINUX_EXE);
        if (!target) return null;
        return path.resolve(fs.readlinkSync(`/proc/${pid}/cwd`), target);
    } catch {
        return null;
    }
}

/** Full path of the server.jar a Java PID is running, or null. */
function javaJarOfPid(pid) {
    const exe = readExePath(pid);
    if (!exe || !path.basename(exe).startsWith("java")) return null;
    try {
        const args = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
        const jar = args[args.indexOf("-jar") + 1];
        if (!args.includes("-jar") || path.basename(jar) !== "server.jar") return null;
        return path.resolve(fs.readlinkSync(`/proc/${pid}/cwd`), jar);
    } catch {
        return null;
    }
}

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

    /** On ARM64 the server needs box64: say so if it is missing, say nothing otherwise. */
    checkRequirements() {
        if (!IS_ARM64) return { ok: true, message: "" };
        if (findBox64()) return { ok: true, message: "" };
        return {
            ok: false,
            message:
                "This machine is ARM64, but the Bedrock server is x86_64 only and needs box64 to run, " +
                "and box64 was not found. Build and install it yourself (see " +
                "https://github.com/ptitSeb/box64/blob/main/docs/COMPILE.md), make sure it is in the PATH, " +
                "then restart the bot."
        };
    },

    spawnServer(versionFolder) {
        const exePath = path.join(versionFolder, LINUX_EXE);
        try {
            fs.chmodSync(exePath, 0o755); // the zip may not keep the executable bit
        } catch {
            // missing file: spawn below reports the real error
        }

        const ld = process.env.LD_LIBRARY_PATH;

        if (IS_ARM64) {
            // Run the x86_64 server through box64 (same "trap" trick as below).
            // box64 looks for the server's x86_64 libraries in BOX64_LD_LIBRARY_PATH.
            const box64 = findBox64();
            const bld = process.env.BOX64_LD_LIBRARY_PATH;
            return spawn("sh", ["-c", `trap '' PIPE; exec "${box64}" ./${LINUX_EXE}`], {
                cwd: versionFolder,
                env: { ...process.env, BOX64_LD_LIBRARY_PATH: bld ? `.:${bld}` : "." }
            });
        }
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
            const exe = bedrockPathOfPid(entry);
            if (exe) {
                found.push({ pid: Number(entry), executablePath: exe });
            }
        }
        return found;
    },

    async findJavaProcesses() {
        const found = [];
        for (const entry of fs.readdirSync("/proc")) {
            if (!/^\d+$/.test(entry)) continue;
            const jar = javaJarOfPid(entry);
            if (jar) found.push({ pid: Number(entry), executablePath: jar });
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
        // (either bedrock_server itself or box64 running it)
        const exe = readExePath(pid);
        return exe === null || bedrockPathOfPid(pid) !== null || javaJarOfPid(pid) !== null;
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
