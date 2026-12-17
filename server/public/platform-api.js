export class PlatformApiError extends Error {
  constructor(message, { status = 0, code = 'API_ERROR', details = null, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'PlatformApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function csrfCookie(cookieString) {
  for (const part of String(cookieString || '').split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim();
    if (name !== '__Host-pharmacy_csrf' && name !== 'pharmacy_csrf') continue;
    const value = part.slice(separator + 1).trim();
    if (!value) return null;
    try { return decodeURIComponent(value); } catch { return value; }
  }
  return null;
}

function notifyMutation() {
  const target = globalThis.window;
  if (!target || typeof target.dispatchEvent !== 'function') return;
  target.dispatchEvent(new Event('pharmacy:platform-mutated'));
  try {
    target.localStorage.setItem('pharmacy.platform.cache.invalidate', String(Date.now()));
  } catch {
    // Same-tab invalidation still succeeds when browser storage is unavailable.
  }
}

function endpointPath(path, basePath) {
  if (typeof path !== 'string' || !path.trim() || path.length > 2048 ||
      /^[a-z][a-z\d+.-]*:/i.test(path) || path.startsWith('//')) {
    throw new TypeError('A relative platform API path is required.');
  }
  const suffix = path.startsWith('/') ? path : '/' + path;
  if (/(^|\/)\.\.?($|\/)/.test(suffix) || suffix.startsWith(basePath)) {
    throw new TypeError('The platform API path is invalid.');
  }
  const url = new URL(basePath + suffix, 'http://same-origin.invalid');
  if (url.origin !== 'http://same-origin.invalid' || !url.pathname.startsWith(basePath + '/')) {
    throw new TypeError('The platform API path is invalid.');
  }
  return url.pathname + url.search;
}

/**
 * Same-origin browser client for the versioned platform API.
 * It never retries writes and reads the shared CSRF cookie at request time so tabs stay in sync.
 */
export function createPlatformApi({
  fetchImpl = globalThis.fetch,
  cookieReader = () => globalThis.document?.cookie || '',
  basePath = '/api/v1',
  onUnauthorized
} = {}) {
  if (typeof fetchImpl !== 'function' || typeof cookieReader !== 'function' ||
      typeof basePath !== 'string' || !/^\/[a-z0-9/_-]+$/.test(basePath) || basePath.endsWith('/')) {
    throw new TypeError('A fetch implementation, cookie reader and valid API base path are required.');
  }

  async function request(path, {
    method = 'GET', body, rawBody, contentType, responseType = 'json', idempotencyKey, signal, expectedViewer, expectedBranch
  } = {}) {
    const verb = String(method).toUpperCase();
    if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(verb)) {
      throw new TypeError('Only GET, POST, PATCH and DELETE are supported.');
    }
    if (body !== undefined && rawBody !== undefined) throw new TypeError('Use either JSON body or rawBody, not both.');
    if (!['json','blob'].includes(responseType)) throw new TypeError('Unsupported response type.');
    const url = endpointPath(path, basePath);
    const headers = { Accept: 'application/json' };
    if (expectedViewer) headers['X-Expected-Viewer'] = expectedViewer;
    if (expectedBranch) headers['X-Expected-Branch'] = expectedBranch;
    const options = {
      method: verb,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      ...(signal ? { signal } : {})
    };

    if (body !== undefined) {
      if (verb === 'GET') throw new TypeError('GET requests cannot include a body.');
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    if (rawBody !== undefined) {
      if (verb === 'GET' || !['image/jpeg','image/png'].includes(contentType) ||
          !(rawBody instanceof Blob || rawBody instanceof ArrayBuffer || ArrayBuffer.isView(rawBody))) {
        throw new TypeError('A JPEG or PNG binary body is required.');
      }
      headers['Content-Type'] = contentType;
      options.body = rawBody;
    }

    if (verb !== 'GET') {
      // Only login, enrollment and self-registration may establish a session without a prior CSRF cookie.
      const startsSession = verb === 'POST' &&
        (url === basePath + '/auth/login' ||
         url === basePath + '/auth/enroll' ||
         url === basePath + '/auth/register' ||
         url === basePath + '/auth/register-entity');
      if (!startsSession) {
        const token = csrfCookie(cookieReader());
        if (!token) {
          throw new PlatformApiError('انتهت حماية الجلسة. أعد تسجيل الدخول للمتابعة.', {
            status: 0, code: 'CSRF_TOKEN_MISSING'
          });
        }
        headers['X-CSRF-Token'] = token;
      }
      if (idempotencyKey !== undefined) {
        if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 8 || idempotencyKey.length > 128) {
          throw new TypeError('Idempotency-Key must contain between 8 and 128 characters.');
        }
        headers['Idempotency-Key'] = idempotencyKey;
      }
    }

    let response;
    try {
      response = await fetchImpl(url, options);
    } catch (cause) {
      throw new PlatformApiError('تعذر الاتصال بخادم الصيدلية. تحقق من الاتصال وحاول مجددًا.', {
        status: 0, code: 'NETWORK_ERROR', cause
      });
    }

    if (response.status === 401) onUnauthorized?.();
    if (verb !== 'GET' && response.ok) notifyMutation();
    if (response.status === 204) return null;
    if (response.ok && responseType === 'blob') return response.blob();
    let data;
    try {
      data = await response.json();
    } catch (cause) {
      throw new PlatformApiError('استجابة الخادم غير صالحة.', {
        status: response.status, code: 'INVALID_RESPONSE', cause
      });
    }
    if (!response.ok) {
      throw new PlatformApiError(
        typeof data?.message === 'string' ? data.message :
          (typeof data?.error === 'string' ? data.error : 'تعذر تنفيذ الطلب.'),
        { status: response.status, code: data?.error || 'API_ERROR', details: data }
      );
    }
    return data;
  }

  return Object.freeze({
    request,
    session: () => request('/auth/session'),
    login: (identifier, password) => request('/auth/login', {
      method: 'POST', body: { identifier, password }
    }),
    refresh: () => request('/auth/refresh', { method: 'POST', body: {} }),
    logout: () => request('/auth/logout', { method: 'POST', body: {} })
  });
}

export { csrfCookie as readPlatformCsrfCookie };
