# Segurança

O Actual+ lida com dado financeiro real e guarda credenciais de terceiros
(Actual Budget, Pluggy, GitHub, SMTP, chaves de API). Relatos de
vulnerabilidade são bem-vindos.

## Como relatar

Use o **relato privado de vulnerabilidade do GitHub**: aba *Security* do
repositório → *Report a vulnerability*. Não abra issue pública, e não inclua
dado financeiro, extrato ou credencial real no relato — um caso sintético que
reproduza o problema basta.

Descreva a versão (`/api/health` responde com ela), a forma de instalação
(systemd ou Docker, com ou sem proxy) e os passos para reproduzir.

## Escopo

Vale para o código deste repositório: o daemon, o frontend web, a imagem Docker
e o `compose.yaml`. Falhas do Actual Budget, da Pluggy ou de outros serviços
devem ir aos respectivos projetos.

## Versões suportadas

Só a última versão publicada recebe correção.

## Modelo de uso

O Actual+ é feito para **uma pessoa, numa rede privada** (LAN ou Tailscale),
atrás de HTTPS quando acessado de outros aparelhos. Veja no README a seção
[Para onde vão seus dados](README.md#para-onde-vão-seus-dados) e, antes de
expor a porta 8765, a [configuração de proxy](README.md#acessar-pelo-celular).

O que se protege, de quem e o que é risco aceito está no
[modelo de ameaças](docs/THREAT-MODEL.md).

O código foi escrito por IA e não passou por auditoria de segurança independente.
