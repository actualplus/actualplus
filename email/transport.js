'use strict';
// @ts-check
const { log }            = require('../lib/utils.js');
const { createTransport } = require('nodemailer');
const { getTheme, createRenderers, FS, LH } = require('./theme.js');
const { createEmailDocument } = require('./document.js');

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

async function send(emailConfig, document) {
  // Demo: sem SMTP e sem e-mail — a barreira fica antes de abrir o transporte.
  require('../lib/demo.js').assertAvailable('email');
  const transporter = createTransport(_transportOptions(emailConfig));

  const mailOptions = _buildMailOptions(emailConfig, document);

  try {
    await transporter.sendMail(mailOptions);
    log('  ✅ Email enviado.');
  } catch (e) {
    log(`  ⚠️  Email falhou: ${e.message}`);
    throw e;
  }
}

// Alerta simples (notify.js → erros AB). Envolve o `body` (já HTML, vindo de
// mdToHtml) em wrapper mínimo: header gradiente + corpo no tema + footer.
// Mantém coerência visual com os relatórios.
async function sendPlainEmail(emailConfig, { subject, body }) {
  require('../lib/demo.js').assertAvailable('email');
  const theme = getTheme();
  const r = createRenderers(theme);
  const html = r.renderEmailWrapper({
    title: subject,
    blocks: [
      r.renderCompactHeader({ kicker: 'Alerta' }),
      r.card(`<div style="color:${theme.text.secondary};font-size:${FS.body}px;line-height:${LH.relaxed}">${body}</div>`),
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

module.exports = { send, sendPlainEmail, _buildMailOptions, _transportOptions };
