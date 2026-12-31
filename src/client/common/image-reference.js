import { proxySourceSegment, repositoryFor } from '../../common/image-syntax.js';

export function imageReference({ original, repo, reference, digest }, registry, mirrorHost) {
  const source = registry.host;
  const repository = repositoryFor(repo, registry);
  const upstream = repository + (digest ? '@' : ':') + reference;
  const accelerated = `${mirrorHost}/r/${proxySourceSegment(source)}/${upstream}`;
  return { original, repository, reference, source, upstream, accelerated };
}
