/**
 * Routes the isolated v1 platform API to authentication, catalog, inventory, orders and identity handlers.
 */
export function createPlatformApiHandler({ authHandler, catalogHandler, inventoryHandler, identityHandler, ordersHandler = null, salesHandler = null, financeHandler = null, accountingHandler = null, storefrontHandler = null, supportHandler = null, prescriptionsHandler = null, adminHandler = null, entityHandler = null, treatmentRequestsHandler = null, partnerHandler = null }) {
  if (typeof authHandler !== 'function' || typeof catalogHandler !== 'function' ||
      typeof inventoryHandler !== 'function' || typeof identityHandler !== 'function') {
    throw new TypeError('Authentication, catalog, inventory and identity handlers are required.');
  }
  return request => {
    if (request.method === 'GET' && request.path === '/api/v1/health') {
      return { status:200, headers:{'cache-control':'no-store','content-type':'application/json; charset=utf-8'},
        body:{service:'modern-pharmacy-platform',version:1} };
    }
    // /auth/register-entity belongs to the entity surface (separate origin throttling
    // and category policy), so it must not fall through to the auth handler.
    if (request.path.startsWith('/api/v1/auth/') && !request.path.startsWith('/api/v1/auth/register-entity')) return authHandler(request);
    if (request.path.startsWith('/api/v1/accounting/') || request.path === '/api/v1/inventory/valuation' || request.path.startsWith('/api/v1/inventory/valuation/')) {
      return typeof accountingHandler === 'function' ? accountingHandler(request) : { status:404, headers:{'cache-control':'no-store'}, body:{error:'NOT_FOUND'} };
    }
    if (request.path.startsWith('/api/v1/suppliers') || request.path.startsWith('/api/v1/purchase-invoices') ||
        request.path === '/api/v1/purchase-receipts' || request.path === '/api/v1/supplier-payments' ||
        request.path === '/api/v1/supplier-returns') {
      return typeof financeHandler === 'function' ? financeHandler(request) : { status:404, headers:{'cache-control':'no-store'}, body:{error:'NOT_FOUND'} };
    }
    if (request.path.startsWith('/api/v1/invoices') || request.path.startsWith('/api/v1/payments') || request.path.startsWith('/api/v1/payment-methods') ||
        request.path.startsWith('/api/v1/cashboxes') || request.path.startsWith('/api/v1/cash-shifts') ||
        request.path.startsWith('/api/v1/customer-accounts') || request.path === '/api/v1/credit-overrides' ||
        (request.path.startsWith('/api/v1/sales/') && request.path.endsWith('/invoice'))) {
      return typeof financeHandler === 'function' ? financeHandler(request) : { status:404, headers:{'cache-control':'no-store'}, body:{error:'NOT_FOUND'} };
    }
    if (request.path.startsWith('/api/v1/sales/') || request.path === '/api/v1/sales' ||
        request.path.endsWith('/convert-to-sale')) {
      return typeof salesHandler === 'function' ? salesHandler(request) : { status:404, headers:{'cache-control':'no-store'}, body:{error:'NOT_FOUND'} };
    }
    if (request.path.startsWith('/api/v1/treatment-requests') ||
        request.path.startsWith('/api/v1/customer/treatment-requests')) {
      return typeof treatmentRequestsHandler === 'function' ? treatmentRequestsHandler(request) : { status:404, headers:{'cache-control':'no-store'}, body:{error:'NOT_FOUND'} };
    }
    if (request.path.startsWith('/api/v1/prescriptions') || request.path.startsWith('/api/v1/customer/prescriptions')) {
      return typeof prescriptionsHandler === 'function' ? prescriptionsHandler(request) : { status:404, headers:{'cache-control':'no-store'}, body:{error:'NOT_FOUND'} };
    }
    if (request.path.startsWith('/api/v1/support/') || request.path.startsWith('/api/v1/customer/support/')) {
      return typeof supportHandler === 'function' ? supportHandler(request) : { status:404, headers:{'cache-control':'no-store'}, body:{error:'NOT_FOUND'} };
    }
    if (request.path.startsWith('/api/v1/inventory/')) return inventoryHandler(request);
    if (request.path.startsWith('/api/v1/storefront/') || (request.path.startsWith('/api/v1/branches/') && request.path.includes('/storefront'))) {
      return typeof storefrontHandler === 'function' ? storefrontHandler(request) : { status:404, headers:{'cache-control':'no-store'}, body:{error:'NOT_FOUND'} };
    }
    if (request.path.startsWith('/api/v1/orders/') || request.path === '/api/v1/orders' ||
        request.path.startsWith('/api/v1/customers/') || request.path === '/api/v1/customers' ||
        request.path.startsWith('/api/v1/customer/') || request.path === '/api/v1/customer' ||
        request.path.startsWith('/api/v1/fulfillments/') || request.path.startsWith('/api/v1/courier/') ||
        request.path === '/api/v1/couriers') {
      return typeof ordersHandler === 'function' ? ordersHandler(request) : { status:404, headers:{'cache-control':'no-store'}, body:{error:'NOT_FOUND'} };
    }
    if (request.path.startsWith('/api/v1/partner/')) {
      return typeof partnerHandler === 'function' ? partnerHandler(request) : { status:404, headers:{'cache-control':'no-store'}, body:{error:'NOT_FOUND'} };
    }
    if (request.path.startsWith('/api/v1/bootstrap/') || request.path === '/api/v1/public/offers' ||
        request.path.startsWith('/api/v1/entity/') || request.path.startsWith('/api/v1/public/') ||
        request.path.startsWith('/api/v1/auth/register-entity') ||
        /^\/api\/v1\/admin\/(categories|entities|offers)(\/|$)/.test(request.path)) {
      return typeof entityHandler === 'function' ? entityHandler(request) : { status:404, headers:{'cache-control':'no-store'}, body:{error:'NOT_FOUND'} };
    }
    if (request.path.startsWith('/api/v1/admin/') || request.path === '/api/v1/settings') {
      return typeof adminHandler === 'function' ? adminHandler(request) : { status:404, headers:{'cache-control':'no-store'}, body:{error:'NOT_FOUND'} };
    }
    if (request.path.startsWith('/api/v1/catalog/') ||
        /^\/api\/v1\/branches\/[^/]+\/catalog\//.test(request.path)) {
      return catalogHandler(request);
    }
    return identityHandler(request);
  };
}
