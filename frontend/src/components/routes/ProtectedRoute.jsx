/**
 * Route guard component.
 * Checks whether the user is logged in and has the required role
 * to access a page, and blocks access otherwise.
 */

import { Navigate, Outlet } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'


const ProtectedRoute = ({ allowedRoles = [] }) => {
  const { user } = useAuth();
  
  if (!user) {
    return <Navigate to="/login" replace />; // replace: prevents navigating back to the protected page.
  }

  if (allowedRoles.length > 0 && !allowedRoles.includes(user.role)) {
    return <Navigate to="/unauthorized" replace />;
  }

  return <Outlet/>;
};

export default ProtectedRoute;