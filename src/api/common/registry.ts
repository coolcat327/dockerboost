import type { RegistrySource } from './types';
import { AUTO_SOURCE, registrySource } from './sources';
import { HttpError } from './errors';

type RegistryPath = string | ((source: RegistrySource) => string);

function pathForSource(path: RegistryPath, source: RegistrySource) {
  return typeof path === 'function' ? path(source) : path;
}

export function proxyHeaders(request: Request) {
  const headers = new Headers({});
  for (const name of ["accept", "accept-encoding", "authorization", "range", "if-none-match", "if-modified-since", "user-agent"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  return headers;
}

export async function registryFetch(source: RegistrySource, path: string, init: RequestInit) {
  const url = new URL(path, source.url);
  try {
    return await fetch(url, { ...init, redirect: "follow" });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new HttpError('镜像源不可用', 502);
  }
}

async function publicFetchFromSource(path: RegistryPath, init: RequestInit, source: RegistrySource) {
  const sourcePath = pathForSource(path, source);
  const response = await registryFetch(source, sourcePath, init);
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
  return registryFetch(source, sourcePath, { ...init, headers });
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

function tagged(response: Response, source: RegistrySource) {
  const headers = new Headers(response.headers);
  headers.set("x-dockerboost-source", source.id);
  return new Response(response.body, { status: response.status, headers });
}

const HEDGE_DELAY_MS = 350;
const HUB_PRIORITY_MS = 3000;
const MANIFEST_TIMEOUT_MS = 6000;
type Attempt = { controller: AbortController; promise: Promise<{ source: RegistrySource; response?: Response; status?: number }> };

async function hedgedPublicFetch(path: RegistryPath, init: RequestInit, sources: RegistrySource[], manifest = false) {
  const started = Date.now();
  const deadline = manifest ? started + MANIFEST_TIMEOUT_MS : Infinity;
  const priorityUntil = started + HUB_PRIORITY_MS;
  let standby: { source: RegistrySource; response: Response; attempt: Attempt } | undefined;
  if (manifest) sources = [...sources].sort((a, b) => Number(b.naming === 'docker-hub') - Number(a.naming === 'docker-hub'));
  const active = new Map<RegistrySource, Attempt>();
  let next = 0;
  let batchSize = 1;
  const launch = (source: RegistrySource) => {
    const controller = new AbortController();
    // Keep the winning stream linked to the client after the header race ends.
    const signal = init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
    const promise = publicFetchFromSource(path, { ...init, signal }, source)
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
    while (active.size || standby) {
      if (init.signal?.aborted) throw init.signal.reason;
      const now = Date.now();
      // A fast native registry can serve a different image with the same name.
      // Keep its response available while higher-priority requests are pending.
      if (standby && (now >= priorityUntil || ![...active.keys()].some(item => item.naming === 'docker-hub'))) {
        const winner = standby;
        standby = undefined;
        return tagged(winner.response, winner.source);
      }
      if (now >= deadline) return new Response('Manifest lookup timed out', { status: 504 });
      const wakeAt = standby ? priorityUntil : Math.min(deadline, next < sources.length ? now + HEDGE_DELAY_MS : Infinity);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = Number.isFinite(wakeAt) ? new Promise<{ timeout: true }>((resolve) => {
        timer = setTimeout(() => resolve({ timeout: true }), wakeAt - now);
      }) : undefined;
      const result = await Promise.race([
        ...[...active.values()].map((attempt) => attempt.promise),
        ...(timeout ? [timeout] : [])
      ]);
      if (timer) clearTimeout(timer);
      if (init.signal?.aborted) throw init.signal.reason;
      if ('timeout' in result) {
        if (!standby && Date.now() < deadline) launchBatch();
        continue;
      }
      const attempt = active.get(result.source)!;
      active.delete(result.source);
      if (result.response) {
        if (!manifest || result.source.naming === 'docker-hub') return tagged(result.response, result.source);
        if (!standby) standby = { source: result.source, response: result.response, attempt };
        else {
          attempt.controller.abort();
          void result.response.body?.cancel().catch(() => {});
        }
        continue;
      }
      failures.push(result.status || 502);
      if (!standby && !active.size && next < sources.length) launchBatch();
    }
    if (init.signal?.aborted) throw init.signal.reason;
    const status = failures.every((value) => value === 404) ? 404 : failures.some((value) => value === 504) ? 504 : 502;
    return new Response(status === 404 ? "Image not found in configured sources" : "Configured image sources are unavailable", { status });
  } finally {
    if (standby) active.set(standby.source, standby.attempt);
    // A losing request may already have returned headers before the winner was chosen.
    for (const { controller, promise } of active.values()) {
      controller.abort();
      void promise.then(({ response }) => response?.body?.cancel()).catch(() => {});
    }
  }
}

export async function registryPublicFetch(sources: RegistrySource[], path: RegistryPath, init: RequestInit = {}, sourceId = AUTO_SOURCE) {
  if (sourceId !== AUTO_SOURCE) {
    const source = registrySource(sources, sourceId);
    return tagged(await publicFetchFromSource(path, init, source), source);
  }
  return hedgedPublicFetch(path, init, sources);
}

// Keep prioritization and time limits off the streaming Registry proxy.
export function registryManifestFetch(sources: RegistrySource[], path: RegistryPath, init: RequestInit, sourceId: string) {
  return sourceId === AUTO_SOURCE ? hedgedPublicFetch(path, init, sources, true)
    : registryPublicFetch(sources, path, init, sourceId);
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
