import type { RegistrySource } from './types';
import { HttpError } from './errors';

export function proxyHeaders(request: Request) {
  const headers = new Headers({});
  for (const name of ["accept", "accept-encoding", "authorization", "range", "if-none-match", "if-modified-since", "user-agent"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  return headers;
}

export async function registryFetch(source: RegistrySource, path: string, init: RequestInit) {
  const url = new URL(path, 'https://' + source.host);
  try {
    return await fetch(url, { ...init, redirect: "follow" });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new HttpError('镜像源不可用', 502);
  }
}

export async function publicFetchFromSource(source: RegistrySource, path: string, init: RequestInit) {
  const response = await registryFetch(source, path, init);
  if (response.status !== 401) return response;
  const challenge = response.headers.get("www-authenticate") || "";
  const realm = challenge.match(/realm="([^"]+)"/)?.[1];
  if (!realm) return response;
  let value;
  try {
    value = await challengeToken(realm, challenge, init.signal);
  } catch (error) {
    void response.body?.cancel().catch(() => {});
    throw error;
  }
  if (!value) return response;
  void response.body?.cancel().catch(() => {});
  const headers = new Headers(init.headers ?? {});
  headers.set("authorization", `Bearer ${value}`);
  return registryFetch(source, path, { ...init, headers });
}

async function challengeToken(realm: string, challenge: string, signal?: AbortSignal | null) {
  const tokenUrl = new URL(realm);
  for (const [, key, value] of challenge.matchAll(/(service|scope)="([^"]+)"/g)) tokenUrl.searchParams.set(key, value);
  const tokenResponse = await fetch(tokenUrl, { signal });
  if (!tokenResponse.ok) {
    void tokenResponse.body?.cancel().catch(() => {});
    return undefined;
  }
  const token = await tokenResponse.json<{ token?: string; access_token?: string }>();
  return token.token || token.access_token;
}

const HEDGE_DELAY_MS = 350;
const HUB_PRIORITY_MS = 3000;
const MANIFEST_TIMEOUT_MS = 6000;
type Attempt = { controller: AbortController; promise: Promise<{ source: RegistrySource; response?: Response; status?: number }> };

// Only image metadata needs a per-source manifest path and Docker Hub priority.
export async function raceSources(sources: RegistrySource[], init: RequestInit, path: string | ((source: RegistrySource) => string)): Promise<{ source?: RegistrySource; response: Response }> {
  const manifest = typeof path === 'function';
  const started = Date.now();
  const deadline = manifest ? started + MANIFEST_TIMEOUT_MS : Infinity;
  const priorityUntil = started + HUB_PRIORITY_MS;
  let standby: { source: RegistrySource; response: Response } | undefined;
  if (manifest) sources = [...sources].sort((a, b) => Number(b.naming === 'docker-hub') - Number(a.naming === 'docker-hub'));
  const active = new Map<RegistrySource, Attempt>();
  let next = 0;
  let batchSize = 1;
  const launch = (source: RegistrySource) => {
    const controller = new AbortController();
    // Keep the winning stream linked to the client after the header race ends.
    const signal = init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
    const promise = publicFetchFromSource(source, manifest ? path(source) : path, { ...init, signal })
      .then((response) => {
        if (!response.ok) void response.body?.cancel().catch(() => {});
        return response.ok ? { source, response } : { source, status: response.status };
      })
      .catch(() => ({ source, status: 502 }));
    active.set(source, { controller, promise });
  };
  const launchBatch = () => {
    const limit = Math.min(sources.length, next + batchSize);
    while (next < limit) launch(sources[next++]);
    batchSize *= 2;
  };
  const failures: number[] = [];
  try {
    if (init.signal?.aborted) throw init.signal.reason;
    launchBatch();
    while (active.size) {
      if (init.signal?.aborted) throw init.signal.reason;
      const now = Date.now();
      // A fast native registry can serve a different image with the same name.
      // Keep its response available while higher-priority requests are pending.
      const pending = [...active].filter(([source]) => !standby || source.naming === 'docker-hub');
      if (standby && (now >= priorityUntil || !pending.length)) {
        active.delete(standby.source);
        return standby;
      }
      if (now >= deadline) return { response: new Response('Manifest lookup timed out', { status: 504 }) };
      const wakeAt = standby ? priorityUntil : Math.min(deadline, next < sources.length ? now + HEDGE_DELAY_MS : Infinity);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = Number.isFinite(wakeAt) ? new Promise<{ timeout: true }>((resolve) => {
        timer = setTimeout(() => resolve({ timeout: true }), wakeAt - now);
      }) : undefined;
      const result = await Promise.race([
        ...pending.map(([, attempt]) => attempt.promise),
        ...(timeout ? [timeout] : [])
      ]);
      if (timer) clearTimeout(timer);
      if (init.signal?.aborted) throw init.signal.reason;
      if ('timeout' in result) {
        if (!standby && Date.now() < deadline) launchBatch();
        continue;
      }
      const { source, response } = result;
      if (response && manifest && source.naming !== 'docker-hub') {
        standby = { source, response };
        continue;
      }
      active.delete(source);
      if (response) return { source, response };
      failures.push(result.status || 502);
      if (!standby && !active.size && next < sources.length) launchBatch();
    }
    if (init.signal?.aborted) throw init.signal.reason;
    const status = failures.every((value) => value === 404) ? 404 : failures.some((value) => value === 504) ? 504 : 502;
    return { response: new Response(status === 404 ? "Image not found in configured sources" : "Configured image sources are unavailable", { status }) };
  } finally {
    // A losing request may already have returned headers before the winner was chosen.
    for (const { controller, promise } of active.values()) {
      controller.abort();
      void promise.then(({ response }) => response?.body?.cancel()).catch(() => {});
    }
  }
}

export function passthrough(response: Response) {
  const headers = new Headers({});
  for (const name of ["content-type", "content-length", "content-range", "docker-content-digest", "etag", "last-modified", "www-authenticate", "accept-ranges"]) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set("access-control-expose-headers", "Docker-Content-Digest, Content-Range");
  return new Response(response.body, { status: response.status, headers });
}
