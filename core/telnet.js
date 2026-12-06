'use strict';
// Minimal Telnet client: handles option negotiation (NAWS, SGA, ECHO, TTYPE), passes text through.
const net = require('net');
const { EventEmitter } = require('events');

const IAC = 255, DONT = 254, DO = 253, WONT = 252, WILL = 251, SB = 250, SE = 240;
const ECHO = 1, SGA = 3, TTYPE = 24, NAWS = 31;

class TelnetConn extends EventEmitter {
  constructor(host, port) { super(); this.host = host; this.port = port; this.cols = 80; this.rows = 24; this.naws = false; }

  connect() {
    return new Promise((resolve, reject) => {
      let connected = false;
      this.sock = net.connect(this.port, this.host, () => { connected = true; resolve(); });
      // persistent: an ECONNRESET after connect must not become an uncaught exception
      this.sock.on('error', (e) => { if (!connected) reject(e); });
      this.sock.on('data', (d) => this._onData(d));
      this.sock.on('close', () => this.emit('close'));
    });
  }

  _send(...bytes) { this.sock.write(Buffer.from(bytes)); }

  _sendNaws() {
    if (!this.naws) return;
    const c = this.cols, r = this.rows;
    this._send(IAC, SB, NAWS, (c >> 8) & 255, c & 255, (r >> 8) & 255, r & 255, IAC, SE);
  }

  _onData(d) {
    const out = [];
    for (let i = 0; i < d.length; i++) {
      const b = d[i];
      if (b !== IAC) { out.push(b); continue; }
      const cmd = d[++i];
      if (cmd === IAC) { out.push(IAC); continue; }
      if (cmd === DO || cmd === DONT || cmd === WILL || cmd === WONT) {
        const opt = d[++i];
        if (cmd === DO) {
          if (opt === NAWS) { this.naws = true; this._send(IAC, WILL, NAWS); this._sendNaws(); }
          else if (opt === TTYPE) this._send(IAC, WILL, TTYPE);
          else this._send(IAC, WONT, opt);
        } else if (cmd === WILL) {
          if (opt === ECHO || opt === SGA) this._send(IAC, DO, opt); else this._send(IAC, DONT, opt);
        }
        continue;
      }
      if (cmd === SB) {
        const opt = d[++i];
        let j = i + 1;
        while (j < d.length && !(d[j] === IAC && d[j + 1] === SE)) j++;
        if (opt === TTYPE && d[i + 1] === 1) {
          this.sock.write(Buffer.concat([Buffer.from([IAC, SB, TTYPE, 0]), Buffer.from('XTERM-256COLOR'), Buffer.from([IAC, SE])]));
        }
        i = j + 1;
      }
    }
    if (out.length) this.emit('data', Buffer.from(out).toString('utf8'));
  }

  write(s) { this.sock.write(Buffer.from(s, 'utf8')); }
  resize(cols, rows) { this.cols = cols; this.rows = rows; this._sendNaws(); }
  end() { try { this.sock.end(); } catch {} }
}

module.exports = { TelnetConn };
