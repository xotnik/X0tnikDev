import { WebSocketServer } from 'ws';
import { randomUUID } from 'node:crypto';
import http from 'node:http';

const port = Number(process.env.PORT || 2567);
const rooms = new Map();
const server = http.createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, rooms: rooms.size })); return; }
  res.writeHead(200, { 'content-type': 'text/plain' }); res.end('JELLY BRAWL WebSocket room server');
});
const wss = new WebSocketServer({ server, maxPayload: 2048 });
function send(ws, data) { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(data)); }
function snapshot(room) { return { type: 'state', players: [...room.players.values()].map(p => ({ id: p.id, name: p.name, x: p.x, y: p.y, z: p.z, ry: p.ry, color: p.color })) }; }
function broadcast(room) { const data = snapshot(room); for (const p of room.players.values()) send(p.ws, data); }
wss.on('connection', ws => {
  ws.id = randomUUID(); ws.room = null;
  ws.on('message', raw => {
    let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === 'join') {
      const code = String(msg.room || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      if (!code) return send(ws, { type: 'error', message: 'Неверный код комнаты.' });
      let room = rooms.get(code); if (!room) { room = { players: new Map() }; rooms.set(code, room); }
      if (room.players.size >= 8) return send(ws, { type: 'error', message: 'Комната заполнена (максимум 8 игроков).' });
      ws.room = code; room.players.set(ws.id, { id: ws.id, ws, name: String(msg.name || 'Игрок').slice(0, 16), x: 0, y: 1.2, z: 0, ry: 0, color: 0x39c6ff });
      send(ws, { type: 'welcome', id: ws.id, room: code }); broadcast(room); return;
    }
    if (msg.type === 'move' && ws.room) {
      const room = rooms.get(ws.room), p = room?.players.get(ws.id); if (!p) return;
      const n = v => Number.isFinite(Number(v)) ? Math.max(-50, Math.min(50, Number(v))) : 0;
      p.x = n(msg.x); p.y = n(msg.y); p.z = n(msg.z); p.ry = n(msg.ry); p.color = Number.isFinite(Number(msg.color)) ? Number(msg.color) : 0x39c6ff;
      broadcast(room);
    }
  });
  ws.on('close', () => { if (!ws.room) return; const room = rooms.get(ws.room); room?.players.delete(ws.id); if (room?.players.size) broadcast(room); else rooms.delete(ws.room); });
});
server.listen(port, '0.0.0.0', () => console.log(`JELLY BRAWL room server listening on ${port}`));
