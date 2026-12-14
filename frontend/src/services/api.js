/**
 * Central Axios client
 * - Dynamically attaches a Bearer access token to outgoing requests.
 * - Silently refreshes the token via the Refresh Token when access expires (401).
 * - Exempts login requests from the interceptor so errors flow back to the form layer.
 */

import axios from 'axios';
import { tokenStorage } from './tokenStorage';

const baseURL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000/api/';

const api = axios.create({
  baseURL,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Request Interceptor: injects the Access Token into every request
api.interceptors.request.use(
  (config) => {
    const token = tokenStorage.getAccessToken();
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Response Interceptor: handles 401 authorization errors and the token refresh flow
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;

    // 1. If a Login or Refresh request returns 401, don't intervene; pass the error straight to the Login component
    const isAuthEndpoint = originalRequest?.url?.includes('token/');
    if (isAuthEndpoint) {
      return Promise.reject(error);
    }

    // 2. On 401 for regular operational requests, start the token refresh cycle
    if (error.response?.status === 401 && !originalRequest._retry) {
      originalRequest._retry = true;

      try {
        const refresh = tokenStorage.getRefreshToken();
        if (!refresh) {
          throw new Error('Refresh token not found');
        }

        // Use the configured baseURL instead of a hardcoded URL
        const normalizedBaseURL = baseURL.endsWith('/') ? baseURL : `${baseURL}/`;
        const res = await axios.post(`${normalizedBaseURL}token/refresh/`, {
          refresh,
        });

        if (res.status === 200) {
          tokenStorage.setTokens(res.data.access, null);
          originalRequest.headers.Authorization = `Bearer ${res.data.access}`;
          return api(originalRequest);
        }
      } catch (refreshError) {
        tokenStorage.clearTokens();

        // Redirect to login unless the user is already on the login screen
        if (window.location.pathname !== '/login') {
          window.location.href = '/login';
        }

        return Promise.reject(refreshError);
      }
    }

    return Promise.reject(error);
  }
);

export default api;