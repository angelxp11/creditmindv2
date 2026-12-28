import React, { useState } from "react";
import { GoogleAuthProvider, signInWithPopup, signOut } from "firebase/auth";
import { FaGoogle, FaEnvelope, FaTimes, FaTrash } from "react-icons/fa";
import { auth } from "../../server/api";
import { showToast } from "../../resources/toastcontainer/ToastContainer";
import {
  removeSavedAccount,
  setPendingSwitchEmail,
} from "./accountStorage";
import "./accountSwitcher.css";

const googleProvider = new GoogleAuthProvider();

const AccountSwitcher = ({ isOpen, onClose, accounts, currentUser }) => {
  const [switching, setSwitching] = useState(false);

  if (!isOpen) return null;

  const switchToAccount = async (account) => {
    if (account.uid === currentUser?.uid) {
      onClose();
      return;
    }

    setSwitching(true);
    try {
      await signOut(auth);

      if (account.provider === "google") {
        googleProvider.setCustomParameters({
          prompt: "select_account",
          login_hint: account.email,
        });
        await signInWithPopup(auth, googleProvider);
        showToast("Cuenta cambiada", "success");
      } else {
        setPendingSwitchEmail(account.email);
        showToast("Ingresa la contraseña de esta cuenta", "info");
      }
    } catch (error) {
      console.error(error);
      showToast(error.code || "No se pudo cambiar de cuenta", "error");
    } finally {
      setSwitching(false);
      onClose();
    }
  };

  const removeAccount = (event, uid) => {
    event.stopPropagation();
    removeSavedAccount(uid);
    window.dispatchEvent(new CustomEvent("saved-accounts-changed"));
  };

  return (
    <div className="account-switcher-overlay" onClick={() => !switching && onClose()}>
      <div className="account-switcher" onClick={(event) => event.stopPropagation()}>
        <div className="account-switcher__header">
          <div>
            <span className="account-switcher__eyebrow">Sesiones guardadas</span>
            <h2>Cambiar de cuenta</h2>
          </div>
          <button
            type="button"
            className="account-switcher__close"
            onClick={onClose}
            disabled={switching}
            aria-label="Cerrar"
          >
            <FaTimes />
          </button>
        </div>

        <div className="account-switcher__list">
          {accounts.map((account) => {
            const isCurrent = account.uid === currentUser?.uid;
            return (
              <div
                key={account.uid}
                className={`account-switcher__item ${isCurrent ? "active" : ""}`}
                onClick={() => !switching && switchToAccount(account)}
                role="button"
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    switchToAccount(account);
                  }
                }}
              >
                {account.photoURL ? (
                  <img
                    src={account.photoURL}
                    alt=""
                    className="account-switcher__avatar"
                  />
                ) : (
                  <div className="account-switcher__avatar account-switcher__avatar--initial">
                    {(account.displayName || account.email || "?").charAt(0).toUpperCase()}
                  </div>
                )}

                <div className="account-switcher__identity">
                  <strong>{account.displayName}</strong>
                  <span>{account.email}</span>
                </div>

                <div className="account-switcher__provider" title={account.provider === "google" ? "Google" : "Correo y contraseña"}>
                  {account.provider === "google" ? <FaGoogle /> : <FaEnvelope />}
                </div>

                {isCurrent ? (
                  <span className="account-switcher__current">Actual</span>
                ) : (
                  <button
                    type="button"
                    className="account-switcher__remove"
                    onClick={(event) => removeAccount(event, account.uid)}
                    disabled={switching}
                    aria-label={`Olvidar ${account.email}`}
                  >
                    <FaTrash />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export default AccountSwitcher;
