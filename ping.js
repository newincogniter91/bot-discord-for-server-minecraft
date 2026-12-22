// Player count of a local Bedrock server (RakNet "unconnected ping").
const dgram = require("dgram");

const MAGIC = Buffer.from("00ffff00fefefefefdfdfdfd12345678", "hex");

/** Resolves to the number of players online, or null if there is no valid answer. */
function pingPlayerCount(port, timeoutMs = 3000) {
    return new Promise(resolve => {
        const socket = dgram.createSocket("udp4");
        let done = false;
        const finish = value => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            socket.close();
            resolve(value);
        };
        const timer = setTimeout(() => finish(null), timeoutMs);

        socket.on("error", () => finish(null));
        socket.on("message", data => {
            // id(1) time(8) guid(8) magic(16) length(2) "MCPE;motd;proto;version;players;..."
            if (data.length < 35 || data[0] !== 0x1c) return;
            const players = data.subarray(35).toString("utf8").split(";")[4];
            finish(/^\d+$/.test(players) ? Number(players) : null);
        });

        const packet = Buffer.concat([Buffer.from([0x01]), Buffer.alloc(8), MAGIC, Buffer.alloc(8)]);
        socket.send(packet, port, "127.0.0.1", err => { if (err) finish(null); });
    });
}

module.exports = { pingPlayerCount };
