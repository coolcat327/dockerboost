export interface Env {
  IMAGE_SOURCES?: string | Partial<RegistrySource>[];
}

export type ApiEnv = { Bindings: Env };

export type RegistrySource = {
  id: string;
  label: string;
  url: string;
  naming: 'docker-hub' | 'native';
  requiresNamespace: boolean;
  example?: string;
};
