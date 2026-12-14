/**
 * Reads tokens from the browser's local storage,
 * writes tokens to it, and clears them.
 *
 * Everything lives entirely in the browser's storage.
 */

const ACCESS_TOKEN_KEY = 'access_token';
const REFRESH_TOKEN_KEY = 'refresh_token';

export const tokenStorage = {
    getAccessToken: () => localStorage.getItem(ACCESS_TOKEN_KEY),  // reads the access token from browser storage
    getRefreshToken: () => localStorage.getItem(REFRESH_TOKEN_KEY), // reads the refresh token from browser storage
    setTokens: (access, refresh) => {
        if (access) localStorage.setItem(ACCESS_TOKEN_KEY, access);
        if (refresh) localStorage.setItem(REFRESH_TOKEN_KEY, refresh);
    },
    clearTokens: () => {
        localStorage.removeItem(ACCESS_TOKEN_KEY);
        localStorage.removeItem(REFRESH_TOKEN_KEY);
    },
};