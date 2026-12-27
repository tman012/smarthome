'use strict';
// Home Assistant client: one persistent server-side websocket (auth, get_states, state_changed,
// registry lists) plus REST for service calls and camera/media proxying. The token only ever
// leaves this process inside the Authorization header sent to HA_URL.
const { EventEmitter } = require('events');

const REGISTRY_EVENTS = ['area_registry_updated', 'device_registry_updated', 'entity_registry_updated'];

class HaError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

class HaClient extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.baseUrl = String(opts.url || '').replace(/\/+$/, '');
    this.token = String(opts.token || '');
    this.WS = opts.WebSocketImpl || globalThis.WebSocket;
    this.fetch = opts.fetchImpl || globalThis.fetch;
    this.log = opts.log || console;
    this.backoffMin = opts.backoffMinMs || 1000;
    this.backoffMax = opts.backoffMaxMs || 30000;
    this.pingMs = opts.pingMs || 30000;
    this.pongMs = opts.pongMs || 10000;
    this.restTimeoutMs = opts.restTimeoutMs || 15000;
    this.wsUrl = this.baseUrl.replace(/^http/i, 'ws') + '/api/websocket';

    this.connected = false;
    this.error = this.token ? 'Connecting' : 'HA_TOKEN is not set';
    this.attempts = 0;
    this.states = new Map();
    this.registries = { areas: [], devices: [], entities: [] };
    this.config = {};
    this.stopped = true;
    this._ws = null;
    this._id = 0;
    this._pending = new Map();
    this._subs = new Map();
    this._retryTimer = null;
    this._pingTimer = null;
    this._pongTimer = null;
    this._regTimer = null;
    this._loading = false;
    this._buffer = [];
    this._authRejected = false;
  }

  redact(text) {
    let s = String(text == null ? '' : text);
    if (this.token) s = s.split(this.token).join('[redacted]');
    return s;
  }

  _log(level, msg) { (this.log[level] || this.log.log).call(this.log, '[ha] ' + this.redact(msg)); }

  status() { return { connected: this.connected, error: this.connected ? null : this.error }; }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    if (!this.token) { this._log('warn', 'HA_TOKEN is not set; not connecting'); return; }
    this._connect();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this._retryTimer); clearTimeout(this._regTimer);
    this._clearHeartbeat();
    const ws = this._ws; this._ws = null;
    if (ws) { try { ws.close(); } catch { /* already closed */ } }
    this._rejectPending(new Error('stopped'));
    this._setConnected(false, 'Stopped');
  }

  _setConnected(connected, error) {
    const changed = this.connected !== connected || (!connected && this.error !== error);
    this.connected = connected;
    this.error = connected ? null : this.redact(error || 'Disconnected');
    if (changed) this.emit('status', this.status());
  }

  _connect() {
    if (this.stopped) return;
    let ws;
    try { ws = new this.WS(this.wsUrl); } catch (e) { this._onClosed(null, e.message); return; }
    this._ws = ws;
    let closed = false;
    const done = (reason) => { if (closed) return; closed = true; this._onClosed(ws, reason); };
    ws.addEventListener('message', (ev) => {
      if (this._ws !== ws) return;
      let msg;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch { return; }
      this._onMessage(ws, msg);
    });
    ws.addEventListener('error', (ev) => done((ev && ev.message) || 'Connection error'));
    ws.addEventListener('close', () => done('Connection closed'));
  }

  _onClosed(ws, reason) {
    if (ws && this._ws !== ws) return;
    if (this._authRejected) reason = 'Home Assistant rejected the access token';
    this._ws = null;
    this._clearHeartbeat();
    this._rejectPending(new Error('closed'));
    this._loading = false; this._buffer = [];
    if (this.stopped) return;
    const wasConnected = this.connected;
    this._setConnected(false, reason || this.error);
    if (wasConnected) this._log('warn', `connection lost (${reason})`);
    const delay = Math.min(this.backoffMax, this.backoffMin * 2 ** this.attempts) * (0.75 + Math.random() * 0.5);
    this.attempts += 1;
    if (this.attempts <= 3 || this.attempts % 10 === 0) this._log('warn', `unreachable (${reason}); retry in ${Math.round(delay / 1000)}s`);
    clearTimeout(this._retryTimer);
    this._retryTimer = setTimeout(() => this._connect(), delay);
    if (this._retryTimer.unref) this._retryTimer.unref();
  }

  _clearHeartbeat() { clearInterval(this._pingTimer); clearTimeout(this._pongTimer); }

  _startHeartbeat(ws) {
    this._clearHeartbeat();
    this._pingTimer = setInterval(() => {
      if (this._ws !== ws) return;
      this._send({ type: 'ping' }).catch(() => {});
      clearTimeout(this._pongTimer);
      this._pongTimer = setTimeout(() => { if (this._ws === ws) { this._log('warn', 'ping timeout'); try { ws.close(); } catch { /* noop */ } this._onClosed(ws, 'Ping timeout'); } }, this.pongMs);
      if (this._pongTimer.unref) this._pongTimer.unref();
    }, this.pingMs);
    if (this._pingTimer.unref) this._pingTimer.unref();
  }

  _rejectPending(err) {
    for (const p of this._pending.values()) p.reject(err);
    this._pending.clear();
    const subs = [...this._subs.values()];
    this._subs.clear();
    for (const sub of subs) { try { if (sub.onClose) sub.onClose(); } catch { /* handler bug must not break teardown */ } }
  }

  _raw(msg) { const ws = this._ws; if (ws) ws.send(JSON.stringify(msg)); }

  // `sub` ({ onEvent, onClose }) receives the events HA streams back on this command's id.
  _send(msg, sub) {
    return new Promise((resolve, reject) => {
      if (!this._ws) { reject(new Error('not connected')); return; }
      const id = ++this._id;
      this._pending.set(id, { resolve, reject, type: msg.type });
      if (sub) { sub.id = id; this._subs.set(id, sub); }
      try { this._raw({ ...msg, id }); } catch (e) { this._pending.delete(id); this._subs.delete(id); reject(e); }
    });
  }

  _onMessage(ws, msg) {
    switch (msg.type) {
      case 'auth_required': this._raw({ type: 'auth', access_token: this.token }); break;
      case 'auth_ok': this._authRejected = false; this._onAuthed(ws); break;
      case 'auth_invalid':
        this._log('error', 'Home Assistant rejected the access token');
        this.attempts = Math.max(this.attempts, 4);
        this._authRejected = true;
        this._setConnected(false, 'Home Assistant rejected the access token');
        try { ws.close(); } catch { /* noop */ }
        break;
      case 'pong': clearTimeout(this._pongTimer); this._resolve(msg); break;
      case 'result': this._resolve(msg); break;
      case 'event': {
        const sub = this._subs.get(msg.id);
        if (sub) { try { sub.onEvent(msg.event); } catch (e) { this._log('warn', `subscription handler failed: ${e.message}`); } } else this._onEvent(msg.event);
        break;
      }
      default: break;
    }
  }

  _resolve(msg) {
    const p = this._pending.get(msg.id);
    if (!p) return;
    this._pending.delete(msg.id);
    if (msg.type === 'result' && msg.success === false) {
      this._subs.delete(msg.id);
      const err = new HaError((msg.error && msg.error.message) || 'command failed');
      err.code = (msg.error && msg.error.code) || 'failed';
      p.reject(err);
    } else p.resolve(msg.result);
  }

  _onEvent(ev) {
    if (!ev) return;
    if (ev.event_type === 'state_changed' && ev.data) {
      if (this._loading) { this._buffer.push(ev.data); return; }
      this._applyChange(ev.data);
    } else if (REGISTRY_EVENTS.includes(ev.event_type)) {
      clearTimeout(this._regTimer);
      this._regTimer = setTimeout(() => this._refreshRegistries().catch((e) => this._log('warn', `registry refresh failed: ${e.message}`)), 400);
      if (this._regTimer.unref) this._regTimer.unref();
    }
  }

  _applyChange(data) {
    if (!data.entity_id) return;
    if (data.new_state) this.states.set(data.entity_id, data.new_state); else this.states.delete(data.entity_id);
    this.emit('state', { entity_id: data.entity_id, new_state: data.new_state || null });
  }

  async _optional(type, fallback) {
    try { return await this._send({ type }); } catch (e) {
      if (this._ws) this._log('warn', `${type} unavailable: ${e.message}`);
      return fallback;
    }
  }

  async _refreshRegistries() {
    const [areas, devices, entities] = await Promise.all([
      this._optional('config/area_registry/list', []),
      this._optional('config/device_registry/list', []),
      this._optional('config/entity_registry/list', []),
    ]);
    this.registries = { areas: areas || [], devices: devices || [], entities: entities || [] };
    this.emit('registry');
  }

  async _onAuthed(ws) {
    this._loading = true; this._buffer = [];
    this._startHeartbeat(ws);
    try {
      await this._send({ type: 'subscribe_events', event_type: 'state_changed' });
      const [states, config] = await Promise.all([
        this._send({ type: 'get_states' }),
        this._optional('get_config', {}),
        ...REGISTRY_EVENTS.map((t) => this._send({ type: 'subscribe_events', event_type: t }).catch(() => null)),
      ]);
      const [areas, devices, entities] = await Promise.all([
        this._optional('config/area_registry/list', []),
        this._optional('config/device_registry/list', []),
        this._optional('config/entity_registry/list', []),
      ]);
      if (this._ws !== ws) return;
      this.states = new Map((states || []).map((s) => [s.entity_id, s]));
      this.registries = { areas: areas || [], devices: devices || [], entities: entities || [] };
      this.config = config || {};
      const buffered = this._buffer; this._buffer = []; this._loading = false;
      this.attempts = 0;
      this._setConnected(true);
      this._log('log', `connected (${this.states.size} entities)`);
      this.emit('ready');
      for (const d of buffered) this._applyChange(d);
    } catch (e) {
      this._log('warn', `initial load failed: ${e.message}`);
      this._loading = false;
      if (this._ws === ws) { try { ws.close(); } catch { /* noop */ } this._onClosed(ws, 'Initial load failed'); }
    }
  }

  // One-off websocket command for the camera features (capabilities, stream, WebRTC client config ...).
  async command(msg) {
    if (!this.connected || !this._ws) throw new HaError('Home Assistant is not connected', 503);
    return this._send(msg);
  }

  // Command that keeps streaming events back (camera/webrtc/offer). Resolves once HA acknowledges it.
  async subscribe(msg, sub) {
    if (!this.connected || !this._ws) throw new HaError('Home Assistant is not connected', 503);
    const handle = { onEvent: sub.onEvent, onClose: sub.onClose };
    await this._send(msg, handle);
    return handle.id;
  }

  async unsubscribe(id) {
    if (!this._subs.delete(id) || !this._ws) return;
    try { await this._send({ type: 'unsubscribe_events', subscription: id }); } catch { /* HA already dropped it */ }
  }

  // Send a binary frame on the HA websocket (used by assist_pipeline/run audio streaming).
  sendBinary(buf) {
    const ws = this._ws;
    if (!this.connected || !ws || ws.readyState !== 1) return false;
    try { ws.send(buf); return true; } catch { return false; }
  }

  _headers(extra) { return { Authorization: `Bearer ${this.token}`, ...extra }; }

  async _rest(path, init = {}) {
    const res = await this.fetch(this.baseUrl + path, {
      ...init,
      headers: this._headers(init.headers),
      signal: AbortSignal.timeout(this.restTimeoutMs),
      redirect: 'error',
    });
    return res;
  }

  async callService(domain, service, payload) {
    if (!this.token) throw new HaError('not configured', 503);
    let res;
    try {
      res = await this._rest(`/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload || {}),
      });
    } catch (e) { throw new HaError(this.redact(e.message), 502); }
    if (!res.ok) { await res.arrayBuffer().catch(() => null); throw new HaError(`HA returned ${res.status}`, res.status === 404 ? 404 : 502); }
    await res.arrayBuffer().catch(() => null);
    return true;
  }

  // Same path as callService, but asks HA for the service response body (weather.get_forecasts and the like).
  async callServiceResponse(domain, service, payload) {
    if (!this.token) throw new HaError('not configured', 503);
    let res;
    try {
      res = await this._rest(`/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}?return_response=true`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload || {}),
      });
    } catch (e) { throw new HaError(this.redact(e.message), 502); }
    if (!res.ok) { await res.arrayBuffer().catch(() => null); throw new HaError(`HA returned ${res.status}`, res.status === 404 ? 404 : 502); }
    try { return await res.json(); } catch { throw new HaError('HA sent something unreadable', 502); }
  }

  // A fresh read of one entity over REST, kept as the tracked state. -> the state object, or null when HA has no such entity.
  async refreshState(entityId) {
    if (!this.token) throw new HaError('not configured', 503);
    let res;
    try { res = await this._rest(`/api/states/${encodeURIComponent(entityId)}`); } catch (e) { throw new HaError(this.redact(e.message), 502); }
    if (res.status === 404) { await res.arrayBuffer().catch(() => null); return null; }
    if (!res.ok) { await res.arrayBuffer().catch(() => null); throw new HaError(`HA returned ${res.status}`, 502); }
    let st;
    try { st = await res.json(); } catch { throw new HaError('HA sent something unreadable', 502); }
    if (!st || st.entity_id !== entityId || typeof st.state !== 'string' || !st.attributes || typeof st.attributes !== 'object') throw new HaError('HA sent something unreadable', 502);
    this._applyChange({ entity_id: entityId, new_state: st });
    return st;
  }

  // GET a HA path (camera_proxy, media_player_proxy ...) -> fetch Response
  async fetchPath(path) {
    if (!this.token) throw new HaError('not configured', 503);
    try { return await this._rest(path); } catch (e) { throw new HaError(this.redact(e.message), 502); }
  }
}

module.exports = { HaClient, HaError };
