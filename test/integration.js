const assert = require('node:assert/strict');
const net = require('node:net');
const path = require('node:path');
const { tests } = require('@iobroker/testing');
const { FakeBox, PASSWORD, USER } = require('./fake-box');

const BOX = '127.0.0.9';
const PREFIX = 'fritz-local.0.';

/**
 * Wait until a condition is fulfilled
 *
 * @param {string} name - Description for the error message
 * @param {() => Promise<boolean> | boolean} check - Condition
 * @param {number} [timeout] - Maximum duration in milliseconds
 */
async function waitFor(name, check, timeout = 15_000) {
    const end = Date.now() + timeout;
    while (!(await check())) {
        if (Date.now() > end) {
            throw new Error(`Timeout: ${name}`);
        }
        await new Promise(resolve => setTimeout(resolve, 100));
    }
}

// Run integration tests - See https://github.com/ioBroker/testing for a detailed explanation and further options
tests.integration(path.join(__dirname, '..'), {
    defineAdditionalTests({ suite }) {
        suite('with a FRITZ!Box', getHarness => {
            /** @type {import('@iobroker/testing/build/tests/integration/lib/harness').TestHarness} */
            let harness;
            const box = new FakeBox();
            /** @type {net.Socket[]} */
            const phones = [];
            const callMonitor = net.createServer(socket => phones.push(socket));
            let hasCallMonitor = false;

            const get = async id => (await harness.states.getStateAsync(PREFIX + id))?.val;
            const is = (id, value, timeout) =>
                waitFor(`${id} is ${value}`, async () => (await get(id)) === value, timeout);
            const command = (id, val) => harness.states.setStateAsync(PREFIX + id, { val, ack: false });

            before(async function () {
                this.timeout(60_000);
                harness = getHarness();
                box.phonebookFailures = 1;
                box.secondAdapter = 0;
                box.meshListDelay = 25_000;
                await box.start(49000, [BOX, '127.0.0.2']);
                // The port of the call monitor is privileged on some systems
                hasCallMonitor = await new Promise(resolve => {
                    callMonitor.on('error', () => resolve(false));
                    callMonitor.listen(1012, BOX, () => resolve(true));
                });
                await harness.changeAdapterConfig('fritz-local', {
                    native: {
                        host: BOX,
                        user: USER,
                        password: PASSWORD,
                        useHttps: false,
                        internetInterval: 5,
                        hostsInterval: 60,
                        presenceInterval: 30,
                        persons: [{ enabled: true, name: 'Person A', device: 'Phone-A' }],
                        firmwareEnabled: false,
                    },
                });
                await harness.startAdapterAndWait(true);
            });

            after(async () => {
                phones.forEach(socket => socket.destroy());
                callMonitor.close();
                await box.stop();
            });

            it('reads all values', async function () {
                this.timeout(30_000);
                await is('presence.Person_A.present', true);
                await is('router.model', 'FRITZ!Box Test');
                await is('internet.connected', true);
                await is('internet.downloadRate', 20);
                await is('internet.bytesReceived', 6000000000);
                await is('internet.externalIPv4', '192.0.2.99');
                await is('internet.externalIPv6', '2001:db8::1');
                await is('devices.TV_Sound.name', 'TV & Sound');
                await is('devices.TV_Sound.internetBlocked', false);
                await is('mesh.Repeater.updateAvailable', false);
                await is('mesh.Repeater.model', 'Switch');
                await is('mesh.Repeater.availableVersion', '');
                assert.equal(await get('mesh.Router.active'), undefined);
                assert.equal(await get('router.updateAvailable'), undefined);
                assert.equal(box.count('X_AVM-DE_CheckUpdate'), 0);
                assert.equal(box.maxActive, 1);
            });

            it('renews the timestamp of the connection', async function () {
                this.timeout(20_000);
                const { ts } = await harness.states.getStateAsync(`${PREFIX}internet.connectionStatus`);
                await waitFor(
                    'newer timestamp',
                    async () => (await harness.states.getStateAsync(`${PREFIX}internet.connectionStatus`)).ts > ts,
                );
            });

            it('reads the slow mesh list', async function () {
                this.timeout(50_000);
                await is('devices.Phone-A.connectedTo', 'Repeater', 45_000);
                await is('mesh.Repeater.connectedTo', 'Router');
                await is('devices.TV_Sound.connectedTo', 'Router');
                await is('devices.PC.connectedTo', 'LAN');
                await is('devices.Router.connectedTo', '');
            });

            it('blocks the internet access', async function () {
                this.timeout(20_000);
                await command('devices.TV_Sound.internetBlocked', true);
                await waitFor('confirmation', async () => {
                    const state = await harness.states.getStateAsync(`${PREFIX}devices.TV_Sound.internetBlocked`);
                    return state.val === true && state.ack;
                });
                assert.equal(box.blocked, true);
            });

            it('keeps the presence while the box does not answer', async function () {
                this.timeout(60_000);
                box.broken = true;
                await is('info.connection', false, 20_000);
                assert.equal(await get('presence.Person_A.present'), true);
                box.broken = false;
                await is('info.connection', true, 40_000);
                assert.equal(await get('presence.Person_A.present'), true);
            });

            it('detects that a person leaves', async function () {
                this.timeout(170_000);
                box.tvName = 'Television';
                box.pcName = 'Desktop';
                // The user deletes a device to get a new ID
                for (const id of await harness.objects.getKeysAsync(`${PREFIX}devices.PC*`)) {
                    await harness.objects.delObjectAsync(id);
                }
                box.present = false;
                box.secondAdapter = 1;
                await is('devices.Phone-A.mac', '02:00:00:00:00:21', 80_000);
                assert.equal(await get('presence.Person_A.present'), true);
                assert.equal(await get('devices.Phone-A.active'), true);
                assert.equal((await get('presence.Person_A.lastLeft')) ?? null, null);
                box.secondAdapter = 0;
                await is('presence.Person_A.present', false, 80_000);
                await is('presence.anyonePresent', false);
                assert.equal(typeof (await get('presence.Person_A.lastLeft')), 'number');
                await is('devices.TV_Sound.name', 'Television', 70_000);
                assert.equal(await get('devices.Television.name'), undefined);
                await is('devices.Desktop.name', 'Desktop');
                box.phoneName = 'Phone-New';
                box.present = true;
            });

            it('checks and installs firmware', async function () {
                this.timeout(150_000);
                box.updateAvailable = true;
                box.meshUpdate = true;
                await command('router.update', true);
                await command('firmware.check', true);
                await is('firmware.checking', true);
                await is('router.updateAvailable', true, 30_000);
                await is('router.availableVersion', '9.00');
                await is('mesh.Repeater.updateAvailable', true, 80_000);
                await is('firmware.checking', false, 80_000);
                await is('mesh.Repeater.firmwareVersion', '8.01');
                await is('mesh.Repeater.availableVersion', '8.30');
                assert.equal(box.repeaterLogins, 0);
                await is('mesh.Repeater.model', 'FRITZ!Repeater 1200 AX');
                await is('firmware.updatesAvailable', 2);
                assert.equal(box.count('X_AVM-DE_DoUpdate'), 0);

                await command('mesh.Repeater.update', true);
                await waitFor('mesh update', () => box.count('X_AVM-DE_HostDoUpdate') === 1);
                await command('router.update', true);
                await waitFor('router update', () => box.count('X_AVM-DE_DoUpdate') === 1);
            });

            it('processes calls after the phone book was loaded in the second attempt', async function () {
                if (!hasCallMonitor) {
                    this.skip();
                }
                this.timeout(20_000);
                await waitFor('call monitor', () => phones.length > 0);
                await waitFor('phone book', () => box.count('/phonebook.lua') === 1);
                await new Promise(resolve => setTimeout(resolve, 500));
                phones[0].write('01.01.26 12:00:00;RING;0;0305550001;5550002;SIP0;\r\n');
                await is('calls.ringing', true);
                assert.equal(await get('calls.callerName'), 'Alice & Bob');
                assert.equal(await get('calls.callerNumber'), '0305550001');
                phones[0].write('01.01.26 12:00:05;CONNECT;0;1;0305550001;\r\n');
                await is('calls.ringing', false);
                assert.equal(await get('calls.status'), 'connect');
                phones[0].write('01.01.26 12:01:00;DISCONNECT;0;55;\r\n');
                await is('calls.status', 'end');
                await is('calls.lastDuration', 55);
            });

            it('recognizes the new firmware after a restart', async function () {
                this.timeout(80_000);
                box.broken = true;
                await is('info.connection', false, 20_000);
                box.version = '154.09.00';
                box.broken = false;
                await is('router.firmwareVersion', '9.00', 50_000);
                assert.equal(await get('devices.Phone-A.name'), 'Phone-New');
                assert.equal(await get('presence.Person_A.present'), true);
                await is('router.updateAvailable', false);
                assert.equal(await get('mesh.Repeater.model'), 'FRITZ!Repeater 1200 AX');
                assert.equal(box.maxActive, 1);
                assert.equal(box.maxActiveMeshLists, 1);
                assert.equal(box.failedLogins, 0);
            });

            it('stops cleanly without errors', async function () {
                this.timeout(20_000);
                await harness.stopAdapter();
                const errors = harness.getLogs('error').map(entry => entry.message);
                assert.deepEqual(errors, []);
            });
        });
    },
});
