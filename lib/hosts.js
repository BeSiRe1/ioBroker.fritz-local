'use strict';

const { getElements, getLeaves } = require('./xml');

/**
 * @param {string | undefined} value - Boolean value of the FRITZ!Box
 * @returns {boolean} Value
 */
function toBoolean(value) {
    return value === '1' || value?.toLowerCase() === 'true';
}

/**
 * Create an ID which contains only allowed characters
 *
 * @param {string} name - Any name
 * @returns {string} ID, may be empty
 */
function toId(name) {
    return name
        .replace(/ß/g, 'ss')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^A-Za-z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '');
}

/**
 * Parse the host list of the FRITZ!Box
 *
 * @param {string} xml - Host list
 * @returns {Map<string, import('./types').Host>} All hosts by their key
 */
function parseHostList(xml) {
    /** @type {import('./types').Host[]} */
    const entries = [];
    for (const item of getElements(xml, 'Item')) {
        const values = getLeaves(item);
        const mac = (values.MACAddress || '').toUpperCase();
        const name = values['X_AVM-DE_FriendlyName'] || values.HostName || '';
        entries.push({
            key: '',
            mac,
            ip: values.IPAddress || '',
            name: name || mac || values.IPAddress || '',
            active: toBoolean(values.Active),
            guest: toBoolean(values['X_AVM-DE_Guest']),
            vpn: toBoolean(values['X_AVM-DE_VPN']),
            blocked:
                values['X_AVM-DE_Disallow'] === undefined || values['X_AVM-DE_Disallow'] === ''
                    ? null
                    : toBoolean(values['X_AVM-DE_Disallow']),
            connectionType: values.InterfaceType || '',
            speed: Number(values['X_AVM-DE_Speed']) || 0,
            model: values['X_AVM-DE_Model'] || '',
            meshable: toBoolean(values['X_AVM-DE_IsMeshable']),
            updateAvailable: toBoolean(values['X_AVM-DE_UpdateAvailable']),
        });
    }

    // A device in the home network keeps the ID of its MAC address, even if it has an additional VPN entry
    entries.sort((a, b) => Number(a.vpn) - Number(b.vpn));
    /** @type {Map<string, import('./types').Host>} */
    const hosts = new Map();
    for (const host of entries) {
        const mac = host.mac.replace(/[^0-9A-F]/g, '').toLowerCase();
        const base = mac || toId(host.name);
        if (!base) {
            continue;
        }
        const key = !mac && host.vpn ? `vpn_${base}` : base;
        host.key = hosts.has(key) && host.vpn ? `${key}_vpn` : key;
        if (!hosts.has(host.key)) {
            hosts.set(host.key, host);
        }
    }
    return hosts;
}

/**
 * Find all entries which belong to the configured device of a person
 *
 * @param {Iterable<import('./types').Host>} hosts - All hosts
 * @param {string} device - MAC address, IP address or name
 * @returns {{home: import('./types').Host | undefined, vpn: boolean}} Entry in the home network and if the device is connected by VPN
 */
function findPerson(hosts, device) {
    const wanted = device.trim().toLowerCase();
    const wantedMac = /^([0-9a-f]{2}[:-]?){5}[0-9a-f]{2}$/.test(wanted) ? wanted.replace(/[:-]/g, '') : '';
    const all = Array.from(hosts);
    const matches = all.filter(host =>
        wantedMac
            ? host.mac.replace(/:/g, '').toLowerCase() === wantedMac
            : host.ip === wanted || host.name.toLowerCase() === wanted,
    );
    const candidates = matches.filter(host => !host.vpn);
    const home = candidates.find(host => host.active) || candidates[0];
    const vpn = all.some(
        host => host.vpn && host.active && (matches.includes(host) || (!!home && host.name === home.name)),
    );
    return { home, vpn };
}

module.exports = { findPerson, parseHostList, toBoolean, toId };
