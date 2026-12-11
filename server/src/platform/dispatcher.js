/**
 * Routes the isolated v1 platform API to authentication, catalog, inventory, orders and identity handlers.
 */
export function createPlatformApiHandler({ authHandler, catalogHandler, inventoryHandler, identityHandler, ordersHandler = null, salesHandler = null }) {
  if (typeof authHandler !== 'function' || typeof catalogHandler !== 'function' ||
      typeof inventoryHandler !== 'function' || typeof identityHandler !== 'function') {
    throw new TypeError('Authentication, catalog, inventory and identity handlers are required.');
  }
  return request => {
    if (request.path.startsWith('/api/v1/auth/')) return authHandler(request);
    if (request.path.startsWith('/api/v1/sales/') || request.path === '/api/v1/sales' ||
        /^\\/api\\/v1\\/orders\\/[^/]+\\/convert-to-sale$/.test(request.path)) {
      return typeof salesHandler === 'function' ? salesHandler(request) : { status:404, headers:{'cache-control':'no-store'}, body:{error:'NOT_FOUND'} };
    }
    if (request.path.startsWith('/api/v1/inventory/')) return inventoryHandler(request);
    if (request.path.startsWith('/api/v1/orders/') || request.path === '/api/v1/orders' ||
        request.path.startsWith('/api/v1/customers/') || request.path === '/api/v1/customers' ||
        request.path.startsWith('/api/v1/fulfillments/') || request.path.startsWith('/api/v1/courier/')) {
      return typeof ordersHandler === 'function' ? ordersHandler(request) : { status:404, headers:{'cache-control':'no-store'}, body:{error:'NOT_FOUND'} };
    }
    if (request.path.startsWith('/api/v1/catalog/') ||
        /^\/api\/v1\/branches\/[^/]+\/catalog\//.test(request.path)) {
      return catalogHandler(request);
    }
    return identityHandler(request);
  };
}
