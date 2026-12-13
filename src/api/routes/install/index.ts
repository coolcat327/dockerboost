import { k3sCatalog, k3sAsset } from './k3s/handlers';
import { Hono } from 'hono';
import type { ApiEnv } from '../../common/types';
import { getRoute } from '../../common/http';
import { catalogResponse, assetResponse } from './docker/handlers';

export const installRoutes = new Hono<ApiEnv>();
getRoute(installRoutes, '/catalog', c => catalogResponse(c.req.raw));
getRoute(installRoutes, '/asset', c => assetResponse(c.req.raw));
getRoute(installRoutes, '/k3s/catalog', c => k3sCatalog(c.req.raw));
getRoute(installRoutes, '/k3s/asset', c => k3sAsset(c.req.raw));
