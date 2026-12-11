/**
 * Routes the isolated v1 platform API to authentication, catalog, inventory and identity handlers.
 */
export function createPlatformApiHandler({ authHandler, catalogHandler, inventoryHandler, identityHandler }) {
  if (typeof authHandler !== 'function' || typeof catalogHandler !== 'function' ||
      typeof inventoryHandler !== 'function' || typeof identityHandler !== 'function') {
    throw new TypeError('Authentication, catalog, inventory and identity handlers are required.');
  }
  return request => {
    if (request.path.startsWith('/api/v1/auth/')) return authHandler(request);
    if (request.path.startsWith('/api/v1/inventory/')) return inventoryHandler(request);
    if (request.path.startsWith('/api/v1/catalog/') ||
        /^\/api\/v1\/branches\/[^/]+\/catalog\//.test(request.path)) {
      return catalogHandler(request);
    }
    return identityHandler(request);
  };
}
