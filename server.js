// Сервер мультиплеера «Горила Тэк»: комнаты, позиции, чат, режим монстра
const http = require("http");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 3000;
const PUBLIC = "PUBLIC";
const MONSTER = "MONSTER";
const MAX_PLAYERS = 10;
const SERVER_VERSION = 2;   // новая версия с чатом и монстром

const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("gorilla server ok");
});
const wss = new WebSocketServer({ server });

// code -> { isPrivate, hash, monster, monsterId, players: Map(id -> { ws }) }
const rooms = new Map();
function newRoom(isPrivate, hash, monster) {
  return { isPrivate, hash, monster, monsterId: null, players: new Map() };
}
rooms.set(PUBLIC, newRoom(false, null, false));
rooms.set(MONSTER, newRoom(false, null, true));

let nextId = 1;
const hashOf = s => crypto.createHash("sha256").update(s).digest("hex");
const makeCode = () => Math.random().toString(36).slice(2, 8).toUpperCase();

function send(ws, msg) {
  if (ws.readyState === 1) ws.send(JSON.stringify(msg));
}
function broadcast(room, msg, exceptId) {
  for (const [id, p] of room.players) {
    if (id !== exceptId) send(p.ws, msg);
  }
}

// В комнате монстра назначает монстра случайно, если его нет
function ensureMonster(room) {
  if (!room.monster) return;
  if (room.players.size < 2) {
    if (room.monsterId !== null) {
      const old = room.monsterId;
      room.monsterId = null;
      broadcast(room, { type: "role", id: old, monster: false });
    }
    return;
  }
  if (room.monsterId === null || !room.players.has(room.monsterId)) {
    const ids = [...room.players.keys()];
    room.monsterId = ids[Math.floor(Math.random() * ids.length)];
    broadcast(room, { type: "role", id: room.monsterId, monster: true });
  }
}

function leaveRoom(ws) {
  if (!ws.room) return;
  const room = rooms.get(ws.room);
  if (room) {
    room.players.delete(ws.id);
    broadcast(room, { type: "left", id: ws.id });
    if (room.monsterId === ws.id) room.monsterId = null;
    ensureMonster(room);
    if (room.players.size === 0 && ws.room !== PUBLIC && ws.room !== MONSTER) rooms.delete(ws.room);
  }
  ws.room = null;
}

function joinRoom(ws, code, password, name, color) {
  const room = rooms.get(code);
  if (!room) return send(ws, { type: "error", text: "Комната не найдена" });
  if (room.isPrivate && room.hash !== hashOf(password || "")) {
    return send(ws, { type: "error", text: "Неверный пароль" });
  }
  if (room.players.size >= MAX_PLAYERS) {
    return send(ws, { type: "error", text: "Комната заполнена" });
  }
  leaveRoom(ws);
  ws.room = code;
  ws.name = String(name || "Горила").slice(0, 16);
  ws.color = Number.isInteger(color) ? color : 0x1a1a1c;
  room.players.set(ws.id, { ws });

  const others = [...room.players]
    .filter(([id]) => id !== ws.id)
    .map(([id, p]) => ({ id, name: p.ws.name, color: p.ws.color }));
  send(ws, { type: "joined", code, id: ws.id, players: others, monsterRoom: room.monster });
  broadcast(room, { type: "joined_player", id: ws.id, name: ws.name, color: ws.color }, ws.id);
  ensureMonster(room);
}

wss.on("connection", ws => {
  ws.id = nextId++;
  ws.room = null;
  send(ws, { type: "hello", version: SERVER_VERSION });

  ws.on("message", raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }

    if (m.type === "create") {
      const code = makeCode();
      const password = String(m.password || "");
      rooms.set(code, newRoom(password.length > 0, password.length > 0 ? hashOf(password) : null, false));
      return joinRoom(ws, code, password, m.name, m.color);
    }

    if (m.type === "join") {
      const code = String(m.code || PUBLIC).toUpperCase();
      return joinRoom(ws, code, m.password, m.name, m.color);
    }

    if (!ws.room) return;
    const room = rooms.get(ws.room);
    if (!room) return;

    if (m.type === "state") {
      broadcast(room, {
        type: "state",
        id: ws.id,
        x: Number(m.x) || 0,
        y: Number(m.y) || 0,
        z: Number(m.z) || 0,
        yaw: Number(m.yaw) || 0,
        color: ws.color
      }, ws.id);
      return;
    }

    if (m.type === "caught") {
      // Монстр поймал игрока: роль переходит к нему
      if (!room.monster || room.monsterId !== ws.id || !room.players.has(m.id)) return;
      room.monsterId = m.id;
      broadcast(room, { type: "role", id: m.id, monster: true });
      broadcast(room, { type: "role", id: ws.id, monster: false });
      broadcast(room, { type: "chat", name: "СИСТЕМА", text: ws.name + " поймал " + room.players.get(m.id).ws.name });
      return;
    }

    if (m.type === "chat") {
      const text = String(m.text || "").slice(0, 120).trim();
      if (!text) return;
      broadcast(room, { type: "chat", name: ws.name, text });
      return;
    }
  });

  ws.on("close", () => leaveRoom(ws));
});

server.listen(PORT, () => console.log("Server started on port " + PORT));
