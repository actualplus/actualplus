'use strict';
// @ts-check

/**
 * @typedef {object} EmailDocument
 * @property {string} subject
 * @property {string} preheader
 * @property {string} html
 * @property {string} text
 */

function createEmailDocument({ subject, preheader, html, text }) {
  const fields = { subject, preheader, html, text };
  for (const [name, value] of Object.entries(fields)) {
    if (typeof value !== 'string' || value.trim() === '') {
      throw new TypeError(`EmailDocument.${name} must be a non-empty string`);
    }
  }
  return Object.freeze(fields);
}

function renderTextDocument({ title, preheader, sections = [], links = [] }) {
  const sectionText = sections
    .filter(section => section.lines && section.lines.length > 0)
    .map(section => [section.heading, ...section.lines].join('\n'));
  const linkText = links.length > 0
    ? ['Links', ...links.map(link => `${link.label}: ${link.url}`)].join('\n')
    : '';
  return [title, preheader, ...sectionText, linkText].filter(Boolean).join('\n\n');
}

module.exports = { createEmailDocument, renderTextDocument };
