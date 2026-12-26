import { imageTarget, repositoryFor } from '../../common/image-syntax.js';

export function imageReference(value, { source, acceleratedSource, mirrorHost, sources = [] }) {
  const target = imageTarget(value, sources, { source });
  const { original, reference, digest } = target;
  const repository = repositoryFor(target.repo, target.policy ?? { naming: 'docker-hub' });
  const upstream = repository + (digest ? '@' : ':') + reference;
  const accelerated = `${mirrorHost}/r/${acceleratedSource || target.source}/${upstream}`;
  return { original, repository, reference, source: target.source, upstream, accelerated };
}
