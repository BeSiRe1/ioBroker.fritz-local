'use strict';

/** @type {Record<string, import('./types').StateDefinition>} */
const INTERNET = {
    connected: { name: 'Internet connected', type: 'boolean', role: 'indicator' },
    connectionStatus: { name: 'Connection status', type: 'string', role: 'info.status' },
    linkStatus: { name: 'Link status', type: 'string', role: 'info.status' },
    uptime: { name: 'Connection duration', type: 'number', role: 'value.interval', unit: 's' },
    externalIPv4: { name: 'Public IPv4 address', type: 'string', role: 'info.ip' },
    externalIPv6: { name: 'Public IPv6 address', type: 'string', role: 'info.ip' },
    downloadRate: { name: 'Current download rate', type: 'number', role: 'value', unit: 'B/s' },
    uploadRate: { name: 'Current upload rate', type: 'number', role: 'value', unit: 'B/s' },
    bytesReceived: { name: 'Received data', type: 'number', role: 'value', unit: 'B' },
    bytesSent: { name: 'Sent data', type: 'number', role: 'value', unit: 'B' },
    refresh: { name: 'Refresh now', type: 'boolean', role: 'button', read: false, write: true },
};

/** @type {Record<string, import('./types').StateDefinition>} */
const HOST = {
    active: { name: 'Connected', type: 'boolean', role: 'indicator' },
    name: { name: 'Name', type: 'string', role: 'info.name' },
    ip: { name: 'IP address', type: 'string', role: 'info.ip' },
    mac: { name: 'MAC address', type: 'string', role: 'info.mac' },
    connectedTo: { name: 'Connected to', type: 'string', role: 'text' },
    connectionType: { name: 'Connection type', type: 'string', role: 'text' },
    speed: { name: 'Connection speed', type: 'number', role: 'value', unit: 'Mbit/s' },
    guest: { name: 'Guest network', type: 'boolean', role: 'indicator' },
    vpn: { name: 'Connected by VPN', type: 'boolean', role: 'indicator' },
    internetBlocked: { name: 'Internet access blocked', type: 'boolean', role: 'switch', write: true },
};

/** @type {Record<string, import('./types').StateDefinition>} */
const ROUTER = {
    model: { name: 'Model', type: 'string', role: 'info.model' },
    firmwareVersion: { name: 'Installed firmware', type: 'string', role: 'info.firmware' },
    updateAvailable: { name: 'Firmware update available', type: 'boolean', role: 'indicator' },
    availableVersion: { name: 'Available firmware', type: 'string', role: 'text' },
    update: { name: 'Install firmware update', type: 'boolean', role: 'button', read: false, write: true },
};

/** @type {Record<string, import('./types').StateDefinition>} */
const MESH = {
    active: HOST.active,
    name: HOST.name,
    ip: HOST.ip,
    connectedTo: HOST.connectedTo,
    model: ROUTER.model,
    firmwareVersion: ROUTER.firmwareVersion,
    updateAvailable: ROUTER.updateAvailable,
    availableVersion: ROUTER.availableVersion,
    update: ROUTER.update,
};

/** @type {Record<string, import('./types').StateDefinition>} */
const FIRMWARE = {
    check: { name: 'Check for firmware updates now', type: 'boolean', role: 'button', read: false, write: true },
    checking: { name: 'Check is running', type: 'boolean', role: 'indicator.working' },
    lastCheck: { name: 'Last successful check', type: 'number', role: 'date' },
    updatesAvailable: { name: 'Number of available updates', type: 'number', role: 'value' },
};

/** @type {Record<string, import('./types').StateDefinition>} */
const CALLS = {
    ringing: { name: 'Phone is ringing', type: 'boolean', role: 'indicator' },
    status: { name: 'Call status', type: 'string', role: 'info.status' },
    callerNumber: { name: 'Number of the caller', type: 'string', role: 'text.phone' },
    callerName: { name: 'Name of the caller', type: 'string', role: 'text' },
    calledNumber: { name: 'Called own number', type: 'string', role: 'text.phone' },
    dialedNumber: { name: 'Dialed number', type: 'string', role: 'text.phone' },
    dialedName: { name: 'Name of the dialed number', type: 'string', role: 'text' },
    lastCall: { name: 'Time of the last call', type: 'number', role: 'date' },
    lastDuration: { name: 'Duration of the last call', type: 'number', role: 'value.interval', unit: 's' },
};

/** @type {Record<string, import('./types').StateDefinition>} */
const PRESENCE = {
    anyonePresent: { name: 'At least one person is present', type: 'boolean', role: 'indicator' },
    everyonePresent: { name: 'All persons are present', type: 'boolean', role: 'indicator' },
    presentCount: { name: 'Number of present persons', type: 'number', role: 'value' },
};

/** @type {Record<string, import('./types').StateDefinition>} */
const PERSON = {
    present: { name: 'Present', type: 'boolean', role: 'indicator' },
    vpn: HOST.vpn,
    lastArrived: { name: 'Last arrival', type: 'number', role: 'date' },
    lastLeft: { name: 'Last departure', type: 'number', role: 'date' },
};

module.exports = { CALLS, FIRMWARE, HOST, INTERNET, MESH, PERSON, PRESENCE, ROUTER };
