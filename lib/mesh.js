'use strict';

/**
 * Collect all MAC addresses of a device
 *
 * @param {import('./types').MeshNode} node - Device of the mesh list
 * @returns {string[]} MAC addresses in upper case
 */
function getAddresses(node) {
    return [node.device_mac_address, ...(node.node_interfaces || []).map(entry => entry.mac_address)]
        .flatMap(value => (value || '').split(','))
        .map(mac => mac.trim().toUpperCase())
        .filter(Boolean);
}

/**
 * Find out to which FRITZ!Box or repeater the devices are connected
 *
 * @param {string} json - Mesh list of the FRITZ!Box
 * @returns {Map<string, import('./types').MeshConnection>} FRITZ! devices by the MAC addresses of the connected devices in upper case
 */
function parseMeshList(json) {
    /** @type {Map<string, import('./types').MeshConnection>} */
    const result = new Map();
    /** @type {import('./types').MeshNode[]} */
    const nodes = JSON.parse(json)?.nodes || [];
    const byUid = new Map(nodes.map(node => [node.uid, node]));

    // The first node of a link is the one which is closer to the FRITZ!Box
    /** @type {Map<string, import('./types').MeshLink>} */
    const uplinks = new Map();
    for (const node of nodes) {
        for (const link of (node.node_interfaces || []).flatMap(entry => entry.node_links || [])) {
            const known = uplinks.get(link.node_2_uid);
            if (
                link.state === 'CONNECTED' &&
                link.node_1_uid !== link.node_2_uid &&
                (!known || (link.last_connected || 0) > (known.last_connected || 0))
            ) {
                uplinks.set(link.node_2_uid, link);
            }
        }
    }

    for (const node of nodes) {
        const visited = new Set([node.uid]);
        let parent = byUid.get(uplinks.get(node.uid)?.node_1_uid || '');
        // Skip other devices in between, e.g. a switch
        while (parent && !parent.is_meshed && parent.mesh_role !== 'master') {
            if (visited.has(parent.uid)) {
                parent = undefined;
                break;
            }
            visited.add(parent.uid);
            parent = byUid.get(uplinks.get(parent.uid)?.node_1_uid || '');
        }
        if (!parent?.device_name) {
            continue;
        }
        const connection = { name: parent.device_name, addresses: getAddresses(parent) };
        for (const mac of getAddresses(node)) {
            if (!result.has(mac)) {
                result.set(mac, connection);
            }
        }
    }
    return result;
}

module.exports = { parseMeshList };
