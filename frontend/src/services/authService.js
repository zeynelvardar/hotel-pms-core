/**
 * Login İşlemini Yönetir (Login.jsx'deki formlardan veri buraya gelir.)
 *
 * authService.js Kimlik doğrulama (authentication) işlemlerini tek bir
 * merkezde yöneten Service katmanı modülüdür.
 *
 * Ağ trafiğini yönetir: Backend'deki Django API ENDPOINT'lere ağ isteği atar.
 *
 * Gelen veriyi karşılar ve doğrular.
 */

import api from './api';
import { tokenStorage } from './tokenStorage';

function parseRetryAfterSeconds(headers) {
  if (!headers) return null;
  const raw = headers['retry-after'] ?? headers['Retry-After'];
  if (!raw) return null;

  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.ceil(seconds);
  }

  const parsedDate = Date.parse(raw);
  if (!Number.isNaN(parsedDate)) {
    const diffSeconds = Math.ceil((parsedDate - Date.now()) / 1000);
    return diffSeconds > 0 ? diffSeconds : null;
  }

  return null;
}

export const authService = {
  login: async (username, password) => {
    try {
      const response = await api.post('token/', { username, password });
      const { access, refresh } = response.data || {};

      // Beklenmedik payload durumunda storage'a undefined yazılmasını önler.
      if (access && refresh) {
        tokenStorage.setTokens(access, refresh);
      }

      return response.data;
    } catch (error) {
      if (error?.response?.status === 429) {
        error.retryAfterSeconds = parseRetryAfterSeconds(error.response.headers);
      }
      throw error;
    }
  },

  logout: () => {
    tokenStorage.clearTokens();
  },
};