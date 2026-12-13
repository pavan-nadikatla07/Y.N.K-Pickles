import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { api, setAdminSessionToken, clearAdminSessionToken } from '../services/api.js';

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  const checkAuth = useCallback(async () => {
    try {
      let data;
      try {
        data = await api.getMe();
      } catch (firstErr) {
        const isTransient =
          firstErr?.status === 502 ||
          firstErr?.status === 503 ||
          firstErr?.status === 504 ||
          firstErr?.name === 'TypeError';
        if (isTransient) {
          await new Promise((r) => setTimeout(r, 250));
          data = await api.getMe();
        } else {
          throw firstErr;
        }
      }

      if (data.success && data.user) {
        setUser(data.user);
      } else {
        setUser(null);
      }
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  const login = async (identifier, password) => {
    const cleanId = String(identifier || '').trim();
    const data = await api.login({ identifier: cleanId, phone: cleanId, password });
    if (data.success && data.user) {
      if (data.user.role === 'admin' && data.token) {
        setAdminSessionToken(data.token);
      } else {
        clearAdminSessionToken();
      }
      setUser(data.user);
      return data.user;
    }
    throw new Error(data.message || 'Login failed');
  };

  const logout = async () => {
    clearAdminSessionToken();
    try {
      await api.logout();
    } catch {
      // Ignore network errors on logout
    } finally {
      setUser(null);
    }
  };

  const value = {
    user,
    loading,
    isAuthenticated: Boolean(user),
    isAdmin: user?.role === 'admin',
    isCustomer: user?.role === 'customer',
    login,
    logout,
    refreshUser: checkAuth
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
