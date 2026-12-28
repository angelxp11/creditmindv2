import React, { useEffect, useState } from "react";
import { onAuthStateChanged, signOut } from "firebase/auth";

import { auth } from "./server/api";

import Login from "./components/login/login";
import Home from "./components/home/home";
import PQR from "./components/pqr/pqr";
import Cuentas from "./components/cuentas/cuentas";
import Deudas from "./components/deudas/deudas";
import Movimientos from "./components/movimientos/movimientos";
import Presupuesto from "./components/movimientos/presupuesto/presupuesto";
import VerMovimientos from "./components/movimientos/vermovimientos/vermovimientos";
import Ingresos from "./components/movimientos/ingresos/ingresos";
import Transferencia from "./components/movimientos/ingresos/tranferencia/transferencia";
import Obligaciones from "./components/movimientos/obligaciones/obligaciones";
import Lugar from "./components/lugares/lugar";

import Loading from "./resources/loading/loading";
import ToastContainer from "./resources/toastcontainer/ToastContainer";
import Navbar from "./resources/navbar/navbar";
import ConfirmModal from "./resources/modalquestion/modalquestion";
import AccountSwitcher from "./components/accountSwitcher/AccountSwitcher";
import {
  getSavedAccounts,
  saveAccount,
} from "./components/accountSwitcher/accountStorage";

function App() {
  const [user, setUser] = useState(null);
  const [checkingAuth, setCheckingAuth] = useState(true);

  const [showLogoutModal, setShowLogoutModal] = useState(false);
  const [showCuentas, setShowCuentas] = useState(false);
  const [showDeudas, setShowDeudas] = useState(false);
  const [showMovimientos, setShowMovimientos] = useState(false);
  const [quickPaymentMode, setQuickPaymentMode] = useState(false);
  const [showPresupuesto, setShowPresupuesto] = useState(false);
  const [showVerMovimientos, setShowVerMovimientos] = useState(false);
  const [showIngresos, setShowIngresos] = useState(false);
  const [showTransferencia, setShowTransferencia] = useState(false);
  const [showObligaciones, setShowObligaciones] = useState(false);
  const [showLugares, setShowLugares] = useState(false);
  const [showAccountSwitcher, setShowAccountSwitcher] = useState(false);
  const [savedAccounts, setSavedAccounts] = useState(getSavedAccounts);

  const [modalData, setModalData] = useState({
    title: "",
    question: "",
  });

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setCheckingAuth(false);
      if (currentUser) {
        saveAccount(currentUser);
        setSavedAccounts(getSavedAccounts());
      }
    });

    return () => unsubscribe();
  }, []);

  useEffect(() => {
    const refreshAccounts = () => setSavedAccounts(getSavedAccounts());
    window.addEventListener("saved-accounts-changed", refreshAccounts);
    return () => window.removeEventListener("saved-accounts-changed", refreshAccounts);
  }, []);

  const handleLogout = async () => {
    try {
      await signOut(auth);
      setShowLogoutModal(false);
    } catch (error) {
      console.error(error);
    }
  };

  if (checkingAuth) {
    return (
      <>
        <ToastContainer />
        <Loading message="Verificando sesión..." />
      </>
    );
  }

  return (
    <>
      <ToastContainer />

      {user ? (
        <>
          <Navbar
            onSwitchAccount={() => setShowAccountSwitcher(true)}
            onLogout={(data) => {
              setModalData(data);
              setShowLogoutModal(true);
            }}
            onOpenCuentas={() => {
              setShowCuentas(true);
              setShowObligaciones(false);
              setShowPresupuesto(false);
              setShowDeudas(false);
              setShowMovimientos(false);
              setShowVerMovimientos(false);
              setShowIngresos(false);
              setShowTransferencia(false);
              setShowLugares(false);
            }}
            onOpenDeudas={() => {
              setShowDeudas(true);
              setShowObligaciones(false);
              setShowPresupuesto(false);
              setShowCuentas(false);
              setShowMovimientos(false);
              setShowVerMovimientos(false);
              setShowIngresos(false);
              setShowTransferencia(false);
              setShowLugares(false);
            }}
            onOpenMovimientos={() => {
              setQuickPaymentMode(false);
              setShowMovimientos(true);
              setShowObligaciones(false);
              setShowPresupuesto(false);
              setShowCuentas(false);
              setShowDeudas(false);
              setShowVerMovimientos(false);
              setShowIngresos(false);
              setShowTransferencia(false);
              setShowLugares(false);
            }}
            onOpenPresupuesto={() => {
              setShowPresupuesto(true);
              setShowObligaciones(false);
              setShowMovimientos(false);
              setShowCuentas(false);
              setShowDeudas(false);
              setShowVerMovimientos(false);
              setShowIngresos(false);
              setShowTransferencia(false);
              setShowLugares(false);
            }}
            onOpenIngresos={() => {
              setShowIngresos(true);
              setShowObligaciones(false);
              setShowPresupuesto(false);
              setShowCuentas(false);
              setShowDeudas(false);
              setShowMovimientos(false);
              setShowVerMovimientos(false);
              setShowTransferencia(false);
              setShowLugares(false);
            }}
            onOpenVerMovimientos={() => {
              setShowVerMovimientos(true);
              setShowObligaciones(false);
              setShowPresupuesto(false);
              setShowCuentas(false);
              setShowDeudas(false);
              setShowMovimientos(false);
              setShowIngresos(false);
              setShowTransferencia(false);
              setShowLugares(false);
            }}
            onOpenTransferencia={() => {
              setShowTransferencia(true);
              setShowObligaciones(false);
              setShowIngresos(false);
              setShowPresupuesto(false);
              setShowCuentas(false);
              setShowDeudas(false);
              setShowMovimientos(false);
              setShowVerMovimientos(false);
              setShowLugares(false);
            }}
            onGoHome={() => {
              setShowCuentas(false);
              setShowDeudas(false);
              setShowMovimientos(false);
              setShowPresupuesto(false);
              setShowVerMovimientos(false);
              setShowIngresos(false);
              setShowTransferencia(false);
              setShowObligaciones(false);
              setShowLugares(false);
            }}
            onOpenObligaciones={() => {
              setShowObligaciones(true);
              setShowCuentas(false);
              setShowDeudas(false);
              setShowMovimientos(false);
              setShowPresupuesto(false);
              setShowVerMovimientos(false);
              setShowIngresos(false);
              setShowTransferencia(false);
              setShowLugares(false);
            }}
            onOpenLugares={() => {
              setShowLugares(true);
              setShowCuentas(false);
              setShowDeudas(false);
              setShowMovimientos(false);
              setShowPresupuesto(false);
              setShowVerMovimientos(false);
              setShowIngresos(false);
              setShowTransferencia(false);
              setShowObligaciones(false);
            }}
          />

          <Cuentas
            isOpen={showCuentas}
            onClose={() => setShowCuentas(false)}
          />

          <Deudas
            isOpen={showDeudas}
            onClose={() => setShowDeudas(false)}
          />

          <Movimientos
            isOpen={showMovimientos}
            quickMode={quickPaymentMode}
            onClose={() => {
              setShowMovimientos(false);
              setQuickPaymentMode(false);
            }}
          />

          <Presupuesto
            isOpen={showPresupuesto}
            onClose={() => setShowPresupuesto(false)}
          />

          <Ingresos
            isOpen={showIngresos}
            onClose={() => setShowIngresos(false)}
          />

          <Transferencia
            isOpen={showTransferencia}
            onClose={() => setShowTransferencia(false)}
          />

          <Obligaciones
            isOpen={showObligaciones}
            onClose={() => setShowObligaciones(false)}
            onOpenCuentas={() => {
              setShowObligaciones(false);
              setShowCuentas(true);
            }}
          />

          <VerMovimientos
            isOpen={showVerMovimientos}
            onClose={() => setShowVerMovimientos(false)}
          />
          <Lugar isOpen={showLugares} />

          {!showCuentas &&
            !showDeudas &&
            !showMovimientos &&
            !showPresupuesto &&
            !showVerMovimientos &&
            !showIngresos &&
            !showTransferencia &&
            !showObligaciones &&
            !showLugares && (
              <Home
                onQuickPayment={() => {
                  setQuickPaymentMode(true);
                  setShowMovimientos(true);
                }}
              />
            )}

          <PQR />

          <AccountSwitcher
            isOpen={showAccountSwitcher}
            onClose={() => setShowAccountSwitcher(false)}
            accounts={savedAccounts}
            currentUser={user}
          />

          <ConfirmModal
            isOpen={showLogoutModal}
            title={modalData.title}
            description={modalData.question}
            confirmText="Cerrar sesión"
            cancelText="Cancelar"
            onConfirm={handleLogout}
            onCancel={() => setShowLogoutModal(false)}
          />
        </>
      ) : (
        <Login />
      )}
    </>
  );
}

export default App;