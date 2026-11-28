'use strict';

const { EventEmitter } = require('node:events');

const COMMAND_TIMEOUT_MS = 3_000;
const FRAME_LIMIT = 8 * 1024 * 1024;

class EmbeddedPipe extends EventEmitter {
  constructor(toApp, fromApp) {
    super();
    this.toApp = toApp;
    this.fromApp = fromApp;
    this.pending = new Map();
    this.nextId = 0;
    this.tail = '';
    this.closed = false;

    fromApp.setEncoding('utf8');
    fromApp.on('data', (chunk) => this.read(chunk));
    for (const stream of [toApp, fromApp]) {
      stream.on('error', () => this.close());
      stream.on('close', () => this.close());
    }
    fromApp.on('end', () => this.close());
  }

  send(method, params = {}, sessionId) {
    if (this.closed) return Promise.reject(new Error('The private app pipe is closed.'));

    const id = ++this.nextId;
    const message = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('The local app did not answer a command in time.'));
      }, COMMAND_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      this.toApp.write(JSON.stringify(message) + '\0', (error) => {
        if (error) this.close();
      });
    });
  }

  read(chunk) {
    if (this.closed) return;
    const frames = (this.tail + chunk).split('\0');
    this.tail = frames.pop();

    if (this.tail.length > FRAME_LIMIT || frames.some((frame) => frame.length > FRAME_LIMIT)) {
      this.close();
      return;
    }

    for (const frame of frames) {
      if (!frame) continue;
      let message;
      try {
        message = JSON.parse(frame);
      } catch {
        this.close();
        return;
      }

      if (!message || typeof message !== 'object') continue;
      const command = this.pending.get(message.id);
      if (command) {
        clearTimeout(command.timer);
        this.pending.delete(message.id);
        if (message.error) command.reject(new Error('The local app rejected a command.'));
        else command.resolve(message.result ?? {});
      } else if (typeof message.method === 'string') {
        this.emit('notification', message);
      }
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error('The private app pipe closed.'));
    }
    this.pending.clear();
    this.fromApp.destroy();
    this.toApp.destroy();
    this.emit('close');
  }
}

module.exports = { EmbeddedPipe };
