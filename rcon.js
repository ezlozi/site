// Minimal Source RCON client (TCP): log in, run one command, read the reply.
// Used by the skin changer to run "wp_refresh <steamid64>" so a change shows up in game at once.
"use strict";
const net = require("net");

const AUTH = 3, EXEC = 2;
function packet(id, type, body) {
  const b = Buffer.from(body, "utf8");
  const p = Buffer.alloc(14 + b.length);
  p.writeInt32LE(10 + b.length, 0);
  p.writeInt32LE(id, 4);
  p.writeInt32LE(type, 8);
  b.copy(p, 12); // two zero bytes at the end are already there (Buffer.alloc)
  return p;
}

function rcon(host, port, password, command, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host, port });
    let buf = Buffer.alloc(0), authed = false, out = "";
    const done = (err) => { clearTimeout(timer); sock.destroy(); err ? reject(err) : resolve(out); };
    const timer = setTimeout(() => (authed ? done() : done(new Error("rcon timeout"))), timeoutMs);
    sock.on("connect", () => sock.write(packet(1, AUTH, password)));
    sock.on("error", done);
    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 4) {
        const size = buf.readInt32LE(0);
        if (buf.length < size + 4) break;
        const id = buf.readInt32LE(4), type = buf.readInt32LE(8);
        const body = buf.toString("utf8", 12, size + 2);
        buf = buf.subarray(size + 4);
        if (!authed && type === 2) { // SERVERDATA_AUTH_RESPONSE
          if (id === -1) return done(new Error("rcon auth failed"));
          authed = true;
          sock.write(packet(2, EXEC, command));
          sock.write(packet(3, EXEC, "")); // empty marker: its echo means the reply is complete
        } else if (authed && id === 2) out += body;
        else if (authed && id === 3) return done();
      }
    });
  });
}

module.exports = { rcon };
