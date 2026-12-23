// @ts-check
'use strict';
// HTML fresco escolhe o idioma; shell armazenado usa somente o espelho confirmado.
(function () {
  const root = /** @type {any} */ (globalThis);
  if (!root.ActualLocaleResources) throw new Error('Locale resources are missing from the application shell');
  const html = document.documentElement;
  let locale = html.lang;
  if (html.hasAttribute && html.hasAttribute('data-cached-shell')) {
    let remembered;
    try { remembered = localStorage.getItem('actualplus.locale'); } catch {}
    const confirmed = root.ActualConfirmedLocale || remembered;
    if (confirmed === 'en' || confirmed === 'pt-BR') locale = confirmed;
  }
  if (root.ActualConfirmedLocale === 'en' || root.ActualConfirmedLocale === 'pt-BR') locale = root.ActualConfirmedLocale;
  // O asset TARS só existe quando o modo está ligado; sem ele, catálogo normal.
  const tars = root.ActualLocaleTarsResources || null;
  const context = root.ActualI18n.createLocaleContext(locale, root.ActualLocaleResources, tars);
  root.Locale = Object.freeze({ ...context, fmt: root.Fmt.createForLocale(context), remember, pageHtml });
  if (locale !== html.lang) restoreShell();

  // Mesmo contrato/escape do renderer Node. O template vem do repositório,
  // não do orçamento; nunca interpolar de novo valores externos já resolvidos.
  function templateHtml(source) {
    return source.replace(/\{\{([a-zA-Z][\w.:-]*)\}\}/g, (_match, key) =>
      escapeHtml(key === 'locale' ? context.locale : context.t(key)));
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character]);
  }

  function pageHtml(page) {
    if (typeof page.template === 'string') return relocalizeHtml(templateHtml(page.template));
    // Respostas de versões anteriores nasceram em português. Não apresentar
    // seu HTML como inglês, mas manter o registro para a próxima revalidação.
    if ((page.locale || 'pt-BR') !== context.locale) throw new Error('OFFLINE_LOCALE_MISMATCH');
    return relocalizeHtml(page.html);
  }

  /** Relocaliza os nós `data-locale*` de um HTML já renderizado. O template
   * cacheado da página Mais é neutro hoje, mas uma cópia gravada antes desta
   * versão ainda traz os rótulos do idioma antigo; `pageHtml` precisa corrigi-la
   * sem esperar a revalidação em background. */
  function relocalizeHtml(source) {
    if (typeof source !== 'string') return source;
    if (typeof document.createElement !== 'function') return source;
    const template = document.createElement('template');
    template.innerHTML = source;
    applyLocaleAttributes(template.content);
    return template.innerHTML;
  }

  /** @param {ParentNode} root */
  function applyLocaleAttributes(root) {
    root.querySelectorAll('[data-locale]').forEach(element => {
      element.textContent = context.t(element.getAttribute('data-locale'));
    });
    const targets = { text: null, title: 'title', 'aria-label': 'aria-label', content: 'content',
      placeholder: 'placeholder', tooltip: 'data-tooltip' };
    for (const [suffix, attribute] of Object.entries(targets)) {
      root.querySelectorAll('[data-locale-' + suffix + ']').forEach(element => {
        const key = element.getAttribute('data-locale-' + suffix);
        if (suffix === 'text') element.textContent = context.t(key);
        else element.setAttribute(attribute, context.t(key));
      });
    }
  }

  function restoreShell() {
    html.lang = locale;
    const manifest = document.querySelector('link[rel="manifest"]');
    if (manifest) manifest.setAttribute('href', '/static/manifest.json?locale=' + context.locale);
    const source = /** @type {HTMLTemplateElement|null} */ (document.getElementById('locale-page-source'));
    const content = document.getElementById('page-content');
    if (source && content) content.innerHTML = relocalizeHtml(templateHtml(source.content.textContent));
    applyLocaleAttributes(document);
    const key = location.pathname.replace(/^\//, '').split('/')[0] || 'dashboard';
    if (root.ActualLocaleResources.en?.navigation?.pages
        && Object.hasOwn(root.ActualLocaleResources.en.navigation.pages, key)) {
      const title = context.t('navigation:pages.' + key);
      document.title = 'Actual+ — ' + title;
      const heading = document.querySelector('.db-page-title');
      if (heading) heading.textContent = title;
    }
  }

  // Espelho para o bootstrap offline; o servidor continua sendo a autoridade.
  // Chamado só com preferência confirmada pelo GET ou após um PUT bem-sucedido.
  function remember(locale) {
    if (locale !== 'en' && locale !== 'pt-BR') return;
    try { localStorage.setItem('actualplus.locale', locale); } catch {}
  }
})();
