import { jsonResponse } from '../../common/http';
import type { Env } from '../../common/types';
import { registrySources } from '../../common/sources';

export function healthResponse(env: Env) {
  const sources = registrySources(env);
  return jsonResponse({ ok: true, registry: sources[0].host, sources: sources.map(({ host, label }) => ({ host, label })) });
}

export function sourcesResponse(env: Env) {
  return jsonResponse(
    { sources: registrySources(env) },
    { headers: { 'cache-control': 'public, max-age=300, s-maxage=3600' } }
  );
}
