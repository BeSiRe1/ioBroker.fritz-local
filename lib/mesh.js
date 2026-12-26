'use strict';

/**
 * Find out to which FRITZ!Box or repeater the devices are connected
 *
 * @param {string} json - Mesh list of the FRITZ!Box
 * @returns {Map<string, string>} Names of the FRITZ! devices by the MAC addresses of the connected devices in upper case
 */
function parseMeshList(json) {
    /** @type {Map<string, string>} */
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
        const addresses = [node.device_mac_address, ...(node.node_interfaces || []).map(entry => entry.mac_address)];
        for (const mac of addresses.flatMap(value => (value || '').split(','))) {
            if (mac.trim() && !result.has(mac.trim().toUpperCase())) {
                result.set(mac.trim().toUpperCase(), parent.device_name);
            }
        }
    }
    return result;
}

module.exports = { parseMeshList };
