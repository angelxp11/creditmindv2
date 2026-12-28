import React, { useEffect, useState } from "react";
import Configuration from "../../components/configuration/configuration";
import AdminPR from "../../components/pqr/admin/adminpr";
import { auth } from "../../server/api";
import { onAuthStateChanged } from "firebase/auth";
import "./navbar.css";

const ADMIN_EMAIL = "jocheangel728@gmail.com";

/* ── Íconos SVG inline ─────────────────────────── */
const IconHome     = () => <svg viewBox="0 0 24 24" strokeWidth="2"><path d="M3 12L12 3l9 9"/><path d="M9 21V12h6v9"/></svg>;
const IconWallet   = () => <svg viewBox="0 0 24 24" strokeWidth="2"><rect x="2" y="7" width="20" height="14" rx="3"/><path d="M16 3l-4 4-4-4"/><circle cx="16" cy="14" r="1.5" fill="currentColor" stroke="none"/></svg>;
const IconDebt     = () => <svg viewBox="0 0 24 24" strokeWidth="2"><circle cx="12" cy="11" r="8"/><path d="M12 7v8M9 11h6"/><path d="M7 7l-2-2M17 7l2-2"/></svg>;
const IconPay      = () => <svg viewBox="0 0 24 24" strokeWidth="2"><rect x="2" y="5" width="20" height="14" rx="3"/><path d="M2 10h20"/></svg>;
const IconIncome   = () => <svg viewBox="0 0 24 24" strokeWidth="2"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M12 16V8m-3 3 3-3 3 3"/></svg>;
const IconTransfer = () => <svg viewBox="0 0 24 24" strokeWidth="2"><path d="M4 8h15l-3-3m4 11H5l3 3"/></svg>;
const IconObligation = () => <svg viewBox="0 0 24 24" strokeWidth="2"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M8 2v4M16 2v4M3 9h18M8 14l2.5 2.5L16 12"/></svg>;
const IconBudget   = () => <svg viewBox="0 0 24 24" strokeWidth="2"><path d="M4 19V5h16v14"/><path d="M8 9h8M8 13h8M8 17h5"/><path d="M4 10h16"/></svg>;
const IconList     = () => <svg viewBox="0 0 24 24" strokeWidth="2"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>;
const IconPlace    = () => <svg viewBox="0 0 24 24" strokeWidth="2"><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/></svg>;
const IconSettings = () => <svg viewBox="0 0 24 24" strokeWidth="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>;
const IconLogout   = () => <svg viewBox="0 0 24 24" strokeWidth="2"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>;
const IconAdmin    = () => <svg viewBox="0 0 24 24" strokeWidth="2"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/></svg>;
const IconCredit   = () => <svg viewBox="0 0 24 24" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2z"/><path d="M12 6v6l4 2"/></svg>;
const IconAccounts = () => <svg viewBox="0 0 24 24" strokeWidth="2"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></svg>;

/* ── Botón desktop ─────────────────────────────── */
const NavBtn = ({ icon, label, onClick, className = "" }) => (
  <button className={`nav-btn ${className}`} onClick={onClick}>
    {icon}
    {label}
  </button>
);

const NavDropdown = ({ icon, label, items, openMenu, setOpenMenu, menuKey, isAdmin }) => (
  <div className={`nav-dropdown ${openMenu === menuKey ? "open" : ""}`}>
    <button
      type="button"
      className="nav-btn nav-dropdown__trigger"
      onClick={() => setOpenMenu(openMenu === menuKey ? "" : menuKey)}
      aria-expanded={openMenu === menuKey}
    >
      {icon}
      {label}
      <span className="nav-dropdown__chevron">⌄</span>
    </button>
    <div className="nav-dropdown__menu">
      {items
        .filter((item) => item.adminOnly !== true || isAdmin)
        .map((item) => (
          <button
            type="button"
            className={`nav-dropdown__item ${item.danger ? "nav-dropdown__item--danger" : ""}`}
            key={item.label}
            onClick={() => {
              setOpenMenu("");
              item.onClick();
            }}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
    </div>
  </div>
);

/* ── Botón mobile ──────────────────────────────── */
const MobileBtn = ({ icon, label, onClick, className = "" }) => (
  <button className={`nav-mobile-btn ${className}`} onClick={onClick}>
    {icon}
    <span className="nav-mobile-btn__label">{label}</span>
    <span className="nav-mobile-btn__arrow">›</span>
  </button>
);

/* ── Componente principal ──────────────────────── */
const Navbar = ({ onLogout, onSwitchAccount, onOpenCuentas, onOpenDeudas, onOpenMovimientos, onOpenPresupuesto, onOpenVerMovimientos, onOpenIngresos, onOpenTransferencia, onOpenObligaciones, onOpenLugares, onGoHome }) => {
  const [open, setOpen]           = useState(false);
  const [showNavbar, setShowNavbar] = useState(true);
  const [showConfig, setShowConfig] = useState(false);
  const [showAdminPR, setShowAdminPR] = useState(false);
  const [isAdmin, setIsAdmin]     = useState(false);
  const [openMenu, setOpenMenu] = useState("");

  /* Ocultar navbar al hacer scroll hacia abajo */
  useEffect(() => {
    let lastScroll = 0;
    const handleScroll = () => {
      const cur = window.pageYOffset;
      setShowNavbar(cur <= lastScroll || cur <= 80);
      lastScroll = cur;
    };
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  /* Detectar admin */
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) =>
      setIsAdmin(!!(user && user.email === ADMIN_EMAIL))
    );
    return () => unsub();
  }, []);

  /* Bloquear scroll del body cuando el menú mobile está abierto */
  useEffect(() => {
    document.body.style.overflow = open ? "hidden" : "";
    return () => { document.body.style.overflow = ""; };
  }, [open]);

  const close = () => {
    setOpen(false);
    setOpenMenu("");
  };

  const handleLogout = () => {
    close();
    onLogout({ title: "¿Cerrar sesión?", question: "Si continúas, tu sesión actual se cerrará." });
  };

  const handleConfig = () => { close(); setShowConfig(true); };
  const handleAdmin  = () => { close(); setShowAdminPR(true); };

  return (
    <>
      <div className="navbar-spacer" />

      {/* ── NAVBAR DESKTOP ── */}
      <nav className={`navbar ${showNavbar ? "visible" : "hidden"}`}>

        {/* Logo */}
        <div className="nav-logo">
          <div className="nav-logo__icon">
            <IconCredit />
          </div>
          <span className="nav-logo__wordmark">
            Credit<em>Mind</em>
          </span>
        </div>

        {/* Menú desktop */}
        <div className="navbar-desktop">
          <NavBtn icon={<IconHome />}   label="Inicio" onClick={() => { close(); onGoHome && onGoHome(); }} />
          <NavDropdown
            icon={<IconWallet />}
            label="Dinero"
            menuKey="money"
            openMenu={openMenu}
            setOpenMenu={setOpenMenu}
            isAdmin={isAdmin}
            items={[
              { icon: <IconWallet />, label: "Cuentas", onClick: () => onOpenCuentas() },
              { icon: <IconDebt />, label: "Deudas", onClick: () => onOpenDeudas && onOpenDeudas() },
            ]}
          />
          <NavDropdown
            icon={<IconList />}
            label="Movimientos"
            menuKey="movements"
            openMenu={openMenu}
            setOpenMenu={setOpenMenu}
            isAdmin={isAdmin}
            items={[
              { icon: <IconPay />, label: "Pagar", onClick: () => onOpenMovimientos() },
              { icon: <IconIncome />, label: "Ingresos", onClick: () => onOpenIngresos && onOpenIngresos() },
              { icon: <IconTransfer />, label: "Transferir", onClick: () => onOpenTransferencia && onOpenTransferencia() },
              { icon: <IconList />, label: "Ver movimientos", onClick: () => onOpenVerMovimientos() },
            ]}
          />
          <NavDropdown
            icon={<IconBudget />}
            label="Planificar"
            menuKey="planning"
            openMenu={openMenu}
            setOpenMenu={setOpenMenu}
            isAdmin={isAdmin}
            items={[
              { icon: <IconBudget />, label: "Presupuesto", onClick: () => onOpenPresupuesto && onOpenPresupuesto() },
              { icon: <IconObligation />, label: "Obligaciones", onClick: () => onOpenObligaciones && onOpenObligaciones() },
            ]}
          />
          <NavDropdown
            icon={<IconSettings />}
            label="Más"
            menuKey="more"
            openMenu={openMenu}
            setOpenMenu={setOpenMenu}
            isAdmin={isAdmin}
            items={[
              { icon: <IconPlace />, label: "Lugar", onClick: () => onOpenLugares && onOpenLugares() },
              { icon: <IconSettings />, label: "Configuración", onClick: handleConfig },
              { icon: <IconAccounts />, label: "Cambiar cuenta", onClick: () => onSwitchAccount && onSwitchAccount() },
              { icon: <IconAdmin />, label: "Solicitudes", onClick: handleAdmin, adminOnly: true },
              { icon: <IconLogout />, label: "Cerrar sesión", onClick: handleLogout, danger: true },
            ]}
          />
        </div>
      </nav>

      {/* ── HAMBURGER ── */}
      <button
        className={`hamburger ${open ? "active" : ""}`}
        onClick={() => setOpen((v) => !v)}
        aria-label={open ? "Cerrar menú" : "Abrir menú"}
        style={{ position: "fixed", top: "13px", right: "16px", zIndex: 1005 }}
      >
        <span className="hamburger__bar" />
        <span className="hamburger__bar" />
        <span className="hamburger__bar" />
      </button>

      {/* ── OVERLAY ── */}
      <div className={`mobile-overlay ${open ? "show" : ""}`} onClick={close} />

      {/* ── DRAWER MOBILE ── */}
      <div className={`mobile-menu ${open ? "show" : ""}`}>

        <div className="mobile-menu__header">
          <div className="nav-logo">
            <div className="nav-logo__icon">
              <IconCredit />
            </div>
            <span className="nav-logo__wordmark">
              Credit<em>Mind</em>
            </span>
          </div>
        </div>

        <div className="mobile-menu__group">
          <MobileBtn icon={<IconHome />} label="Inicio" onClick={() => { close(); onGoHome && onGoHome(); }} />

          <details className="mobile-menu__section">
            <summary><IconWallet /> Dinero <span>›</span></summary>
            <MobileBtn icon={<IconWallet />} label="Cuentas" onClick={() => { close(); onOpenCuentas(); }} />
            <MobileBtn icon={<IconDebt />} label="Deudas" onClick={() => { close(); onOpenDeudas && onOpenDeudas(); }} />
          </details>

          <details className="mobile-menu__section">
            <summary><IconList /> Movimientos <span>›</span></summary>
            <MobileBtn icon={<IconPay />} label="Pagar" onClick={() => { close(); onOpenMovimientos(); }} />
            <MobileBtn icon={<IconIncome />} label="Ingresos" onClick={() => { close(); onOpenIngresos && onOpenIngresos(); }} />
            <MobileBtn icon={<IconTransfer />} label="Transferir" onClick={() => { close(); onOpenTransferencia && onOpenTransferencia(); }} />
            <MobileBtn icon={<IconList />} label="Ver movimientos" onClick={() => { close(); onOpenVerMovimientos(); }} />
          </details>

          <details className="mobile-menu__section">
            <summary><IconBudget /> Planificar <span>›</span></summary>
            <MobileBtn icon={<IconBudget />} label="Presupuesto" onClick={() => { close(); onOpenPresupuesto && onOpenPresupuesto(); }} />
            <MobileBtn icon={<IconObligation />} label="Obligaciones" onClick={() => { close(); onOpenObligaciones && onOpenObligaciones(); }} />
          </details>
        </div>

        <div className="mobile-menu__group">
          <details className="mobile-menu__section">
            <summary><IconPlace /> Más <span>›</span></summary>
            <MobileBtn icon={<IconPlace />} label="Lugar" onClick={() => { close(); onOpenLugares && onOpenLugares(); }} />
            {isAdmin && (
              <MobileBtn icon={<IconAdmin />} label="Solicitudes (Admin)" onClick={handleAdmin} className="nav-mobile-btn--admin" />
            )}
          </details>
          <MobileBtn icon={<IconSettings />} label="Configuración"  onClick={handleConfig} />
          <MobileBtn icon={<IconAccounts />} label="Cambiar cuenta" onClick={() => { close(); onSwitchAccount && onSwitchAccount(); }} />
          <MobileBtn icon={<IconLogout />}   label="Cerrar sesión"  onClick={handleLogout} className="nav-mobile-btn--logout" />
        </div>

      </div>

      {/* ── MODALES ── */}
      <Configuration isOpen={showConfig}  onClose={() => setShowConfig(false)} />
      <AdminPR       isOpen={showAdminPR} onClose={() => setShowAdminPR(false)} />
    </>
  );
};

export default Navbar;