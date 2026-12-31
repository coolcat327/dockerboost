// @ts-check
// Public defaults shared by the page build and Worker. Do not put secrets here.
/**
 * @type {{
 *   site: { author: string, links: Record<string, string> },
 *   imageSources: import('./src/api/common/types').RegistrySourceConfig[]
 * }}
 */
export const config = {
  site: {
    author: 'COOLCAT',
    links: {
      githubRepository: 'https://github.com/coolcat327/dockerboost',
      onlineInstallScript: 'https://linuxmirrors.cn/docker.sh',
      onlineInstallGuide: 'https://linuxmirrors.cn/#docker',
      dockerBinaries: 'https://download.docker.com/linux/static/stable/',
      composeReleases: 'https://github.com/docker/compose/releases',
      dockerBinariesGuide: 'https://docs.docker.com/engine/install/binaries/',
      composeGuide: 'https://docs.docker.com/compose/install/linux/',
      k3sReleases: 'https://github.com/k3s-io/k3s/releases',
      k3sAirgapGuide: 'https://docs.k3s.io/installation/airgap',
      k3sHaGuide: 'https://docs.k3s.io/datastore/ha-embedded',
      k3sCertificateGuide: 'https://docs.k3s.io/cli/certificate',
      helmReleases: 'https://github.com/helm/helm/releases',
      helmInstallGuide: 'https://helm.sh/docs/intro/install/',
    },
  },
  imageSources: [
    { host: 'mirror.gcr.io', naming: 'docker-hub', example: 'nginx:latest' },
    { host: 'ghcr.io', requiresNamespace: true, example: 'owner/image:tag' },
    { host: 'quay.io', requiresNamespace: true, example: 'org/image:tag' },
    { host: 'registry.k8s.io', example: 'pause:3.10' },
    { host: 'registry.gitlab.com', requiresNamespace: true, example: 'group/project/image:tag' },
    { host: 'mcr.microsoft.com', requiresNamespace: true, example: 'dotnet/aspnet:8.0' },
    { host: 'public.ecr.aws', requiresNamespace: true, example: 'namespace/image:tag' },
  ]
};
