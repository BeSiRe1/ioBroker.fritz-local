'use strict';

/** @type {Record<string, string>} */
const ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };

/**
 * Decode the XML entities of a text node
 *
 * @param {string} text - Raw text of an XML element
 * @returns {string} Decoded text
 */
function decodeXml(text) {
    const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(text);
    if (cdata) {
        return cdata[1];
    }
    return text.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|quot|apos|amp);/gi, (match, entity) => {
        if (entity[0] !== '#') {
            return ENTITIES[entity.toLowerCase()];
        }
        const code = /^#x/i.test(entity) ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    });
}

/**
 * Encode a value for the use inside of an XML element
 *
 * @param {string | number | boolean} value - Value to encode
 * @returns {string} Encoded text
 */
function encodeXml(value) {
    return String(value).replace(
        /[<>&"']/g,
        char => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[char] || char,
    );
}

/**
 * Get the inner XML of all elements with the given name
 *
 * @param {string} xml - XML document
 * @param {string} name - Element name
 * @returns {string[]} Inner XML of the elements
 */
function getElements(xml, name) {
    const expression = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'g');
    return Array.from(xml.matchAll(expression), match => match[1]);
}

/**
 * Read all elements which contain only text into an object. If a name occurs more than once, the first one wins.
 *
 * @param {string} xml - XML document
 * @returns {Record<string, string>} Element names and their decoded texts
 */
function getLeaves(xml) {
    /** @type {Record<string, string>} */
    const result = {};
    const expression = /<([\w:.-]+)(?:\s[^>]*?)?(?:\/>|>((?:<!\[CDATA\[[\s\S]*?\]\]>|[^<])*)<\/\1>)/g;
    for (const match of xml.matchAll(expression)) {
        if (!Object.hasOwn(result, match[1])) {
            result[match[1]] = decodeXml(match[2] || '').trim();
        }
    }
    return result;
}

module.exports = { decodeXml, encodeXml, getElements, getLeaves };
