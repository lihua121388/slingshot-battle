const path = require('path');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const rooms = new Map();
const W = 1200, H = 650, GROUND = 570, DT = 0.04;

app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_, res) => res.json({ ok: true }));

function room(code) {
  return { code, players: new Map(), castles: [{ x: 58, y: 486, w: 138, h: 84, hp: 100 }, { x: 1004, y: 486, w: 138, h: 84, hp: 100 }], birds: [], pending: [null, null], phase: 'waiting', round: 0, scores: [0, 0], message: '等待第二位玩家加入', timer: null, finishTimer: null };
}
function state(r) {
  return { code: r.code, players: [...r.players.values()].map(p => ({ id: p.id, name: p.name, side: p.side })), castles: r.castles, birds: r.birds.filter(b => b.alive), pending: r.pending.map(Boolean), phase: r.phase, round: r.round, scores: r.scores, message: r.message };
}
function broadcast(r) { io.to(r.code).emit('state', state(r)); }
function stopFlight(r) { if (r.timer) clearInterval(r.timer); r.timer = null; if (r.finishTimer) clearTimeout(r.finishTimer); r.finishTimer = null; }
function finishRound(r) {
  if (r.phase !== 'flight') return;
  stopFlight(r); r.phase = 'ready'; r.message = '本轮结束，双方准备下一发'; r.birds = []; r.pending = [null, null]; broadcast(r);
}
function finishGame(r, winner) {
  stopFlight(r); r.phase = 'ended'; r.scores[winner]++; r.message = `${winner === 0 ? '左方' : '右方'}摧毁了城堡，获得胜利！`; broadcast(r);
}
function inside(b, c) { return b.x + b.r > c.x && b.x - b.r < c.x + c.w && b.y + b.r > c.y && b.y - b.r < c.y + c.h; }
function launchVolley(r) {
  r.phase = 'flight'; r.round++; r.birds = [];
  r.pending.forEach((shot, side) => {
    const a = shot.angle * Math.PI / 180, p = shot.power * 0.8;
    r.birds.push({ owner: side, x: side === 0 ? 238 : 962, y: 492, vx: (side === 0 ? 1 : -1) * Math.cos(a) * p, vy: -Math.sin(a) * p, r: 17, alive: true });
  });
  r.pending = [null, null]; r.message = '小鸟飞行中！碰撞可能改变轨迹'; broadcast(r);
  r.timer = setInterval(() => tick(r), 40);
  r.finishTimer = setTimeout(() => finishRound(r), 8500);
}
function tick(r) {
  for (const b of r.birds) {
    if (!b.alive) continue;
    b.vy += 0.55; b.x += b.vx; b.y += b.vy;
    if (b.x < -40 || b.x > W + 40 || b.y > GROUND + 30) { b.alive = false; continue; }
    const target = r.castles[1 - b.owner];
    if (inside(b, target)) { target.hp = Math.max(0, target.hp - 25); b.alive = false; r.message = `${b.owner === 0 ? '左方' : '右方'}命中城堡！`; if (!target.hp) { finishGame(r, b.owner); return; } }
  }
  const live = r.birds.filter(b => b.alive);
  for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
    const a = live[i], b = live[j], dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
    if (d < a.r + b.r) { [a.vx, b.vx] = [b.vx, a.vx]; [a.vy, b.vy] = [b.vy, a.vy]; const nx = dx / (d || 1), ny = dy / (d || 1); a.x -= nx * 2; a.y -= ny * 2; b.x += nx * 2; b.y += ny * 2; r.message = '两只小鸟在空中相撞！'; }
  }
  if (!live.length) finishRound(r); else broadcast(r);
}
function reset(r) { stopFlight(r); r.castles.forEach(c => c.hp = 100); r.birds = []; r.pending = [null, null]; r.phase = 'ready'; r.round = 0; r.scores = [0, 0]; r.message = '新回合开始，双方同时蓄力发射'; broadcast(r); }

io.on('connection', socket => {
  socket.on('createRoom', ({ name } = {}, cb) => { let code; do code = Math.random().toString(36).slice(2, 6).toUpperCase(); while (rooms.has(code)); const r = room(code); rooms.set(code, r); join(socket, r, name, cb); });
  socket.on('joinRoom', ({ code, name } = {}, cb) => { const r = rooms.get(String(code || '').trim().toUpperCase()); if (!r) return cb?.({ error: '房间不存在' }); if (r.players.size >= 2) return cb?.({ error: '房间已满' }); join(socket, r, name, cb); });
  socket.on('launch', ({ angle, power } = {}) => { const r = socket.room && rooms.get(socket.room); const p = r && r.players.get(socket.id); if (!r || !p || r.phase !== 'ready' || r.pending[p.side]) return; r.pending[p.side] = { angle: Math.max(20, Math.min(70, Number(angle) || 45)), power: Math.max(25, Math.min(100, Number(power) || 65)) }; r.message = `${p.side === 0 ? '左方' : '右方'}已准备发射，等待对方`; if (r.pending[0] && r.pending[1]) launchVolley(r); else broadcast(r); });
  socket.on('restart', () => { const r = socket.room && rooms.get(socket.room); if (r && r.players.size === 2) reset(r); });
  socket.on('disconnect', () => { const r = socket.room && rooms.get(socket.room); if (!r) return; r.players.delete(socket.id); stopFlight(r); r.phase = 'waiting'; r.birds = []; r.pending = [null, null]; r.message = '对方已断线，等待玩家重新加入'; broadcast(r); if (!r.players.size) rooms.delete(r.code); });
});
function join(socket, r, name, cb) { const side = r.players.size; r.players.set(socket.id, { id: socket.id, name: String(name || `玩家${side + 1}`).slice(0, 12), side }); socket.join(r.code); socket.room = r.code; if (r.players.size === 2) { r.phase = 'ready'; r.message = '双方就位！调整角度和力度后同时发射'; } cb?.({ ok: true, code: r.code, side }); broadcast(r); }

const port = process.env.PORT || 3002;
server.listen(port, () => console.log(`Slingshot battle listening on ${port}`));
