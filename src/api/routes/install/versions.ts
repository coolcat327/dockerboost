// Maintained stable Docker Compose releases with Linux binaries for all supported architectures
// (x86_64, aarch64, armv7, ppc64le, s390x) on GitHub Releases.
// Keep recent v5 releases alongside mature v2 releases for compatibility.
export const composeHistory: readonly string[] = [
  '5.8.1', '5.8.0', '5.7.0', '5.6.0', '5.0.2',
  '2.40.3', '2.39.0', '2.38.2'
];

// Maintained stable releases with Linux amd64 and arm64 archives on get.helm.sh.
// Keep a recent release from each minor line, including the latest known patches.
export const helmHistory: readonly string[] = [
  'v4.3.3', 'v4.3.2', 'v4.3.1', 'v4.2.4', 'v4.1.4', 'v4.0.5'
];

export function newestFirst(versions: readonly string[]) {
  return [...new Set(versions)].sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
}
