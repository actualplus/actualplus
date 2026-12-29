'use strict';

// Pré-carregado apenas pela auditoria. As datas explícitas e mocks de relógio
// locais aos testes mantêm a semântica do Date normal.
const timestamp = Date.parse(process.env.CALENDARIO_TESTE_INSTANTE || '');
if (Number.isFinite(timestamp)) {
  const NativeDate = Date;
  global.Date = new Proxy(NativeDate, {
    apply: () => new NativeDate(timestamp).toString(),
    construct: (target, args, newTarget) =>
      Reflect.construct(target, args.length ? args : [timestamp], newTarget),
    get: (target, key, receiver) => key === 'now' ? () => timestamp : Reflect.get(target, key, receiver),
  });
}
