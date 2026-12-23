'use strict';
require('./_setup');
const test   = require('node:test');
const assert = require('node:assert/strict');
const net    = require('net');

const { send, _transportOptions } = require('../email/transport.js');

// Servidor SMTP que NÃO anuncia STARTTLS — é o que o cliente vê quando alguém
// no caminho apaga a linha do EHLO. Aceita tudo, inclusive AUTH e DATA, e
// grava cada comando recebido: se a credencial saiu em texto claro, está aqui.
async function withPlaintextSmtpServer(fn) {
  const commands = [];
  const server = net.createServer(socket => {
    let inData = false;
    let buffer = '';
    socket.write('220 fake ESMTP\r\n');
    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      let idx;
      while ((idx = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (inData) {
          if (line === '.') { inData = false; socket.write('250 queued\r\n'); }
          continue;
        }
        const verb = line.split(' ')[0].toUpperCase();
        commands.push(verb);
        if (verb === 'EHLO') socket.write('250-fake\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n');
        else if (verb === 'STARTTLS') socket.write('502 5.5.1 command not implemented\r\n');
        else if (verb === 'AUTH') socket.write('235 authenticated\r\n');
        else if (verb === 'DATA') { inData = true; socket.write('354 go ahead\r\n'); }
        else if (verb === 'QUIT') socket.end('221 bye\r\n');
        else socket.write('250 ok\r\n');
      }
    });
  });
  await new Promise(resolve => { server.listen(0, '127.0.0.1', () => resolve(undefined)); });
  const address = /** @type {net.AddressInfo} */ (server.address());
  try { return await fn(address.port, commands); }
  finally { server.close(); }
}

const DOCUMENT = {
  subject: 'Teste', preheader: 'Teste', html: '<p>Teste</p>', text: 'Teste',
};

function emailConfigFor(port) {
  return {
    smtpHost: '127.0.0.1', smtpPort: port,
    smtpUser: 'usuario@example.com', smtpPass: 'senha-que-nao-pode-vazar',
    from: 'usuario@example.com', to: 'usuario@example.com',
  };
}

test('send: servidor sem STARTTLS na 587 → não entrega e a senha nunca sai em texto claro', async () => {
  await withPlaintextSmtpServer(async (port, commands) => {
    await assert.rejects(send(emailConfigFor(port), DOCUMENT));
    assert.ok(commands.includes('EHLO'), 'o cliente chegou a conversar com o servidor');
    assert.ok(!commands.includes('AUTH'), `AUTH enviado sem TLS: ${commands.join(' ')}`);
    assert.ok(!commands.includes('DATA'), `mensagem entregue sem TLS: ${commands.join(' ')}`);
  });
});

// A 465 não sobe em teste (porta privilegiada): a regra da porta é verificada
// nas opções que vão ao nodemailer, a mesma fonte que o `send` usa.
test('_transportOptions: 465 abre em TLS direto', () => {
  const o = _transportOptions({ ...emailConfigFor(465) });
  assert.equal(o.secure, true);
});

test('_transportOptions: 587 exige STARTTLS', () => {
  const o = _transportOptions({ ...emailConfigFor(587) });
  assert.equal(o.secure, false);
  assert.equal(o.requireTLS, true);
});

test('_transportOptions: nenhuma porta permite envio sem TLS', () => {
  for (let port = 1; port <= 65535; port++) {
    const o = _transportOptions(emailConfigFor(port));
    assert.ok(o.secure || o.requireTLS, `porta ${port} mandaria em texto claro`);
    assert.notEqual(o.ignoreTLS, true, `porta ${port} desliga o TLS`);
  }
});

test('_transportOptions: a chave antiga `secure` do parameters.json não decide nada', () => {
  assert.equal(_transportOptions({ ...emailConfigFor(587), secure: true }).secure, false);
  assert.equal(_transportOptions({ ...emailConfigFor(465), secure: false }).secure, true);
});
