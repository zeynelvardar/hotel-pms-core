/**
- App.jsx: Centralized authentication, session state, JWT token, user role,
- and login/logout handling.
- (SPA navigation logic),
- Separates public routes from protected routes. (login = public)
 */

import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import ProtectedRoute from './components/routes/ProtectedRoute';
import MainLayout from './components/layout/MainLayout';
import Login from './pages/Login';
import RoomRack from './pages/RoomRack';
import Dashboard from './pages/Dashboard';
import Forecast from './pages/Forecast';

function App() {
  return (
    <AuthProvider>
      <Router>
        <Routes>
          {/* Public Route */}
          <Route path="/login" element={<Login />} />

          {/* Protected Routes (nested under Main Layout) */}
          <Route element={<ProtectedRoute />}>
            <Route element={<MainLayout />}>
              <Route path="/" element={<Dashboard />} />
              <Route path="/rack" element={<RoomRack />} />
              <Route path="/forecast" element={<Forecast />} />
            </Route>
          </Route>

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Router>
    </AuthProvider>
  );
}

export default App;