'use strict';
// @ts-check
// netcheck.js — "a rede está de pé?" respondido por handshake TLS, nunca por DNS.
//
// ─── POR QUE NÃO DNS ────────────────────────────────────────────────────────
// A checagem óbvia — resolver um nome antes do tick — falha justamente na
// direção que importa, por três motivos independentes:
//
//   1. Cache positivo. systemd-resolved/nscd guardam o A record pelo TTL.
//      `dns.lookup` (getaddrinfo) lê esse cache; `dns.resolve` (c-ares) consulta
//      o nameserver configurado, que nesta box é o stub 127.0.0.53 — o mesmo
//      cache. Resolver com sucesso e WAN fora do ar é o caso normal.
//   2. Resolver local responde offline. Roteador como DNS da LAN segue
//      respondendo do cache dele com a fibra caída.
//   3. Sequestro de DNS / portal cativo. NXDOMAIN reescrito para um servidor de
//      anúncios devolve endereço para host inalcançável.
//
// DNS *falhando* é sinal razoável de offline (foi o que o apagão de 05–06/08
// produziu: EAI_AGAIN em massa), mas um teste confiável em uma direção só não
// é um gate.
//
// ─── O QUE ESTE MÓDULO FAZ ──────────────────────────────────────────────────
// Handshake TLS até um host de que o daemon já depende. É round trip real —
// nenhum cache sintetiza um handshake — e a validação de certificado derruba
// portal cativo, que é o falso positivo clássico: quem intercepta apresenta o
// cert errado e `socket.authorized` nunca fica true.
//
// `tls.connect({host})` também resolve o nome via getaddrinfo e pode pegar
// cache. Não importa: o veredito vem do handshake, não do lookup. A record
// cacheado com a WAN caída dá timeout de conexão ⇒ offline. Correto nas duas
// direções.
//
// Custo: ~100–300ms, contra os 152s de timeout de bankSync que um tick offline
// pagava antes. Sem credencial, sem request, socket derrubado logo após o
// handshake — não é carga para o fornecedor.

const tls = require('tls');
const net = require('net');
const config = require('../config/config.js');

const PROBE_TIMEOUT_MS = 4000;

/**
 * @typedef {object} ProbeTarget
 * @property {string}  name
 * @property {string}  host
 * @property {number}  port
 * @property {boolean} [tls]                 default true
 * @property {Buffer}  [ca]                  âncora de confiança a mais (os testes confiam
 *                                           no certificado da fixture); a verificação do
 *                                           certificado nunca é desligada
 */

/**
 * @typedef {object} ProbeResult
 * @property {string}  name
 * @property {boolean} ok
 * @property {number}  ms
 * @property {string}  [error]
 */

// Alvos de internet: dois fornecedores independentes de que o daemon já
// depende. Dois, e não um, para que a queda de um deles não vire falso
// offline — e não um terceiro genérico (1.1.1.1) só para medir rede.
//
// SMTP fica de fora DE PROPÓSITO: a porta 587 é STARTTLS, o handshake TLS
// direto falharia sempre e produziria falso offline. Não "conserte" isso
// adicionando smtp.* aqui.
const INTERNET_TARGETS = Object.freeze([
  { name: 'pushover', host: 'api.pushover.net', port: 443 },
  { name: 'pluggy',   host: 'api.pluggy.ai',    port: 443 },
]);

/**
 * Alvo derivado de AB_SERVER_URL. O certificado dele é verificado como o de
 * qualquer outro alvo; autoassinado entra pela confiança do sistema
 * (NODE_EXTRA_CA_CERTS), nunca por exceção aqui.
 * @returns {ProbeTarget|null} null quando a URL não é parseável
 */
function _actualTargetFromConfig() {
  try {
    const url = new URL(config.actualBudget.serverURL);
    const secure = url.protocol === 'https:';
    return {
      name:               'actual',
      host:               url.hostname,
      port:               Number(url.port) || (secure ? 443 : 80),
      tls:                secure,
    };
  } catch {
    return null;
  }
}

/**
 * Um handshake. Resolve `false` em qualquer falha — erro, timeout ou cert
 * recusado —, nunca rejeita.
 * @param {ProbeTarget} target
 * @param {number} timeoutMs
 * @returns {Promise<ProbeResult>}
 */
function _probe(target, timeoutMs) {
  return new Promise(resolve => {
    const t0 = Date.now();
    let settled = false;
    /** @type {NodeJS.Timeout} */
    let timer;
    /** @type {import('net').Socket} */
    let socket;

    const done = (ok, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch { /* socket já morto */ }
      resolve({ name: target.name, ok, ms: Date.now() - t0, ...(error ? { error } : {}) });
    };

    try {
      if (target.tls === false) {
        socket = net.connect({ host: target.host, port: target.port }, () => done(true));
      } else {
        socket = tls.connect(
          {
            host: target.host,
            port: target.port,
            // SNI não aceita IP literal (Node lança ERR_INVALID_ARG_VALUE), e
            // AB_SERVER_URL costuma ser IP da LAN.
            ...(net.isIP(target.host) ? {} : { servername: target.host }),
            ...(target.ca ? { ca: target.ca } : {}),
          },
          // O callback só dispara com o certificado validado.
          () => done(true),
        );
      }
    } catch (e) {
      // Contrato do módulo: nunca rejeitar. Alvo malformado é "não respondeu".
      resolve({ name: target.name, ok: false, ms: Date.now() - t0, error: e.code || e.message });
      settled = true;
      return;
    }

    timer = setTimeout(() => done(false, `timeout ${timeoutMs}ms`), timeoutMs);
    socket.on('error', e => done(false, /** @type {any} */ (e).code || e.message));
  });
}

/**
 * Verdito duplo, porque as duas perguntas são diferentes: o servidor do Actual
 * pode estar na LAN e responder com a WAN fora do ar, então alcançá-lo não é
 * prova de internet.
 *
 * `internet` só é false quando TODOS os alvos públicos falham — falso offline é
 * o erro perigoso (pula um tick que teria funcionado), então o viés é conservador.
 * `actualServer` é true quando não há alvo configurável (URL inválida): melhor
 * deixar o bankSync tentar e falhar por conta própria do que travá-lo aqui.
 *
 * @param {{timeoutMs?:number, internetTargets?:ProbeTarget[], actualTarget?:ProbeTarget|null}} [opts]
 * @returns {Promise<{internet:boolean, actualServer:boolean, probes:ProbeResult[]}>}
 */
async function probeConnectivity(opts = {}) {
  const timeoutMs = opts.timeoutMs ?? PROBE_TIMEOUT_MS;
  const internetTargets = opts.internetTargets ?? [...INTERNET_TARGETS];
  const actualTarget = opts.actualTarget !== undefined ? opts.actualTarget : _actualTargetFromConfig();

  const targets = actualTarget ? [...internetTargets, actualTarget] : [...internetTargets];
  const probes = await Promise.all(targets.map(t => _probe(t, timeoutMs)));

  const internetNames = new Set(internetTargets.map(t => t.name));
  return {
    internet:     probes.some(p => internetNames.has(p.name) && p.ok),
    actualServer: actualTarget ? probes.some(p => p.name === actualTarget.name && p.ok) : true,
    probes,
  };
}

/** @param {ProbeResult[]} probes */
function formatProbes(probes) {
  return probes.map(p => `${p.name}=${p.ok ? `ok ${p.ms}ms` : (p.error || 'falhou')}`).join(' · ');
}

module.exports = {
  probeConnectivity,
  formatProbes,
  PROBE_TIMEOUT_MS,
  INTERNET_TARGETS,
  _probe,
  _actualTargetFromConfig,
};
