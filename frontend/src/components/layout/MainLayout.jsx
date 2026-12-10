// Desk ekibinin göreceği ana iskelet, yönetim kabuğudur.

import { Outlet, NavLink, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { LayoutDashboard, Users, BedDouble, BarChart3, LogOut } from 'lucide-react';
import { Toaster } from 'react-hot-toast';

// DRY Prensibi: Sidebar menüsü ve üst sayfa başlığı tek merkezden yönetilir
const NAV_ITEMS = [
  { to: '/', label: 'Front Desk', title: 'Operasyon Ekranı', icon: LayoutDashboard, end: true },
  { to: '/rack', label: 'Room Rack', title: 'Oda Durum Panosu (Room Rack)', icon: BedDouble },
  { to: '/forecast', label: 'Forecast', title: 'Doluluk Tahmini (Forecast)', icon: BarChart3 },
  { to: '/guests', label: 'Misafirler', title: 'Misafir Yönetimi', icon: Users },
];

const MainLayout = () => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const currentNavItem = NAV_ITEMS.find((item) => item.to === location.pathname);
  const pageTitle = currentNavItem?.title || 'Operasyon Ekranı';

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  return (
    <div className="flex h-screen bg-canvas">
      <Toaster position="top-right" />

      {/* Sidebar */}
      <aside className="w-60 shrink-0 bg-side text-side-text flex flex-col">
        <div className="px-6 py-6">
          <h1 className="text-lg font-semibold tracking-tight text-paper-50">HOTEL PMS CORE</h1>
          <span className="mt-1 block h-px w-8 bg-brass-400" aria-hidden="true" />
        </div>
        <nav className="flex-1 px-3 space-y-1">
          {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `flex h-10 items-center gap-3 px-3 rounded-lg text-sm font-medium transition duration-150 motion-reduce:transition-none ${
                  isActive
                    ? 'bg-side-hover text-paper-50 shadow-[inset_2px_0_0_theme(colors.brass.400)]'
                    : 'text-side-text hover:bg-side-hover hover:text-paper-50'
                }`
              }
            >
              <Icon size={18} strokeWidth={1.75} /> {label}
            </NavLink>
          ))}
        </nav>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col overflow-hidden">
        <header className="h-16 bg-surface border-b border-line flex items-center justify-between px-8 shrink-0">
          <h2 className="text-2xl font-semibold tracking-tight text-ink">{pageTitle}</h2>
          <div className="flex items-center gap-4">
            <div className="text-right">
              <p className="text-sm font-medium text-ink-soft">{user?.username}</p>
              <p className="text-[11px] font-medium uppercase tracking-wider text-ink-muted">{user?.role}</p>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              title="Çıkış Yap"
              className="inline-flex size-9 items-center justify-center rounded-lg text-ink-muted hover:bg-sunken hover:text-ink transition duration-150 motion-reduce:transition-none cursor-pointer"
            >
              <LogOut size={18} strokeWidth={1.75} />
            </button>
          </div>
        </header>

        <main className="flex-1 overflow-x-hidden overflow-y-auto px-8 py-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
};

export default MainLayout;
