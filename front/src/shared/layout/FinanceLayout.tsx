import { useId, useState, type ReactNode } from 'react';
import { rrhhPortal, useFinanceSession } from '../../app/FinanceSession';
import { CrmNotifications } from '../../features/notifications/CrmNotifications';
import { clearFinanceToken } from '../services/api/session-token';
import { currentSession, setSession } from '../services/api/session';
import { LesgoBrand } from './LesgoBrand';

export type FinancePage = 'Dashboard' | 'Registro de pagos' | 'Registrar pago' | 'Emisión de informes' | 'Configuraciones';

type IconName = 'dashboard' | 'payments' | 'register' | 'reports' | 'settings' | 'user' | 'bell' | 'logout';

const navigation: { page: FinancePage; label: string; icon: IconName }[] = [
  { page: 'Dashboard', label: 'Dashboard', icon: 'dashboard' },
  { page: 'Registro de pagos', label: 'Gestión de caja', icon: 'payments' },
  { page: 'Registrar pago', label: 'Registrar pago', icon: 'register' },
  { page: 'Emisión de informes', label: 'Emisión de informes', icon: 'reports' },
  { page: 'Configuraciones', label: 'Configuraciones', icon: 'settings' },
];

// El rol CAJERO opera la caja, pero no administra Finanzas: las páginas de
// informes y configuración (eventos de integración, solo ADMIN en la API) quedan fuera.
const paginasSoloAdmin: FinancePage[] = ['Emisión de informes', 'Configuraciones'];

export function puedeVerPagina(role: string | undefined, page: FinancePage): boolean {
  return role === 'ADMIN' || !paginasSoloAdmin.includes(page);
}

function Icon({ name, size = 24 }: { name: IconName; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true as const,
  };

  switch (name) {
    case 'dashboard':
      return (
        <svg {...common}>
          <path d="M3 13h8V3H3v10Zm10 8h8V11h-8v10Zm0-18v6h8V3h-8ZM3 21h8v-6H3v6Z" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'payments':
      return (
        <svg {...common}>
          <rect x="2.5" y="5" width="19" height="14" rx="2" />
          <path d="M3 9h18M6 15h4m-4 2h7" />
        </svg>
      );
    case 'register':
      return (
        <svg {...common}>
          <path d="M14 2.5H6a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-11l-6-6Z" />
          <path d="M14 2.5v6h6M12 11.5v6m-3-3h6" />
        </svg>
      );
    case 'reports':
      return (
        <svg {...common}>
          <rect x="3" y="2.5" width="18" height="19" rx="2" />
          <path d="m7 15 3-3 2 2 5-6m-1 0h3v3M7 18v-1m4 1v-3m4 3v-5m4 5v-2" />
        </svg>
      );
    case 'settings':
      return (
        <svg {...common}>
          <path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z" />
          <path d="m19.4 15 .1.1 1.2 1-1.5 2.6-1.5-.6a8 8 0 0 1-1.6.9l-.3 1.6h-3l-.3-1.6a8 8 0 0 1-1.6-.9l-1.5.6-1.5-2.6 1.2-1a7 7 0 0 1 0-1.9l-1.2-1 1.5-2.6 1.5.6a8 8 0 0 1 1.6-.9l.3-1.6h3l.3 1.6a8 8 0 0 1 1.6.9l1.5-.6 1.5 2.6-1.2 1a7 7 0 0 1 0 1.9Z" transform="translate(-1 -2)" />
        </svg>
      );
    case 'user':
      return (
        <svg {...common} fill="currentColor" stroke="none">
          <circle cx="12" cy="8" r="4" />
          <path d="M4 21v-2a8 8 0 0 1 16 0v2H4Z" />
        </svg>
      );
    case 'bell':
      return (
        <svg {...common}>
          <path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9Zm-8 12h4" />
        </svg>
      );
    case 'logout':
      return (
        <svg {...common}>
          <path d="M10 17 15 12 10 7m5 5H3" />
          <path d="M13 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6" />
        </svg>
      );
  }
}

export function FinanceLayout({
  activePage,
  onNavigate,
  footerNote = 'Datos de demostración',
  layoutClassName = '',
  children,
}: {
  activePage: FinancePage;
  onNavigate: (page: FinancePage) => void;
  footerNote?: string;
  layoutClassName?: string;
  children: ReactNode;
}) {
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const session = useFinanceSession() ?? currentSession()?.user;
  const profile = session;
  const profileId = useId();
  const profileTitleId = useId();
  const email = profile && 'email' in profile && typeof profile.email === 'string' ? profile.email : null;

  return (
    <div className={`dashboard-shell ${layoutClassName}`.trim()}>
      <header className="topbar">
        <a className="brand" href="#inicio" aria-label="LESGO, inicio" onClick={() => onNavigate('Dashboard')}>
          <LesgoBrand />
        </a>
        <nav className="header-nav" aria-label="Navegación principal">
          {navigation.filter((item) => puedeVerPagina(session?.role, item.page)).map((item) => (
            <button
              className={`header-nav-link${activePage === item.page ? ' is-active' : ''}`}
              key={item.page}
              type="button"
              aria-current={activePage === item.page ? 'page' : undefined}
              onClick={() => onNavigate(item.page)}
            >
              <Icon name={item.icon} size={18} />
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="header-actions">
          <button className="header-action" type="button" aria-label="Mi Perfil" popoverTarget={profileId}>
            <Icon name="user" size={21} />
            <span className="action-label">{profile?.username ?? 'Mi Perfil'}</span>
          </button>
          <section className="profile-popover" id={profileId} popover="auto" role="dialog" aria-labelledby={profileTitleId}>
            <div className="profile-heading">
              <div><p>LESGO · FINANZAS</p><h2 id={profileTitleId}>Mi perfil</h2></div>
              <button className="profile-close" type="button" aria-label="Cerrar perfil" popoverTarget={profileId} popoverTargetAction="hide">×</button>
            </div>
            {profile ? <dl className="profile-details">
              <div><dt>Usuario</dt><dd>{profile.username}</dd></div>
              {email && <div><dt>Correo</dt><dd>{email}</dd></div>}
              <div><dt>ID de usuario</dt><dd>{profile.id}</dd></div>
              <div><dt>Rol en Finanzas</dt><dd>{profile.role === 'ADMIN' ? 'Administrador' : profile.role === 'CAJERO' ? 'Cajero' : profile.role}</dd></div>
            </dl> : <p className="profile-unavailable">No hay información de perfil disponible.</p>}
          </section>
          <div className="notification-wrap">
            <button
              className="header-action"
              type="button"
              aria-label="Notificaciones"
              aria-expanded={notificationsOpen}
              aria-controls={notificationsOpen ? 'crm-notifications' : undefined}
              onClick={() => setNotificationsOpen((isOpen) => !isOpen)}
            >
              <Icon name="bell" size={22} />
              <span className="action-label">Notificaciones</span>
            </button>
            {notificationsOpen && <CrmNotifications key={session?.id} puedeConsultar={session?.role === 'ADMIN'} />}
          </div>
          <button className="header-action" type="button" aria-label={rrhhPortal ? 'Volver al portal LESGO' : 'Cerrar sesión'}
            onClick={rrhhPortal ? () => { clearFinanceToken(); window.location.assign(rrhhPortal); } : () => setSession(null)}>
            <Icon name="logout" size={21} />
            <span className="action-label">{rrhhPortal ? 'Volver al portal' : 'Cerrar sesión'}</span>
          </button>
        </div>
      </header>

      <div className="workspace">{children}</div>

      <footer className="footer">
        © 2023 Juguetes LESGO S.A. Todos los derechos reservados.
        <span>{footerNote}</span>
      </footer>
    </div>
  );
}
