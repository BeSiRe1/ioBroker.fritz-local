'use strict';

const assert = require('node:assert/strict');
const net = require('node:net');
const { FakeBox, PASSWORD, USER } = require('./test/fake-box');
const { CallMonitor, parseCallLine } = require('./lib/call-monitor');
const { FritzClient, SERVICES, createAuthorization, parseChallenge } = require('./lib/fritz-client');
const { findPerson, getMacs, keepKeys, parseHostList, toId } = require('./lib/hosts');
const { Phonebook } = require('./lib/phonebook');
const { JobQueue } = require('./lib/queue');
const { parseMeshList } = require('./lib/mesh');
const { evaluateUpdateInfo, shortVersion } = require('./lib/firmware');
const { nextDailyTime, retryPause } = require('./lib/schedule');
const { encodeXml, getLeaves } = require('./lib/xml');

describe('xml', () => {
    it('reads and decodes texts', () => {
        const values = getLeaves('<a><b x="1">T&#252;r &amp;amp; &lt;</b><c/><d><![CDATA[<x> & y]]></d><b>2</b></a>');
        assert.deepEqual(values, { b: 'Tür &amp; <', c: '', d: '<x> & y' });
    });
    it('encodes special characters', () => assert.equal(encodeXml('<"&\'>'), '&lt;&quot;&amp;&apos;&gt;'));
});

describe('digest authentication', () => {
    it('matches the example of RFC 2617', () => {
        const challenge = parseChallenge(
            'Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"',
        );
        assert.ok(challenge);
        const header = createAuthorization({
            challenge,
            user: 'Mufasa',
            password: 'Circle Of Life',
            method: 'GET',
            uri: '/dir/index.html',
            count: 1,
            cnonce: '0a4f113b',
        });
        assert.match(header, /response="6629fae49393a05397450978507c4ef1"/);
    });
    it('ignores other methods', () => assert.equal(parseChallenge('Basic realm="x"'), null));
});

describe('client', () => {
    /** @type {FakeBox} */
    let box;
    const create = password =>
        new FritzClient({ host: '127.0.0.1', port: box.port, user: USER, password, useHttps: false });
    beforeEach(async () => {
        box = new FakeBox();
        await box.start();
    });
    afterEach(() => box.stop());

    it('logs in and reuses the nonce', async () => {
        const client = create(PASSWORD);
        await client.call(SERVICES.deviceInfo, 'GetInfo');
        await client.call(SERVICES.deviceInfo, 'GetInfo');
        assert.equal(box.count('GetInfo'), 3);
        client.close();
    });
    it('renews an expired nonce', async () => {
        const client = create(PASSWORD);
        await client.call(SERVICES.deviceInfo, 'GetInfo');
        box.nonces.clear();
        assert.equal((await client.call(SERVICES.deviceInfo, 'GetInfo')).NewModelName, 'FRITZ!Box Test');
        client.close();
    });
    it('sends a wrong password only once', async () => {
        const client = create('wrong');
        await assert.rejects(client.call(SERVICES.deviceInfo, 'GetInfo'), { kind: 'auth' });
        assert.equal(box.failedLogins, 1);
        client.close();
    });
    it('reports errors of the box', async () => {
        const client = create(PASSWORD);
        await assert.rejects(client.call(SERVICES.hosts, 'Unknown'), { kind: 'soap', code: 401 });
        box.broken = true;
        await assert.rejects(client.call(SERVICES.hosts, 'Unknown'), { kind: 'network' });
        client.close();
        await assert.rejects(client.call(SERVICES.hosts, 'Unknown'), { kind: 'network' });
    });
    it('aborts after the timeout', async () => {
        const server = net.createServer(() => {});
        await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
        const { port } = /** @type {net.AddressInfo} */ (server.address());
        const client = new FritzClient({ host: '127.0.0.1', port, user: 'a', password: 'b', useHttps: false });
        await assert.rejects(client.request({ path: '/', timeout: 50 }), { kind: 'network', message: /timeout/ });
        client.close();
        server.close();
    });
    it('reads the version of a device from two sources', async () => {
        const client = new FritzClient({
            host: '127.0.0.1',
            port: box.port,
            webPort: box.port,
            user: '',
            password: '',
        });
        assert.equal((await client.readDescription()).version, '198.08.01');
        assert.equal(box.count('/jason_boxinfo.xml'), 0);
        box.describesVersion = false;
        assert.deepEqual(await client.readDescription(), { model: 'FRITZ!Repeater 1200 AX', version: '174.08.25' });
        client.webPort = 1;
        assert.deepEqual(await client.readDescription(), { model: 'FRITZ!Repeater 1200 AX', version: '' });
        client.close();
    });
    it('downloads only from the configured box', async () => {
        const client = create(PASSWORD);
        assert.match(await client.download('http://example.invalid/hosts.lua?sid=0123'), /Phone-A/);
        client.close();
    });
});

describe('hosts', () => {
    it('parses the list', () => {
        const hosts = parseHostList(new FakeBox().hostList());
        assert.equal(hosts.size, 5);
        assert.equal(hosts.get('TV_Sound')?.name, 'TV & Sound');
        assert.equal(hosts.get('Router')?.blocked, null);
        assert.equal(hosts.get('Phone-A')?.speed, 866);
    });
    it('combines entries with the same name', () => {
        const box = new FakeBox();
        box.secondAdapter = 1;
        box.vpn = true;
        box.present = false;
        const hosts = parseHostList(box.hostList());
        assert.equal(hosts.get('Phone-A')?.mac, '02:00:00:00:00:21');
        assert.deepEqual(
            hosts.get('Phone-A')?.others.map(host => host.mac),
            ['02:00:00:00:00:20'],
        );
        assert.equal(hosts.get('vpn_Phone-A')?.vpn, true);
        const byName = findPerson(hosts.values(), 'Phone-A');
        assert.equal(byName.home?.active, true);
        assert.equal(byName.entries.length, 2);
        assert.equal(findPerson(hosts.values(), '02:00:00:00:00:20').home?.active, false);
    });
    it('finds persons by MAC address, IP address and name', () => {
        const box = new FakeBox();
        box.present = false;
        box.vpn = true;
        const hosts = parseHostList(box.hostList());
        for (const device of ['02-00-00-00-00-20', '02:00:00:00:00:20', '192.0.2.20', 'phone-a']) {
            const { home, vpn } = findPerson(hosts.values(), device);
            assert.equal(home?.active, false, device);
            assert.equal(vpn, true, device);
        }
        assert.equal(findPerson(hosts.values(), 'other').home, undefined);
    });
    it('keeps the IDs of renamed devices', () => {
        const read = (/** @type {FakeBox} */ box, /** @type {Map<string, string[]>} */ known) =>
            keepKeys(parseHostList(box.hostList()), known);
        const store = (/** @type {ReturnType<typeof keepKeys>} */ hosts) =>
            new Map(Array.from(hosts, ([key, host]) => [key, getMacs(host)]));
        const box = new FakeBox();
        let known = store(read(box, new Map()));

        // Renamed
        box.phoneName = 'New';
        let hosts = read(box, known);
        assert.equal(hosts.get('Phone-A')?.name, 'New');
        assert.equal(hosts.get('Phone-A')?.key, 'Phone-A');
        assert.equal(hosts.has('New'), false);
        assert.equal(findPerson(hosts.values(), 'phone-a').home?.name, 'New');

        // Two devices exchange their names
        box.phoneName = 'PC';
        box.pcName = 'Phone-A';
        hosts = read(box, known);
        assert.equal(hosts.get('Phone-A')?.name, 'PC');
        assert.equal(hosts.get('PC')?.name, 'Phone-A');

        // A new device gets the previous name of another one and keeps its ID
        box.phoneName = 'New';
        box.pcName = 'Phone-A';
        known.delete('PC');
        hosts = read(box, known);
        assert.equal(hosts.get('Phone-A')?.name, 'New');
        assert.equal(hosts.get('Phone-A_2')?.name, 'Phone-A');
        known = store(hosts);
        assert.deepEqual([...read(box, known).keys()].sort(), [...hosts.keys()].sort());
    });
    it('keeps the ID if only the MAC address or one of several entries changes', () => {
        const box = new FakeBox();
        const hosts = keepKeys(parseHostList(box.hostList()), new Map([['Phone-A', ['02:00:00:00:00:99']]]));
        assert.equal(hosts.get('Phone-A')?.mac, '02:00:00:00:00:20');
        box.secondAdapter = 1;
        const xml = box.hostList().replace('Phone-A', 'Renamed');
        const known = new Map([['Phone-A', ['02:00:00:00:00:20', '02:00:00:00:00:21']]]);
        const split = keepKeys(parseHostList(xml), known);
        assert.equal(split.get('Phone-A')?.mac, '02:00:00:00:00:21');
        assert.equal(split.get('Renamed')?.mac, '02:00:00:00:00:20');
    });
    it('creates valid IDs', () => {
        assert.equal(toId(' Jörg. Groß* '), 'Jorg_Gross');
        assert.equal(toId('...'), '');
    });
});

describe('phone book', () => {
    it('finds all notations of a number', () => {
        const book = new Phonebook({ countryCode: '49', areaCode: '30' });
        book.addXml('<contact><realName>A</realName><number type="home">+49 (0)30 / 555-0001</number></contact>');
        for (const number of ['0305550001', '5550001', '00493055500 01', '+49305550001']) {
            assert.equal(book.find(number), 'A', number);
        }
        assert.equal(book.find(''), '');
        assert.equal(book.find('0405550001'), '');
    });
});

describe('call monitor', () => {
    it('parses all events', () => {
        assert.deepEqual(parseCallLine('01.01.26 12:00:00;RING;0;0305550001;5550002;SIP0;'), {
            type: 'ring',
            id: '0',
            caller: '0305550001',
            called: '5550002',
        });
        assert.deepEqual(parseCallLine('01.01.26 12:00:00;CALL;1;4;5550002;0305550001;SIP0;'), {
            type: 'call',
            id: '1',
            caller: '5550002',
            called: '0305550001',
        });
        assert.deepEqual(parseCallLine('01.01.26 12:00:00;DISCONNECT;0;42;'), { type: 'end', id: '0', duration: 42 });
        assert.equal(parseCallLine('nonsense'), null);
    });
    it('handles divided lines and a lost connection', async () => {
        const server = net.createServer(socket => {
            socket.write('01.01.26 12:00:00;RI');
            setTimeout(() => socket.end('NG;0;030;1;SIP0;\r\n'), 20);
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
        const monitor = new CallMonitor('127.0.0.1', /** @type {net.AddressInfo} */ (server.address()).port);
        const events = [];
        monitor.on('call', event => events.push(event.type));
        await new Promise(resolve => {
            monitor.on('disconnected', resolve);
            monitor.connect();
        });
        assert.deepEqual(events, ['ring']);
        server.close();
    });
});

describe('queue', () => {
    it('runs one job at a time, urgent jobs first and equal jobs once', async () => {
        const queue = new JobQueue();
        const order = [];
        let running = 0;
        const job = name => async () => {
            assert.equal(++running, 1);
            await new Promise(resolve => setTimeout(resolve, 5));
            order.push(name);
            running--;
        };
        await Promise.all([
            queue.add('a', job('a')),
            queue.add('b', job('b')),
            queue.add('b', job('b2')),
            queue.add('c', job('c'), true),
        ]);
        assert.deepEqual(order, ['a', 'c', 'b']);
    });
    it('continues after an error and can be stopped', async () => {
        const queue = new JobQueue();
        await assert.rejects(queue.add('a', () => Promise.reject(new Error('x'))));
        assert.equal(await queue.add('a', async () => 1), 1);
        queue.stop();
        await assert.rejects(queue.add('a', async () => 1));
    });
});

describe('mesh', () => {
    it('finds the FRITZ! device of every device', () => {
        const connections = parseMeshList(new FakeBox().meshList());
        assert.equal(connections.get('02:00:00:00:00:20')?.name, 'Switch');
        assert.equal(connections.get('02:00:00:00:00:30')?.name, 'Router');
        assert.equal(connections.get('02:00:00:00:00:40')?.name, 'Router');
        assert.ok(connections.get('02:00:00:00:00:20')?.addresses.includes('02:00:00:00:00:40'));
        assert.equal(connections.has('02:00:00:00:00:01'), false);
    });
    it('ignores loops and missing data', () => {
        const link = (from, to) => ({ state: 'CONNECTED', node_1_uid: from, node_2_uid: to });
        const nodes = [
            { uid: 'a', device_mac_address: 'aa', node_interfaces: [{ node_links: [link('b', 'a')] }] },
            { uid: 'b', device_mac_address: 'bb', node_interfaces: [{ node_links: [link('a', 'b')] }] },
            { uid: 'c' },
        ];
        assert.equal(parseMeshList(JSON.stringify({ nodes })).size, 0);
        assert.equal(parseMeshList('{}').size, 0);
    });
});

describe('retry pause', () => {
    it('increases up to two minutes for short intervals', () => {
        assert.deepEqual(
            [1, 2, 3, 6, 100].map(fails => retryPause(5000, fails)),
            [5000, 10_000, 20_000, 120_000, 120_000],
        );
    });
    it('repeats daily jobs after one minute and at least every hour', () => {
        const day = 24 * 60 * 60_000;
        assert.deepEqual(
            [1, 2, 100].map(fails => retryPause(day, fails)),
            [60_000, 120_000, 60 * 60_000],
        );
    });
});

describe('firmware check', () => {
    const create = (state, available) => ({
        NewUpgradeAvailable: available,
        'NewX_AVM-DE_Version': '154.09.00',
        'NewX_AVM-DE_UpdateState': state,
    });
    it('accepts completed checks', () => {
        assert.deepEqual(evaluateUpdateInfo(create('UpdateAvailable', '1')), { available: true, version: '9.00' });
        assert.deepEqual(evaluateUpdateInfo(create('NoUpdate', '0')), { available: false, version: '' });
        assert.deepEqual(evaluateUpdateInfo(create('Stopped', '0')), { available: false, version: '' });
    });
    it('shortens versions', () => {
        assert.equal(shortVersion('154.08.55'), '8.55');
        assert.equal(shortVersion('296.10.02-139336'), '10.02-139336');
        assert.equal(shortVersion('8.55'), '8.55');
        assert.equal(shortVersion(undefined), '');
    });
    it('does not report failed or incomplete checks as success', () => {
        for (const state of ['Error', 'Unknown', 'Started', undefined]) {
            assert.throws(() => evaluateUpdateInfo(create(state, '0')), /did not complete/);
        }
    });
});

describe('daily time', () => {
    it('finds the next time', () => {
        assert.deepEqual(nextDailyTime('04:00:00', new Date(2026, 0, 1, 3, 59)), new Date(2026, 0, 1, 4, 0));
        assert.deepEqual(nextDailyTime('04:00', new Date(2026, 0, 1, 4, 0)), new Date(2026, 0, 2, 4, 0));
        assert.deepEqual(nextDailyTime('4:05', new Date(2026, 11, 31, 5, 0)), new Date(2027, 0, 1, 4, 5));
    });
    it('keeps the local time when daylight saving time changes', () => {
        assert.equal(nextDailyTime('04:00', new Date(2026, 2, 28, 12, 0))?.getHours(), 4);
        assert.equal(nextDailyTime('04:00', new Date(2026, 9, 24, 12, 0))?.getHours(), 4);
    });
    it('rejects invalid times', () => {
        for (const time of ['', '24:00', '12:60', 'abc', undefined]) {
            assert.equal(nextDailyTime(/** @type {any} */ (time), new Date()), null);
        }
    });
});
