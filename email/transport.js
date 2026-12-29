'use strict';
// @ts-check
const { log }            = require('../lib/utils.js');
const { createTransport } = require('nodemailer');
const { getTheme, createRenderers, FS, LH } = require('./theme.js');
const { createEmailDocument } = require('./document.js');
const { escapeHtml } = require('../lib/localized-template.js');

// ─── ENVIO SMTP (compartilhado) ──────────────────────────────────────────────

function _buildMailOptions(emailConfig, document) {
  const emailDocument = createEmailDocument(document);

  return {
    from: emailConfig.from,
    to: emailConfig.to,
    subject: emailDocument.subject,
    text: emailDocument.text,
    html: emailDocument.html,
    attachDataUrls: true,
  };
}

// A porta decide o TLS, e não existe combinação que mande em claro: a 465 abre
// já em TLS; qualquer outra exige STARTTLS. O STARTTLS padrão do nodemailer é
// oportunista — sem o anúncio no EHLO, que qualquer um no caminho pode apagar,
// o AUTH sairia em texto claro —, daí o `requireTLS`.
function _transportOptions(emailConfig) {
  return {
    host: emailConfig.smtpHost,
    port: emailConfig.smtpPort,
    secure: emailConfig.smtpPort === 465,
    requireTLS: true,
    auth: {
      user: emailConfig.smtpUser,
      pass: emailConfig.smtpPass,
    },
  };
}

// Espera antes de cada nova tentativa. Curta: o tick segura a trava do orçamento.
const RETRY_WAITS_MS = [5_000, 20_000];

// Só repete o que comprovadamente não foi aceito: resposta 4xx do servidor, ou
// falha de DNS/conexão. O nodemailer marca toda queda de socket como `CONN`,
// inclusive no meio da transmissão, e o tempo esgotado também: sem resposta do
// servidor e sem a chamada `connect`/`getaddrinfo`, a mensagem pode ter sido
// aceita e repetir a mandaria em dobro.
function _isSafeToRetry(error) {
  if (error.code === 'EAUTH') return false;
  if (error.responseCode) return error.responseCode >= 400 && error.responseCode < 500;
  return error.code === 'EDNS' || error.syscall === 'connect' || error.syscall === 'getaddrinfo';
}

/** Código SMTP ou de rede, sem a resposta do servidor (que pode trazer endereços). */
function _failureCode(error) {
  return String(error.responseCode || error.code || '');
}

async function _deliver(transporter, mailOptions) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await transporter.sendMail(mailOptions);
    } catch (e) {
      const wait = RETRY_WAITS_MS[attempt];
      if (wait === undefined || !_isSafeToRetry(e)) throw e;
      log(`  ⏳ Email não aceito (código ${_failureCode(e)}); nova tentativa em ${wait / 1000} s.`);
      await new Promise(resolve => setTimeout(resolve, wait));
    }
  }
}

async function send(emailConfig, document) {
  // Demo: sem SMTP e sem e-mail — a barreira fica antes de abrir o transporte.
  require('../lib/demo.js').assertAvailable('email');
  const transporter = createTransport(_transportOptions(emailConfig));

  const mailOptions = _buildMailOptions(emailConfig, document);

  try {
    await _deliver(transporter, mailOptions);
    log('  ✅ Email enviado.');
  } catch (e) {
    const error = /** @type {any} */ (e);
    log(`  ⚠️  Email falhou: ${error.message}`);
    error.emailFailureCode = _failureCode(error);
    throw error;
  }
}

// Alerta simples (notify.js → erros AB). O `body` é texto puro, com mensagens de
// erro e nomes de fora: entra escapado num wrapper mínimo (header + corpo no tema
// + footer), coerente com os relatórios.
async function sendPlainEmail(emailConfig, { subject, body }) {
  require('../lib/demo.js').assertAvailable('email');
  const theme = getTheme();
  const r = createRenderers(theme);
  const html = r.renderEmailWrapper({
    title: subject,
    blocks: [
      r.renderCompactHeader({ kicker: 'Alerta' }),
      r.card(`<div style="color:${theme.text.secondary};font-size:${FS.body}px;line-height:${LH.relaxed}">${escapeHtml(body)}</div>`),
      r.renderFooter(),
    ],
  });
  await send(emailConfig, createEmailDocument({
    subject,
    preheader: subject,
    html,
    text: body,
  }));
}

module.exports = { send, sendPlainEmail, _buildMailOptions, _transportOptions, _isSafeToRetry };
