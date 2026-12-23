// ============================================================
// SERVER MANAGER
// ============================================================
// Encapsulates all logic for ONE Bedrock server: start, graceful stop
// (the "stop" console command, not a hard kill), log-based player
// detection, empty-server shutdown, crash restart, and adoption of
// an existing process found at bot startup (started manually, or left
// running from before a bot restart).
//
// Known limitation: an "adopted" process does not expose its stdout
// to Node (it was not launched by this process), so while it remains
// "adopted" we cannot count online players or auto-shutdown/restart it.
// Full control returns after the first bot-managed stop+start.

const platform = require("./platform");
const { findVersionFolder } = require("./serverFolder");
const { isPidAlive } = require("./processDiscovery");
const { EMPTY_SHUTDOWN_MINUTES, START_IDLE_MINUTES = 10 } = require("./config");
const { pingPlayerCount, pingJavaPlayerCount } = require("./ping");
const java = require("./javaServer");

const MAX_CRASHES = 5;                       // consecutive crashes before giving up
const CRASH_RESTART_DELAY_MS = 10 * 1000;
const STABLE_UPTIME_MS = 5 * 60 * 1000;      // uptime that resets the crash counter
const LOG_TAIL_LINES = 20;

class ServerManager {
    /**
     * @param {object} opts
    * @param {string} opts.name - server key (from config.js SERVERS), used for logs and state
    * @param {string} opts.label - readable label for Discord messages
    * @param {string} opts.rootDir - container folder (contains bedrock-server-*)
     * @param {number} opts.port
    * @param {function} opts.onCrash - async callback(managerName) called on crash
    * @param {function} opts.onStateChange - callback(managerName, patch) to persist state
     */
    constructor({ name, label, rootDir, port, preview, type = "bedrock", memory, acceptEula, versionChoice, onCrash, onCrashLoop, onStateChange }) {
        this.name = name;
        this.label = label;
        this.rootDir = rootDir;
        this.port = port;
        this.preview = preview;
        this.type = type;
        this.memory = memory;
        this.acceptEula = acceptEula;
        this.versionChoice = versionChoice; // Java only, from config.js
        this.onCrash = onCrash;
        this.onCrashLoop = onCrashLoop;
        this.crashCount = 0;
        this.restartTimer = null;
        this.logTail = [];
        this.adoptedEmptySince = null;
        this.adoptedHadPlayers = false;
        this.onStateChange = onStateChange;

        this.process = null;          // ChildProcess (only when started by us)
        this.adoptedPid = null;       // PID of an external "adopted" process
        this.manualStop = false;
        this.playersOnline = 0;
        this.emptyTimeout = null;
        this.startedBy = null;        // "discord" | "external" | null
        this.updateLocked = false;    // true while a manual "!update" is running
    }

    /** True when the server is running, whether managed or adopted. */
    isRunning() {
        return !!this.process || !!this.adoptedPid;
    }

    /** Mark this manager as "adopted" by an already running process. */
    adopt(pid) {
        this.adoptedPid = pid;
        this.startedBy = "external";
        this.adoptedEmptySince = null;
        this.adoptedHadPlayers = false;
        this._persistState();
        console.log(` Server ${this.label}: adopted external process PID ${pid} (started manually or left running).`);
    }

    /** Periodically check that an adopted process is still alive. */
    async checkAdoptedStillAlive() {
        if (!this.adoptedPid) return;
        const alive = await isPidAlive(this.adoptedPid);
        if (!alive) {
            console.log(` Server ${this.label}: the adopted process (PID ${this.adoptedPid}) is no longer running.`);
            this.adoptedPid = null;
            this.startedBy = null;
            this._persistState();
            return;
        }
        await this._checkAdoptedEmpty();
    }

    /**
     * Adopted processes have no console, so players are counted by pinging
     * the server port. Linux only: Windows has no clean way to stop them.
     */
    async _checkAdoptedEmpty() {
        if (platform.IS_WINDOWS || this.updateLocked) return;
        const ping = this.type === "java" ? pingJavaPlayerCount : pingPlayerCount;
        const players = await ping(this.port);
        if (!this.adoptedPid) return;
        if (players !== 0) {
            this.adoptedEmptySince = null;
            if (players > 0) this.adoptedHadPlayers = true;
            return;
        }
        this.adoptedEmptySince ??= Date.now();
        const minutes = this.adoptedHadPlayers ? EMPTY_SHUTDOWN_MINUTES : START_IDLE_MINUTES;
        if (Date.now() - this.adoptedEmptySince >= minutes * 60 * 1000) {
            console.log(` Adopted server ${this.label} is empty; sending SIGTERM.`);
            platform.killPid(this.adoptedPid); // cleared by the alive check once it exits
        }
    }

    _persistState() {
        if (this.onStateChange) {
            this.onStateChange(this.name, {
                running: this.isRunning(),
                pid: this.process ? this.process.pid : this.adoptedPid,
                startedBy: this.startedBy
            });
        }
    }

    /** Prevent manual starts while a "!update"/"!updatepriv" run is in progress. */
    lockForUpdate() {
        this.updateLocked = true;
    }

    unlockAfterUpdate() {
        this.updateLocked = false;
    }

    /**
    * Start the server executable inside the versioned folder.
    * Returns { ok: bool, message: string }.
     */
    start({ autoRestart = false } = {}) {
        if (this.updateLocked) {
            return { ok: false, message: `Server ${this.label} is being updated; please try again later.` };
        }

        if (this.isRunning()) {
            return { ok: false, message: `Server ${this.label} is already running.` };
        }

        let launch;
        if (this.type === "java") {
            const prepared = java.prepareStart(this);
            if (!prepared.ok) return prepared;
            launch = prepared.spawn;
        } else {
            const requirements = platform.checkRequirements();
            if (!requirements.ok) {
                return { ok: false, message: requirements.message };
            }

            const versionFolder = findVersionFolder(this.rootDir);
            if (!versionFolder) {
                return { ok: false, message: ` No installation found for server ${this.label} in ${this.rootDir}.` };
            }
            launch = () => platform.spawnServer(versionFolder);
        }

        this._clearRestartTimer();
        if (!autoRestart) this.crashCount = 0;
        this.logTail = [];
        this.stopRequested = false;
        this.manualStop = false;
        this.playersOnline = 0;
        this.startedBy = "discord";

        console.log(` Starting server ${this.label}...`);

        this.process = launch();
        this.process.on("error", err => this._remember(err.message));
        const startedAt = Date.now();

        // Output arrives in arbitrary chunks: handle it one full line at a time
        let pending = "";
        this.process.stdout.on("data", data => {
            const lines = (pending + data.toString()).split("\n");
            pending = lines.pop();
            for (const line of lines) {
                this._remember(line);
                this._handleLogLine(line);
            }
        });
        this.process.stderr.on("data", data => {
            this._remember(data.toString());
            console.error(`${this.label.toUpperCase()} STDERR:`, data.toString());
        });

        this.process.on("close", async code => {
            // "stop" typed in the console or in game ends cleanly: not a crash
            const crashed = !this.manualStop && !(code === 0 && this.stopRequested);
            if (pending) this._remember(pending);
            this._clearEmptyTimeout();
            this.process = null;
            this.startedBy = null;
            this._persistState();

            if (!crashed) return;
            if (Date.now() - startedAt >= STABLE_UPTIME_MS) this.crashCount = 0;
            this.crashCount++;

            if (this.crashCount >= MAX_CRASHES) {
                if (this.onCrashLoop) {
                    await this.onCrashLoop(this.label, this.crashCount, code, this.logTail.join("\n"));
                }
                return;
            }

            // Armed before the DM, so !stop can cancel it straight away
            this.restartTimer = setTimeout(() => {
                this.restartTimer = null;
                this.start({ autoRestart: true });
            }, CRASH_RESTART_DELAY_MS);
            if (this.onCrash) await this.onCrash(this.name, this.label);
        });

        this._scheduleEmptyShutdown(START_IDLE_MINUTES);
        this._persistState();
        return { ok: true, message: ` Server ${this.label} started.` };
    }

    _remember(text) {
        this.logTail.push(...text.split("\n").map(l => l.trim()).filter(Boolean));
        this.logTail = this.logTail.slice(-LOG_TAIL_LINES);
    }

    _clearEmptyTimeout() {
        if (this.emptyTimeout) clearTimeout(this.emptyTimeout);
        this.emptyTimeout = null;
    }

    _clearRestartTimer() {
        if (this.restartTimer) clearTimeout(this.restartTimer);
        this.restartTimer = null;
    }

    _handleLogLine(line) {
        console.log(`${this.label.toUpperCase()}:`, line.trim());

        // Java: match the server's own message only, so chat cannot fake it
        const isJava = this.type === "java";
        const event = isJava && line.trim().match(/\[Server thread\/INFO\]: \w{1,16} (joined|left) the game$/)?.[1];

        // The server's own reply to a stop command (chat cannot fake it)
        const stopLine = isJava
            ? /\[Server thread\/INFO\]: (Stopping the server|\[\w{1,16}: Stopping the server\])$/.test(line.trim())
            : line.includes("Server stop requested");
        if (stopLine) this.stopRequested = true;

        if (isJava ? event === "joined" : line.includes("Player connected:")) {
            this.playersOnline++;
            this._clearEmptyTimeout();
        }

        if (isJava ? event === "left" : line.includes("Player disconnected:")) {
            this.playersOnline = Math.max(0, this.playersOnline - 1);
            if (this.playersOnline === 0) {
                this._scheduleEmptyShutdown();
            }
        }
    }

    _scheduleEmptyShutdown(minutes = EMPTY_SHUTDOWN_MINUTES) {
        if (this.emptyTimeout) clearTimeout(this.emptyTimeout);
        this.emptyTimeout = setTimeout(() => {
            console.log(` Server ${this.label} has been empty for ${minutes} minutes; shutting down automatically.`);
            this.stop({ reason: "inactivity" });
        }, minutes * 60 * 1000);
    }

    /**
    * Send the "stop" command to the process console (gracefully saving
    * the world). For an "adopted" process, kill its PID (taskkill on
    * Windows, SIGTERM on Linux) because stdin is unavailable.
     */
    stop({ reason = "manual request" } = {}) {
        if (this.restartTimer) {
            this._clearRestartTimer();
            return { ok: true, message: ` Automatic restart of server ${this.label} cancelled.` };
        }

        if (!this.isRunning()) {
            return { ok: false, message: `Server ${this.label} is already stopped.` };
        }

        this.manualStop = true;
        if (this.emptyTimeout) {
            clearTimeout(this.emptyTimeout);
            this.emptyTimeout = null;
        }

        if (this.process) {
            console.log(` Stopping server ${this.label} (${reason})...`);
            try {
                this.process.stdin.write("stop\n");
            } catch {
                // stdin is not writable: use a forced fallback
                platform.killPid(this.process.pid, { force: true });
            }
        } else if (this.adoptedPid) {
            console.log(` Stopping adopted server ${this.label} (PID ${this.adoptedPid}, ${reason})...`);
            platform.killPid(this.adoptedPid);
            this.adoptedPid = null;
            this.startedBy = null;
            this._persistState();
        }

        return { ok: true, message: ` Server ${this.label} is stopping.` };
    }

    /** Immediate forced kill, used only as a last resort (for example, a stuck update). */
    forceKill() {
        this.manualStop = true;
        if (this.process) {
            platform.killPid(this.process.pid, { force: true });
        } else if (this.adoptedPid) {
            platform.killPid(this.adoptedPid, { force: true });
        }
        this.process = null;
        this.adoptedPid = null;
        this.startedBy = null;
        this._persistState();
    }

    status() {
        if (this.process) return ` Server online (managed, ${this.playersOnline} players online)`;
        if (this.adoptedPid) return " Server online (started manually, player count unavailable)";
        return " Server offline";
    }
}

module.exports = ServerManager;
