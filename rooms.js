// Room rules. The server runs this; solo play runs the same code inside the browser.
(function (api) {
  const CHARS = ['Iram', 'Shraddha', 'Vedika', 'Frank', 'Satish', 'Amega', 'Twinkle'];
  const ZI = 2.5, LEN = ZI * 6, NEAR = -1.6, MAX = 7, HOLD_MS = 120000;
  const num = (v, a, b) => (Number.isFinite(v) ? Math.max(a, Math.min(b, v)) : 0);
  const clean = s => String(s || '').replace(/[^\p{L}\p{M}\p{N} _.-]/gu, '').trim().slice(0, 14);
  const rand = () => Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  const makeCode = () => Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.random() * 24 | 0]).join('');
  // hiding place: crouched inside an open bay, on the berth side of the aisle
  const hidden = s => { const t = ((s.z % ZI) + ZI) % ZI; return s.z > 0 && s.z < LEN && s.x < -0.15 && t > 0.6 && t < ZI - 0.6 && s.cr; };

  class Room {
    constructor(code) { this.code = code; this.members = []; this.phase = 'lobby'; this.seq = 0; this.world = null; this.ent = null; this.empty = Date.now(); }
    live() { return this.members.filter(m => m.send); }
    dead() { return !this.live().length && Date.now() - this.empty > HOLD_MS; }
    all(msg) { for (const m of this.live()) m.send(msg); }
    lobby() {
      return { t: 'lobby', code: this.code, phase: this.phase, host: this.host()?.id,
        players: this.members.map(m => ({ id: m.id, name: m.name, char: m.char, on: !!m.send })) };
    }
    host() { return this.live()[0]; }
    // returns the member id, or a string explaining why the join was refused
    join(send, name, token) {
      let m = token && this.members.find(x => x.token === token);
      if (m) m.send = send;
      else {
        if (this.phase !== 'lobby') return 'That train has already left. Ask for a new room.';
        if (this.members.length >= MAX) this.members = this.members.filter(x => x.send);
        if (this.members.length >= MAX) return 'That room already has 7 players.';
        m = { id: ++this.seq, token: rand(), name: clean(name) || 'Player ' + this.seq, char: null, send, down: false, s: null };
        this.members.push(m);
      }
      send({ t: 'joined', you: m.id, token: m.token, code: this.code });
      this.all(this.lobby());
      if (this.phase !== 'lobby') send({ t: 'begin', world: this.world, down: m.down, s: m.s, resume: true });
      return m.id;
    }
    drop(id, send) {
      const m = this.members.find(x => x.id === id);
      if (!m || (send && m.send !== send)) return;
      m.send = null;
      if (!this.live().length) this.empty = Date.now();
      if (this.phase === 'lobby') this.members = this.members.filter(x => x !== m);
      this.all(this.lobby());
      this.checkWipe();
    }
    ev(k, by, extra) { this.all({ t: 'ev', k, by: by?.char, world: this.world, ...extra }); }
    step(n) { this.world.step = n; }
    start() {
      const players = this.members.filter(m => m.send && m.char);
      this.members = players;
      const taken = players.map(m => m.char), free = CHARS.filter(c => !taken.includes(c));
      const missing = free.includes('Twinkle') ? 'Twinkle' : free[0] || taken[Math.random() * taken.length | 0];
      this.world = { step: 1, torch: false, checked: [], missing, double: !free.length, players: taken, sleepers: free.filter(c => c !== missing), washOpen: false };
      this.phase = 'game';
      for (const m of players) { m.down = false; m.s = null; }
      this.all(this.lobby());
      this.all({ t: 'begin', world: this.world });
    }
    checkWipe() {
      const here = this.live();
      if (this.ent && here.length && here.every(m => m.down)) {
        this.ent = null;
        for (const m of here) m.down = false;
        this.ev('wipe');
        this.again = 5;
      }
    }
    hunt() { this.step(5); this.ent = { t: 0, z: LEN + 1.45, seen: {} }; this.ev('hunt'); }
    handle(id, msg) {
      const m = this.members.find(x => x.id === id);
      if (!m) return;
      if (msg.t === 'name') { m.name = clean(msg.name) || m.name; return this.all(this.lobby()); }
      if (msg.t === 'pick' && this.phase === 'lobby') {
        if (CHARS.includes(msg.char) && !this.members.some(x => x !== m && x.char === msg.char)) m.char = msg.char;
        return this.all(this.lobby());
      }
      if (msg.t === 'start' && this.phase === 'lobby') {
        if (m !== this.host()) return;
        if (this.live().some(x => !x.char)) return m.send({ t: 'error', msg: 'Everyone needs to pick a character first.' });
        return this.start();
      }
      if (this.phase !== 'game') return;
      if (msg.t === 'st') {
        m.s = { x: num(msg.x, -1.6, 2.2), z: num(msg.z, NEAR, LEN + 1.8), yaw: num(msg.yaw, -1e4, 1e4), cy: num(msg.cy, -1e4, 1e4), pitch: num(msg.pitch, -1.3, 1.2),
          cr: !!msg.cr, sp: num(msg.sp, 0, 4), torch: !!msg.torch, br: !!msg.br };
        return;
      }
      if (msg.t !== 'act' || !m.char) return;
      const w = this.world, k = msg.k;
      if (k === 'ping') return this.ev('ping', m, { x: num(msg.x, -1.6, 2.2), z: num(msg.z, NEAR, LEN + 1.8) });
      if (k === 'revive') {
        const o = this.members.find(x => x.char === msg.who);
        if (o && o.down && !m.down) { o.down = false; this.ev('revived', m, { who: o.char }); }
        return;
      }
      if (m.down) return;
      if (k === 'torch' && w.step === 1) { w.torch = true; this.step(2); this.ev('torch', m); }
      else if (k === 'check' && w.step === 2 && (msg.who === 'empty' || w.sleepers.includes(msg.who)) && !w.checked.includes(msg.who)) {
        w.checked.push(msg.who);
        const done = w.checked.includes('empty') && w.checked.length - 1 >= Math.min(3, w.sleepers.length);
        if (done) this.step(3);
        this.ev('check', m, { who: msg.who, done });
      } else if (k === 'chart' && w.step === 3) { this.step(4); this.ev('chart', m); }
      else if (k === 'phone' && w.step === 4) { this.ev('phone', m); this.hunt(); this.ent.t = -6; }
      else if (k === 'door' && w.step === 6) { w.washOpen = true; this.step(7); this.ev('door', m); }
      else if (k === 'berth' && w.step === 7) {
        const here = this.live(), at = here.filter(x => x.s && x.s.z < ZI + 0.3).length;
        if (at < here.length) return m.send({ t: 'ev', k: 'wait', world: w, at, of: here.length });
        this.phase = 'end';
        this.ev('finale', m);
      }
    }
    tick(dt) {
      if (this.phase !== 'game') return;
      if (this.again > 0 && (this.again -= dt) <= 0) this.hunt();
      const e = this.ent;
      if (e) {
        e.t += dt;
        if (e.t >= 7) e.z -= dt * 0.75;
        if (e.t >= 7) for (const m of this.live()) {
          const s = m.s;
          if (!s || m.down) continue;
          const d = Math.abs(e.z - s.z), hid = hidden(s), close = d < 1.6;
          const exposed = !hid || (close && (!s.br || s.sp > 0.1));
          if (d < 3 && e.z > s.z - 0.6 && exposed) e.seen[m.id] = (e.seen[m.id] || 0) + dt * (hid ? 0.65 : d < 1.3 ? 1.6 : 0.6);
          else e.seen[m.id] = Math.max(0, (e.seen[m.id] || 0) - dt);
          if (e.seen[m.id] > 1) { m.down = true; e.seen[m.id] = 0; this.ev('caught', m); }
        }
        this.checkWipe();
        if (this.ent && this.ent.z < NEAR + 0.6) {
          this.ent = null;
          for (const m of this.members) m.down = false;
          this.step(6);
          this.ev('passed');
        }
      }
      this.all({ t: 'snap', e: this.ent && { t: this.ent.t, z: this.ent.z },
        p: this.members.filter(m => m.char).map(m => ({ c: m.char, on: !!m.send, down: m.down, ...m.s })) });
    }
  }
  Object.assign(api, { Room, makeCode, CHARS });
})(typeof module !== 'undefined' ? module.exports : (window.Rooms = {}));

