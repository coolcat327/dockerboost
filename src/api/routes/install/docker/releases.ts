import { upstream } from '../upstream';
import { composeHistory } from './compose-versions';

const composeArch: Record<string, string> = { x86_64: 'x86_64', aarch64: 'aarch64', armhf: 'armv7', ppc64le: 'ppc64le', s390x: 's390x' };
export const architectures = Object.keys(composeArch);

const latestReleaseUrl = 'https://github.com/docker/compose/releases/latest';
const homebrewFormulaUrl = 'https://formulae.brew.sh/api/formula/docker-compose.json';
const tagVersionPattern = /^\/docker\/compose\/releases\/tag\/v(\d+\.\d+\.\d+)$/;
const semverPattern = /^\d+\.\d+\.\d+$/;
const cacheTtlMs = 30 * 60 * 1000;
const retryCooldownMs = 5 * 60 * 1000;

let cachedVersion: { version: string; expiresAt: number } | null = null;
let inFlightProbe: Promise<string> | null = null;

export function composeAssetPath(arch: string, version: string) {
  return `/docker/compose/releases/download/v${version}/docker-compose-linux-${composeArch[arch]}`;
}

export function resetComposeVersionCache() {
  cachedVersion = null;
  inFlightProbe = null;
}

function extractReleaseVersion(target: string | null | undefined): string | null {
  if (!target) return null;
  try {
    return new URL(target, 'https://github.com').pathname.match(tagVersionPattern)?.[1] ?? null;
  } catch {
    return null;
  }
}

async function probeGitHubLatest(): Promise<string | null> {
  // Request only the 302 redirect header instead of downloading release and expanded_assets HTML.
  const release = await upstream(latestReleaseUrl, 'GitHub Compose 发布页', undefined, undefined, 'manual');
  const version = extractReleaseVersion(release.headers.get('location')) ?? extractReleaseVersion(release.url);
  await release.body?.cancel();
  return version;
}

async function probeHomebrewLatest(): Promise<string | null> {
  // Homebrew Formulae serves a static CDN JSON that does not share GitHub's rate limit.
  const response = await upstream(homebrewFormulaUrl, 'Homebrew Compose 源');
  const data = await response.json<{ versions?: { stable?: unknown } }>();
  const stable = typeof data?.versions?.stable === 'string' ? data.versions.stable.trim() : '';
  return semverPattern.test(stable) ? stable : null;
}

async function probeLatestComposeVersion(): Promise<string> {
  const now = Date.now();
  for (const probe of [probeGitHubLatest, probeHomebrewLatest]) {
    try {
      const version = await probe();
      if (version) {
        cachedVersion = { version, expiresAt: now + cacheTtlMs };
        return version;
      }
    } catch {
      // Try the next source or fall back to cached / maintained history on rate limits or errors.
    }
  }
  const fallback = cachedVersion?.version ?? composeHistory[0];
  cachedVersion = { version: fallback, expiresAt: now + retryCooldownMs };
  return fallback;
}

export async function latestComposeVersion(signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  if (cachedVersion && Date.now() < cachedVersion.expiresAt) return cachedVersion.version;
  if (!inFlightProbe) {
    inFlightProbe = probeLatestComposeVersion().finally(() => {
      inFlightProbe = null;
    });
  }
  const version = await inFlightProbe;
  signal?.throwIfAborted();
  return version;
}

export async function composeVersions(signal?: AbortSignal): Promise<string[]> {
  const latest = await latestComposeVersion(signal);
  return [...new Set([latest, ...composeHistory])].sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
}
