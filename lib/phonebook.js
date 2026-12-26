'use strict';

const { getElements, getLeaves } = require('./xml');

/**
 * Finds the names of phone numbers
 */
class Phonebook {
    /**
     * @param {object} [options] - Options
     * @param {string} [options.countryCode] - Country code without prefix, e.g. "49"
     * @param {string} [options.areaCode] - Area code without prefix, e.g. "30"
     */
    constructor({ countryCode = '', areaCode = '' } = {}) {
        this.countryCode = countryCode.replace(/\D/g, '').replace(/^0+/, '');
        this.areaCode = areaCode.replace(/\D/g, '').replace(/^0+/, '');
        /** @type {Map<string, string>} */
        this.names = new Map();
    }

    /**
     * Bring a number to the form with country code, so different notations of the same number are equal
     *
     * @param {string} number - Phone number in any notation
     * @returns {string} Normalized number
     */
    normalize(number) {
        let digits = number
            .trim()
            .replace(/\(0\)/g, '')
            .replace(/^\+/, '00')
            .replace(/[^\d*#]/g, '');
        if (!digits || /^[*#]/.test(digits)) {
            return digits;
        }
        if (digits.startsWith('00')) {
            return digits;
        }
        if (!digits.startsWith('0')) {
            // Internal and very short numbers have no area code
            if (!this.areaCode || digits.length < 4) {
                return digits;
            }
            digits = `0${this.areaCode}${digits}`;
        }
        return this.countryCode ? `00${this.countryCode}${digits.slice(1)}` : digits;
    }

    /**
     * Add all contacts of a phone book
     *
     * @param {string} xml - Phone book as delivered by the FRITZ!Box
     */
    addXml(xml) {
        for (const contact of getElements(xml, 'contact')) {
            const name = getLeaves(contact).realName;
            if (!name) {
                continue;
            }
            for (const number of getElements(contact, 'number')) {
                const key = this.normalize(number);
                if (key && !this.names.has(key)) {
                    this.names.set(key, name);
                }
            }
        }
    }

    /**
     * Find the name of a number
     *
     * @param {string} number - Phone number
     * @returns {string} Name or an empty string
     */
    find(number) {
        return this.names.get(this.normalize(number)) || '';
    }
}

module.exports = { Phonebook };
