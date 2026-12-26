'use strict';

const crypto = require('node:crypto');
const http = require('node:http');
const https = require('node:https');
const { encodeXml, getLeaves } = require('./xml');

const TR064_PORT = 49000;
const TR064_TLS_PORT = 49443;
const DEFAULT_TIMEOUT = 20_000;
const MAX_RESPONSE_SIZE = 20 * 1024 * 1024;

/** Services of the FRITZ!Box. Services without authentication belong to the UPnP IGD description. */
const SERVICES = {
    deviceInfo: { type: 'urn:dslforum-org:service:DeviceInfo:1', path: '/upnp/control/deviceinfo', auth: true },
    userInterface: { type: 'urn:dslforum-org:service:UserInterface:1', path: '/upnp/control/userif', auth: true },
    hosts: { type: 'urn:dslforum-org:service:Hosts:1', path: '/upnp/control/hosts', auth: true },
    hostFilter: {
        type: 'urn:dslforum-org:service:X_AVM-DE_HostFilter:1',
        path: '/upnp/control/x_hostfilter',
        auth: true,
    },
    contact: { type: 'urn:dslforum-org:service:X_AVM-DE_OnTel:1', path: '/upnp/control/x_contact', auth: true },
    voip: { type: 'urn:dslforum-org:service:X_VoIP:1', path: '/upnp/control/x_voip', auth: true },
    forwarding: {
        type: 'urn:dslforum-org:service:Layer3Forwarding:1',
        path: '/upnp/control/layer3forwarding',
        auth: true,
    },
    wanCommon: {
        type: 'urn:dslforum-org:service:WANCommonInterfaceConfig:1',
        path: '/upnp/control/wancommonifconfig1',
        auth: true,
    },
    wanPpp: {
        type: 'urn:dslforum-org:service:WANPPPConnection:1',
        path: '/upnp/control/wanpppconn1',
        auth: true,
    },
    wanIp: {
        type: 'urn:dslforum-org:service:WANIPConnection:1',
        path: '/upnp/control/wanipconnection1',
        auth: true,
    },
    igdCommon: {
        type: 'urn:schemas-upnp-org:service:WANCommonInterfaceConfig:1',
        path: '/igdupnp/control/WANCommonIFC1',
        auth: false,
    },
    igdConnection: {
        type: 'urn:schemas-upnp-org:service:WANIPConnection:1',
        path: '/igdupnp/control/WANIPConn1',
        auth: false,
    },
};

/**
 * Error of the communication with the FRITZ!Box
 */
class FritzError extends Error {
    /**
     * @param {'auth' | 'network' | 'http' | 'soap'} kind - Category of the error
     * @param {string} message - Readable message without any secrets
     * @param {number} [code] - HTTP status or UPnP error code
     */
    constructor(kind, message, code) {
        super(message);
        this.name = 'FritzError';
        this.kind = kind;
        this.code = code;
    }
}

/**
 * Parse the header "WWW-Authenticate" of a digest authentication
 *
 * @param {string | undefined} header - Header value
 * @returns {Record<string, string> | null} Parameters or null if it is no digest challenge
 */
function parseChallenge(header) {
    if (!header || !/^\s*digest\s/i.test(header)) {
        return null;
    }
    /** @type {Record<string, string>} */
    const result = {};
    for (const match of header.replace(/^\s*digest\s+/i, '').matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|([^\s,]+))/g)) {
        result[match[1].toLowerCase()] = match[2] ?? match[3];
    }
    return result.nonce ? result : null;
}

/**
 * Create the header "Authorization" of a digest authentication
 *
 * @param {object} options - Options
 * @param {Record<string, string>} options.challenge - Parsed challenge
 * @param {string} options.user - User name
 * @param {string} options.password - Password
 * @param {string} options.method - HTTP method
 * @param {string} options.uri - Requested path
 * @param {number} options.count - Number of requests which used this nonce
 * @param {string} options.cnonce - Client nonce
 * @returns {string} Header value
 */
function createAuthorization({ challenge, user, password, method, uri, count, cnonce }) {
    const algorithm = challenge.algorithm || 'MD5';
    const hashName = /^sha-256/i.test(algorithm) ? 'sha256' : 'md5';
    /** @param {string} text - Text to hash */
    const hash = text => crypto.createHash(hashName).update(text, 'utf8').digest('hex');
    const realm = challenge.realm || '';
    let ha1 = hash(`${user}:${realm}:${password}`);
    if (/-sess$/i.test(algorithm)) {
        ha1 = hash(`${ha1}:${challenge.nonce}:${cnonce}`);
    }
    const ha2 = hash(`${method}:${uri}`);
    const nc = count.toString(16).padStart(8, '0');
    const qop = (challenge.qop || '').split(',').some(value => value.trim() === 'auth') ? 'auth' : '';
    const response = qop
        ? hash(`${ha1}:${challenge.nonce}:${nc}:${cnonce}:${qop}:${ha2}`)
        : hash(`${ha1}:${challenge.nonce}:${ha2}`);
    const quotedUser = user.replace(/["\\]/g, '\\$&');
    const parts = [
        `username="${quotedUser}"`,
        `realm="${realm}"`,
        `nonce="${challenge.nonce}"`,
        `uri="${uri}"`,
        `response="${response}"`,
        `algorithm=${algorithm}`,
    ];
    if (qop) {
        parts.push(`qop=${qop}`, `nc=${nc}`, `cnonce="${cnonce}"`);
    }
    if (challenge.opaque) {
        parts.push(`opaque="${challenge.opaque}"`);
    }
    return `Digest ${parts.join(', ')}`;
}

/**
 * Client for the TR-064 and the UPnP IGD interface of a FRITZ!Box
 */
class FritzClient {
    /**
     * @param {object} options - Options
     * @param {string} options.host - Host name or IP address of the FRITZ!Box
     * @param {string} options.user - User name
     * @param {string} options.password - Password
     * @param {boolean} [options.useHttps] - Encrypt all requests which need a login
     * @param {number} [options.port] - Port of the unencrypted interface
     * @param {number} [options.webPort] - Port of the web interface
     */
    constructor({ host, user, password, useHttps = true, port = TR064_PORT, webPort = 80 }) {
        this.host = host;
        this.user = user;
        this.password = password;
        this.useHttps = useHttps;
        this.port = port;
        this.webPort = webPort;
        this.tlsPort = 0;
        /** @type {Record<string, string> | null} */
        this.challenge = null;
        this.nonceCount = 0;
        /** @type {Set<import('node:http').ClientRequest>} */
        this.requests = new Set();
        this.closed = false;
        // The FRITZ!Box uses a self-signed certificate. This agent is only used for requests to the configured box.
        this.agent = new https.Agent({ rejectUnauthorized: false });
    }

    /**
     * Send a single HTTP request
     *
     * @param {object} options - Options
     * @param {string} options.path - Path with query
     * @param {string} [options.method] - HTTP method
     * @param {Record<string, string>} [options.headers] - HTTP headers
     * @param {string} [options.body] - Request body
     * @param {boolean} [options.secure] - Use HTTPS
     * @param {number} [options.timeout] - Maximum duration in milliseconds
     * @param {string} [options.host] - Other host in the local network, e.g. a repeater
     * @param {number} [options.port] - Other port
     * @returns {Promise<{status: number, headers: import('node:http').IncomingHttpHeaders, body: string}>} Response
     */
    request({
        path,
        method = 'GET',
        headers = {},
        body,
        secure = false,
        timeout = DEFAULT_TIMEOUT,
        host = this.host,
        port = secure ? this.tlsPort : this.port,
    }) {
        return new Promise((resolve, reject) => {
            if (this.closed) {
                reject(new FritzError('network', 'Client is closed'));
                return;
            }
            const payload = body === undefined ? undefined : Buffer.from(body, 'utf8');
            /** @type {import('node:https').RequestOptions} */
            const options = {
                host,
                port,
                path,
                method,
                headers: payload ? { ...headers, 'Content-Length': String(payload.length) } : headers,
                signal: AbortSignal.timeout(timeout),
            };
            const request = secure
                ? https.request({ ...options, agent: this.agent })
                : http.request({ ...options, agent: false });
            this.requests.add(request);
            /** @param {Error & {code?: string}} error - Reason */
            const fail = error => {
                this.requests.delete(request);
                const reason = error.name === 'AbortError' ? 'timeout' : error.code || error.message;
                reject(new FritzError('network', `No answer from ${host} (${reason})`));
            };
            request.on('error', fail);
            request.on('response', response => {
                /** @type {Buffer[]} */
                const chunks = [];
                let size = 0;
                response.on('data', chunk => {
                    size += chunk.length;
                    if (size > MAX_RESPONSE_SIZE) {
                        request.destroy(new Error('response too large'));
                        return;
                    }
                    chunks.push(chunk);
                });
                response.on('error', fail);
                response.on('end', () => {
                    this.requests.delete(request);
                    resolve({
                        status: response.statusCode || 0,
                        headers: response.headers,
                        body: Buffer.concat(chunks).toString('utf8'),
                    });
                });
            });
            request.end(payload);
        });
    }

    /**
     * Ask the FRITZ!Box once for the port of the encrypted interface
     */
    async prepareTls() {
        if (!this.useHttps || this.tlsPort) {
            return;
        }
        const { NewSecurityPort } = await this.send(SERVICES.deviceInfo, 'GetSecurityPort', {}, false, DEFAULT_TIMEOUT);
        const port = Number(NewSecurityPort);
        this.tlsPort = Number.isInteger(port) && port > 0 && port < 65536 ? port : TR064_TLS_PORT;
    }

    /**
     * Call an action of a service
     *
     * @param {import('./types').FritzService} service - Service from SERVICES
     * @param {string} action - Name of the action
     * @param {Record<string, string | number>} [args] - Input arguments
     * @param {number} [timeout] - Maximum duration in milliseconds
     * @returns {Promise<Record<string, string>>} Output arguments
     */
    async call(service, action, args = {}, timeout = DEFAULT_TIMEOUT) {
        if (service.auth) {
            await this.prepareTls();
        }
        return this.send(service, action, args, service.auth, timeout);
    }

    /**
     * Send a SOAP request and answer a digest challenge
     *
     * @param {import('./types').FritzService} service - Service
     * @param {string} action - Name of the action
     * @param {Record<string, string | number>} args - Input arguments
     * @param {boolean} auth - Log in
     * @param {number} timeout - Maximum duration in milliseconds
     * @param {string} [host] - Other host in the local network, e.g. a repeater
     * @returns {Promise<Record<string, string>>} Output arguments
     */
    async send(service, action, args, auth, timeout, host = this.host) {
        const parameters = Object.entries(args)
            .map(([name, value]) => `<${name}>${encodeXml(value)}</${name}>`)
            .join('');
        const body =
            '<?xml version="1.0" encoding="utf-8"?>' +
            '<s:Envelope s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/" xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">' +
            `<s:Body><u:${action} xmlns:u="${service.type}">${parameters}</u:${action}></s:Body></s:Envelope>`;

        for (let attempt = 0; ; attempt++) {
            /** @type {Record<string, string>} */
            const headers = {
                'Content-Type': 'text/xml; charset="utf-8"',
                SOAPAction: `${service.type}#${action}`,
            };
            const usedLogin = auth && !!this.challenge;
            if (auth && this.challenge) {
                headers.Authorization = createAuthorization({
                    challenge: this.challenge,
                    user: this.user,
                    password: this.password,
                    method: 'POST',
                    uri: service.path,
                    count: ++this.nonceCount,
                    cnonce: crypto.randomBytes(8).toString('hex'),
                });
            }
            const response = await this.request({
                path: service.path,
                method: 'POST',
                headers,
                body,
                secure: auth && this.useHttps,
                timeout,
                host,
            });
            if (response.status === 401) {
                const hadChallenge = usedLogin;
                this.challenge = auth ? parseChallenge(response.headers['www-authenticate']) : null;
                this.nonceCount = 0;
                // The first answer only delivers the nonce, and an old nonce may have expired. Every further attempt
                // would count as a failed login and lock the user.
                if (this.challenge && attempt === 0) {
                    continue;
                }
                this.challenge = null;
                throw new FritzError(
                    'auth',
                    hadChallenge ? 'Login was rejected' : `Login is required for ${action}`,
                    response.status,
                );
            }
            const values = getLeaves(response.body);
            if (response.status !== 200) {
                if (values.errorCode) {
                    throw new FritzError(
                        'soap',
                        `${action} failed: ${values.errorDescription || 'error'} (${values.errorCode})`,
                        Number(values.errorCode),
                    );
                }
                throw new FritzError('http', `${action} failed with HTTP status ${response.status}`, response.status);
            }
            return values;
        }
    }

    /**
     * Download a file whose address was delivered by the FRITZ!Box. Only the path is used, so the request always goes
     * to the configured box. The address contains a session ID and must not be logged.
     *
     * @param {string} address - Path or URL
     * @param {number} [timeout] - Maximum duration in milliseconds
     * @returns {Promise<string>} Content
     */
    async download(address, timeout = DEFAULT_TIMEOUT) {
        await this.prepareTls();
        let url;
        try {
            url = new URL(address, 'http://fritz.box');
        } catch {
            throw new FritzError('http', 'The FRITZ!Box delivered an invalid address');
        }
        const response = await this.request({ path: url.pathname + url.search, secure: this.useHttps, timeout });
        if (response.status !== 200) {
            throw new FritzError('http', `Download failed with HTTP status ${response.status}`, response.status);
        }
        return response.body;
    }

    /**
     * Read the version of the available firmware from a repeater. The devices deliver it without login, and the
     * password of the FRITZ!Box is never sent to them.
     *
     * @param {string} host - IP address of the device
     * @returns {Promise<string>} Version, empty if there is no update
     */
    async readAvailableVersion(host) {
        const info = await this.send(SERVICES.userInterface, 'GetInfo', {}, false, 10_000, host);
        return info['NewX_AVM-DE_Version'] || '';
    }

    /**
     * Read model and firmware version of a FRITZ! device. This information is available without login.
     *
     * @param {string} [host] - IP address of the device, default is the FRITZ!Box itself
     * @returns {Promise<{model: string, version: string}>} Model and version
     */
    async readDescription(host = this.host) {
        const response = await this.request({ path: '/tr64desc.xml', host, timeout: 10_000 });
        if (response.status !== 200) {
            throw new FritzError('http', `Description failed with HTTP status ${response.status}`, response.status);
        }
        const values = getLeaves(response.body);
        const version = values.Display || (await this.readBoxInfo(host));
        return { model: values.modelName || '', version };
    }

    /**
     * Read the firmware version from the web interface. Some repeaters do not deliver it in their description.
     *
     * @param {string} host - IP address of the device
     * @returns {Promise<string>} Version, empty if it is not available
     */
    async readBoxInfo(host) {
        try {
            const response = await this.request({
                path: '/jason_boxinfo.xml',
                host,
                port: this.webPort,
                timeout: 10_000,
            });
            return response.status === 200 ? getLeaves(response.body)['j:Version'] || '' : '';
        } catch {
            return '';
        }
    }

    /**
     * Abort all running requests
     */
    close() {
        this.closed = true;
        for (const request of this.requests) {
            request.destroy();
        }
        this.requests.clear();
        this.agent.destroy();
    }
}

module.exports = { FritzClient, FritzError, SERVICES, createAuthorization, parseChallenge };
