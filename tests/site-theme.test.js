'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

// site/site.css copia manualmente a paleta de web/app.css (comentário no topo
// do arquivo admite isso). Diferente de email/theme.js — que tem cobertura em
// tests/email-theme.test.js — essa cópia não tinha nenhum teste de drift.
// Extrai todo par --token: #hex do :root de site.css e confere contra o mesmo
// token em web/app.css, para pegar automaticamente qualquer cor nova copiada
// no futuro (não exige listar os tokens manualmente).
test('site/site.css: paleta :root é idêntica aos tokens equivalentes em web/app.css', (t) => {
  const siteCssPath = path.join(__dirname, '..', 'site', 'site.css');
  if (!fs.existsSync(siteCssPath)) {
    t.skip('site ausente nesta cópia');
    return;
  }
  const siteCss = fs.readFileSync(siteCssPath, 'utf8');
  const appCss = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.css'), 'utf8');

  const siteRoot = siteCss.match(/:root\s*{([^}]*)}/s)[1];
  const tokens = [...siteRoot.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)];
  assert.ok(tokens.length > 10, 'deve encontrar tokens de cor em site.css :root');

  for (const [, name, value] of tokens) {
    const m = appCss.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`));
    assert.ok(m, `--${name} (site.css) não existe em web/app.css — cor órfã ou renomeada`);
    assert.equal(
      value.toLowerCase(),
      m[1].toLowerCase(),
      `--${name} diverge: site.css=${value} vs web/app.css=${m[1]}`
    );
  }
});
