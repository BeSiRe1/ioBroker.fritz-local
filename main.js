'use strict';

/*
 * Created with @iobroker/create-adapter v4.3.0
 */

const { lookup } = require('node:dns/promises');
const utils = require('@iobroker/adapter-core');
const { CallMonitor } = require('./lib/call-monitor');
const { CALLS, FIRMWARE, HOST, INTERNET, MESH, PERSON, PRESENCE, ROUTER } = require('./lib/definitions');
const { evaluateUpdateInfo, shortVersion } = require('./lib/firmware');
const { FritzClient, FritzError, SERVICES } = require('./lib/fritz-client');
const { findPerson, getMacs, keepKeys, parseHostList, toBoolean, toId } = require('./lib/hosts');
const { parseMeshList } = require('./lib/mesh');
const { Phonebook } = require('./lib/phonebook');
const { JobQueue } = require('./lib/queue');
const { nextDailyTime, retryPause } = require('./lib/schedule');

/** Pause after a rejected login, so the user is not locked by the FRITZ!Box */
const LOGIN_PAUSE = 10 * 60_000;
/** The FRITZ!Box answers firmware requests very slowly */
const FIRMWARE_TIMEOUT = 120_000;
const MESH_LIST_TIMEOUT = 120_000;
const MESH_LIST_INTERVAL = 5 * 60_000;
const FIRMWARE_POLL = 15_000;
const MESH_CHECK_DURATION = 60_000;
const ADDRESS_INTERVAL = 10 * 60_000;
const IGD_RETRY = 10 * 60_000;
const PHONEBOOK_INTERVAL = 24 * 60 * 60_000;
const CALL_MONITOR_RETRY = 60_000;
const UPDATE_DURATION = 15 * 60_000;
/** Number of complete lists in which a device must be missing before its objects are deleted */
const MISSING_LIMIT = 10;

class FritzLocal extends utils.Adapter {
    /**
     * @param {Partial<utils.AdapterOptions>} [options] - Adapter options
     */
    constructor(options) {
        super({
            ...options,
            name: 'fritz-local',
        });
        this.stopped = false;
        this.queue = new JobQueue();
        /** @type {FritzClient | null} */
        this.client = null;
        /** @type {CallMonitor | null} */
        this.callMonitor = null;
        /** @type {ioBroker.Timeout | undefined} */
        this.callMonitorTimer = undefined;
        this.callMonitorWarned = false;
        /** @type {ioBroker.Timeout | undefined} */
        this.firmwareTimer = undefined;
        this.firmwareRunning = false;
        /** @type {Map<string, import('./lib/types').Loop>} */
        this.loops = new Map();
        /** @type {Map<string, ioBroker.StateValue>} */
        this.values = new Map();
        /** @type {Map<string, import('./lib/types').Host>} */
        this.hosts = new Map();
        /** @type {Map<string, import('./lib/types').MeshConnection> | null} */
        this.connections = null;
        this.meshListFailed = false;
        this.nextMeshList = 0;
        /** @type {Map<string, number>} */
        this.missing = new Map();
        /** @type {Map<string, string>} */
        this.knownDevices = new Map();
        /** @type {Map<string, number>} */
        this.updateRequests = new Map();
        /** @type {import('./lib/types').Person[]} */
        this.persons = [];
        this.phonebook = new Phonebook();
        /** @type {Map<string, {incoming: boolean, ringing: boolean}>} */
        this.calls = new Map();
        /** @type {boolean | null} */
        this.boxConnected = null;
        this.loginSucceeded = false;
        this.loginPausedUntil = 0;
        this.routerIp = '';
        this.lastUptime = -1;
        this.nextAddressUpdate = 0;
        this.igdBlockedUntil = 0;

        this.on('ready', this.onReady.bind(this));
        this.on('stateChange', this.onStateChange.bind(this));
        this.on('unload', this.onUnload.bind(this));
    }

    /**
     * Is called when databases are connected and adapter received configuration.
     */
    async onReady() {
        await this.setState('info.connection', false, true);
        await utils.I18n.init(`${__dirname}/admin`, this);

        const host = String(this.config.host || '')
            .trim()
            .replace(/^https?:\/\//i, '')
            .replace(/\/.*$/, '');
        if (!host || !this.config.user || !this.config.password) {
            this.log.warn('Please enter address, user and password of the FRITZ!Box in the instance settings');
            return;
        }
        this.client = new FritzClient({
            host,
            user: this.config.user,
            password: this.config.password,
            useHttps: this.config.useHttps,
        });

        await this.prepareObjects();
        if (this.stopped) {
            return;
        }

        this.addLoop('router', 0, () => this.updateRouter());
        if (this.config.internetEnabled) {
            this.addLoop('internet', this.getInterval(this.config.internetInterval, 5, 30), () =>
                this.updateInternet(),
            );
            this.subscribeStates('internet.refresh');
        }
        if (this.config.hostsEnabled || this.persons.length) {
            this.addLoop('hosts', this.getInterval(this.config.hostsInterval, 60, 120), () => this.updateHosts());
            this.subscribeStates('devices.*.internetBlocked');
        }
        if (this.persons.length) {
            this.addLoop('presence', this.getInterval(this.config.presenceInterval, 30, 60), () =>
                this.updatePresence(),
            );
        }
        if (this.config.callsEnabled) {
            if (this.config.phonebookEnabled) {
                this.addLoop('phonebook', PHONEBOOK_INTERVAL, () => this.updatePhonebook());
            }
            this.startCallMonitor(host);
        }
        this.subscribeStates('firmware.check');
        this.subscribeStates('router.update');
        this.subscribeStates('mesh.*.update');
        if (this.config.firmwareEnabled) {
            this.scheduleFirmwareCheck(new Date());
        }
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Objects and states
    // ---------------------------------------------------------------------------------------------------------------

    /**
     * Read an interval of the configuration
     *
     * @param {unknown} value - Configured seconds
     * @param {number} minimum - Smallest allowed value in seconds
     * @param {number} fallback - Value for invalid entries in seconds
     * @returns {number} Interval in milliseconds
     */
    getInterval(value, minimum, fallback) {
        const seconds = Number(value);
        return Math.min(Math.max(Number.isFinite(seconds) && seconds > 0 ? seconds : fallback, minimum), 86400) * 1000;
    }

    /**
     * Create all states of a channel or device
     *
     * @param {string} parent - ID of the channel or device
     * @param {Record<string, import('./lib/types').StateDefinition>} definitions - States
     */
    async createStates(parent, definitions) {
        for (const [id, { name, type, role, unit, read = true, write = false }] of Object.entries(definitions)) {
            /** @type {ioBroker.StateCommon} */
            const common = { name: utils.I18n.getTranslatedObject(name), type, role, read, write };
            if (unit) {
                common.unit = unit;
            }
            await this.setObjectNotExistsAsync(`${parent}.${id}`, { type: 'state', common, native: {} });
        }
    }

    /**
     * Create a device whose name follows the name in the FRITZ!Box until the user changes it
     *
     * @param {string} id - ID of the device
     * @param {string} name - Current name in the FRITZ!Box
     * @param {Record<string, import('./lib/types').StateDefinition>} definitions - States
     * @param {string} [macs] - MAC addresses to recognize the device after it was renamed
     */
    async ensureDevice(id, name, definitions, macs = '') {
        const signature = `${macs} ${name}`;
        if (this.knownDevices.get(id) === signature) {
            return;
        }
        const existing = await this.getObjectAsync(id);
        if (!existing) {
            /** @type {ioBroker.DeviceCommon} */
            const common = { name };
            if (definitions.active) {
                common.statusStates = { onlineId: `${this.namespace}.${id}.active` };
            }
            await this.setObjectNotExistsAsync(id, { type: 'device', common, native: { name, macs } });
        } else if (existing.native.name !== name || (existing.native.macs || '') !== macs) {
            const unchanged = existing.common.name === existing.native.name;
            await this.extendObjectAsync(id, { ...(unchanged ? { common: { name } } : {}), native: { name, macs } });
        }
        await this.createStates(id, definitions);
        this.knownDevices.set(id, signature);
    }

    /**
     * Forget everything about a device whose objects were deleted
     *
     * @param {string} id - ID of the device
     */
    forgetDevice(id) {
        this.knownDevices.delete(id);
        this.missing.delete(id);
        for (const state of this.values.keys()) {
            if (state.startsWith(`${id}.`)) {
                this.values.delete(state);
            }
        }
    }

    /**
     * Read the MAC addresses of the existing devices. Devices which were deleted by the user are created again.
     *
     * @returns {Promise<Map<string, string[]>>} MAC addresses by the keys of the devices
     */
    async readKnownMacs() {
        const group = this.config.hostsEnabled ? 'devices' : 'mesh';
        const existing = new Set();
        /** @type {Map<string, string[]>} */
        const result = new Map();
        for (const device of await this.getDevicesAsync()) {
            const id = device._id.slice(this.namespace.length + 1);
            existing.add(id);
            const [parent, key] = id.split('.');
            if (parent === group && key) {
                result.set(
                    key,
                    String(device.native.macs || '')
                        .split(',')
                        .filter(Boolean),
                );
            }
        }
        for (const id of this.knownDevices.keys()) {
            if (/^(devices|mesh)\./.test(id) && !existing.has(id)) {
                this.forgetDevice(id);
            }
        }
        return result;
    }

    /**
     * Create the fixed objects, restore known values and remove objects which are not configured anymore
     */
    async prepareObjects() {
        /** @type {[string, 'channel' | 'device' | 'folder', string, Record<string, import('./lib/types').StateDefinition>, boolean][]} */
        const groups = [
            ['router', 'device', 'FRITZ!Box', ROUTER, true],
            ['firmware', 'channel', 'Firmware', FIRMWARE, true],
            ['mesh', 'folder', 'Mesh devices', {}, true],
            ['internet', 'channel', 'Internet connection', INTERNET, this.config.internetEnabled],
            ['devices', 'folder', 'Network devices', {}, this.config.hostsEnabled],
            ['calls', 'channel', 'Phone calls', CALLS, this.config.callsEnabled],
        ];
        for (const [id, type, name, definitions, enabled] of groups) {
            if (!enabled) {
                continue;
            }
            await this.setObjectNotExistsAsync(id, {
                type,
                common: { name: utils.I18n.getTranslatedObject(name) },
                native: {},
            });
            await this.createStates(id, definitions);
        }

        /** @type {{enabled?: boolean, name?: string, device?: string}[]} */
        const configured = Array.isArray(this.config.persons) ? this.config.persons : [];
        for (const { enabled, name = '', device = '' } of configured) {
            const id = toId(name);
            if (!enabled || !device.trim()) {
                continue;
            }
            if (!id || Object.hasOwn(PRESENCE, id) || this.persons.some(person => person.id === id)) {
                this.log.warn(`The person "${name}" is ignored, because the name is empty, reserved or used twice`);
                continue;
            }
            this.persons.push({ id, name: name.trim(), device, present: null, warned: false });
        }
        if (this.persons.length) {
            await this.setObjectNotExistsAsync('presence', {
                type: 'folder',
                common: { name: utils.I18n.getTranslatedObject('Presence') },
                native: {},
            });
            await this.createStates('presence', PRESENCE);
        }
        for (const person of this.persons) {
            await this.ensureDevice(`presence.${person.id}`, person.name, PERSON);
            const state = await this.getStateAsync(`presence.${person.id}.present`);
            person.present = typeof state?.val === 'boolean' ? state.val : null;
        }

        const prefix = `${this.namespace}.presence.`;
        for (const device of await this.getDevicesAsync()) {
            if (device._id.startsWith(prefix)) {
                const id = device._id.slice(prefix.length);
                if (!this.persons.some(person => person.id === id)) {
                    await this.delObjectAsync(`presence.${id}`, { recursive: true });
                }
            }
        }

        for (const id of ['router.firmwareVersion', 'router.updateAvailable']) {
            this.values.set(id, (await this.getStateAsync(id))?.val ?? null);
        }
        await this.write('firmware.checking', false);
        if (this.config.callsEnabled) {
            await this.write('calls.ringing', false);
        }
    }

    /**
     * Write a state if its value changed
     *
     * @param {string} id - ID of the state
     * @param {ioBroker.StateValue} value - New value
     * @param {boolean} [force] - Write the value also if it did not change
     */
    async write(id, value, force = false) {
        if (this.stopped || (!force && this.values.get(id) === value)) {
            return;
        }
        this.values.set(id, value);
        await this.setState(id, { val: value, ack: true });
    }

    /**
     * Write several states of a channel or device
     *
     * @param {string} parent - ID of the channel or device
     * @param {Record<string, ioBroker.StateValue>} values - Values
     */
    async writeAll(parent, values) {
        for (const [id, value] of Object.entries(values)) {
            await this.write(`${parent}.${id}`, value);
        }
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Communication and polling
    // ---------------------------------------------------------------------------------------------------------------

    /**
     * Update the connection state
     *
     * @param {boolean} connected - FRITZ!Box answered and accepted the login
     */
    async setConnected(connected) {
        const value = connected && this.loginSucceeded && Date.now() >= this.loginPausedUntil;
        if (this.boxConnected === value || this.stopped) {
            return;
        }
        const reconnected = value && this.boxConnected === false && this.loops.get('router')?.fails === 0;
        this.boxConnected = value;
        await this.setState('info.connection', value, true);
        if (value) {
            this.log.info('Connected to the FRITZ!Box');
        }
        if (reconnected) {
            // The FRITZ!Box may have been restarted because of a firmware update
            this.runLoop('router');
        }
    }

    /**
     * Call an action and evaluate the login
     *
     * @param {import('./lib/types').FritzService} service - Service
     * @param {string} action - Name of the action
     * @param {Record<string, string | number>} [args] - Input arguments
     * @param {number} [timeout] - Maximum duration in milliseconds
     * @returns {Promise<Record<string, string>>} Output arguments
     */
    async call(service, action, args, timeout) {
        if (!this.client || this.stopped) {
            throw new Error('Adapter is stopped');
        }
        if (service.auth && Date.now() < this.loginPausedUntil) {
            throw new FritzError('auth', 'Login is paused');
        }
        try {
            const result = await this.client.call(service, action, args, timeout);
            if (service.auth) {
                this.loginSucceeded = true;
            }
            return result;
        } catch (error) {
            if (service.auth && error instanceof FritzError && error.kind === 'auth') {
                // A wrong password does not become right by repeating it. After a successful login it may be a
                // temporary problem, e.g. while the FRITZ!Box is starting.
                if (this.loginSucceeded) {
                    this.loginPausedUntil = Date.now() + LOGIN_PAUSE;
                    this.log.warn('The FRITZ!Box rejected the login, next attempt in 10 minutes');
                } else {
                    this.loginPausedUntil = Infinity;
                    this.log.error(
                        'The FRITZ!Box rejected the login. Please check user, password and the rights of the user in the instance settings. There are no further attempts until the instance is restarted.',
                    );
                }
            }
            throw error;
        }
    }

    /**
     * Start a job which is repeated after every run
     *
     * @param {string} name - Name of the job
     * @param {number} interval - Interval in milliseconds, 0 to run only until the first success
     * @param {() => Promise<void>} run - Function to execute
     */
    addLoop(name, interval, run) {
        this.loops.set(name, { interval, run, timer: undefined, fails: 0, running: false });
        this.runLoop(name);
    }

    /**
     * Execute a repeated job now and schedule the next run after it has finished
     *
     * @param {string} name - Name of the job
     */
    runLoop(name) {
        const loop = this.loops.get(name);
        if (!loop || loop.running || this.stopped) {
            return;
        }
        this.clearTimeout(loop.timer);
        loop.timer = undefined;
        loop.running = true;
        this.queue
            .add(name, loop.run)
            .then(
                async () => {
                    if (loop.fails) {
                        this.log.info(`Update of "${name}" works again`);
                    }
                    loop.fails = 0;
                    await this.setConnected(true);
                },
                async error => {
                    if (this.stopped) {
                        return;
                    }
                    loop.fails++;
                    const paused = Date.now() < this.loginPausedUntil;
                    this.log[loop.fails === 1 && !paused ? 'warn' : 'debug'](
                        `Update of "${name}" failed: ${error.message}`,
                    );
                    if (error instanceof FritzError && (error.kind === 'network' || error.kind === 'auth')) {
                        await this.setConnected(false);
                    }
                },
            )
            .catch(error => this.log.error(`Unexpected error in "${name}": ${error.message}`))
            .finally(() => {
                loop.running = false;
                if (this.stopped || (!loop.interval && !loop.fails)) {
                    return;
                }
                const base = loop.interval || 10_000;
                const pause = loop.fails ? retryPause(base, loop.fails) : base;
                loop.timer = this.setTimeout(() => this.runLoop(name), pause);
            });
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Router and internet connection
    // ---------------------------------------------------------------------------------------------------------------

    /**
     * Read model and firmware of the FRITZ!Box
     */
    async updateRouter() {
        const info = await this.call(SERVICES.deviceInfo, 'GetInfo');
        const version = shortVersion(info.NewSoftwareVersion);
        const previous = shortVersion(String(this.values.get('router.firmwareVersion') ?? ''));
        await this.write('router.model', info.NewModelName || '');
        if (previous && version && previous !== version) {
            this.log.info(`The firmware of the FRITZ!Box was updated to ${version}`);
            await this.write('router.updateAvailable', false);
            await this.write('router.availableVersion', '');
            await this.countUpdates();
        }
        this.updateRequests.delete('router');
        await this.write('router.firmwareVersion', version);
    }

    /**
     * Read the state of the internet connection
     */
    async updateInternet() {
        if (Date.now() >= this.igdBlockedUntil) {
            try {
                await this.updateInternetByIgd();
                return;
            } catch (error) {
                if (!(error instanceof FritzError) || error.kind === 'network') {
                    throw error;
                }
                this.igdBlockedUntil = Date.now() + IGD_RETRY;
                this.log.debug(`UPnP status information is not available, using TR-064: ${error.message}`);
            }
        }
        await this.updateInternetByTr064();
    }

    /**
     * Read the internet connection by UPnP. Only this way delivers data rates and 64 bit counters.
     */
    async updateInternetByIgd() {
        const link = await this.call(SERVICES.igdCommon, 'GetCommonLinkProperties');
        const status = await this.call(SERVICES.igdConnection, 'GetStatusInfo');
        const uptime = Number(status.NewUptime) || 0;
        await this.writeConnection(link.NewPhysicalLinkStatus, status.NewConnectionStatus, uptime);

        const traffic = await this.call(SERVICES.igdCommon, 'GetAddonInfos');
        await this.writeAll('internet', {
            downloadRate: Number(traffic.NewByteReceiveRate) || 0,
            uploadRate: Number(traffic.NewByteSendRate) || 0,
            bytesReceived: Number(traffic.NewX_AVM_DE_TotalBytesReceived64 || traffic.NewTotalBytesReceived) || 0,
            bytesSent: Number(traffic.NewX_AVM_DE_TotalBytesSent64 || traffic.NewTotalBytesSent) || 0,
        });

        if (uptime < this.lastUptime || Date.now() >= this.nextAddressUpdate) {
            const ipv4 = await this.call(SERVICES.igdConnection, 'GetExternalIPAddress');
            await this.write('internet.externalIPv4', ipv4.NewExternalIPAddress || '');
            try {
                const ipv6 = await this.call(SERVICES.igdConnection, 'X_AVM_DE_GetExternalIPv6Address');
                await this.write('internet.externalIPv6', ipv6.NewExternalIPv6Address || '');
            } catch (error) {
                if (!(error instanceof FritzError) || error.kind === 'network') {
                    throw error;
                }
                this.log.debug(`IPv6 address is not available: ${error.message}`);
            }
            this.nextAddressUpdate = Date.now() + ADDRESS_INTERVAL;
        }
        this.lastUptime = uptime;
    }

    /**
     * Read the internet connection by TR-064, if UPnP status information is disabled in the FRITZ!Box
     */
    async updateInternetByTr064() {
        const link = await this.call(SERVICES.wanCommon, 'GetCommonLinkProperties');
        const { NewDefaultConnectionService } = await this.call(SERVICES.forwarding, 'GetDefaultConnectionService');
        const service = /PPP/i.test(NewDefaultConnectionService || '') ? SERVICES.wanPpp : SERVICES.wanIp;
        const info = await this.call(service, 'GetInfo');
        await this.writeConnection(link.NewPhysicalLinkStatus, info.NewConnectionStatus, Number(info.NewUptime) || 0);
        await this.write('internet.externalIPv4', info.NewExternalIPAddress || '');
    }

    /**
     * Write the connection states. The timestamps are always renewed, so scripts can detect outdated values.
     *
     * @param {string} link - State of the physical link
     * @param {string} status - State of the connection
     * @param {number} uptime - Duration of the connection in seconds
     */
    async writeConnection(link, status, uptime) {
        await this.write('internet.linkStatus', link || '', true);
        await this.write('internet.uptime', uptime, true);
        await this.write('internet.connectionStatus', status || '', true);
        await this.write('internet.connected', status === 'Connected', true);
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Network devices and presence
    // ---------------------------------------------------------------------------------------------------------------

    /**
     * Read all network devices with a single request
     */
    async updateHosts() {
        const { client } = this;
        if (!client) {
            return;
        }
        const list = await this.call(SERVICES.hosts, 'X_AVM-DE_GetHostListPath');
        const hosts = parseHostList(await client.download(list['NewX_AVM-DE_HostListPath'] || ''));
        if (!hosts.size) {
            throw new FritzError('http', 'The FRITZ!Box delivered an empty device list');
        }
        if (!this.routerIp) {
            this.routerIp = await lookup(client.host, 4).then(
                result => result.address,
                () => '',
            );
        }
        this.hosts = keepKeys(hosts, await this.readKnownMacs());
        for (const host of this.hosts.values()) {
            if (this.stopped) {
                return;
            }
            if (this.config.hostsEnabled) {
                await this.writeHost(host);
            }
            if (this.isMeshDevice(host)) {
                await this.writeMeshDevice(host);
            }
        }
        await this.countUpdates();
        await this.evaluatePresence();
        if (this.config.removeMissing) {
            await this.removeMissing();
        }
        this.updateConnections(client).catch(error => this.log.error(`Unexpected error: ${error.message}`));
    }

    /**
     * Read to which FRITZ!Box or repeater the devices are connected. The FRITZ!Box may need more than 20 seconds to
     * create this list, so the download does not block the queue.
     *
     * @param {FritzClient} client - Client
     */
    async updateConnections(client) {
        if (Date.now() < this.nextMeshList) {
            return;
        }
        this.nextMeshList = Infinity;
        try {
            const list = await this.queue.add('mesh list', () => this.call(SERVICES.hosts, 'X_AVM-DE_GetMeshListPath'));
            const json = await client.download(list['NewX_AVM-DE_MeshListPath'] || '', MESH_LIST_TIMEOUT);
            this.connections = parseMeshList(json);
            this.meshListFailed = false;
            for (const host of this.hosts.values()) {
                if (this.stopped) {
                    return;
                }
                if (this.config.hostsEnabled) {
                    await this.writeConnectedTo(`devices.${host.key}`, host);
                }
                if (this.isMeshDevice(host)) {
                    await this.writeConnectedTo(`mesh.${host.key}`, host);
                }
            }
        } catch (error) {
            if (this.stopped) {
                return;
            }
            const message = `The mesh list is not available, so the connected FRITZ!Box or repeater is unknown: ${error.message}`;
            this.log[this.meshListFailed ? 'debug' : 'info'](message);
            this.meshListFailed = true;
        } finally {
            this.nextMeshList = Date.now() + MESH_LIST_INTERVAL;
        }
    }

    /**
     * Write the name of the FRITZ! device to which a device is connected
     *
     * @param {string} id - ID of the device
     * @param {import('./lib/types').Host} host - Host
     */
    async writeConnectedTo(id, host) {
        if (this.connections) {
            const connection = host.active && !host.vpn ? this.connections.get(host.mac) : undefined;
            // The name in the mesh list may be a general one like "Switch"
            const parent = Array.from(this.hosts.values()).find(entry =>
                [entry, ...entry.others].some(({ mac }) => mac && connection?.addresses.includes(mac)),
            );
            // The FRITZ!Box does not know the position of most devices which are connected by cable, e.g. behind a switch
            const unknown = host.active && !host.vpn && host.connectionType === 'Ethernet' ? 'LAN' : '';
            await this.write(`${id}.connectedTo`, parent?.name || connection?.name || unknown);
        }
    }

    /**
     * Check if a host is another FRITZ! device, e.g. a repeater
     *
     * @param {import('./lib/types').Host} host - Host
     * @returns {boolean} true if it is a FRITZ! device but not the FRITZ!Box itself
     */
    isMeshDevice(host) {
        return (
            !!host.mac &&
            !host.vpn &&
            host.ip !== this.routerIp &&
            (host.meshable || host.updateAvailable || /^(AVM )?FRITZ/i.test(host.model))
        );
    }

    /**
     * Write the states of a network device
     *
     * @param {import('./lib/types').Host} host - Host
     */
    async writeHost(host) {
        const id = `devices.${host.key}`;
        await this.ensureDevice(id, host.name, HOST, getMacs(host).join(','));
        await this.writeAll(id, {
            active: host.active,
            name: host.name,
            ip: host.ip,
            mac: host.mac,
            connectionType: host.connectionType,
            speed: host.speed,
            guest: host.guest,
            vpn: host.vpn,
        });
        await this.writeConnectedTo(id, host);
        if (host.blocked !== null) {
            await this.write(`${id}.internetBlocked`, host.blocked);
        }
    }

    /**
     * Write the states of a FRITZ! device in the mesh
     *
     * @param {import('./lib/types').Host} host - Host
     */
    async writeMeshDevice(host) {
        const id = `mesh.${host.key}`;
        await this.ensureDevice(id, host.name, MESH, getMacs(host).join(','));
        await this.writeAll(id, { active: host.active, name: host.name, ip: host.ip });
        await this.writeConnectedTo(id, host);
        // The model which was read directly from the device is more reliable than the one of the host list
        if (host.model && !this.values.get(`${id}.model`)) {
            const known = (await this.getStateAsync(`${id}.model`))?.val;
            await this.write(`${id}.model`, known || host.model);
        }
        if (this.values.get(`${id}.updateAvailable`) === true && !host.updateAvailable) {
            this.updateRequests.delete(host.key);
            if (host.active) {
                this.queue
                    .add(`version ${host.key}`, () => this.updateMeshVersion(host))
                    .catch(error => this.log.debug(`Firmware version of ${host.name} is unknown: ${error.message}`));
            }
        }
        if (!host.updateAvailable) {
            await this.write(`${id}.availableVersion`, '');
        } else if (host.active && this.values.get(`${id}.updateAvailable`) !== true) {
            this.queue
                .add(`available version ${host.key}`, () => this.updateAvailableVersion(host))
                .catch(error => this.log.debug(`Available version of ${host.name} is unknown: ${error.message}`));
        }
        await this.write(`${id}.updateAvailable`, host.updateAvailable);
    }

    /**
     * Read the version of the available firmware directly from a FRITZ! device
     *
     * @param {import('./lib/types').Host} host - Host
     */
    async updateAvailableVersion(host) {
        if (this.client && host.ip) {
            const version = await this.client.readAvailableVersion(host.ip);
            await this.write(`mesh.${host.key}.availableVersion`, shortVersion(version));
        }
    }

    /**
     * Read the installed firmware directly from a FRITZ! device
     *
     * @param {import('./lib/types').Host} host - Host
     */
    async updateMeshVersion(host) {
        if (this.client && host.ip) {
            const { model, version } = await this.client.readDescription(host.ip);
            if (model) {
                await this.write(`mesh.${host.key}.model`, model);
            }
            if (version) {
                await this.write(`mesh.${host.key}.firmwareVersion`, shortVersion(version));
            }
        }
    }

    /**
     * Delete the objects of devices which were removed from the FRITZ!Box
     */
    async removeMissing() {
        for (const device of await this.getDevicesAsync()) {
            const [group, key] = device._id.slice(this.namespace.length + 1).split('.');
            if ((group !== 'devices' && group !== 'mesh') || !key) {
                continue;
            }
            const id = `${group}.${key}`;
            if (this.hosts.has(key)) {
                this.missing.delete(id);
                continue;
            }
            const count = (this.missing.get(id) || 0) + 1;
            this.missing.set(id, count);
            if (count >= MISSING_LIMIT) {
                this.log.info(`Device ${id} was removed from the FRITZ!Box and is deleted`);
                await this.delObjectAsync(id, { recursive: true });
                this.forgetDevice(id);
            }
        }
    }

    /**
     * Read only the devices of the configured persons
     */
    async updatePresence() {
        if (!this.hosts.size) {
            // The complete list is read first and includes the presence
            return;
        }
        for (const person of this.persons) {
            const { home, entries } = findPerson(this.hosts.values(), person.device);
            if (!home) {
                continue;
            }
            // A device can have several entries, e.g. after its MAC address changed. One connected entry is sufficient.
            for (const entry of [home, ...entries.filter(other => other !== home)]) {
                if (entry.mac && (await this.refreshHost(entry)) && entry.active) {
                    break;
                }
            }
            const host = this.hosts.get(home.key);
            if (host && this.config.hostsEnabled) {
                const current = [host, ...host.others].find(entry => entry.active) || host;
                await this.writeAll(`devices.${host.key}`, {
                    active: current.active,
                    ip: current.ip,
                    mac: current.mac,
                });
            }
        }
        await this.evaluatePresence();
    }

    /**
     * Read the current connection state of a single device
     *
     * @param {import('./lib/types').Host} host - Host
     * @returns {Promise<boolean>} false if the FRITZ!Box does not know the device
     */
    async refreshHost(host) {
        try {
            const entry = await this.call(SERVICES.hosts, 'GetSpecificHostEntry', { NewMACAddress: host.mac });
            if (entry.NewActive === undefined) {
                return false;
            }
            host.active = toBoolean(entry.NewActive);
            host.ip = entry.NewIPAddress || host.ip;
            return true;
        } catch (error) {
            if (error instanceof FritzError && error.kind === 'soap') {
                this.log.debug(`Device "${host.name}" was not found: ${error.message}`);
                return false;
            }
            throw error;
        }
    }

    /**
     * Derive the presence from the known devices. Communication errors never reach this function, so a person does not
     * leave only because the FRITZ!Box did not answer.
     */
    async evaluatePresence() {
        if (!this.persons.length) {
            return;
        }
        for (const person of this.persons) {
            const { home, vpn } = findPerson(this.hosts.values(), person.device);
            if (!home) {
                if (!person.warned) {
                    person.warned = true;
                    this.log.warn(`The device of "${person.name}" is unknown in the FRITZ!Box`);
                }
                continue;
            }
            person.warned = false;
            const id = `presence.${person.id}`;
            await this.write(`${id}.vpn`, vpn);
            if (person.present !== null && person.present !== home.active) {
                await this.write(`${id}.${home.active ? 'lastArrived' : 'lastLeft'}`, Date.now());
            }
            person.present = home.active;
            await this.write(`${id}.present`, home.active);
        }
        const known = this.persons.filter(person => person.present !== null);
        if (known.length) {
            const present = known.filter(person => person.present).length;
            await this.writeAll('presence', {
                anyonePresent: present > 0,
                everyonePresent: present === this.persons.length,
                presentCount: present,
            });
        }
    }

    /**
     * Block or allow the internet access of a device
     *
     * @param {string} key - Key of the host
     * @param {boolean} blocked - Block the access
     */
    async setInternetBlocked(key, blocked) {
        const id = `devices.${key}.internetBlocked`;
        const host = this.hosts.get(key);
        try {
            const addresses = new Set(host ? [host.ip, ...host.others.map(other => other.ip)].filter(Boolean) : []);
            if (!host || !addresses.size) {
                throw new Error('the IP address of the device is unknown');
            }
            const result = await this.queue.add(
                `block ${key} ${blocked}`,
                async () => {
                    for (const address of addresses) {
                        await this.call(SERVICES.hostFilter, 'DisallowWANAccessByIP', {
                            NewIPv4Address: address,
                            NewDisallow: blocked ? 1 : 0,
                        });
                    }
                    const [address] = addresses;
                    return this.call(SERVICES.hostFilter, 'GetWANAccessByIP', { NewIPv4Address: address });
                },
                true,
            );
            host.blocked = toBoolean(result.NewDisallow);
            if (host.blocked !== blocked) {
                this.log.warn(`The FRITZ!Box did not change the internet access of ${host.name}`);
            }
        } catch (error) {
            if (this.stopped) {
                return;
            }
            this.log.warn(`Internet access of ${host?.name || key} was not changed: ${error.message}`);
        }
        if (host && host.blocked !== null) {
            await this.write(id, host.blocked, true);
        }
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Firmware
    // ---------------------------------------------------------------------------------------------------------------

    /**
     * Schedule the daily check. The request is sent at a random second, so not all users ask at the same moment.
     *
     * @param {Date} from - Start of the search for the next time
     */
    scheduleFirmwareCheck(from) {
        const next = nextDailyTime(this.config.firmwareTime, from);
        if (!next) {
            this.log.warn('The time of the firmware check is invalid, please check the instance settings');
            return;
        }
        const pause = next.getTime() - Date.now() + Math.floor(Math.random() * 50_000);
        this.log.debug(`Next firmware check at ${next.toISOString()}`);
        this.firmwareTimer = this.setTimeout(
            () => {
                this.scheduleFirmwareCheck(new Date(Math.max(Date.now(), next.getTime())));
                void this.checkFirmware();
            },
            Math.max(pause, 0),
        );
    }

    /**
     * Ask for new firmware for the FRITZ!Box and all mesh devices. A failed check is not repeated before the next day.
     */
    async checkFirmware() {
        if (this.firmwareRunning || this.stopped) {
            return;
        }
        this.firmwareRunning = true;
        try {
            await this.write('firmware.checking', true);
            await this.queue.add('firmware check', () =>
                this.call(SERVICES.userInterface, 'X_AVM-DE_CheckUpdate', {}, FIRMWARE_TIMEOUT),
            );
            /** @type {Record<string, string>} */
            let info = {};
            for (let attempt = 0; attempt < 8; attempt++) {
                await this.delay(FIRMWARE_POLL);
                info = await this.queue.add('firmware info', () =>
                    this.call(SERVICES.userInterface, 'GetInfo', {}, FIRMWARE_TIMEOUT),
                );
                if (info['NewX_AVM-DE_UpdateState'] !== 'Started') {
                    break;
                }
            }
            /** @type {Error | undefined} */
            let failure;
            try {
                const { available, version } = evaluateUpdateInfo(info);
                await this.write('router.updateAvailable', available);
                await this.write('router.availableVersion', version);
            } catch (error) {
                // The previous result is kept, and the mesh devices can be checked nevertheless
                failure = error;
            }
            await this.checkMeshFirmware();
            await this.countUpdates();
            if (failure) {
                throw failure;
            }
            await this.write('firmware.lastCheck', Date.now());
        } catch (error) {
            if (!this.stopped) {
                this.log.warn(`Check for firmware updates failed: ${error.message}`);
            }
        } finally {
            this.firmwareRunning = false;
            await this.write('firmware.checking', false);
        }
    }

    /**
     * Let the FRITZ!Box ask for new firmware of the mesh devices
     */
    async checkMeshFirmware() {
        try {
            await this.queue.add('firmware mesh', () =>
                this.call(SERVICES.hosts, 'X_AVM-DE_HostsCheckUpdate', {}, FIRMWARE_TIMEOUT),
            );
            await this.delay(MESH_CHECK_DURATION);
        } catch (error) {
            if (!(error instanceof FritzError) || error.kind !== 'soap') {
                throw error;
            }
            this.log.debug(`Mesh devices cannot be checked: ${error.message}`);
        }
        await this.queue.add('hosts', () => this.updateHosts());
        for (const host of this.hosts.values()) {
            if (!host.active || !this.isMeshDevice(host)) {
                continue;
            }
            try {
                await this.queue.add(`version ${host.key}`, () => this.updateMeshVersion(host));
            } catch (error) {
                this.log.debug(`Firmware version of ${host.name} is unknown: ${error.message}`);
            }
            if (!host.updateAvailable) {
                continue;
            }
            try {
                await this.queue.add(`available version ${host.key}`, () => this.updateAvailableVersion(host));
            } catch (error) {
                this.log.debug(`Available version of ${host.name} is unknown: ${error.message}`);
            }
        }
    }

    /**
     * Write the number of available updates
     */
    async countUpdates() {
        let count = this.values.get('router.updateAvailable') === true ? 1 : 0;
        for (const host of this.hosts.values()) {
            if (host.updateAvailable && this.isMeshDevice(host)) {
                count++;
            }
        }
        await this.write('firmware.updatesAvailable', count);
    }

    /**
     * Install the available firmware on the FRITZ!Box or a mesh device
     *
     * @param {string} key - "router" or key of the host
     */
    async installFirmware(key) {
        const isRouter = key === 'router';
        const parent = isRouter ? 'router' : `mesh.${key}`;
        const host = this.hosts.get(key);
        const name = isRouter ? 'the FRITZ!Box' : host?.name || key;
        if (this.values.get(`${parent}.updateAvailable`) !== true || (!isRouter && !host)) {
            this.log.warn(`There is no known firmware update for ${name}`);
            return;
        }
        if (Date.now() < (this.updateRequests.get(key) || 0)) {
            this.log.info(`The firmware update of ${name} is already running`);
            return;
        }
        this.updateRequests.set(key, Date.now() + UPDATE_DURATION);
        try {
            await this.queue.add(
                `update ${key}`,
                () =>
                    host
                        ? this.call(
                              SERVICES.hosts,
                              'X_AVM-DE_HostDoUpdate',
                              { NewMACAddress: host.mac },
                              FIRMWARE_TIMEOUT,
                          )
                        : this.call(SERVICES.userInterface, 'X_AVM-DE_DoUpdate', {}, FIRMWARE_TIMEOUT),
                true,
            );
            this.log.info(`The firmware update of ${name} was started`);
        } catch (error) {
            if (this.stopped) {
                return;
            }
            if (error instanceof FritzError && error.kind === 'network') {
                // The device may already restart. The result is visible in the next regular update.
                this.log.info(`The firmware update of ${name} was requested, but the answer is missing`);
                return;
            }
            this.updateRequests.delete(key);
            this.log.warn(`The firmware update of ${name} could not be started: ${error.message}`);
        }
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Phone calls
    // ---------------------------------------------------------------------------------------------------------------

    /**
     * Read all phone books of the FRITZ!Box
     */
    async updatePhonebook() {
        const { client } = this;
        if (!client) {
            return;
        }
        let countryCode = '';
        let areaCode = '';
        try {
            const country = await this.call(SERVICES.voip, 'X_AVM-DE_GetVoIPCommonCountryCode');
            countryCode = country['NewX_AVM-DE_LKZ'] || '';
            const area = await this.call(SERVICES.voip, 'X_AVM-DE_GetVoIPCommonAreaCode');
            areaCode = area['NewX_AVM-DE_OKZ'] || '';
        } catch (error) {
            if (!(error instanceof FritzError) || error.kind !== 'soap') {
                throw error;
            }
            this.log.debug(`Country and area code are unknown: ${error.message}`);
        }
        const phonebook = new Phonebook({ countryCode, areaCode });
        const list = await this.call(SERVICES.contact, 'GetPhonebookList');
        for (const id of (list.NewPhonebookList || '').split(',').filter(Boolean)) {
            const book = await this.call(SERVICES.contact, 'GetPhonebook', { NewPhonebookID: id.trim() });
            phonebook.addXml(await client.download(book.NewPhonebookURL || ''));
        }
        this.phonebook = phonebook;
        this.log.debug(`${phonebook.names.size} phone numbers loaded`);
    }

    /**
     * Open the call monitor and keep it open
     *
     * @param {string} host - Address of the FRITZ!Box
     */
    startCallMonitor(host) {
        const monitor = new CallMonitor(host);
        this.callMonitor = monitor;
        /** @type {Promise<void>} */
        let events = Promise.resolve();
        /** @param {() => Promise<void>} run - Handler, all events are processed in their order */
        const enqueue = run => {
            events = events.then(run).catch(error => this.log.error(`Call was not processed: ${error.message}`));
        };
        monitor.on('connected', () => {
            this.callMonitorWarned = false;
            this.log.debug('Call monitor is connected');
        });
        monitor.on('call', event => enqueue(() => this.onCall(event)));
        monitor.on('disconnected', reason => {
            if (this.stopped) {
                return;
            }
            const hint =
                reason === 'ECONNREFUSED' ? ' Please activate it by dialing #96*5* on a phone of the FRITZ!Box.' : '';
            this.log[this.callMonitorWarned ? 'debug' : 'warn'](`Call monitor is not connected (${reason}).${hint}`);
            this.callMonitorWarned = true;
            enqueue(async () => {
                // The end of the current calls cannot be received anymore
                if (this.calls.size) {
                    this.calls.clear();
                    await this.write('calls.ringing', false);
                    await this.write('calls.status', 'end');
                }
            });
            this.callMonitorTimer = this.setTimeout(() => monitor.connect(), CALL_MONITOR_RETRY);
        });
        monitor.connect();
    }

    /**
     * Process an event of the call monitor
     *
     * @param {import('./lib/types').CallEvent} event - Event
     */
    async onCall(event) {
        const { type, id, caller = '', called = '' } = event;
        if (type === 'ring') {
            this.calls.set(id, { incoming: true, ringing: true });
            // Number and name have to be up to date before the ringing is signaled
            await this.write('calls.callerNumber', caller, true);
            await this.write('calls.callerName', this.phonebook.find(caller), true);
            await this.write('calls.calledNumber', called, true);
            await this.write('calls.lastCall', Date.now());
        } else if (type === 'call') {
            this.calls.set(id, { incoming: false, ringing: false });
            await this.write('calls.dialedNumber', called, true);
            await this.write('calls.dialedName', this.phonebook.find(called), true);
            await this.write('calls.lastCall', Date.now());
        } else if (type === 'connect') {
            const call = this.calls.get(id);
            if (call) {
                call.ringing = false;
            }
        } else {
            this.calls.delete(id);
            await this.write('calls.lastDuration', event.duration || 0, true);
        }
        await this.write('calls.status', type, true);
        await this.write(
            'calls.ringing',
            Array.from(this.calls.values()).some(call => call.ringing),
        );
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Events of ioBroker
    // ---------------------------------------------------------------------------------------------------------------

    /**
     * Is called if a subscribed state changes
     *
     * @param {string} id - State ID
     * @param {ioBroker.State | null | undefined} state - State object
     */
    async onStateChange(id, state) {
        if (!state || state.ack || this.stopped) {
            return;
        }
        const [group, key, command] = id.slice(this.namespace.length + 1).split('.');
        try {
            if (group === 'devices' && command === 'internetBlocked') {
                await this.setInternetBlocked(key, !!state.val);
                return;
            }
            if (!state.val) {
                return;
            }
            await this.setState(id, { val: true, ack: true });
            if (group === 'internet' && key === 'refresh') {
                // While the FRITZ!Box does not answer, it must not get additional requests
                if (!this.loops.get('internet')?.fails) {
                    this.runLoop('internet');
                }
            } else if (group === 'firmware' && key === 'check') {
                await this.checkFirmware();
            } else if (group === 'router' && key === 'update') {
                await this.installFirmware('router');
            } else if (group === 'mesh' && command === 'update') {
                await this.installFirmware(key);
            }
        } catch (error) {
            this.log.error(`Command ${id} failed: ${error.message}`);
        }
    }

    /**
     * Is called when adapter shuts down - callback has to be called under any circumstances!
     *
     * @param {() => void} callback - Callback function
     */
    onUnload(callback) {
        try {
            this.stopped = true;
            for (const loop of this.loops.values()) {
                this.clearTimeout(loop.timer);
            }
            this.clearTimeout(this.callMonitorTimer);
            this.clearTimeout(this.firmwareTimer);
            this.queue.stop();
            this.callMonitor?.close();
            this.client?.close();
        } catch (error) {
            this.log.error(`Error during unloading: ${error.message}`);
        } finally {
            callback();
        }
    }
}

if (require.main !== module) {
    // Export the constructor in compact mode
    /**
     * @param {Partial<utils.AdapterOptions>} [options] - Adapter options
     */
    module.exports = options => new FritzLocal(options);
} else {
    // otherwise start the instance directly
    new FritzLocal();
}
