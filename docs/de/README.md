![Logo](../../admin/fritz-local.svg)

# ioBroker.fritz-local

[English](../../README.md)

Überwacht und steuert eine [FRITZ!Box](https://fritz.com/) und die Repeater ihres Mesh im Heimnetz, ganz ohne Cloud.

- **Internetverbindung:** Status, Dauer, öffentliche Adressen, Datenraten und Datenmengen
- **Netzwerkgeräte:** Online-Status und Adressen, der Internetzugang lässt sich sperren
- **Anwesenheit:** Personen werden über ihr Handy erkannt, VPN-Verbindungen werden unterschieden
- **Anrufe:** Klingeln, Nummer und Name des Anrufers aus dem Telefonbuch
- **Firmware:** tägliche Prüfung für die FRITZ!Box und alle Mesh-Geräte, Installation per Knopf

Alle Abfragen laufen nacheinander. Nur die Mesh-Übersicht wird im Hintergrund geladen, weil die FRITZ!Box dafür lange brauchen kann. Antwortet die FRITZ!Box nicht, werden die Pausen zwischen den Versuchen länger. Ein Verbindungsfehler setzt nie eine Person auf abwesend.

## Voraussetzungen

- FRITZ!Box mit aktuellem FRITZ!OS
- ioBroker mit js-controller ab 6.0.11, Admin ab 7.6.20 und Node.js ab 22

## FRITZ!Box vorbereiten

1. Unter *System > FRITZ!Box-Benutzer* einen eigenen Benutzer anlegen. Er braucht die Rechte für die FRITZ!Box-Einstellungen sowie für Sprachnachrichten, Faxnachrichten und Anrufliste.
2. Unter *Heimnetz > Netzwerk > Netzwerkeinstellungen* den Zugriff für Anwendungen erlauben.
3. An derselben Stelle die Übertragung von Statusinformationen über UPnP erlauben. Ohne sie gibt es keine Datenraten und Datenmengen.
4. Für Anrufe einmal `#96*5*` an einem Telefon wählen, das mit der FRITZ!Box verbunden ist. `#96*4*` schaltet den Anrufmonitor wieder aus.

Benutzer und Passwörter der Repeater sind nicht nötig.

## Einstellungen

| Einstellung | Beschreibung |
| --- | --- |
| Adresse, Benutzername, Passwort | Anmeldung an der FRITZ!Box. Wird die erste Anmeldung abgelehnt, folgt bis zum Neustart der Instanz kein weiterer Versuch, damit der Benutzer nicht gesperrt wird. |
| Verschlüsselte Verbindung | Nutzt HTTPS für alle Abfragen mit Anmeldung. Das Zertifikat der FRITZ!Box ist selbst signiert und wird nicht geprüft. |
| Abfrageintervalle | Internetverbindung ab 5 Sekunden, Personen ab 30 Sekunden, alle Netzwerkgeräte ab 60 Sekunden |
| Geräte löschen | Löscht die Objekte von Geräten, die in zehn Gerätelisten hintereinander fehlen |
| Personen | Name der Person sowie MAC-Adresse, IP-Adresse oder Name des Handys. Die zufällige MAC-Adresse des Handys muss für das Heimnetz ausgeschaltet sein. |
| Uhrzeit der Firmwareprüfung | Die Prüfung läuft einmal täglich zu dieser Zeit. Zu anderen Zeiten wird nicht automatisch geprüft. |

## Datenpunkte

| Datenpunkt | Beschreibung |
| --- | --- |
| `internet.*` | Internetverbindung, `refresh` liest die Werte sofort neu |
| `devices.<Name>.*` | Netzwerkgeräte, `internetBlocked` ist beschreibbar. `connectedTo` ist der Name der FRITZ!Box oder des Repeaters, mit dem das Gerät verbunden ist, und wird alle 5 Minuten aktualisiert. Hängt ein Gerät am Netzwerkkabel und die FRITZ!Box kennt die Stelle nicht, steht dort `LAN`. |
| `presence.<Name>.present` | Handy ist mit dem Heimnetz verbunden |
| `presence.<Name>.vpn` | Handy ist über VPN verbunden. Das zählt nicht als anwesend. |
| `calls.ringing`, `calls.callerNumber`, `calls.callerName` | Eingehender Anruf. Der Name ist leer, wenn die Nummer nicht im Telefonbuch steht. |
| `calls.status` | `ring` (klingelt), `call` (wählt), `connect` (Gespräch) oder `end` (beendet) |
| `router.*` | FRITZ!Box mit installierter und verfügbarer Firmware, `update` startet die Installation |
| `mesh.<Name>.*` | Repeater und andere FRITZ!-Geräte, `update` startet die Installation. Die Nummer der verfügbaren Version gibt es für diese Geräte nicht. |
| `firmware.check` | Sucht sofort nach Firmware-Updates |

Die IDs der Netzwerkgeräte und Repeater sind ihre Namen in der FRITZ!Box. Einträge mit gleichem Namen werden zu einem Gerät zusammengefasst, das verbunden ist, sobald einer der Einträge verbunden ist. Ein Gerät wird an seiner MAC-Adresse erkannt. Es behält deshalb seine ID, wenn es in der FRITZ!Box umbenannt wird, nur der angezeigte Name ändert sich. Soll der neue Name auch die ID werden, das Gerät im Objektbaum löschen, es wird bei der nächsten Aktualisierung neu angelegt. Ändern sich Name und MAC-Adresse gleichzeitig, gilt es als neues Gerät.

Während einer Firmware-Installation starten die Geräte neu. Das Netzwerk ist in dieser Zeit nicht verfügbar.

## Marken

Dies ist ein privates Projekt ohne Verbindung zur FRITZ! GmbH (früher AVM). FRITZ!, FRITZ!Box und FRITZ!Repeater sind Marken ihres Inhabers.
