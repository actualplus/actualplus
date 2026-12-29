import type { PagePayload, RouteTable } from '../daemon/http.js';

type PathOf<Route> = Route extends `GET ${infer Path}` ? Path : never;
type RegisteredRoutes = {
  [Key in keyof RouteTable as 'payload' extends keyof RouteTable[Key] ? PathOf<Key> : never]:
    RouteTable[Key] extends { readonly payload?: infer Payload } ? Payload : never;
};

// Rotas servidas por handlers próprios, fora da tabela de rotas de dados.
export type DataRoutes = RegisteredRoutes & {
  [url: `/api/page/${string}`]: PagePayload;
} & {
  '/api/tags': Awaited<ReturnType<ReturnType<typeof import('../daemon/tags-service.js').tagsService>['catalogo']>>;
};

export type CacheUrl = keyof DataRoutes | `${keyof DataRoutes}?${string}`;

type PathOfUrl<Url> = Url extends `${infer Path}?${string}` ? Path : Url;

export type DataSuccess<Url> = { ok: true } & (
  PathOfUrl<Url> extends keyof DataRoutes ? DataRoutes[PathOfUrl<Url>] : unknown
);

export type DataFailure = { ok: false; code?: string; errorKey?: string; error?: string };
export type DataResponse<Url> = DataSuccess<Url> | DataFailure;

export type CacheOptions<Data> = {
  onUpdate?: (data: Data) => void;
  usable?: (data: Data) => boolean;
  revalidate?: boolean;
  background?: boolean;
};
