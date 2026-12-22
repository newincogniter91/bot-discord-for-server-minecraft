// Player count of a local server: Bedrock (RakNet ping) or Java (list ping).
const dgram = require("dgram");
const net = require("net");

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

const varInt = n => {
    const out = [];
    do { out.push((n & 0x7f) | (n > 0x7f ? 0x80 : 0)); n >>>= 7; } while (n);
    return Buffer.from(out);
};

function readVarInt(buf, pos) {
    let value = 0, shift = 0, byte;
    do {
        if (pos >= buf.length || shift > 28) return null;
        byte = buf[pos++];
        value |= (byte & 0x7f) << shift;
        shift += 7;
    } while (byte & 0x80);
    return [value, pos];
}

/** Java Edition "server list ping": players online, or null if there is no valid answer. */
function pingJavaPlayerCount(port, timeoutMs = 3000) {
    return new Promise(resolve => {
        const socket = net.connect(port, "127.0.0.1");
        let data = Buffer.alloc(0);
        const finish = value => {
            clearTimeout(timer);
            socket.destroy();
            resolve(value);
        };
        const timer = setTimeout(() => finish(null), timeoutMs);

        socket.on("error", () => finish(null));
        socket.on("close", () => finish(null));
        socket.on("connect", () => {
            const host = Buffer.from("127.0.0.1");
            const portBytes = Buffer.alloc(2);
            portBytes.writeUInt16BE(port);
            const hello = Buffer.concat([varInt(0), varInt(0), varInt(host.length), host, portBytes, varInt(1)]);
            socket.write(Buffer.concat([varInt(hello.length), hello, Buffer.from([1, 0])]));
        });
        socket.on("data", chunk => {
            data = Buffer.concat([data, chunk]);
            const length = readVarInt(data, 0);
            if (!length || data.length < length[1] + length[0]) return;
            try {
                const id = readVarInt(data, length[1]);
                const size = readVarInt(data, id[1]);
                const status = JSON.parse(data.toString("utf8", size[1], size[1] + size[0]));
                finish(Number.isInteger(status.players?.online) ? status.players.online : null);
            } catch {
                finish(null);
            }
        });
    });
}

module.exports = { pingPlayerCount, pingJavaPlayerCount };
