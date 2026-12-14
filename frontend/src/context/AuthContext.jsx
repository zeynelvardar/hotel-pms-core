/**
 * AuthContext
 * Manages the authentication state across the entire application.
 * Centralizes token decoding, login/logout and authorization state.
 */

import { createContext, useState, useEffect, useContext } from 'react';
import { jwtDecode } from 'jwt-decode';
import { tokenStorage } from '../services/tokenStorage';
import { authService } from '../services/authService';

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
    const [user, setUser] = useState(null);
    const [loading, setLoading] = useState(true);

    // Validate the existing token when the app first loads or the page is refreshed
    useEffect(() => {
        const token = tokenStorage.getAccessToken();
        if (token) {
            try {
                const decodedUser = jwtDecode(token);
                // Check whether the token has expired (exp is in seconds)
                if (decodedUser.exp && decodedUser.exp * 1000 < Date.now()) {
                    tokenStorage.clearTokens();
                    setUser(null);
                } else {
                    setUser(decodedUser);
                }
            } catch (error) {
                console.error('Invalid or corrupted session token:', error);
                tokenStorage.clearTokens();
                setUser(null);
            }
        }
        setLoading(false);
    }, []);

    /**
     * Logs the user in.
     * On failure, resets the state and rethrows the error to the Login component.
     */
    const login = async (username, password) => {
        try {
            const data = await authService.login(username, password);

            if (!data?.access) {
                throw new Error('No valid session key was received from the server.');
            }

            const decoded = jwtDecode(data.access);
            setUser(decoded);
            return decoded;
        } catch (error) {
            setUser(null);
            // Rethrown so the catch block in the Login component can catch it and show a toast
            throw error;
        }
    };

    /**
     * Safely ends the session.
     */
    const logout = () => {
        try {
            authService.logout();
        } finally {
            tokenStorage.clearTokens();
            setUser(null);
        }
    };

    // Prevent child components from rendering until the initial session check completes
    if (loading) {
        return (
            <div className="flex h-screen items-center justify-center bg-slate-900 text-white font-semibold">
                Checking session...
            </div>
        );
    }

    return (
        <AuthContext.Provider value={{ user, login, logout, loading }}>
            {children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => {
    const context = useContext(AuthContext);
    if (!context) {
        throw new Error('useAuth hook must be used within an AuthProvider.');
    }
    return context;
};