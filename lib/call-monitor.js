'use strict';

const { EventEmitter } = require('node:events');
const net = require('node:net');

const CALL_MONITOR_PORT = 1012;

/**
 * Parse one line of the call monitor
 *
 * @param {string} line - Line, e.g. "01.01.26 12:00:00;RING;0;0301234567;987654;SIP0;"
 * @returns {import('./types').CallEvent | null} Event or null if the line is unknown
 */
function parseCallLine(line) {
    const [, type, id, ...values] = line.trim().split(';');
    if (!id) {
        return null;
    }
    switch (type) {
        case 'RING':
            return { type: 'ring', id, caller: values[0] || '', called: values[1] || '' };
        case 'CALL':
            return { type: 'call', id, caller: values[1] || '', called: values[2] || '' };
        case 'CONNECT':
            return { type: 'connect', id };
        case 'DISCONNECT':
            return { type: 'end', id, duration: Number(values[0]) || 0 };
        default:
            return null;
    }
}

/**
 * Receives the call events which the FRITZ!Box sends by itself.
 * Events: "call" with a CallEvent, "connected" and "disconnected" with a reason.
 */
class CallMonitor extends EventEmitter {
    /**
     * @param {string} host - Host name or IP address of the FRITZ!Box
     * @param {number} [port] - Port of the call monitor
     */
    constructor(host, port = CALL_MONITOR_PORT) {
        super();
        this.host = host;
        this.port = port;
        /** @type {net.Socket | null} */
        this.socket = null;
    }

    /**
     * Open the connection. The event "disconnected" is sent exactly once for every call of this function.
     */
    connect() {
        this.close();
        let buffer = '';
        let reason = 'connection closed';
        const socket = net.connect({ host: this.host, port: this.port });
        this.socket = socket;
        socket.setEncoding('utf8');
        socket.setKeepAlive(true, 60_000);
        socket.on('connect', () => this.emit('connected'));
        socket.on('data', data => {
            buffer += data;
            const lines = buffer.split(/\r?\n/);
            buffer = (lines.pop() || '').slice(-1000);
            for (const line of lines) {
                const event = parseCallLine(line);
                if (event) {
                    this.emit('call', event);
                }
            }
        });
        socket.on('end', () => socket.destroy());
        socket.on('error', (/** @type {NodeJS.ErrnoException} */ error) => {
            reason = error.code || error.message;
        });
        socket.on('close', () => {
            if (this.socket === socket) {
                this.socket = null;
                this.emit('disconnected', reason);
            }
        });
    }

    /**
     * Close the connection without sending an event
     */
    close() {
        const socket = this.socket;
        this.socket = null;
        socket?.destroy();
    }
}

module.exports = { CallMonitor, parseCallLine };
