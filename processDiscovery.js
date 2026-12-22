// ============================================================
// PROCESS DISCOVERY
// ============================================================
// Both servers (public/private) run the same executable
// (bedrock_server.exe on Windows, bedrock_server on Linux): same name,
// different PIDs. To determine which server an existing process belongs
// to (for example, one started manually before the bot, or left running
// when the bot restarted), read its executable path: it contains the
// version folder inside the configured server root.
//
// How processes are listed (WMI/CIM on Windows, /proc on Linux) lives in
// platform.js; this module only does the matching.

const path = require("path");
const platform = require("./platform");

/**
 * Returns an array of { pid, executablePath } for every Bedrock server
 * process currently running on the system.
 */
function findRunningBedrockProcesses() {
    return platform.findBedrockProcesses();
}

/**
 * Given the process list, determine which process (if any) belongs
 * to the specified root (path-prefix comparison, tolerant of / versus \
 * on Windows; case-insensitive on Windows only, since Linux paths are
 * case-sensitive).
 */
function matchProcessToRoot(processes, rootDir) {
    const norm = p => {
        const n = path.normalize(p);
        return platform.IS_WINDOWS ? n.toLowerCase() : n;
    };
    // Trailing separator: root "server" must not match "server2"
    const normalizedRoot = path.join(norm(rootDir), path.sep);

    return processes.find(p => {
        if (!p.executablePath) return false;
        return norm(p.executablePath).startsWith(normalizedRoot);
    }) || null;
}

/**
 * Check whether a PID is still alive (useful for verifying that an
 * "adopted" process from saved state has not actually stopped).
 */
function isPidAlive(pid) {
    return platform.isPidAlive(pid);
}

module.exports = {
    findRunningBedrockProcesses,
    matchProcessToRoot,
    isPidAlive
};
