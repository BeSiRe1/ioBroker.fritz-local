'use strict';

const crypto = require('node:crypto');
const http = require('node:http');

const USER = 'tester';
const PASSWORD = 'secret "ä';
const REALM = 'HTTPS Access';

const md5 = text => crypto.createHash('md5').update(text, 'utf8').digest('hex');

/**
 * Minimal FRITZ!Box for tests. All names, numbers and addresses are invented.
 */
class FakeBox {
    constructor() {
        this.requests = [];
        this.active = 0;
        this.maxActive = 0;
        this.activeMeshLists = 0;
        this.maxActiveMeshLists = 0;
        this.nonces = new Map();
        this.failedLogins = 0;
        this.repeaterLogins = 0;
        this.igdEnabled = true;
        this.broken = false;
        this.blocked = false;
        this.version = '154.08.00';
        this.updateAvailable = false;
        this.meshUpdate = false;
        this.present = true;
        this.vpn = false;
        this.uptime = 100;
        this.phonebookFailures = 0;
        this.describesVersion = true;
        this.meshListDelay = 0;
        /** @type {number | null} */
        this.secondAdapter = null;
        this.phoneName = 'Phone-A';
        this.tvName = 'TV &amp; Sound';
        this.pcName = 'PC';
        this.port = 0;
        this.address = '127.0.0.1';
        /** @type {http.Server[]} */
        this.servers = [];
    }

    createServer() {
        return http.createServer((request, response) => {
            // The mesh list is the only request which may run beside another one
            if (request.url?.startsWith('/meshlist.lua')) {
                this.activeMeshLists++;
                this.maxActiveMeshLists = Math.max(this.maxActiveMeshLists, this.activeMeshLists);
                response.on('close', () => this.activeMeshLists--);
            } else {
                this.active++;
                this.maxActive = Math.max(this.maxActive, this.active);
                response.on('close', () => this.active--);
            }
            let body = '';
            request.on('data', data => (body += data));
            request.on('end', () => setTimeout(() => this.answer(request, response, body), 2));
        });
    }

    async start(port = 0, addresses = ['127.0.0.1']) {
        this.address = addresses[0];
        for (const address of addresses) {
            const server = this.createServer();
            this.servers.push(server);
            await new Promise((resolve, reject) => {
                server.on('error', reject);
                server.listen(port, address, () => resolve(undefined));
            });
            this.port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
        }
    }

    stop() {
        return Promise.all(
            this.servers.map(server => {
                server.closeAllConnections();
                return new Promise(resolve => server.close(resolve));
            }),
        );
    }

    count(action) {
        return this.requests.filter(name => name === action).length;
    }

    newNonce() {
        const nonce = crypto.randomBytes(8).toString('hex');
        this.nonces.set(nonce, 0);
        return nonce;
    }

    isAuthorized(request) {
        const header = request.headers.authorization;
        if (!header) {
            return false;
        }
        const get = name => new RegExp(`(?:^|[ ,])${name}="?([^",]+)`).exec(header)?.[1] || '';
        const count = parseInt(get('nc'), 16);
        if (!this.nonces.has(get('nonce')) || count <= this.nonces.get(get('nonce'))) {
            return false;
        }
        this.nonces.set(get('nonce'), count);
        const ha1 = md5(`${USER}:${REALM}:${PASSWORD}`);
        const ha2 = md5(`POST:${request.url}`);
        const expected = md5(`${ha1}:${get('nonce')}:${get('nc')}:${get('cnonce')}:auth:${ha2}`);
        if (expected !== get('response')) {
            this.failedLogins++;
            return false;
        }
        return true;
    }

    hostList() {
        const item = values =>
            `<Item>${Object.entries(values)
                .map(([key, value]) => `<${key}>${value}</${key}>`)
                .join('')}</Item>`;
        /** @type {Record<string, string | number>[]} */
        const items = [
            { IPAddress: this.address, MACAddress: '02:00:00:00:00:01', Active: 1, HostName: 'Router', 'X_AVM-DE_IsMeshable': 1 },
            {
                IPAddress: '192.0.2.20',
                MACAddress: '02:00:00:00:00:20',
                Active: this.present ? 1 : 0,
                HostName: this.phoneName,
                InterfaceType: '802.11',
                'X_AVM-DE_Speed': 866,
                'X_AVM-DE_Disallow': 0,
            },
            { IPAddress: '192.0.2.60', MACAddress: '02:00:00:00:00:60', Active: 1, HostName: this.pcName, InterfaceType: 'Ethernet' },
            {
                IPAddress: '192.0.2.30',
                MACAddress: '02:00:00:00:00:30',
                Active: 1,
                HostName: this.tvName,
                InterfaceType: 'Ethernet',
                'X_AVM-DE_Disallow': this.blocked ? 1 : 0,
            },
            {
                IPAddress: '127.0.0.2',
                MACAddress: '02:00:00:00:00:40',
                Active: 1,
                HostName: 'Repeater',
                'X_AVM-DE_Model': 'Switch',
                'X_AVM-DE_IsMeshable': 1,
                'X_AVM-DE_UpdateAvailable': this.meshUpdate ? 1 : 0,
            },
        ];
        if (this.secondAdapter !== null) {
            items.push({ IPAddress: '192.0.2.21', MACAddress: '02:00:00:00:00:21', Active: this.secondAdapter, HostName: this.phoneName });
        }
        if (this.vpn) {
            items.push({ IPAddress: '192.0.2.201', MACAddress: '', Active: 1, HostName: this.phoneName, 'X_AVM-DE_VPN': 1 });
        }
        return `<?xml version="1.0"?><List>${items.map(item).join('')}</List>`;
    }

    meshList() {
        const link = (from, to, state = 'CONNECTED', time = 1) => ({ state, node_1_uid: from, node_2_uid: to, last_connected: time });
        const node = (uid, name, mac, links, meshed = false) => ({
            uid,
            device_name: name,
            device_mac_address: mac,
            is_meshed: meshed,
            mesh_role: uid === 'n-1' ? 'master' : meshed ? 'slave' : 'unknown',
            node_interfaces: [{ mac_address: mac, node_links: links }],
        });
        const toRepeater = link('n-1', 'n-4');
        const toPhone = link('n-4', 'n-2', 'CONNECTED', 9);
        const oldPhone = link('n-1', 'n-2', 'CONNECTED', 5);
        const toSwitch = link('n-1', 'n-5');
        const toTv = link('n-5', 'n-3');
        return JSON.stringify({
            nodes: [
                node('n-1', 'Router', '02:00:00:00:00:01', [toRepeater, oldPhone, toSwitch], true),
                node('n-2', 'Phone-A', '02:00:00:00:00:20', [toPhone, oldPhone, link('n-1', 'n-2', 'DISCONNECTED', 10)]),
                node('n-3', 'TV', '02:00:00:00:00:30', [toTv]),
                { ...node('n-4', 'Switch', '02:00:00:00:00:41', [toRepeater, toPhone], true), node_interfaces: [{ mac_address: '02:00:00:00:00:40', node_links: [toRepeater, toPhone] }] },
                node('n-5', 'Switch', '02:00:00:00:00:50', [toSwitch, toTv]),
            ],
        });
    }

    answer(request, response, body) {
        const send = (status, text, headers = {}) => {
            response.writeHead(status, { 'Content-Type': 'text/xml', Connection: 'close', ...headers });
            response.end(text);
        };
        if (this.broken) {
            request.socket.destroy();
            return;
        }
        if (request.method === 'GET') {
            this.requests.push(request.url.split('?')[0]);
            if (request.url === '/hosts.lua?sid=0123') {
                send(200, this.hostList());
            } else if (request.url === '/meshlist.lua?sid=0123') {
                setTimeout(() => send(200, this.meshList()), this.meshListDelay);
            } else if (request.url === '/phonebook.lua?sid=0123&pbid=0') {
                send(
                    200,
                    '<phonebooks><phonebook><contact><person><realName>Alice &amp; Bob</realName></person><telephony nid="1"><number type="home" id="0">030 5550001</number></telephony></contact></phonebook></phonebooks>',
                );
            } else if (request.url === '/tr64desc.xml') {
                const display = this.describesVersion ? '<Display>198.08.01</Display>' : '';
                send(200, `<root><modelName>FRITZ!Repeater 1200 AX</modelName>${display}</root>`);
            } else if (request.url === '/jason_boxinfo.xml') {
                send(200, '<j:BoxInfo><j:Name>FRITZ!Repeater</j:Name><j:Version>174.08.25</j:Version></j:BoxInfo>');
            } else {
                send(404, '');
            }
            return;
        }
        const [service, action] = String(request.headers.soapaction).split('#');
        this.requests.push(action);
        const igd = service.startsWith('urn:schemas-upnp-org');
        if (igd && !this.igdEnabled) {
            send(404, '');
            return;
        }
        // The repeater delivers the information about updates without login
        if (request.socket.localAddress === '127.0.0.2' && service.endsWith('UserInterface:1') && action === 'GetInfo') {
            this.repeaterLogins += request.headers.authorization ? 1 : 0;
            send(200, '<NewUpgradeAvailable>1</NewUpgradeAvailable><NewX_AVM-DE_Version>198.08.30</NewX_AVM-DE_Version>');
            return;
        }
        if (!igd && action !== 'GetSecurityPort' && !this.isAuthorized(request)) {
            send(401, '', {
                'WWW-Authenticate': `Digest realm="${REALM}", nonce="${this.newNonce()}", algorithm=MD5, qop="auth"`,
            });
            return;
        }
        const values = this.run(service, action, body);
        if (!values) {
            send(
                500,
                '<s:Envelope><s:Body><s:Fault><detail><UPnPError><errorCode>401</errorCode><errorDescription>Invalid Action</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>',
            );
            return;
        }
        const content = Object.entries(values)
            .map(([key, value]) => `<${key}>${value}</${key}>`)
            .join('');
        send(200, `<s:Envelope><s:Body><u:${action}Response xmlns:u="${service}">${content}</u:${action}Response></s:Body></s:Envelope>`);
    }

    run(service, action, body) {
        const argument = name => new RegExp(`<${name}>([^<]*)<`).exec(body)?.[1];
        if (service.endsWith('UserInterface:1') && action === 'GetInfo') {
            return {
                NewUpgradeAvailable: this.updateAvailable ? 1 : 0,
                'NewX_AVM-DE_Version': '154.09.00',
                'NewX_AVM-DE_UpdateState': this.updateAvailable ? 'UpdateAvailable' : 'NoUpdate',
            };
        }
        if (service.endsWith('WANPPPConnection:1') && action === 'GetInfo') {
            return { NewConnectionStatus: 'Connected', NewUptime: 77, NewExternalIPAddress: '192.0.2.99' };
        }
        switch (action) {
            case 'GetSecurityPort':
                return { NewSecurityPort: 49443 };
            case 'GetInfo':
                return { NewModelName: 'FRITZ!Box Test', NewSoftwareVersion: this.version };
            case 'GetCommonLinkProperties':
                return { NewPhysicalLinkStatus: 'Up' };
            case 'GetStatusInfo':
                return { NewConnectionStatus: 'Connected', NewUptime: this.uptime };
            case 'GetAddonInfos':
                return {
                    NewByteSendRate: 10,
                    NewByteReceiveRate: 20,
                    NewX_AVM_DE_TotalBytesSent64: 5000000000,
                    NewX_AVM_DE_TotalBytesReceived64: 6000000000,
                };
            case 'GetExternalIPAddress':
                return { NewExternalIPAddress: '192.0.2.99' };
            case 'X_AVM_DE_GetExternalIPv6Address':
                return { NewExternalIPv6Address: '2001:db8::1' };
            case 'GetDefaultConnectionService':
                return { NewDefaultConnectionService: '1.WANPPPConnection.1' };
            case 'X_AVM-DE_GetHostListPath':
                return { 'NewX_AVM-DE_HostListPath': '/hosts.lua?sid=0123' };
            case 'X_AVM-DE_GetMeshListPath':
                return { 'NewX_AVM-DE_MeshListPath': '/meshlist.lua?sid=0123' };
            case 'GetSpecificHostEntry':
                if (argument('NewMACAddress') === '02:00:00:00:00:21') {
                    return { NewIPAddress: '192.0.2.21', NewActive: this.secondAdapter };
                }
                return argument('NewMACAddress') === '02:00:00:00:00:20'
                    ? { NewActive: this.present ? 1 : 0, NewIPAddress: '192.0.2.20' }
                    : null;
            case 'DisallowWANAccessByIP':
                this.blocked = argument('NewDisallow') === '1';
                return {};
            case 'GetWANAccessByIP':
                return { NewDisallow: this.blocked ? 1 : 0, NewWANAccess: this.blocked ? 'denied' : 'granted' };
            case 'X_AVM-DE_GetVoIPCommonCountryCode':
                return { 'NewX_AVM-DE_LKZ': '49', 'NewX_AVM-DE_LKZPrefix': '00' };
            case 'X_AVM-DE_GetVoIPCommonAreaCode':
                return { 'NewX_AVM-DE_OKZ': '30', 'NewX_AVM-DE_OKZPrefix': '0' };
            case 'GetPhonebookList':
                if (this.phonebookFailures-- > 0) {
                    return null;
                }
                return { NewPhonebookList: '0' };
            case 'GetPhonebook':
                return { NewPhonebookURL: 'http://example.invalid:1/phonebook.lua?sid=0123&amp;pbid=0' };
            case 'X_AVM-DE_CheckUpdate':
            case 'X_AVM-DE_HostsCheckUpdate':
            case 'X_AVM-DE_HostDoUpdate':
                return {};
            case 'X_AVM-DE_DoUpdate':
                return { NewUpgradeAvailable: 1, 'NewX_AVM-DE_UpdateState': 'Started' };
            default:
                return null;
        }
    }
}

module.exports = { FakeBox, PASSWORD, USER };
