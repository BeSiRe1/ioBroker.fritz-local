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
 * Parse the host list of the FRITZ!Box. Entries with the same name are combined to one device, e.g. the cable and the
 * wireless adapter of a computer. The connected entry represents the device.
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
            others: [],
        });
    }

    /** @type {Map<string, import('./types').Host[]>} */
    const groups = new Map();
    for (const host of entries) {
        const id = toId(host.name) || toId(host.mac) || toId(host.ip);
        if (id) {
            host.key = host.vpn ? `vpn_${id}` : id;
            groups.set(host.key, [...(groups.get(host.key) || []), host]);
        }
    }
    /** @type {Map<string, import('./types').Host>} */
    const hosts = new Map();
    for (const [key, group] of groups) {
        group.sort(
            (a, b) =>
                Number(b.active) - Number(a.active) ||
                Number(b.meshable) - Number(a.meshable) ||
                Number(!!b.ip) - Number(!!a.ip) ||
                a.mac.localeCompare(b.mac),
        );
        const [host, ...others] = group;
        host.others = others;
        hosts.set(key, host);
    }
    return hosts;
}

/**
 * Get the MAC addresses of all entries of a device. VPN connections have no own address.
 *
 * @param {import('./types').Host} host - Host
 * @returns {string[]} Sorted MAC addresses
 */
function getMacs(host) {
    return host.vpn
        ? []
        : [host, ...host.others]
              .map(entry => entry.mac)
              .filter(Boolean)
              .sort();
}

/**
 * Keep the IDs of devices which were renamed in the FRITZ!Box. They are recognized by their MAC addresses.
 *
 * @param {Map<string, import('./types').Host>} hosts - Hosts by the keys of their current names
 * @param {Map<string, string[]>} known - MAC addresses of the existing devices by their keys
 * @returns {Map<string, import('./types').Host>} Hosts by their permanent keys
 */
function keepKeys(hosts, known) {
    /** @type {Map<string, import('./types').Host>} */
    const result = new Map();
    /**
     * @param {string} key - Permanent key
     * @param {import('./types').Host} host - Host
     */
    const assign = (key, host) => {
        for (const entry of [host, ...host.others]) {
            entry.key = key;
        }
        result.set(key, host);
    };
    /** @type {Map<string, string>} */
    const keyByMac = new Map();
    for (const [key, macs] of known) {
        macs.forEach(mac => keyByMac.set(mac, key));
    }

    // Devices which still have their name go first, because a device can have several entries with different names
    const renamed = [];
    for (const [key, host] of hosts) {
        if (getMacs(host).some(mac => known.get(key)?.includes(mac))) {
            assign(key, host);
        } else {
            renamed.push(host);
        }
    }
    renamed.sort((a, b) => Number(b.active) - Number(a.active));
    const added = [];
    for (const host of renamed) {
        const key = getMacs(host)
            .map(mac => keyByMac.get(mac))
            .find(entry => entry && !result.has(entry));
        if (key) {
            assign(key, host);
        } else {
            added.push(host);
        }
    }
    const occupied = [];
    for (const host of added) {
        if (result.has(host.key)) {
            occupied.push(host);
        } else {
            assign(host.key, host);
        }
    }
    // The name was used by another device before, which keeps its ID
    for (const host of occupied) {
        let number = 2;
        while (result.has(`${host.key}_${number}`) || known.has(`${host.key}_${number}`)) {
            number++;
        }
        assign(`${host.key}_${number}`, host);
    }
    return result;
}

/**
 * Find all entries which belong to the configured device of a person
 *
 * @param {Iterable<import('./types').Host>} hosts - All hosts
 * @param {string} device - MAC address, IP address or name
 * @returns {{home: import('./types').Host | undefined, vpn: boolean, entries: import('./types').Host[]}} Best entry in the home network, if the device is connected by VPN, and all entries in the home network
 */
function findPerson(hosts, device) {
    const wanted = device.trim().toLowerCase();
    const wantedMac = /^([0-9a-f]{2}[:-]?){5}[0-9a-f]{2}$/.test(wanted) ? wanted.replace(/[:-]/g, '') : '';
    const all = Array.from(hosts).flatMap(host => [host, ...host.others]);
    let matches = all.filter(host =>
        wantedMac
            ? host.mac.replace(/:/g, '').toLowerCase() === wantedMac
            : host.ip === wanted || host.name.toLowerCase() === wanted,
    );
    if (!matches.length && toId(device)) {
        // The device was renamed in the FRITZ!Box, but its ID is still the configured name
        matches = all.filter(host => host.key.toLowerCase() === toId(device).toLowerCase());
    }
    const candidates = matches.filter(host => !host.vpn);
    const home = candidates.find(host => host.active) || candidates[0];
    const vpn = all.some(
        host => host.vpn && host.active && (matches.includes(host) || (!!home && host.name === home.name)),
    );
    return { home, vpn, entries: candidates };
}

module.exports = { findPerson, getMacs, keepKeys, parseHostList, toBoolean, toId };
