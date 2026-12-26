/** Fixed properties of a state */
export interface StateDefinition {
    /** Key of the translated name */
    name: string;
    /** Data type */
    type: 'boolean' | 'number' | 'string';
    /** Role of the state */
    role: string;
    /** Unit */
    unit?: string;
    /** State can be read, default is true */
    read?: boolean;
    /** State can be written, default is false */
    write?: boolean;
}

/** Device in the network */
export interface Host {
    /** Stable ID for the object tree */
    key: string;
    /** MAC address in upper case */
    mac: string;
    /** IP address */
    ip: string;
    /** Name of the device in the FRITZ!Box */
    name: string;
    /** Device is connected */
    active: boolean;
    /** Device is connected to the guest network */
    guest: boolean;
    /** Entry belongs to a VPN connection */
    vpn: boolean;
    /** Internet access is blocked, null if unknown */
    blocked: boolean | null;
    /** e.g. "802.11" or "Ethernet" */
    connectionType: string;
    /** Connection speed in Mbit/s */
    speed: number;
    /** Model of FRITZ! devices */
    model: string;
    /** Device is a FRITZ! device which can be part of the mesh */
    meshable: boolean;
    /** A firmware update is available */
    updateAvailable: boolean;
    /** Further entries with the same name, e.g. other network adapters of the device */
    others: Host[];
}

/** Connection between two devices of the mesh list */
export interface MeshLink {
    /** e.g. "CONNECTED" */
    state: string;
    /** Device which is closer to the FRITZ!Box */
    node_1_uid: string;
    /** Connected device */
    node_2_uid: string;
    /** Time of the last connection in seconds */
    last_connected?: number;
}

/** FRITZ! device to which a device is connected */
export interface MeshConnection {
    /** Name in the mesh list */
    name: string;
    /** MAC addresses */
    addresses: string[];
}

/** Device of the mesh list */
export interface MeshNode {
    /** ID of the device in the mesh list */
    uid: string;
    /** Name */
    device_name?: string;
    /** One or more MAC addresses */
    device_mac_address?: string;
    /** Device is a FRITZ! device which is part of the mesh */
    is_meshed?: boolean;
    /** e.g. "master" */
    mesh_role?: string;
    /** Network interfaces */
    node_interfaces?: { mac_address?: string; node_links?: MeshLink[] }[];
}

/** Service of the FRITZ!Box */
export interface FritzService {
    /** URN of the service */
    type: string;
    /** Control URL */
    path: string;
    /** Service needs a login */
    auth: boolean;
}

/** Event of the call monitor */
export interface CallEvent {
    /** Kind of the event */
    type: 'ring' | 'call' | 'connect' | 'end';
    /** Connection ID, unique for all simultaneous calls */
    id: string;
    /** Number of the caller */
    caller?: string;
    /** Called number */
    called?: string;
    /** Duration of the call in seconds */
    duration?: number;
}

/** Job which is repeated after every run */
export interface Loop {
    /** Interval in milliseconds, 0 to run only until the first success */
    interval: number;
    /** Function to execute */
    run: () => Promise<void>;
    /** Timer of the next run */
    timer: ioBroker.Timeout | undefined;
    /** Number of failed runs since the last success */
    fails: number;
    /** Function is waiting or being executed */
    running: boolean;
}

/** Configured person */
export interface Person {
    /** ID in the object tree */
    id: string;
    /** Name */
    name: string;
    /** MAC address, IP address or name of the device */
    device: string;
    /** Last known presence, null if unknown */
    present: boolean | null;
    /** Device is unknown and the user was informed */
    warned: boolean;
}

/** Job of the queue */
export interface Job {
    /** Name of the job */
    key: string;
    /** Function to execute */
    run: () => Promise<any>;
    /** Report the result */
    resolve: (value: any) => void;
    /** Report an error */
    reject: (error: Error) => void;
    /** Result of the job */
    promise: Promise<any>;
}
