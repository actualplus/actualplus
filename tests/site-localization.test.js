'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SITE = path.join(ROOT, 'site');
const HAS_SITE = fs.existsSync(SITE);
const SEM_SITE = 'site ausente nesta cópia';
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
/** Pula o teste quando a cópia não traz site/; true se pulou. */
const semSite = t => {
  if (HAS_SITE) return false;
  t.skip(SEM_SITE);
  return true;
};

const PAGES = [
  { file: 'site/index.html', lang: 'pt-BR', canonical: 'https://actualpl.us/', locale: 'pt_BR', other: 'en_US', shots: 'assets/shots/' },
  { file: 'site/en/index.html', lang: 'en', canonical: 'https://actualpl.us/en/', locale: 'en_US', other: 'pt_BR', shots: '/assets/shots/en/' },
];

for (const page of PAGES) test(`site ${page.lang}: canonical, hreflang and Open Graph alternates`, (t) => {
  if (semSite(t)) return;
  const html = read(page.file);
  assert.match(html, new RegExp(`<html lang="${page.lang}">`));
  assert.match(html, new RegExp(`<link rel="canonical" href="${page.canonical.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}">`));
  assert.match(html, /<link rel="alternate" hreflang="pt-BR" href="https:\/\/actualpl\.us\/">/);
  assert.match(html, /<link rel="alternate" hreflang="en" href="https:\/\/actualpl\.us\/en\/">/);
  assert.match(html, /<link rel="alternate" hreflang="x-default" href="https:\/\/actualpl\.us\/en\/">/);
  assert.match(html, new RegExp(`<meta property="og:locale" content="${page.locale}">`));
  assert.match(html, new RegExp(`<meta property="og:locale:alternate" content="${page.other}">`));
  assert.match(html, new RegExp(`"inLanguage":"${page.lang}"`));
});

test('site: each language links to the equivalent page and does not reuse the other language screenshots', (t) => {
  if (semSite(t)) return;
  const pt = read('site/index.html');
  const en = read('site/en/index.html');
  assert.match(pt, /class="lang-link" href="\/en\/" hreflang="en" lang="en">EN<\/a>/);
  assert.match(pt, /class="lang-link" href="\/en\/" hreflang="en" lang="en">English<\/a>/);
  assert.match(en, /class="lang-link" href="\/" hreflang="pt-BR" lang="pt-BR">PT<\/a>/);
  assert.match(en, /class="lang-link" href="\/" hreflang="pt-BR" lang="pt-BR">Português \(Brasil\)<\/a>/);
  // Every screenshot on the English page lives under /assets/shots/en/.
  const shots = [...en.matchAll(/(?:src|srcset|data-shot)="([^"]*assets\/shots\/[^"]+)"/g)].map(m => m[1].split(/\s+/)[0]);
  assert.ok(shots.length >= 6, `English page references ${shots.length} screenshots`);
  for (const shot of shots) assert.match(shot, /^\/assets\/shots\/en\//, `${shot} is not the English capture`);
  const ptShots = [...pt.matchAll(/(?:src|srcset)="([^"]*assets\/shots\/[^"]+)"/g)].map(m => m[1].split(/\s+/)[0]);
  for (const shot of ptShots) assert.match(shot, /^assets\/shots\/[^/]+$/, `${shot} is not the Portuguese capture`);
});

test('site: FAQ shown on the page matches the structured data', (t) => {
  if (semSite(t)) return;
  for (const { file } of PAGES) {
    const html = read(file);
    const faq = [...html.matchAll(/<script type="application\/ld\+json">\s*([\s\S]*?)<\/script>/g)]
      .map(match => JSON.parse(match[1])).find(data => data['@type'] === 'FAQPage');
    const shown = [...html.matchAll(/<details><summary>(.*?)<\/summary>(.*?)<\/details>/g)]
      .map(match => [match[1], match[2].replace(/<\/?(?:p|ul|li)>/g, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()]);
    assert.ok(shown.length > 0, `${file} has no FAQ`);
    assert.deepEqual(faq.mainEntity.map(item => [item.name, item.acceptedAnswer.text]), shown);
  }
});

test('site: both languages count visits with the same Cloudflare token and say so in the footer', (t) => {
  if (semSite(t)) return;
  const tokens = PAGES.map(({ file }) => {
    const html = read(file);
    assert.match(html.match(/<footer[\s\S]*?<\/footer>/)[0], /Cloudflare Web Analytics/, `${file}: visitors are not told`);
    const beacons = [...html.matchAll(/<script type="module" src="https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js" data-cf-beacon='([^']+)'><\/script>/g)];
    assert.equal(beacons.length, 1, `${file}: expected one beacon`);
    const { token } = JSON.parse(beacons[0][1]);
    assert.match(token, /^[0-9a-f]{32}$/, `${file}: invalid token`);
    return token;
  });
  assert.equal(tokens[0], tokens[1]);
});

test('site: the FAQ promises no more connector tools than the catalog publishes', (t) => {
  if (semSite(t)) return;
  const { TOOLS } = require('../daemon/mcp-tools.js');
  for (const { file } of PAGES) {
    const promised = Number(read(file).match(/(?:mais de|More than) (\d+) (?:ferramentas|lookup tools)/)[1]);
    assert.ok(TOOLS.length > promised, `${file}: ${promised} promised, ${TOOLS.length} published`);
  }
  assert.ok(TOOLS.every(tool => tool.annotations.readOnlyHint === true), 'the FAQ says every tool is read-only');
});

test('site: both languages have the same sections and keep previously published anchors', (t) => {
  if (semSite(t)) return;
  const ids = PAGES.map(({ file }) => [...read(file).matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
  assert.deepEqual(ids[0], ids[1]);
  assert.equal(new Set(ids[0]).size, ids[0].length, 'duplicate id');
  for (const id of ['mcp', 'novidades', 'fluxo', 'compras', 'pergunte', 'iphone', 'ipad', 'experiencia',
    'sistema', 'open-finance', 'aparelhos', 'faq', 'demo', 'demo-guide']) assert.ok(ids[0].includes(id), `missing #${id}`);
});

test('site: every English capture referenced by the page exists', (t) => {
  if (semSite(t)) return;
  const en = read('site/en/index.html');
  const shots = new Set([...en.matchAll(/(?:src|srcset|data-shot)="([^"]*assets\/shots\/[^"]+)"/g)]
    .map(m => m[1].split(/\s+/)[0]));
  for (const shot of shots) {
    assert.ok(fs.existsSync(path.join(SITE, shot.replace(/^\//, ''))), `missing ${shot}`);
  }
});

test('every English capture referenced by the README exists', () => {
  const readme = read('README.en.md');
  for (const match of readme.matchAll(/assets\/screenshots\/en\/([\w.-]+\.png)/g)) {
    assert.ok(fs.existsSync(path.join(ROOT, 'assets', 'screenshots', 'en', match[1])),
      `missing assets/screenshots/en/${match[1]}`);
  }
});

test('sitemap lists both languages with reciprocal alternates', (t) => {
  if (semSite(t)) return;
  const xml = read('site/sitemap.xml');
  assert.match(xml, /xmlns:xhtml="http:\/\/www\.w3\.org\/1999\/xhtml"/);
  assert.match(xml, /<loc>https:\/\/actualpl\.us\/<\/loc>/);
  assert.match(xml, /<loc>https:\/\/actualpl\.us\/en\/<\/loc>/);
  assert.equal((xml.match(/hreflang="pt-BR"/g) || []).length, 2);
  assert.equal((xml.match(/hreflang="en"/g) || []).length, 2);
  assert.equal((xml.match(/hreflang="x-default"/g) || []).length, 2);
});

test('404 page carries both languages and switches by the explicit URL', (t) => {
  if (semSite(t)) return;
  const html = read('site/404.html');
  assert.match(html, /data-pt="Página não encontrada\." data-en="Page not found\."/);
  assert.match(html, /data-pt="← Voltar ao início" data-en="← Back to the home page"/);
  assert.match(html, /path\.indexOf\('\/en\/'\) === 0/);
  assert.doesNotMatch(html, /navigator\.language/);
  assert.match(html, /document\.documentElement\.lang = 'en'/);
});

test('English documentation exists, is linked to the Portuguese originals and uses English screenshots', () => {
  const readme = read('README.en.md');
  assert.match(readme, /\[Português\]\(README\.md\)/);
  assert.match(readme, /assets\/screenshots\/en\//);
  assert.doesNotMatch(readme, /assets\/screenshots\/(?!en\/)[a-z-]+\.png/);
  assert.match(read('README.md'), /\[English\]\(README\.en\.md\)/);

  const setup = read('SETUP.en.md');
  assert.match(setup, /\[Português\]\(SETUP\.md\)/);
  assert.match(setup, /\[PARAMETERS\.en\.md\]\(PARAMETERS\.en\.md\)/);
  assert.match(read('SETUP.md'), /\[English\]\(SETUP\.en\.md\)/);

  const parameters = read('PARAMETERS.en.md');
  assert.match(parameters, /^# Actual\+ parameters/m);
  assert.match(parameters, /\*\*Money is always in CENTS\*\*/);
  assert.doesNotMatch(parameters, /schema\.(?:fields|sections|tabs)\./);
});
