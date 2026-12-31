export interface Env {
  IMAGE_SOURCES?: string | RegistrySourceConfig[];
}

export type ApiEnv = { Bindings: Env };

export type RegistrySource = {
  host: string;
  label?: string;
  naming: 'docker-hub' | 'native';
  requiresNamespace: boolean;
  example?: string;
};

export type RegistrySourceConfig = Pick<RegistrySource, 'host'> & Partial<RegistrySource>;
