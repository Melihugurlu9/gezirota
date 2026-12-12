/**
 * Merkezi İstemci API Yardımcıları
 * - Çerez tabanlı oturum (credentials: 'include')
 * - 401 yanıtında otomatik oturum temizleme desteği
 */

let onUnauthorizedHandler = null;

export function setOnUnauthorized(handler) {
  onUnauthorizedHandler = handler;
}

export class ApiError extends Error {
  constructor(status, message, { code = 'API_ERROR', fieldErrors = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}

export async function apiRequest(path, { method = 'GET', body, skipAuthRedirect = false } = {}) {
  const options = {
    method,
    credentials: 'include',
    headers: {},
  };

  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new ApiError(0, 'Sunucuya ulaşılamadı. İnternet bağlantınızı kontrol edin.', {
      code: 'NETWORK_ERROR',
    });
  }

  let data = null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    data = await response.json();
  }

  if (!response.ok) {
    if (response.status === 401 && !skipAuthRedirect && typeof onUnauthorizedHandler === 'function') {
      onUnauthorizedHandler(data?.code);
    }
    throw new ApiError(
      response.status,
      data?.error || 'İşlem sırasında bir hata oluştu.',
      {
        code: data?.code || 'API_ERROR',
        fieldErrors: data?.fieldErrors || null,
      },
    );
  }

  return data;
}
