const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { Room, makeCode } = require('./rooms.js');
const rooms = new Map(), clients = new Map();
const port = Number(process.env.PORT || 8080);
const json = (res, data, status = 200) => { res.writeHead(status, {'Content-Type':'application/json', 'Cache-Control':'no-store'}); res.end(JSON.stringify(data)); };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/ping') return json(res, {ok:true});
  if (req.method === 'GET' && url.pathname === '/events') {
    const c = clients.get(url.searchParams.get('connection'));
    if (!c) return json(res, {}, 410);
    if (c.stream) c.stream.end();
    res.writeHead(200, {'Content-Type':'text/event-stream', 'Cache-Control':'no-cache, no-transform', 'Connection':'keep-alive', 'X-Accel-Buffering':'no'});
    res.flushHeaders();
    c.stream = res; c.last = Date.now();
    for (const message of c.queue.splice(0)) c.send(message);
    res.write(': connected\n\n');
    const heartbeat = setInterval(() => { if (!res.destroyed) { c.last = Date.now(); res.write(': heartbeat\n\n'); } }, 5000);
    res.on('close', () => { clearInterval(heartbeat); if (c.stream === res) { c.stream = null; c.last = Date.now(); } });
    return;
  }
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'});
    return fs.createReadStream(path.join(__dirname, 'index.html')).pipe(res);
  }
  if (url.pathname !== '/game' || req.method !== 'POST') return json(res, {}, 404);
  try {
    let body = '';
    for await (const chunk of req) { body += chunk; if (body.length > 8192) return json(res, {}, 413); }
    const data = JSON.parse(body);
    let c = clients.get(data.connection);
    if (data.open) {
      c = { id: randomUUID(), queue: [], last: Date.now(), room: null, member: null };
      c.send = m => {
        if (c.stream && !c.stream.destroyed) c.stream.write('data: ' + JSON.stringify(m) + '\n\n');
        else if (m.t !== 'snap') c.queue.push(m);
      };
      clients.set(c.id, c);
      return json(res, {connection:c.id});
    }
    if (!c) return json(res, {error:'Connection expired'}, 410);
    c.last = Date.now();
    if (data.message) {
      const m = data.message;
      if (!c.room && (m.t === 'create' || m.t === 'join')) {
        let room;
        if (m.t === 'create') {
          if (rooms.size >= 200) c.send({t:'error', msg:'Too many rooms.'});
          else { let code; do { code = makeCode(); } while (rooms.has(code)); room = new Room(code); rooms.set(code, room); }
        } else room = rooms.get(String(m.code).toUpperCase());
        if (!room) { if (m.t === 'join') c.send({t:'error', msg:'Room not found.', gone:!!m.token}); }
        else {
          const id = room.join(c.send, m.name, m.token);
          if (typeof id === 'string') c.send({t:'error', msg:id, gone:!!m.token});
          else { c.room = room; c.member = id; }
        }
      } else if (c.room) {
        if (m.t === 'st') {
          if (!Number.isFinite(m.seq) || m.seq <= (c.stateSeq ?? -1)) return json(res, {});
          c.stateSeq = m.seq;
        }
        c.room.handle(c.member, m);
        if (m.t === 'st') {
          const member = c.room.members.find(x => x.id === c.member);
          if (member?.s) member.s.time = Number.isFinite(m.time) ? m.time : 0;
        }
      }
    }
    return json(res, {messages:c.queue.splice(0)});
  } catch { return json(res, {error:'Invalid request'}, 400); }
});
setInterval(() => {
  const now = Date.now();
  for (const [id,c] of clients) if (now - c.last > 15000) {
    c.room?.drop(c.member, c.send); clients.delete(id);
  }
  for (const [code, room] of rooms) { room.tick(1/15); if (room.dead() || (!room.live().length && now - room.empty > 120000)) rooms.delete(code); }
}, 1000/15);
server.listen(port, '0.0.0.0', () => {
  console.log('Eighth Passenger is running. Keep this window open.');
  console.log('On this PC: http://localhost:' + port);
  for (const list of Object.values(os.networkInterfaces())) for (const n of list || []) if (n.family === 'IPv4' && !n.internal) console.log('Local network: http://' + n.address + ':' + port);
});
