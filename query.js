// Запрос онлайна у игрового сервера по протоколу Source Query (A2S_INFO), UDP. Без внешних пакетов.
const dgram = require("dgram");

const REQ = Buffer.concat([Buffer.from([0xff, 0xff, 0xff, 0xff, 0x54]), Buffer.from("Source Engine Query\0")]);

function readStr(buf, off) {
  const end = buf.indexOf(0, off);
  return [buf.toString("utf8", off, end), end + 1];
}

function parse(buf) {
  if (buf.length < 8 || buf.readInt32LE(0) !== -1 || buf[4] !== 0x49) return null;
  let o = 6, name, map, folder, game;
  [name, o] = readStr(buf, o);
  [map, o] = readStr(buf, o);
  [folder, o] = readStr(buf, o);
  [game, o] = readStr(buf, o);
  o += 2; // app id
  return { name, map, players: buf[o], max: buf[o + 1], bots: buf[o + 2] };
}

function a2sInfo(host, port, timeout = 2500) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket("udp4");
    let done = false, t0 = Date.now();
    const timer = setTimeout(() => fin(new Error("timeout")), timeout);
    const fin = (err, val) => {
      if (done) return;
      done = true; clearTimeout(timer); sock.close();
      err ? reject(err) : resolve(val);
    };
    sock.on("error", fin);
    sock.on("message", (msg) => {
      if (msg.length < 5) return;
      if (msg[4] === 0x41 && msg.length >= 9) { // сервер просит challenge, повторяем запрос
        t0 = Date.now();
        sock.send(Buffer.concat([REQ, msg.subarray(5, 9)]), port, host);
        return;
      }
      const r = parse(msg);
      if (r) fin(null, { ...r, humans: Math.max(0, r.players - r.bots), ping: Date.now() - t0 });
    });
    sock.send(REQ, port, host, (e) => e && fin(e));
  });
}

module.exports = { a2sInfo };
