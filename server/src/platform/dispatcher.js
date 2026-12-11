/**
 * Routes the isolated v1 platform API to authentication, catalog or identity handlers.
 */
export function createPlatformApiHandler({ authHandler, catalogHandler, identityHandler }) {
  if (typeof authHandler !== 'function' || typeof catalogHandler !== 'function' ||
      typeof identityHandler !== 'function') {
    throw new TypeError('Authentication, catalog and identity handlers are required.');
  }
  return request => {
    if (request.path.startsWith('/api/v1/auth/')) return authHandler(request);
    if (request.path.startsWith('/api/v1/catalog/') ||
        /^\/api\/v1\/branches\/[^/]+\/catalog\//.test(request.path)) {
      return catalogHandler(request);
    }
    return identityHandler(request);
  };
}
