![Logo](admin/fritz-local.svg)
# ioBroker.fritz-local

[![NPM version](https://img.shields.io/npm/v/iobroker.fritz-local.svg)](https://www.npmjs.com/package/iobroker.fritz-local)
[![Downloads](https://img.shields.io/npm/dm/iobroker.fritz-local.svg)](https://www.npmjs.com/package/iobroker.fritz-local)
![Number of Installations](https://iobroker.live/badges/fritz-local-installed.svg)
![Current version in stable repository](https://iobroker.live/badges/fritz-local-stable.svg)

[![NPM](https://nodei.co/npm/iobroker.fritz-local.png?downloads=true)](https://nodei.co/npm/iobroker.fritz-local/)

**Tests:** ![Test and Release](https://github.com/BeSiRe1/ioBroker.fritz-local/workflows/Test%20and%20Release/badge.svg)

## FRITZ!Box local

[Documentation in German](docs/de/README.md)

Monitors and controls a [FRITZ!Box](https://fritz.com/) and the repeaters of its mesh in the local network. No cloud is used.

- **Internet connection:** status, duration, public addresses, data rates and transferred data
- **Network devices:** connection state and addresses, internet access can be blocked
- **Presence:** persons are detected by their phones, VPN connections are recognized
- **Phone calls:** ringing, number and name of the caller from the phone book
- **Firmware:** daily check for the FRITZ!Box and all mesh devices, installation by button

All requests are sent one after another. Only the mesh list is loaded in the background, because the FRITZ!Box may need a long time for it. If the FRITZ!Box does not answer, the pauses between the attempts become longer. A communication error never sets a person to absent.

## Requirements

- FRITZ!Box with a current FRITZ!OS
- ioBroker with js-controller 6.0.11 or newer, admin 7.6.20 or newer and Node.js 22 or newer

## Preparation of the FRITZ!Box

1. Create an own user under *System > FRITZ!Box Users*. The user needs the rights for the FRITZ!Box settings and for voice messages, fax messages and the call list.
2. Allow access for applications under *Home Network > Network > Network Settings*.
3. Allow the transmission of status information over UPnP at the same place. Without it, there are no data rates and counters.
4. For phone calls dial `#96*5*` once on a phone which is connected to the FRITZ!Box. `#96*4*` disables the call monitor again.

Users and passwords of repeaters are not necessary.

## Configuration

| Setting | Description |
| --- | --- |
| Address, user name, password | Login of the FRITZ!Box. If the first login is rejected, there are no further attempts until the instance is restarted, so the user is not locked. |
| Encrypted connection | Uses HTTPS for all requests which need the login. The certificate of the FRITZ!Box is self-signed and is not verified. |
| Query intervals | Internet connection from 5 seconds, persons from 30 seconds, all network devices from 60 seconds |
| Delete devices | Deletes the objects of devices which are missing in ten consecutive device lists |
| Persons | Name of the person and MAC address, IP address or name of the phone. The random MAC address of the phone must be disabled for the home network. |
| Time of the firmware check | The check runs once a day at this time. Automatic requests at other times do not take place. |

## States

| State | Description |
| --- | --- |
| `internet.*` | Internet connection, `refresh` reads the values immediately |
| `devices.<name>.*` | Network devices, `internetBlocked` can be written. `connectedTo` is the name of the FRITZ!Box or repeater to which the device is connected, it is updated every 5 minutes. It is `LAN` if a device is connected by cable and the FRITZ!Box does not know where. |
| `presence.<name>.present` | Phone is connected to the home network |
| `presence.<name>.vpn` | Phone is connected by VPN. This does not count as presence. |
| `calls.ringing`, `calls.callerNumber`, `calls.callerName` | Incoming call. The name is empty if the number is not in the phone book. |
| `calls.status` | `ring`, `call`, `connect` or `end` |
| `router.*` | FRITZ!Box with installed and available firmware, `update` starts the installation |
| `mesh.<name>.*` | Repeaters and other FRITZ! devices, `update` starts the installation. `availableVersion` is empty if there is no update. |
| `firmware.check` | Checks for firmware updates immediately |

The IDs of network devices and repeaters are their names in the FRITZ!Box. Entries with the same name are combined to one device, which is connected if one of the entries is connected. A device is recognized by its MAC address, so it keeps its ID when it is renamed in the FRITZ!Box and only the shown name changes. To use the new name as ID, delete the device in the object tree, it is created again with the next update. If name and MAC address change at the same time, it is a new device.

The devices restart while a firmware update is being installed. The network is not available during this time.

## Trademarks

This is a private project and is neither affiliated with nor supported by FRITZ! GmbH (formerly AVM). FRITZ!, FRITZ!Box and FRITZ!Repeater are trademarks of their owner.

## Changelog
<!--
    Placeholder for the next version (at the beginning of the line):
    ### **WORK IN PROGRESS**
-->

### **WORK IN PROGRESS**
* (BeSiRe1) Added the FRITZ!Box or repeater to which a device is connected
* (BeSiRe1) `LAN` is shown for devices which are connected by cable at an unknown position
* (BeSiRe1) Devices keep their IDs when they are renamed in the FRITZ!Box
* (BeSiRe1) Added the available firmware version of the repeaters
* (BeSiRe1) The names of the devices and repeaters are used as IDs, entries with the same name are combined
* (BeSiRe1) The folder `hosts` was renamed to `devices`
* (BeSiRe1) Firmware versions are shown in the short form and are read from all repeaters
* (BeSiRe1) Added a documentation in German
* (BeSiRe1) initial release

## License
MIT License

Copyright (c) 2026 BeSiRe1 <68693624+BeSiRe1@users.noreply.github.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.