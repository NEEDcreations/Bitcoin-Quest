// Durable Object for Pocket Nacho: shared rate-limit counters, server-kept
// conversation history per uid, and an append-only log of blocked requests.
// One object per key (see worker.js idFromName). Storage is shared across
// Cloudflare locations, unlike isolate memory.

import { take, peek } from './limits.js';

export class NachoGuardDO {
  constructor(state) {
    this.state = state;
    this.chain = Promise.resolve();
  }

  store() {
    const st = this.state.storage;
    return {
      async run(fn) {
        const writes = [];
        const result = await fn({
          async get(key) { return (await st.get('c:' + key)) || null; },
          put(key, value) { writes.push(['c:' + key, value]); },
        });
        for (const [key, value] of writes) await st.put(key, value);
        return result;
      },
    };
  }

  // Serialize every operation in this object so concurrent requests cannot
  // read the same counter and both pass the limit.
  fetch(request) {
    const next = this.chain.then(() => this.handle(request));
    this.chain = next.catch(() => {});
    return next;
  }

  async handle(request) {
    const url = new URL(request.url);
    const body = request.method === 'POST' ? await request.json() : {};
    if (url.pathname === '/take') {
      const r = await take(this.store(), body.checks || [], Number(body.now) || Date.now());
      return Response.json(r);
    }
    if (url.pathname === '/peek') {
      const r = await peek(this.store(), body.key, body.windowMs, body.max, Number(body.now) || Date.now());
      return Response.json(r);
    }
    if (url.pathname === '/bump') {
      // Count without a max (global model usage).
      const r = await take(this.store(), (body.checks || []).map((c) => Object.assign({}, c, { max: Number.MAX_SAFE_INTEGER })), Number(body.now) || Date.now());
      return Response.json(r);
    }
    if (url.pathname === '/history/get') {
      const h = (await this.state.storage.get('history')) || [];
      return Response.json({ history: h });
    }
    if (url.pathname === '/history/add') {
      const h = (await this.state.storage.get('history')) || [];
      h.push({ q: String(body.q || '').slice(0, 500), a: String(body.a || '').slice(0, 500), t: Date.now() });
      await this.state.storage.put('history', h.slice(-5));
      return Response.json({ ok: true });
    }
    if (url.pathname === '/history/clear') {
      await this.state.storage.delete('history');
      return Response.json({ ok: true });
    }
    if (url.pathname === '/log') {
      // Append-only: keys are time plus random, never overwritten.
      const key = 'log:' + String(Date.now()).padStart(15, '0') + ':' + crypto.randomUUID();
      await this.state.storage.put(key, body);
      return Response.json({ ok: true });
    }
    if (url.pathname === '/once') {
      // Returns first=true only the first time a key is claimed.
      const k = 'once:' + String(body.key || '');
      const seen = await this.state.storage.get(k);
      if (seen) return Response.json({ first: false });
      await this.state.storage.put(k, Date.now());
      return Response.json({ first: true });
    }
    return new Response('not found', { status: 404 });
  }
}
