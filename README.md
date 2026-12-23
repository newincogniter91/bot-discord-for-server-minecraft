# Minecraft Bedrock Discord Bot - Installation Guide

This guide walks you through the complete installation of the Discord bot for automatic Minecraft Bedrock server management on **Windows or Linux**, starting from scratch. The same code runs on both: the operating system is detected automatically (see `platform.js` in "Project Files"). Steps that only apply to one system are marked **(Windows)** or **(Linux)**.

The bot can manage **any number of Minecraft servers**. Each server is tied to exactly one Discord server (guild): every configured Discord server gets the **same set of commands** (`!start`, `!stop`, `!status`, `!version`, `!ip`, `!update`), each acting only on its own Minecraft server. You add servers by editing an array in `config.js` — no code changes needed.

## Prerequisites

- **Windows:** Windows 10 or later, and PowerShell (already included with Windows)
- **Linux:** any distribution with a 64-bit x86 (x86_64) CPU — the official Bedrock server build is x86_64 only. On an **ARM64** CPU (for example a Raspberry Pi or an Android phone/tablet running Linux) it can run through [box64](https://github.com/ptitSeb/box64), which you must build and install yourself (see "Linux on ARM64 (box64)" below). Mojang officially supports only Ubuntu, but the server runs on other distributions (Debian, Arch, Fedora...) as long as the libraries below are present. For the automatic start at boot you also need **systemd**
- Node.js v18 or later (download from https://nodejs.org/ or install it with your package manager)
- One Discord server per Minecraft server you want to manage, where you are an administrator
- A valid Discord Bot token (see "Creating the Discord Bot" below) — the **same** bot application/token is used across all your Discord servers

**Linux only:** the bot needs `unzip` (used by the automatic updates), and the Bedrock server needs `libcurl` and OpenSSL (usually already installed):

```
# Debian / Ubuntu
sudo apt install unzip libcurl4

# Arch
sudo pacman -S unzip curl openssl

# Fedora
sudo dnf install unzip libcurl openssl
```

### Linux on ARM64 (box64)

On a Linux ARM64 (`aarch64`) machine the bot detects the architecture by itself and starts the server as `box64 ./bedrock_server`. The same x86_64 Bedrock build is downloaded as on any other Linux machine (Mojang does not publish an ARM build).

- The bot **does not install box64**, because it has to be compiled: follow https://github.com/ptitSeb/box64/blob/main/docs/COMPILE.md and make sure the `box64` command is in the `PATH` (`/usr/local/bin` is fine, also for the systemd service).
- If box64 is installed, the bot says nothing about it. If it is **missing**, at startup the bot writes a warning in the console and sends a DM to `OWNER_ID`, and `!start` replies with the same message instead of starting the server.
- 32-bit ARM is not supported (box64 needs a 64-bit system).

## Phase 1: Preparing the Server Folders

The bot expects a specific folder structure. For **each** Minecraft server you want to manage, create an empty folder on your PC, for example:

```
<SERVER1_ROOT_PATH>\bedrock_server\
<SERVER2_ROOT_PATH>\bedrock_server\
```

Inside each folder, place a subfolder containing the Bedrock Dedicated server downloaded from https://www.minecraft.net/en-us/download/server/bedrock:

```
<SERVER1_ROOT_PATH>\bedrock_server\bedrock-server-<VERSION>\
<SERVER2_ROOT_PATH>\bedrock_server\bedrock-server-<VERSION>\
```

**(Linux)** The same structure with normal paths, for example `/home/<USER>/minecraft/server1/bedrock-server-<VERSION>/`.

**Important note:** The version number does not matter (1.26.44.3, 1.21.132.3, etc.) — the bot finds it automatically using the `bedrock-server-*` pattern. Each server may use a different or matching version.

If you do not have the server files yet:
1. Go to https://www.minecraft.net/en-us/download/server/bedrock
2. Click the download button for your system (Windows or Linux)
3. Extract the zip into the relevant folder for that server

Once the bot is running it downloads the right build for your system by itself during updates (`serverBedrockWindows` or `serverBedrockLinux`, and the Preview equivalents).

## Phase 2: Discord Bot Configuration

### Creating the Bot in the Discord Developer Portal

1. Go to https://discord.com/developers/applications
2. Click "New Application" and give it a name (for example, "Minecraft Bot")
3. Open the "Bot" section on the left
4. Click "Add Bot"
5. Under "TOKEN", click "Copy" — save this token temporarily
6. Scroll to "Intents" and enable:
   - Guilds
   - Guild Messages
   - Message Content
   - Direct Messages

This single bot application is shared by all your Discord servers — you do not need to create a new application for each one.

### Configuring the Bot Token and the Server List

1. Extract the project into a local folder (for example, `<BOT_FOLDER_PATH>`)
2. Open `config.js` with a text editor (Notepad, Visual Studio Code, nano, etc.)
3. Find this line:
   ```javascript
   TOKEN: "<DISCORD_BOT_TOKEN>",
   ```
4. Replace the token string with the token copied from the Discord Developer Portal
5. Find this line:
   ```javascript
   OWNER_ID: "<OWNER_DISCORD_USER_ID>",
   ```
6. Replace it with your Discord ID. To find it:
   - Enable Developer Mode in Discord (Settings > Advanced > Developer Mode)
   - Right-click your username and select "Copy User ID"
7. Find the `SERVERS` array. It comes with two example entries — a public one plus a private one:
   ```javascript
   SERVERS: [
       {
           key: "pubblico1",
           label: "Public Server 1",
           guildId: "<GUILD_ID_SERVER_1>",
           rootDir: "<SERVER_1_ROOT_PATH>",
           port: 19132
       },
       {
           key: "privato",
           label: "private",
           dm: true,
           rootDir: "<PRIVATE_SERVER_ROOT_PATH>",
           port: 19133
       }
   ],
   ```
   For each Minecraft server you want to manage, add one entry (edit the examples, delete the ones you don't need, or add more — copy an entry, add a comma, and adjust its values):
   - `key` — a short unique identifier (letters/numbers only, no spaces), used internally and in `state.json`
   - `label` — a readable name, shown in Discord replies (e.g. "Survival", "Creativo")
   - `guildId` — the ID of the Discord server this entry controls (see below how to find it)
   - `rootDir` — the folder from Phase 1 for this server. On Windows write backslashes doubled (`"C:\\minecraft\\server1"`); on Linux use a normal path (`"/home/<USER>/minecraft/server1"`)
   - `port` — the port this server listens on (must be different for each server if they run on the same PC)
   - `ownerOnly` — optional, defaults to `false`. Set it to `true` for a private server: only you (`OWNER_ID`, configured above) will be able to run commands for it, even inside its own Discord server — everyone else's messages there are ignored
   - `dm` — optional, defaults to `false`. If `true`, the entry has no guild (leave `guildId` out): it is controlled only by you (`OWNER_ID`) through DMs with the bot, using the `priv` commands (see "Available Discord Commands"). Only one entry can use this
   - `inactive` — optional, defaults to `false`. If `true`, the server is skipped entirely (no manager, no updates); in its Discord server the bot only replies to the owner that it is inactive
8. Save the file

**To find a Discord server's ID (`guildId`):** with Developer Mode enabled (step 6 above), right-click the server's icon in the server list on the left of Discord and select "Copy Server ID".

### Authorizing the Bot in Every Discord Server

Repeat this once for **each** Discord server listed in `SERVERS`:

1. Go back to https://discord.com/developers/applications
2. Open the application you created
3. Go to "OAuth2" > "URL Generator"
4. Select the "bot" scope
5. Select the permissions: "Send Messages", "Read Messages/View Channels"
6. Copy the generated URL
7. Open it in a browser — you will be asked to select the Discord server
8. Select the Discord server matching this `SERVERS` entry's `guildId` and authorize it

The bot should appear offline in each Discord server (it will appear online when you start it).

## Phase 3: Firewall Configuration

### (Windows) Windows Firewall

This step is **important** to avoid confirmation popups during automatic nightly updates.

1. Open PowerShell as Administrator (search for "PowerShell" in Windows, right-click it, and select "Run as administrator")
2. For each server root path configured in `SERVERS`, paste this command (adjusting the name and path) and press Enter:
   ```powershell
   New-NetFirewallRule -DisplayName "<FIREWALL_RULE_NAME>" -Direction Inbound -Action Allow -Program "<SERVERN_ROOT_PATH>\*" -Description "Allow Minecraft server executables" -ErrorAction SilentlyContinue
   ```
3. If you receive a message without errors, the rule was created
4. Verify it under Settings > Firewall > Allowed apps - you should see the configured rule(s) in the list

### (Linux) Firewall

There are no popups on Linux, so nothing is needed for the updates. If you use a firewall (ufw, firewalld, nftables...), open the UDP port of each server (the `port` value in `SERVERS`) so players can connect, for example:

```
sudo ufw allow 19132/udp
```

## Phase 4: Installing Dependencies and Starting the Bot

1. Open Command Prompt (cmd.exe) or PowerShell on Windows, or a terminal on Linux
2. Change to the bot folder:
   ```
   cd <BOT_FOLDER_PATH>
   ```
3. Install the Node.js dependencies:
   ```
   npm install
   ```
4. Start the bot:
   ```
   node bot.js
   ```

**(Linux)** If the bot is not started through the service described in Phase 5, you can keep it running in a normal terminal session with the command above.

If everything works, you will see this in the terminal:
```
Starting the bot...
Bot active as YourBotName#0000
Searching for servers already running...
```

The bot is ready. You can test the commands in each Discord server.

## Phase 5: Automatic Bot Startup (Optional)

To start the bot automatically when the PC boots:

### Option A (Linux): systemd Service

The `install-service.sh` script installs the bot as a systemd service, using the template `minecraft-bot.service`. Before running it, finish Phase 2 and 4 (`config.js` filled in, `npm install` done): if something is missing the service is still installed and enabled, but not started, and the script tells you what to fix.

```
cd <BOT_FOLDER_PATH>
sudo ./install-service.sh install
```

What it does:

- Detects the bot folder (where the script is), the path of `node`, and the user that will run the bot (the user who ran `sudo`; you can choose another with `--user NAME`). The bot never runs as root
- Checks that Node.js is v18 or later, and warns if `unzip` is missing
- Fills in the template, copies it to `/etc/systemd/system/minecraft-bot.service`, runs `daemon-reload` and `enable --now`
- If `node` is installed in a place the script cannot find (for example with nvm), run it with `sudo NODE_BIN=/path/to/node ./install-service.sh install`

The service restarts the bot after a failure, and it uses `KillMode=process`: when the bot is stopped or restarted, **only the bot is stopped — the Minecraft servers stay alive**. At the next start the bot finds them still running and adopts them again (see "State Persistence"). Only a reboot or shutdown of the machine stops them.

Useful commands:

```
sudo systemctl status minecraft-bot
sudo systemctl restart minecraft-bot
journalctl -u minecraft-bot -f
```

To remove the service:

```
sudo ./install-service.sh uninstall
```

This stops, disables and deletes the service. It does **not** touch `config.js`, `state.json` or the Minecraft servers (a server that was running keeps running, without the bot).

### Option B (Windows): Use the Included VBS File

The `start_bot.vbs` file already contains a script that starts the bot in the background. You can create a shortcut in the Windows Startup folder:

1. Press Windows + R, type `shell:startup`, and press Enter
2. Create a new shortcut to `start_bot.vbs`

### Option C (Windows): Use Task Scheduler

1. Open "Task Scheduler" (search for it in Windows)
2. Click "Create Task..."
3. Name: "Minecraft Bot"
4. Select "Run with highest privileges"
5. Open the "Triggers" tab > "New..." > "At startup"
6. Open the "Actions" tab > "New..." > Action: "Start a program"
   - Program/script: `<NODE_EXE_PATH>`
   - Add arguments: `<BOT_FOLDER_PATH>\bot.js`
   - Start in: `<BOT_FOLDER_PATH>`
7. Click OK

## Available Discord Commands

The **same commands** are available in every Discord server configured in `SERVERS`. Each Discord server only ever sees and controls its own Minecraft server (matched by `guildId`), so no command needs a server name — just run it in the right Discord server:

- `!start` — Start this Discord server's Minecraft server
- `!stop` — Stop this Discord server's Minecraft server
- `!status` — Show its status (online/offline, players online)
- `!version` — Show its installed version
- `!ip` — Show the public IP and connection port
- `!update` — Check for and apply an update, if the server is idle

The private server (entry with `dm: true`) is controlled only by you (`OWNER_ID`) in DMs with the bot, using the same commands with a `priv` suffix: `!startpriv`, `!stoppriv`, `!statuspriv`, `!versionpriv`, `!ippriv`, `!updatepriv`. DMs from anyone else are ignored.

A message sent in a Discord server that is not listed in `SERVERS` is ignored by these commands. For an entry marked `ownerOnly: true` (e.g. a private server), only you (`OWNER_ID`) can use these commands — messages from anyone else in that Discord server are ignored, even though the server itself may have other members.

## Automatic Features

### Automatic Shutdown

When a server is running with no online players, the bot waits 5 minutes and then shuts it down automatically to save resources. If a player reconnects, the timer resets.

### Automatic Crash Restart

If a server crashes unexpectedly, the bot restarts it automatically and sends you (the `OWNER_ID`) a Discord direct message.

### Automatic Nightly Updates

Every day between 02:00 and 05:00, the bot checks whether a new Bedrock server version is available, for **every** server configured in `SERVERS`. For each one, if an update is available:

1. If players are online, the bot warns them in Minecraft chat and Discord
2. It waits 5 seconds
3. It saves the world and stops the server
4. It downloads the new version
5. It extracts and configures it
6. It copies important data from the old version (world, permissions, resource packs/mods, etc.)
7. It deletes the old version
8. It restarts the server if it was running before

If there is no new version for a given server, nothing happens to it.

## State Persistence

The bot saves every server's state in a single `state.json` file in the same folder, one entry per `key` in `SERVERS`. If the bot crashes or the PC restarts:

- If a server was running when the bot stopped, the bot attempts to "adopt" the process and keep it online
- If a server was started manually (not by the bot), the bot recognizes and manages it, but cannot count players automatically until it stops and restarts it
- On Linux, when the bot runs as a systemd service (Phase 5), stopping or restarting the bot leaves the Minecraft servers running; the bot adopts them again at the next start
- All Discord commands remain functional
- Adding a new entry to `SERVERS` after the bot has already run is safe — its state is created automatically on the next start

## Troubleshooting

### "discord.js module not found"

You skipped `npm install`. Run:
```
cd <BOT_FOLDER_PATH>
npm install
```

### "The token is invalid"

The token was copied incorrectly from the Discord Developer Portal, or it has expired. Generate a new token and replace it in `config.js`.

### "Bot offline / Does not respond to commands in one of my Discord servers"

1. Verify that the `node bot.js` process is actually running
2. Verify that the bot is authorized in that specific Discord server (it should be in the member list) — see "Authorizing the Bot in Every Discord Server" above
3. Verify that the `guildId` in the matching `SERVERS` entry is correct (right-click the server icon > Copy Server ID)
4. Check that the token in `config.js` is correct
5. Look for errors in the terminal where you started the bot

### "The server does not shut down after 5 minutes"

If the server was started manually (not by the bot), or was adopted after a bot restart, the bot cannot count players and does not perform an automatic shutdown. Start it through the bot with `!start` in the matching Discord server.

### "The update did not work"

The update requires the path configured in `UPDATE_TMP_DIR` to be accessible (the bot creates it). If you receive permission errors:

1. **(Windows)** Run the bot as administrator
2. **(Windows)** Verify that the folders are not protected by Windows Defender
3. **(Linux)** Make sure the user running the bot owns (or can write in) the server folders and `UPDATE_TMP_DIR`
4. **(Linux)** If the log says `"unzip" not found`, install it (see Prerequisites)

### "The first run as administrator does not work"

If the bot cannot start the new server during an update:

1. Did you configure the firewall as described in Phase 3, for that server's root path?
2. If you receive a popup, the firewall rule was not created correctly — try the PowerShell command again

### (Linux) "The service does not start"

1. Check the reason with `journalctl -u minecraft-bot -n 50`
2. The most common causes are `npm install` not done, or `<PLACEHOLDER>` values still present in `config.js`
3. After fixing, run `sudo systemctl start minecraft-bot`

### (Linux) "The Minecraft server does not start"

1. Check that `rootDir` contains a `bedrock-server-<VERSION>` folder with the **Linux** build (it must contain a file named `bedrock_server`, not `bedrock_server.exe`)
2. Check that the libraries from Prerequisites are installed, and that the CPU is x86_64. On ARM64 check that `box64` is installed and in the `PATH` (`box64 --version`), and that the x86_64 libraries the server needs (libcurl, OpenSSL) are available to box64
3. Check that the user running the bot can read and write the server folder

## Adding or Removing a Server Later

1. Stop the bot (close the `node bot.js` process, or `sudo systemctl stop minecraft-bot` on Linux with the service)
2. Edit the `SERVERS` array in `config.js`: add, remove, or edit an entry as described in Phase 2
3. If adding a server, make sure its Discord server has the bot authorized (Phase 2) and its firewall rule exists (Phase 3)
4. Restart the bot (`node bot.js`, or `sudo systemctl start minecraft-bot` on Linux with the service)

Removing an entry from `SERVERS` stops the bot from responding to that Discord server; it does not stop an already-running Minecraft server for you — stop it manually or with `!stop` before removing the entry.

## Custom Configuration

Besides the `SERVERS` array, a few other options can be changed in `config.js`:

```javascript
UPDATE_WINDOW_START_HOUR: 2,   // Update window start (2 AM)
UPDATE_WINDOW_END_HOUR: 5,     // Update window end (5 AM)

EMPTY_SHUTDOWN_MINUTES: 5,     // Inactivity minutes before shutdown

preview: true,                 // inside a SERVERS entry: true = PREVIEW, false = stable

PLATFORM: "auto",              // "auto" = detect the OS, or force "windows" / "linux"
```

After changing `config.js`, restart the bot.

## Project Files

- `bot.js` — the Discord bot and its commands
- `config.js` — all the settings (token, servers, update window...)
- `serverManager.js` — start/stop/monitoring logic for one Minecraft server
- `updater.js`, `updateScheduler.js` — nightly update check and update flow
- `reconcile.js`, `processDiscovery.js` — find servers already running at startup and match them to `SERVERS`
- `serverFolder.js`, `state.js` — version folder lookup and the `state.json` persistence
- `platform.js` — **everything that differs between Windows and Linux** (start the server, kill a process, list processes, extract the zip, pick the right Mojang download, and on Linux ARM64 the box64 check). The rest of the code does not care which OS it runs on
- `minecraft-bot.service`, `install-service.sh` — (Linux) systemd unit template and the script that installs/removes it
- `start_bot.vbs`, `start-bot.ps1` — (Windows) helpers to start the bot

## Final Notes

- The bot works best if the PC does not enter standby between 2 and 5 (the update window)
- Servers are updated with the build for the system the bot runs on: if you move the bot from Windows to Linux (or back), set each server's `preview` as you like and let the next update download the matching build, or install the right build by hand
- If you use a local monitor, nightly updates will not show popups — everything runs in the background
- If problems persist, check the `logs/` folder (if created by the bot during execution)

Enjoy!

## Placeholders to Customize

Before starting, replace the placeholders in the following files with your machine, Discord and bot values.

- `config.js`: `<DISCORD_BOT_TOKEN>`, `<OWNER_DISCORD_USER_ID>`, and inside `SERVERS`, for each public server: `<GUILD_ID_SERVER_1>` and `<SERVER_1_ROOT_PATH>` (add/remove entries as needed) — the private entry uses only `<PRIVATE_SERVER_ROOT_PATH>`; also `<UPDATE_TMP_PATH>` for `UPDATE_TMP_DIR`.
- `start-bot.ps1` (Windows): `<BOT_FOLDER_PATH>`.
- `start_bot.vbs` (Windows): `<BOT_FOLDER_PATH>`.
- `minecraft-bot.service` (Linux): nothing to edit by hand — `install-service.sh` fills `__USER__`, `__BOT_DIR__` and `__NODE__` for you.

Never share the Discord token. If the original token was published or shared, revoke it in the Discord Developer Portal and generate a new one.

## Java servers and backups

Add `type: "java"`, `acceptEula: true` and optionally `version` / `memory` to a `SERVERS` entry. Java must be installed by hand. The owner can use `!setversion <version|latest|snapshot|default>` (`!setversionpriv` in DMs). Downgrades are refused.

Before every version change the world and config files are copied to `BACKUP_DIR/<bedrock|java>/<server>/<date>/`, keeping at most `MAX_BACKUPS`.
