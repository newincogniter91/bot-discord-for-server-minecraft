// ============================================================
// CONFIGURATION
// ============================================================
// Enter your installation values here before starting the bot.

const path = require("path");

module.exports = {
    TOKEN: "<DISCORD_BOT_TOKEN>",
    OWNER_ID: "<OWNER_DISCORD_USER_ID>",

    // ------------------------------------------------------------
    // MINECRAFT SERVERS
    // ------------------------------------------------------------
    // One entry per Minecraft Bedrock server. Each entry is tied to
    // exactly one Discord server (guild): the bot answers the same
    // set of commands (!start, !stop, !status, !version, !ip,
    // !update) in every guild, each acting only on its own server.
    //
    // - key:        short unique identifier, used internally and in
    //               state.json (letters/numbers, no spaces)
    // - label:      readable name used in Discord replies
    // - guildId:    ID of the Discord server this entry controls
    //               (Discord: enable Developer Mode in Settings >
    //               Advanced, then right-click the server icon in the
    //               server list and choose "Copy Server ID")
    // - rootDir:    container folder for this server; it must contain
    //               exactly one bedrock-server-<version> subfolder,
    //               found dynamically
    // - port:       port this server listens on (must be unique per
    //               server if they run on the same PC)
    // - preview:    optional. true = this server uses the PREVIEW build
    //               (Java: snapshot), false or omitted = stable. To join a
    //               Bedrock preview server, players need the "Minecraft
    //               Preview" app.
    //
    // - type:       optional, "bedrock" (default) or "java". For Java,
    //               rootDir is the server folder itself (server.jar,
    //               world, config files) and the default port is 25565.
    // - version:    Java only: "latest", "snapshot" or a version such as
    //               "26.3". Default: "latest" ("snapshot" if preview: true).
    //               The owner can override it with !setversion.
    // - memory:     Java only: maximum RAM, e.g. "4G" (default "2G")
    // - acceptEula: Java only: true = you accept the Minecraft EULA
    //               (https://aka.ms/MinecraftEULA)
    //
    // - ownerOnly:  optional, default false. If true, only OWNER_ID
    //               (above) can run commands for this server, even
    //               inside its own guild — everyone else's messages
    //               are ignored. Use this for a private server.
    //
    // - dm:         optional, default false. If true, the entry has no
    //               guild (leave guildId out): it is controlled only by
    //               OWNER_ID through DMs with the bot, using the
    //               "priv" commands (!startpriv, !stoppriv, !statuspriv,
    //               !versionpriv, !ippriv, !updatepriv). Only one entry
    //               can use this.
    //
    // Add as many entries as you want; the bot builds one manager and
    // one command set per entry automatically, no other code change
    // needed.
    SERVERS: [
        {
            key: "pubblico1",
            label: "Public Server 1",
            guildId: "<GUILD_ID_SERVER_1>",
            rootDir: "<SERVER_1_ROOT_PATH>",
            port: 19132,
            preview: true, // solo questo server
            type: "bedrock", // "bedrock" o "java"
            dm: false,       // true = comandi solo in DM (senza guildId)
            ownerOnly: false, // true = comandi solo per OWNER_ID
            inactive: false  // true = server disattivato
        },
        // To add another public server: copy the block above, change
        // key, label, guildId, rootDir and port (each port must be unique).
        {
            // Private server: no Discord guild, controlled only by
            // OWNER_ID through DMs with the bot (!startpriv, !stoppriv,
            // !statuspriv, !versionpriv, !ippriv, !updatepriv).
            key: "privato",
            label: "private",
            dm: true,
            rootDir: "<PRIVATE_SERVER_ROOT_PATH>",
            port: 19133,
            preview: true, // solo questo server
            type: "bedrock",
            ownerOnly: true,
            inactive: false
        },
        {
            // Esempio Java: disattivato, metti inactive: false per usarlo
            key: "java1",
            label: "Java Server",
            guildId: "<GUILD_ID_JAVA_SERVER>",
            rootDir: "<JAVA_SERVER_PATH>", // cartella con server.jar e il mondo
            port: 25565,
            type: "java",
            preview: false,     // true = snapshot, se manca "version"
            version: "latest",  // "latest", "snapshot" o un numero, es. "26.3"
            memory: "4G",       // RAM massima
            acceptEula: false,  // true = accetti la EULA di Minecraft
            dm: false,
            ownerOnly: false,
            inactive: true
        }
    ],

    // Operating system the bot runs on: "auto" (detected automatically),
    // "windows" or "linux". Leave "auto" unless you need to force one.
    PLATFORM: "auto",

    // Java executable used by Java servers
    JAVA_PATH: "java",

    // Backups made before every version change:
    // BACKUP_DIR/<bedrock|java>/<server key>/<date>/
    BACKUP_DIR: "<BACKUP_DIR_PATH>",
    MAX_BACKUPS: 5, // per server; the oldest one is deleted

    // Temporary working folder for downloads and extraction during updates
    UPDATE_TMP_DIR: "<UPDATE_TMP_PATH>",

    // Files copied from the old version to the new one during an update
    FILES_TO_PRESERVE: [
        "worlds",
        "permissions.json",
        "server.properties",
        "allowlist.json",
        "resource_packs",
        "behavior_packs",
        "world_resource_packs.json",
        "world_behavior_packs.json"
    ],

    // Time window for nightly checks/updates (24-hour local PC time)
    UPDATE_WINDOW_START_HOUR: 2,
    UPDATE_WINDOW_END_HOUR: 5,

    // Official Mojang endpoint used by minecraft.net/.../download/server/bedrock
    VERSION_API_URL: "https://net-secondary.web.minecraft-services.net/api/v1.0/download/links",

    // Minutes of inactivity (0 players) before automatic shutdown
    EMPTY_SHUTDOWN_MINUTES: 5,

    // Minutes before shutdown if nobody joins after a start
    START_IDLE_MINUTES: 10,

    // Warning seconds before players are kicked for an update
    UPDATE_KICK_WARNING_SECONDS: 5,

    STATE_FILE: path.join(__dirname, "state.json"),
    LOG_DIR: path.join(__dirname, "logs")
};
