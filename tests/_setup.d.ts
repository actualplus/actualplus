// Bootstrap da suíte. Era `export {}` — um módulo sem exports — porque o
// arquivo só tinha efeito colateral. Agora ele também entrega o escritor do
// parameters.json, que é como os testes dirigem a configuração desde a migração
// do `.env`.

/** Configuração mínima válida, na forma do parameters.json. */
export declare function baseParameters(): Record<string, any>;

/**
 * Sobrescreve o parameters.json do teste (merge raso por namespace) e recarrega
 * a config in place. Devolve o objeto gravado.
 */
export declare function writeParameters(patch?: Record<string, any>): Record<string, any>;

/** Caminho do parameters.json, resolvido a cada chamada a partir do CACHE_DIR. */
export declare function parametersFile(): string;
