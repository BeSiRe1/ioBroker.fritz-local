'use strict';

const { toBoolean } = require('./hosts');

/** States of the FRITZ!Box after a completed check. The other states are "Started", "Error" and "Unknown". */
const COMPLETED = ['Stopped', 'NoUpdate', 'UpdateAvailable'];

/**
 * Shorten a firmware version to the number which is shown by the devices, e.g. "154.08.55" to "8.55"
 *
 * @param {string | undefined} version - Version with the hardware number in front
 * @returns {string} Version of FRITZ!OS
 */
function shortVersion(version) {
    return (version || '').trim().replace(/^\d+\.0*(\d+\.\d+)/, '$1');
}

/**
 * Evaluate the result of a firmware check
 *
 * @param {Record<string, string>} info - Answer of the action UserInterface:GetInfo
 * @returns {{available: boolean, version: string}} Available firmware
 * @throws {Error} if the check was not completed, so the result is unknown
 */
function evaluateUpdateInfo(info) {
    const state = info['NewX_AVM-DE_UpdateState'] || 'Unknown';
    const available = toBoolean(info.NewUpgradeAvailable);
    if (!COMPLETED.includes(state)) {
        throw new Error(`the FRITZ!Box did not complete the check (${state})`);
    }
    return { available, version: available ? shortVersion(info['NewX_AVM-DE_Version']) : '' };
}

module.exports = { evaluateUpdateInfo, shortVersion };
