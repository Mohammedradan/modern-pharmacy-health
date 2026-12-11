/**
 * Routes the isolated v1 platform API to authentication or identity handlers.
 * Unknown namespaces are deliberately delegated to the identity handler's 404 response.
 */
export function createPlatformApiHandler({ authHandler, identityHandler }) {
  if (typeof authHandler !== 'function' || typeof identityHandler !== 'function') {
    throw new TypeError('Authentication and identity handlers are required.');
  }
  return request => request.path.startsWith('/api/v1/auth/')
    ? authHandler(request)
    : identityHandler(request);
}
