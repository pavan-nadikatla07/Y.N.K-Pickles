/**
 * YNK Pickles API Client
 * Built on native fetch with cookie-based credentials
 */

const API_ORIGIN = import.meta.env.VITE_API_URL
  ? import.meta.env.VITE_API_URL.trim().replace(/\/+$/, '')
  : '';
const API_BASE = API_ORIGIN ? `${API_ORIGIN}/api/v1` : '/api/v1';

const ADMIN_TOKEN_STORAGE_KEY = 'ynk_admin_session_token';

const getSessionToken = () => {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY) : null;
  } catch {
    return null;
  }
};

export const setAdminSessionToken = (token) => {
  try {
    if (typeof window === 'undefined') return;
    if (token) {
      window.sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, token);
    } else {
      window.sessionStorage.removeItem(ADMIN_TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors cleanly
  }
};

export const clearAdminSessionToken = () => setAdminSessionToken(null);

/**
 * Resolves uploaded product image URLs cleanly across Vite dev proxy, Vercel rewrites, and VITE_API_URL
 */
export const resolveAssetUrl = (url) => {
  if (!url || typeof url !== 'string') return '';
  if (/^(https?:|blob:|data:)/i.test(url)) return url;
  if (API_ORIGIN && url.startsWith('/uploads/')) {
    return `${API_ORIGIN}${url}`;
  }
  return url;
};

async function request(endpoint, options = {}) {
  const token = getSessionToken();
  const config = {
    ...options,
    credentials: 'include',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers
    }
  };

  // If body is JSON object (not FormData)
  if (config.body && !(config.body instanceof FormData)) {
    config.headers['Content-Type'] = 'application/json';
    config.body = JSON.stringify(config.body);
  }

  const response = await fetch(`${API_BASE}${endpoint}`, config);
  const data = await response.json().catch(() => {
    const isColdStartOrGateway = response.status === 502 || response.status === 503 || response.status === 504;
    return {
      success: false,
      message: isColdStartOrGateway
        ? 'Backend server is starting up or temporarily unavailable. Please try again in a few seconds.'
        : 'An unexpected response was received from the server.'
    };
  });

  if (!response.ok) {
    if (response.status === 401 && endpoint !== '/auth/login') {
      clearAdminSessionToken();
    }
    const error = new Error(data.message || `Request failed with status ${response.status}`);
    error.status = response.status;
    error.data = data;
    throw error;
  }

  return data;
}

export const api = {
  // Admin Authentication & Account Management
  login: (credentials) => request('/auth/login', { method: 'POST', body: credentials }),
  logout: () => request('/auth/logout', { method: 'POST' }),
  getMe: () => request('/auth/me'),

  // Admin Profile & Password Management
  updateProfile: (profileData) => request('/auth/profile', { method: 'PATCH', body: profileData }),
  requestEmailChangeOtp: (newEmail) => request('/auth/profile/email-otp', { method: 'POST', body: { newEmail } }),
  requestPasswordChangeOtp: () => request('/auth/password/otp', { method: 'POST' }),
  changePassword: (data) => request('/auth/password/change', { method: 'POST', body: data }),

  // Admin Password Recovery
  forgotPassword: (data) => request('/auth/forgot-password', { method: 'POST', body: data }),
  verifyResetOtp: (data) => request('/auth/verify-reset-otp', { method: 'POST', body: data }),
  resetPassword: (data) => request('/auth/reset-password', { method: 'POST', body: data }),

  // Public Guest Storefront Products & Authoritative Cart Validation
  getProducts: (params = '') => request(`/products${params}`),
  getProductById: (id) => request(`/products/${id}`),
  validateGuestCart: (items, strict = false) =>
    request('/products/validate-cart', {
      method: 'POST',
      body: strict ? { items, strict: true } : { items }
    }),

  // Public Settings
  getWhatsAppNumber: () => request('/settings/whatsapp'),

  // Logistics & Delivery Pricing
  getLogisticsQuote: (latitude, longitude, address = '') =>
    request('/logistics/quote', { method: 'POST', body: { latitude, longitude, address } }),

  // Admin APIs (Protected by backend session & admin role)
  getAdminStats: () => request('/admin/stats'),
  getAdminProducts: (params = '') => request(`/admin/products${params}`),
  getAdminProductById: (id) => request(`/admin/products/${id}`),
  createProduct: (formData) => request('/admin/products', { method: 'POST', body: formData }),
  updateProduct: (id, formDataOrJson) => request(`/admin/products/${id}`, { method: 'PATCH', body: formDataOrJson }),
  updateProductPrice: (id, priceData) => request(`/admin/products/${id}/price`, { method: 'PATCH', body: priceData }),
  updateStock: (id, stockOrPayload) =>
    request(`/admin/products/${id}/stock`, {
      method: 'PATCH',
      body:
        typeof stockOrPayload === 'object' && stockOrPayload !== null
          ? stockOrPayload
          : { stockQuantity: stockOrPayload }
    }),
  deductOrderStock: (payload) => request('/admin/stock/deduct-order', { method: 'POST', body: payload }),
  deleteProduct: (id) => request(`/admin/products/${id}`, { method: 'DELETE' }),
  getAdminWhatsApp: () => request('/admin/settings/whatsapp'),
  updateAdminWhatsApp: (whatsappNumber) => request('/admin/settings/whatsapp', { method: 'PATCH', body: { whatsappNumber } }),
  getAdminEmailSettings: () => request('/admin/settings/email'),
  updateAdminEmailSettings: (settings) => request('/admin/settings/email', { method: 'PATCH', body: settings }),
  testAdminEmailSettings: (testData) => request('/admin/settings/email/test', { method: 'POST', body: testData })
};
