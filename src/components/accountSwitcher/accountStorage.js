const STORAGE_KEY = "creditmind.savedAccounts.v1";
const PENDING_EMAIL_KEY = "creditmind.pendingSwitchEmail";

export const getSavedAccounts = () => {
  try {
    const accounts = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(accounts) ? accounts : [];
  } catch {
    return [];
  }
};

export const saveAccount = (user) => {
  if (!user?.uid) return;

  const providerIds = user.providerData?.map((provider) => provider.providerId) || [];
  const account = {
    uid: user.uid,
    email: user.email || "",
    displayName: user.displayName || user.email || "Cuenta",
    photoURL: user.photoURL || "",
    provider: providerIds.includes("google.com") ? "google" : "password",
    updatedAt: Date.now(),
  };

  const accounts = getSavedAccounts().filter((item) => item.uid !== user.uid);
  localStorage.setItem(STORAGE_KEY, JSON.stringify([account, ...accounts]));
};

export const removeSavedAccount = (uid) => {
  const accounts = getSavedAccounts().filter((account) => account.uid !== uid);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(accounts));
};

export const setPendingSwitchEmail = (email) => {
  if (email) {
    localStorage.setItem(PENDING_EMAIL_KEY, email);
  }
};

export const consumePendingSwitchEmail = () => {
  const email = localStorage.getItem(PENDING_EMAIL_KEY) || "";
  localStorage.removeItem(PENDING_EMAIL_KEY);
  return email;
};
