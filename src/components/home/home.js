import React, { useEffect, useState } from "react";
import { Banknote, Check, ChevronLeft, ChevronRight, ClipboardPaste, CreditCard, Info, MapPin, Plus, Receipt, TrendingUp, X } from "lucide-react";
import { auth, db } from "../../server/api";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  where,
} from "firebase/firestore";
import Loading from "../../resources/loading/loading";
import { showToast } from "../../resources/toastcontainer/ToastContainer";
import {
  formatObligationDate,
  formatObligationSchedule,
  getHomePendingObligations,
  getLocalDateString,
  getNextDueDate,
  sortObligationsByDueDate,
} from "../movimientos/obligaciones/obligationUtils";
import { getAccountCardImage, preloadAccountCardImages } from "../../resources/imagenes/tarjetas/accountCard";
import {
  addCreditInstallmentToStatement,
  applyCreditPayment,
  applyCreditPurchase,
  getCreditInstallmentAmounts,
  getCreditInstallmentSchedule,
  getCreditUsageMetrics,
  getCreditStatementForPurchase,
} from "../cuentas/creditAccountUtils";
import {
  findWalletAccount,
  getShortcutTags,
  getShortcutTagSuggestions,
  parseShortcutMovement,
} from "./shortcutUtils";
import { calculateAccountSplit } from "../movimientos/ingresos/incomeSplitUtils";
import { resolvePlaceName } from "../lugares/lugarUtils";
import "./home.css";

const getObligationMonth = (value) => {
  if (typeof value === "string") return value.slice(0, 7);
  const date = typeof value?.toDate === "function"
    ? value.toDate()
    : value instanceof Date
      ? value
      : null;
  return date && !Number.isNaN(date.getTime())
    ? getLocalDateString(date).slice(0, 7)
    : "";
};

const getObligationDateString = (value) => {
  if (typeof value === "string") return value.slice(0, 10);
  const date = typeof value?.toDate === "function"
    ? value.toDate()
    : value instanceof Date
      ? value
      : null;
  return date && !Number.isNaN(date.getTime()) ? getLocalDateString(date) : "";
};

const getDaysUntilObligationDue = (obligation, currentDate) => {
  const dueDate = String(obligation.fechaProximoPago || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return null;

  const dueDateTimestamp = Date.parse(`${dueDate}T00:00:00Z`);
  const currentDateTimestamp = Date.parse(`${currentDate}T00:00:00Z`);
  if (!Number.isFinite(dueDateTimestamp) || !Number.isFinite(currentDateTimestamp)) return null;

  return (dueDateTimestamp - currentDateTimestamp) / 86400000;
};

const getMovementDate = (movement) => {
  const value = movement.fechaHora || movement.fechaCreacion;
  const date = typeof value?.toDate === "function"
    ? value.toDate()
    : value instanceof Date
      ? value
      : value
        ? new Date(value)
        : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
};

const formatMovementDate = (date) => {
  const millisecondsPerDay = 86400000;
  const movementDay = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const todayDate = new Date();
  const today = Date.UTC(todayDate.getFullYear(), todayDate.getMonth(), todayDate.getDate());
  const dayDifference = (today - movementDay) / millisecondsPerDay;

  if (dayDifference === 0) return "Hoy";
  if (dayDifference === 1) return "Ayer";
  if (dayDifference === 2) return "Anteayer";

  const weekday = new Date(today).getUTCDay();
  const monday = today - ((weekday + 6) % 7) * millisecondsPerDay;
  if (movementDay >= monday && movementDay < today) {
    return new Intl.DateTimeFormat("es-CO", { weekday: "long" }).format(date);
  }

  return date.toLocaleDateString("es-CO");
};

const isActualCreditMovement = (movement) => {
  if (!movement || movement.cuentaId == null) return false;
  const type = movement.tipo;
  return type === "credito_compra" || type === "credito_avance" || (!type && movement.valor !== undefined);
};

const normalizeTagValue = (value) => String(value ?? "").trim().toUpperCase();

const normalizeTagList = (list = []) => {
  const source = Array.isArray(list) ? list : [];
  return source
    .map((tag) => normalizeTagValue(tag).replace(/,$/, ""))
    .filter(Boolean);
};

const formatInterestInput = (value) => {
  const digits = String(value).replace(/\D/g, "");
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
};

const quickPayObligationReversalFields = [
  "fechaProximoPago",
  "fechaUltimoPeriodoPagado",
  "fechaUltimoPago",
  "proximoPagoNumero",
  "valor",
  "frecuencia",
  "diaVencimiento",
  "diaSegundoPago",
  "activa",
  "anulada",
  "deudaPagada",
  "deudaRestante",
];
const quickPayDebtReversalFields = [
  "montoRestante",
  "pagada",
  "proximoPagoNumero",
  "proximaFechaPago",
  "frecuencia",
  "diaVencimiento",
  "diaSegundoPago",
];
const captureQuickPayReversalState = (data, fields) => ({
  values: fields.reduce((values, field) => {
    if (Object.prototype.hasOwnProperty.call(data, field)) values[field] = data[field];
    return values;
  }, {}),
  missing: fields.filter((field) => !Object.prototype.hasOwnProperty.call(data, field)),
});

const movementMatchesBudget = (budget, movement) => {
  if (!budget || !movement) {
    return false;
  }

  const budgetTags = normalizeTagList(budget.tags);
  const movementTags = normalizeTagList(movement.tags);
  const budgetNames = [
    budget.categoriaGlobal,
    budget.categoriaNombre,
    budget.establecimiento,
    budget.nombreLegal,
    ...(Array.isArray(budget.tags) ? budget.tags : []),
  ].map((value) => normalizeTagValue(value));
  const movementNames = [
    movement.categoriaGlobal,
    movement.categoriaNombre,
    movement.establecimiento,
    ...(Array.isArray(movement.tags) ? movement.tags : []),
  ].map((value) => normalizeTagValue(value));

  return (
    budgetNames.some((name) => name && movementNames.includes(name)) ||
    budgetTags.some((tag) => movementTags.includes(tag)) ||
    movementTags.some((tag) => budgetTags.includes(tag)) ||
    normalizeTagValue(budget.categoriaGlobal || budget.categoriaNombre) ===
      normalizeTagValue(movement.categoriaGlobal || movement.categoriaNombre)
  );
};

const isIncomeMovement = (movement) =>
  ["ingreso", "ingreso_interes", "ingreso_recurrente", "ingreso_rapido", "devolucion_prestamo"]
    .includes(movement.tipo) ||
  (!movement.tipo && Boolean(movement.descripcion) && !movement.establecimiento);

const matchingMovementsForBudget = (budget, accountId, movements = [], categoryCatalog = []) => {
  if (!budget || !Array.isArray(movements)) {
    return 0;
  }

  const startValue = budget.fechaCreacion?.toDate
    ? budget.fechaCreacion.toDate()
    : budget.fechaCreacion || budget.fechaProgramada || budget.fechaFin;
  const start = startValue instanceof Date
    ? startValue
    : new Date(`${String(startValue).slice(0, 10)}T00:00:00`);
  const end = budget.fechaFin
    ? new Date(`${budget.fechaFin}T23:59:59`)
    : start;

  const relatedCategory = categoryCatalog.find((category) => {
    const categoryName = normalizeTagValue(category.categoriaGlobal || category.nombre);
    const budgetName = normalizeTagValue(budget.categoriaGlobal || budget.categoriaNombre || budget.establecimiento);
    const sameCategoryId = budget.categoriaId && category.id === budget.categoriaId;
    return sameCategoryId || categoryName === budgetName;
  });
  const extraTags = normalizeTagList([
    ...(Array.isArray(budget.tags) ? budget.tags : []),
    ...(Array.isArray(relatedCategory?.tags) ? relatedCategory.tags : []),
  ]);

  return movements
    .filter((movement) =>
      !isIncomeMovement(movement) &&
      movement.cuentaId === accountId &&
      movement.fechaHora
    )
    .filter((movement) => {
      const movementDate = new Date(
        movement.fechaHora?.seconds ? movement.fechaHora.toDate() : movement.fechaHora
      );
      const movementMatches = movementMatchesBudget(budget, movement, extraTags);

      return movementMatches && movementDate >= start && movementDate <= end;
    })
    .reduce((total, movement) => total + Math.abs(Number(movement.valor || 0)), 0);
};

const Home = ({ onQuickPayment }) => {
  const user = auth.currentUser;
  const [accounts, setAccounts] = useState([]);
  const [defaultAccount, setDefaultAccount] = useState(null);
  const [savingsAccounts, setSavingsAccounts] = useState([]);
  const [creditAccounts, setCreditAccounts] = useState([]);
  const [quickIncomeTemplates, setQuickIncomeTemplates] = useState([]);
  const [budgetedBalance, setBudgetedBalance] = useState(0);
  const [activeBudgetRows, setActiveBudgetRows] = useState([]);
  const [allObligations, setAllObligations] = useState([]);
  const [expandedInvoiceId, setExpandedInvoiceId] = useState("");
  const [selectedObligationMonth, setSelectedObligationMonth] = useState(
    () => getLocalDateString().slice(0, 7)
  );
  const [loading, setLoading] = useState(true);
  const [interestModalOpen, setInterestModalOpen] = useState(false);
  const [savingInterest, setSavingInterest] = useState(false);
  const [interestAccountId, setInterestAccountId] = useState("");
  const [interestAmount, setInterestAmount] = useState("");
  const [interestEntryMode, setInterestEntryMode] = useState("interest");
  const [actionMenuOpen, setActionMenuOpen] = useState(false);
  const [quickIncomeOpen, setQuickIncomeOpen] = useState(false);
  const [quickIncomeId, setQuickIncomeId] = useState("");
  const [quickIncomeAmount, setQuickIncomeAmount] = useState("");
  const [savingQuickIncome, setSavingQuickIncome] = useState(false);
  const [quickPayObligation, setQuickPayObligation] = useState(null);
  const [quickPayAccountId, setQuickPayAccountId] = useState("");
  const [quickPayAmount, setQuickPayAmount] = useState("");
  const [savingQuickPay, setSavingQuickPay] = useState(false);
  const [readingShortcut, setReadingShortcut] = useState(false);
  const [savingShortcut, setSavingShortcut] = useState(false);
  const [shortcutDraft, setShortcutDraft] = useState(null);
  const [suggestedShortcutTags, setSuggestedShortcutTags] = useState([]);
  const [newShortcutTag, setNewShortcutTag] = useState("");
  const [pendingBudgets, setPendingBudgets] = useState([]);
  const [movementHistory, setMovementHistory] = useState([]);
  const [categoryCatalog, setCategoryCatalog] = useState([]);
  const [savedPlaces, setSavedPlaces] = useState([]);
  const totalAhorrado = savingsAccounts.reduce(
    (total, account) => total + (Number(account.saldo) || 0),
    0
  );
  useEffect(() => {
    if (!shortcutDraft) return undefined;

    const closeOnEscape = (event) => {
      if (event.key === "Escape" && !savingShortcut) {
        setShortcutDraft(null);
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [shortcutDraft, savingShortcut]);

  useEffect(() => {
    if (!actionMenuOpen) return undefined;
    const closeOnEscape = (event) => {
      if (event.key === "Escape") setActionMenuOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [actionMenuOpen]);

  useEffect(() => {
    if (!interestModalOpen) return undefined;
    const closeOnEscape = (event) => {
      if (event.key === "Escape" && !savingInterest) {
        setInterestModalOpen(false);
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [interestModalOpen, savingInterest]);

  useEffect(() => {
    if (!quickIncomeOpen) return undefined;
    const closeOnEscape = (event) => {
      if (event.key === "Escape" && !savingQuickIncome) {
        setQuickIncomeOpen(false);
        setQuickIncomeId("");
        setQuickIncomeAmount("");
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [quickIncomeOpen, savingQuickIncome]);

  useEffect(() => {
    if (!quickPayObligation) return undefined;
    const closeOnEscape = (event) => {
      if (event.key === "Escape" && !savingQuickPay) {
        setQuickPayObligation(null);
        setQuickPayAccountId("");
        setQuickPayAmount("");
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [quickPayObligation, savingQuickPay]);

  useEffect(() => {
    if (!expandedInvoiceId) return undefined;
    const closeOnEscape = (event) => {
      if (event.key === "Escape") setExpandedInvoiceId("");
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [expandedInvoiceId]);

  useEffect(() => {
    const fetchDefaultAccount = async () => {
      if (!user) {
        setLoading(false);
        return;
      }

      try {
        const [accountsSnapshot, obligationsSnapshot, quickIncomesSnapshot, movementsSnapshot] = await Promise.all([
          getDocs(query(collection(db, "cuentas"), where("usuarioId", "==", user.uid))),
          getDocs(query(collection(db, "obligaciones"), where("usuarioId", "==", user.uid))),
          getDocs(query(collection(db, "ingresosRapidos"), where("usuarioId", "==", user.uid))),
          getDocs(query(collection(db, "movimientos"), where("userId", "==", user.uid))),
        ]);

        const accountDocs = accountsSnapshot.docs
          .map((accountDoc) => ({ id: accountDoc.id, ...accountDoc.data() }))
          .sort((a, b) => (b.fechaCreacion?.toMillis?.() ?? 0) - (a.fechaCreacion?.toMillis?.() ?? 0));
        preloadAccountCardImages(accountDocs);
        setAccounts(accountDocs);
        const quickIncomeDocs = quickIncomesSnapshot.docs
          .map((incomeDoc) => ({ id: incomeDoc.id, ...incomeDoc.data() }));
        setQuickIncomeTemplates(quickIncomeDocs);
        const allMovements = movementsSnapshot.docs.map((movementDoc) => movementDoc.data());
        setMovementHistory(allMovements);
        const account = accountDocs.find(
          (accountDoc) =>
            accountDoc.esDefault && (accountDoc.tipoCuenta || "gastos") === "gastos"
        ) || accountDocs.find(
          (accountDoc) => (accountDoc.tipoCuenta || "gastos") === "gastos"
        );
        const savings = accountDocs.filter(
          (accountDoc) => accountDoc.tipoCuenta === "ahorros"
        );
        const credit = accountDocs.filter(
          (accountDoc) => accountDoc.tipoCuenta === "credito"
        );
        setDefaultAccount(account || null);
        setSavingsAccounts(savings);
        setCreditAccounts(credit);

        const allObligations = obligationsSnapshot.docs
          .map((obligationDoc) => ({ id: obligationDoc.id, ...obligationDoc.data() }));
        setAllObligations(allObligations);

        if (account) {
          const [budgetsSnapshot, categoriesSnapshot, userSnapshot] = await Promise.all([
            getDocs(query(collection(db, "presupuestos"), where("usuarioId", "==", user.uid))),
            getDocs(query(collection(db, "categorias"), where("usuarioId", "==", user.uid))),
            getDoc(doc(db, "usuarios", user.uid)),
          ]);
          const pendingBudgets = budgetsSnapshot.docs
            .map((budgetDoc) => ({ id: budgetDoc.id, ...budgetDoc.data() }))
            .filter(
              (budget) =>
                budget.estado === "pendiente" &&
                budget.cuentaId === account.id &&
                (budget.fechaFin || budget.fechaCreacion)
            );
          setPendingBudgets(pendingBudgets);

          const today = new Date();
          const activeBudgets = pendingBudgets.filter((budget) => {
            const startValue = budget.fechaCreacion?.toDate
              ? budget.fechaCreacion.toDate()
              : budget.fechaCreacion || budget.fechaProgramada || budget.fechaFin;
            const start = startValue instanceof Date
              ? startValue
              : new Date(`${String(startValue).slice(0, 10)}T00:00:00`);
            const end = budget.fechaFin
              ? new Date(`${budget.fechaFin}T23:59:59`)
              : start;
            return today >= start && today <= end;
          });

          const displayBudgets = pendingBudgets.length > 0 ? pendingBudgets : activeBudgets;

          const targetBudge = displayBudgets.reduce(
            (total, budget) => total + Number(budget.valor || 0),
            0
          );

          const categoryList = categoriesSnapshot.docs.map((categoryDoc) => ({
            id: categoryDoc.id,
            ...categoryDoc.data(),
          }));
          setCategoryCatalog(categoryList);
          const places = userSnapshot.data()?.lugares;
          setSavedPlaces(Array.isArray(places) ? places : []);
          const matchingMovements = allMovements
            .filter((movement) => movement.cuentaId === account.id);

          const activeBudgetRowsData = displayBudgets.map((budget) => {
            const spent = matchingMovementsForBudget(budget, account.id, matchingMovements, categoryList);

            return {
              id: budget.id,
              name: budget.categoriaGlobal || budget.categoriaNombre || budget.establecimiento || "Presupuesto",
              target: Number(budget.valor || 0),
              spent,
              remaining: Number(budget.valor || 0) - spent,
            };
          });
          setBudgetedBalance(targetBudge);
          setActiveBudgetRows(activeBudgetRowsData);
        } else {
          setBudgetedBalance(0);
          setActiveBudgetRows([]);
        }
      } catch (error) {
        console.error("Error cargando la cuenta predeterminada:", error);
      } finally {
        setLoading(false);
      }
    };

    fetchDefaultAccount();
  }, [user]);

  const currentBalance = Number(defaultAccount?.saldo || 0);
  const availableBalance = currentBalance - budgetedBalance;
  const formatMoney = (value) => Number(value || 0).toLocaleString("es-CO");
  const selectedInterestAccount = savingsAccounts.find(
    (account) => account.id === interestAccountId
  );
  const enteredInterestValue = Number(interestAmount.replace(/\./g, ""));
  const activeQuickIncomes = quickIncomeTemplates.filter((income) => income.activa !== false);
  const selectedQuickIncome = activeQuickIncomes.find((income) => income.id === quickIncomeId);
  const quickIncomePrimaryAccount = accounts.find((item) => item.id === selectedQuickIncome?.cuentaId);
  const quickIncomeSecondaryAccount = accounts.find((item) => item.id === selectedQuickIncome?.cuentaDestinoId);
  const quickIncomePrimaryAccountLabel = [
    quickIncomePrimaryAccount?.banco,
    quickIncomePrimaryAccount?.nombre,
  ].filter(Boolean).join(" · ") || "la primera cuenta";
  const quickIncomeSecondaryAccountLabel = [
    quickIncomeSecondaryAccount?.banco,
    quickIncomeSecondaryAccount?.nombre,
  ].filter(Boolean).join(" · ") || "la segunda cuenta";
  const quickIncomeAmountValue = Number(quickIncomeAmount.replace(/\./g, ""));
  const quickIncomeSecondaryAmount = selectedQuickIncome?.cuentaDestinoId
    ? quickIncomeAmountValue - Math.round(
      quickIncomeAmountValue * Number(selectedQuickIncome.porcentajeCuenta || 0) / 100
    )
    : 0;
  const quickIncomeMainAmount = quickIncomeAmountValue - quickIncomeSecondaryAmount;
  const selectedSavingsBalance = Number(selectedInterestAccount?.saldo || 0);
  const parsedInterestAmount = interestEntryMode === "balance"
    ? enteredInterestValue - selectedSavingsBalance
    : enteredInterestValue;
  const validInterestAmount = Number.isSafeInteger(parsedInterestAmount) && parsedInterestAmount > 0;
  const projectedInterestBalance = selectedSavingsBalance +
    (validInterestAmount ? parsedInterestAmount : 0);
  const openQuickIncome = () => {
    if (activeQuickIncomes.length === 0) {
      showToast("Primero configura un ingreso rápido en Obligaciones > Ingresos recurrentes", "info");
      return;
    }
    setQuickIncomeId(activeQuickIncomes.length === 1 ? activeQuickIncomes[0].id : "");
    setQuickIncomeAmount("");
    setQuickIncomeOpen(true);
  };
  const handleQuickIncomeAmountChange = (event) => {
    const digits = event.target.value.replace(/\D/g, "");
    setQuickIncomeAmount(digits.replace(/\B(?=(\d{3})+(?!\d))/g, "."));
  };
  const closeQuickIncome = () => {
    if (savingQuickIncome) return;
    setQuickIncomeOpen(false);
    setQuickIncomeId("");
    setQuickIncomeAmount("");
  };
  const handleQuickIncome = async (event) => {
    event.preventDefault();
    const user = auth.currentUser;
    const income = activeQuickIncomes.find((item) => item.id === quickIncomeId);
    const amount = Number(quickIncomeAmount.replace(/\./g, ""));
    if (!user || !income) {
      showToast("Selecciona un ingreso rápido válido", "error");
      return;
    }
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      showToast("Ingresa el valor recibido", "error");
      return;
    }
    const splitPercent = Number(income.porcentajeCuenta || 100);
    let incomeAmounts;
    try {
      incomeAmounts = calculateAccountSplit(amount, income.cuentaDestinoId, splitPercent);
    } catch (error) {
      showToast(error.message === "INCOME_SPLIT_AMOUNT_TOO_SMALL"
        ? "El importe debe ser suficiente para dividirlo entre ambas cuentas"
        : "La configuración del reparto no es válida", "error");
      return;
    }
    const { primaryAmount: mainAmount, secondaryAmount: savingsAmount } = incomeAmounts;

    const incomeRef = doc(db, "ingresosRapidos", income.id);
    const mainAccountRef = doc(db, "cuentas", income.cuentaId);
    const savingsAccountRef = income.cuentaDestinoId
      ? doc(db, "cuentas", income.cuentaDestinoId)
      : null;
    const mainMovementRef = doc(collection(db, "movimientos"));
    const savingsMovementRef = savingsAmount > 0
      ? doc(collection(db, "movimientos"))
      : null;
    const receivedAt = new Date();
    setSavingQuickIncome(true);

    try {
      const saved = await runTransaction(db, async (transaction) => {
        const incomeSnapshot = await transaction.get(incomeRef);
        const mainAccountSnapshot = await transaction.get(mainAccountRef);
        const savingsAccountSnapshot = savingsAccountRef
          ? await transaction.get(savingsAccountRef)
          : null;
        if (!incomeSnapshot.exists() || incomeSnapshot.data().activa === false ||
          incomeSnapshot.data().usuarioId !== user.uid) {
          throw new Error("QUICK_INCOME_UNAVAILABLE");
        }
        if (!mainAccountSnapshot.exists()) throw new Error("INCOME_ACCOUNT_UNAVAILABLE");
        const currentIncome = incomeSnapshot.data();
        const mainAccount = mainAccountSnapshot.data();
        if (mainAccount.usuarioId !== user.uid || mainAccount.tipoCuenta === "credito") {
          throw new Error("INCOME_ACCOUNT_UNAVAILABLE");
        }
        if (currentIncome.cuentaId !== income.cuentaId ||
          (currentIncome.cuentaDestinoId || "") !== (income.cuentaDestinoId || "") ||
          Number(currentIncome.porcentajeCuenta ?? 100) !== splitPercent) {
          throw new Error("QUICK_INCOME_CHANGED");
        }
        const mainBalance = Number(mainAccount.saldo || 0);
        if (!Number.isSafeInteger(mainBalance + mainAmount)) {
          throw new Error("INVALID_INCOME_AMOUNT");
        }

        let savingsAccount;
        let savingsBalance = 0;
        if (savingsAccountRef) {
          if (!savingsAccountSnapshot?.exists()) throw new Error("SECONDARY_ACCOUNT_UNAVAILABLE");
          savingsAccount = savingsAccountSnapshot.data();
          if (savingsAccount.usuarioId !== user.uid ||
            savingsAccount.tipoCuenta === "credito" ||
            income.cuentaDestinoId === income.cuentaId) {
            throw new Error("SECONDARY_ACCOUNT_UNAVAILABLE");
          }
          savingsBalance = Number(savingsAccount.saldo || 0);
          if (!Number.isSafeInteger(savingsBalance + savingsAmount)) {
            throw new Error("INVALID_INCOME_AMOUNT");
          }
        }

        const currentSplitPercent = Number(currentIncome.porcentajeCuenta ?? 100);
        const currentAmounts = calculateAccountSplit(
          amount,
          currentIncome.cuentaDestinoId || "",
          currentSplitPercent
        );
        if (currentAmounts.primaryAmount !== mainAmount ||
          currentAmounts.secondaryAmount !== savingsAmount) {
          throw new Error("QUICK_INCOME_CHANGED");
        }
        transaction.update(mainAccountRef, {
          saldo: mainBalance + mainAmount,
          ultimaActualizacion: serverTimestamp(),
        });
        if (savingsAccountRef) {
          transaction.update(savingsAccountRef, {
            saldo: savingsBalance + savingsAmount,
            ultimaActualizacion: serverTimestamp(),
          });
        }
        const movementData = (account, accountId, value, portion) => ({
          userId: user.uid,
          usuarioId: user.uid,
          cuentaId: accountId,
          cuentaBanco: account.banco || "",
          cuentaNombre: account.nombre || "",
          valor: value,
          descripcion: currentIncome.nombre,
          tipo: "ingreso_rapido",
          origen: "ingreso_rapido",
          ingresoRapidoId: income.id,
          valorIngresoTotal: amount,
          parteIngreso: portion,
          fechaHora: receivedAt,
          fechaCreacion: serverTimestamp(),
        });
        transaction.set(
          mainMovementRef,
          movementData(mainAccount, income.cuentaId, mainAmount, savingsAmount ? "principal" : "completo")
        );
        if (savingsMovementRef && savingsAccount) {
          transaction.set(
            savingsMovementRef,
            movementData(savingsAccount, income.cuentaDestinoId, savingsAmount, "restante")
          );
        }
        return {
          mainBalance: mainBalance + mainAmount,
          savingsBalance: savingsBalance + savingsAmount,
        };
      });

      setAccounts((current) => current.map((account) => {
        if (account.id === income.cuentaId) return { ...account, saldo: saved.mainBalance };
        if (account.id === income.cuentaDestinoId) return { ...account, saldo: saved.savingsBalance };
        return account;
      }));
      setSavingsAccounts((current) => current.map((account) => {
        if (account.id === income.cuentaId) return { ...account, saldo: saved.mainBalance };
        if (account.id === income.cuentaDestinoId) return { ...account, saldo: saved.savingsBalance };
        return account;
      }));
      if (defaultAccount?.id === income.cuentaId) {
        setDefaultAccount((current) => current ? { ...current, saldo: saved.mainBalance } : current);
      } else if (defaultAccount?.id === income.cuentaDestinoId) {
        setDefaultAccount((current) => current ? { ...current, saldo: saved.savingsBalance } : current);
      }
      setQuickIncomeOpen(false);
      setQuickIncomeId("");
      setQuickIncomeAmount("");
      showToast(
        savingsAmount
          ? `Ingreso registrado: $${formatMoney(mainAmount)} a la primera cuenta y $${formatMoney(savingsAmount)} a la segunda`
          : `Ingreso de $${formatMoney(amount)} registrado`,
        "success"
      );
    } catch (error) {
      console.error("Error registrando ingreso rápido:", error);
      const messages = {
        QUICK_INCOME_UNAVAILABLE: "Este ingreso rápido ya no está disponible",
        QUICK_INCOME_CHANGED: "La configuración del ingreso rápido cambió; vuelve a abrir el formulario",
        INCOME_ACCOUNT_UNAVAILABLE: "La cuenta de ingreso ya no está disponible",
        SECONDARY_ACCOUNT_UNAVAILABLE: "La segunda cuenta configurada ya no está disponible",
        INVALID_INCOME_AMOUNT: "El saldo resultante excede el valor permitido",
        INCOME_SPLIT_AMOUNT_TOO_SMALL: "El importe debe ser suficiente para dividirlo entre ambas cuentas",
        INVALID_INCOME_SPLIT: "La configuración del reparto no es válida",
      };
      showToast(messages[error.message] || "No se pudo registrar el ingreso", "error");
    } finally {
      setSavingQuickIncome(false);
    }
  };
  const openInterestModal = () => {
    if (savingsAccounts.length === 0) {
      showToast("No tienes cuentas de ahorros para abonar intereses", "error");
      return;
    }
    setInterestAccountId(savingsAccounts[0].id);
    setInterestAmount("");
    setInterestEntryMode("interest");
    setInterestModalOpen(true);
  };
  const handleRegisterInterest = async (event) => {
    event.preventDefault();
    const user = auth.currentUser;
    const account = savingsAccounts.find((item) => item.id === interestAccountId);
    if (!user) {
      showToast("Necesitas iniciar sesión", "error");
      return;
    }
    if (!account || account.tipoCuenta !== "ahorros") {
      showToast("Selecciona una cuenta de ahorros", "error");
      return;
    }
    if (!Number.isSafeInteger(enteredInterestValue) || enteredInterestValue <= 0) {
      showToast(
        interestEntryMode === "balance"
          ? "Ingresa un saldo válido de la cuenta"
          : "Ingresa un valor válido para los intereses",
        "error"
      );
      return;
    }

    const accountRef = doc(db, "cuentas", account.id);
    const movementRef = doc(collection(db, "movimientos"));
    setSavingInterest(true);
    try {
      const payment = await runTransaction(db, async (transaction) => {
        const accountSnapshot = await transaction.get(accountRef);
        if (!accountSnapshot.exists()) throw new Error("ACCOUNT_UNAVAILABLE");
        const accountData = accountSnapshot.data();
        const balance = Number(accountData.saldo || 0);
        const amount = interestEntryMode === "balance"
          ? enteredInterestValue - balance
          : enteredInterestValue;
        const nextBalance = balance + amount;
        if (
          accountData.usuarioId !== user.uid ||
          accountData.tipoCuenta !== "ahorros"
        ) {
          throw new Error("ACCOUNT_UNAVAILABLE");
        }
        if (!Number.isSafeInteger(amount) || amount <= 0) {
          throw new Error("NO_INTEREST_EARNED");
        }
        if (!Number.isSafeInteger(balance) || !Number.isSafeInteger(nextBalance)) {
          throw new Error("INVALID_ACCOUNT_BALANCE");
        }

        transaction.update(accountRef, {
          saldo: nextBalance,
          ultimaActualizacion: serverTimestamp(),
        });
        transaction.set(movementRef, {
          userId: user.uid,
          usuarioId: user.uid,
          cuentaId: account.id,
          cuentaBanco: accountData.banco || "",
          cuentaNombre: accountData.nombre || "",
          valor: amount,
          tipo: "ingreso_interes",
          origen: "interes_cuenta",
          descripcion: "ABONO DE INTERESES",
          fechaHora: new Date(),
          fechaCreacion: serverTimestamp(),
        });
        return { balance: nextBalance, interest: amount };
      });

      setAccounts((current) => current.map((item) => item.id === account.id
        ? { ...item, saldo: payment.balance }
        : item));
      setSavingsAccounts((current) => current.map((item) => item.id === account.id
        ? { ...item, saldo: payment.balance }
        : item));
      setInterestModalOpen(false);
      setInterestAmount("");
      setInterestEntryMode("interest");
      showToast(`Intereses por $${formatMoney(payment.interest)} agregados correctamente`, "success");
    } catch (error) {
      console.error("Error registrando intereses desde Home:", error);
      if (error.message === "ACCOUNT_UNAVAILABLE") {
        showToast("La cuenta de ahorros ya no está disponible", "error");
      } else if (error.message === "NO_INTEREST_EARNED") {
        showToast("El saldo ingresado debe ser mayor al saldo guardado para agregar intereses", "error");
      } else if (error.message === "INVALID_ACCOUNT_BALANCE") {
        showToast("El saldo resultante excede el valor permitido", "error");
      } else {
        showToast("No se pudo registrar el abono de intereses", "error");
      }
    } finally {
      setSavingInterest(false);
    }
  };
  const shortcutInstallmentTotal = Number(shortcutDraft?.valor || 0);
  const shortcutInstallmentCount = Number(shortcutDraft?.cuotas ?? 1);
  const shortcutInstallmentAmounts = shortcutDraft &&
    Number.isSafeInteger(shortcutInstallmentTotal) &&
    shortcutInstallmentTotal > 0 &&
    Number.isSafeInteger(shortcutInstallmentCount) &&
    shortcutInstallmentCount > 1 &&
    shortcutInstallmentCount <= shortcutInstallmentTotal &&
    shortcutInstallmentCount <= 60
    ? getCreditInstallmentAmounts(shortcutInstallmentTotal, shortcutInstallmentCount)
    : [];
  const shortcutMonthlyInstallment = shortcutInstallmentAmounts[0] || 0;
  const currentDate = getLocalDateString();
  const selectedMonthDate = new Date(`${selectedObligationMonth}-01T12:00:00`);
  const selectedMonthLabel = selectedMonthDate.toLocaleDateString("es-CO", {
    month: "long",
    year: "numeric",
  });
  const pendingObligations = getHomePendingObligations(
    allObligations,
    currentDate,
    selectedObligationMonth
  );
  const paidCardObligationsThisMonth = allObligations
    .filter((obligation) =>
      obligation.tipo === "pago_tarjeta" &&
      !obligation.activa &&
      !obligation.anulada &&
      getObligationMonth(obligation.fechaUltimoPago) === selectedObligationMonth
    )
    .sort((a, b) => String(b.fechaUltimoPago).localeCompare(String(a.fechaUltimoPago)));
  const changeObligationMonth = (amount) => {
    const [year, month] = selectedObligationMonth.split("-").map(Number);
    setSelectedObligationMonth(getLocalDateString(new Date(year, month - 1 + amount, 1)).slice(0, 7));
  };
  const isCardDebtInstallment = (obligation) =>
    Boolean(obligation.deudaId && obligation.cuotas && (
      obligation.tarjetaId ||
      accounts.some((account) =>
        account.id === obligation.cuentaId && account.tipoCuenta === "credito"
      )
    ));
  const getObligationAmount = (obligation) => Number(
    obligation.tipo === "pago_tarjeta"
      ? obligation.montoPendiente ?? obligation.valor
      : obligation.plannedAmount ?? obligation.valor
  ) || 0;
  const pendingObligationsForDisplay = [];
  const renderedInvoiceIds = new Set();
  pendingObligations.forEach((obligation) => {
    if (!obligation.grupoPagoId) {
      pendingObligationsForDisplay.push(obligation);
      return;
    }
    if (renderedInvoiceIds.has(obligation.grupoPagoId)) return;
    renderedInvoiceIds.add(obligation.grupoPagoId);
    const members = pendingObligations.filter((item) =>
      item.grupoPagoId === obligation.grupoPagoId
    );
    if (members.length < 2) {
      pendingObligationsForDisplay.push(obligation);
      return;
    }
    const accountNames = [...new Set(members.map((item) => item.cuentaNombre).filter(Boolean))];
    const total = members.reduce((sum, item) => sum + getObligationAmount(item), 0);
    pendingObligationsForDisplay.push({
      ...obligation,
      id: obligation.grupoPagoId,
      nombre: obligation.grupoPagoNombre || "Factura agrupada",
      valor: total,
      plannedAmount: total,
      cuentaNombre: accountNames.length > 1 ? "Varias cuentas" : accountNames[0] || "",
      miembrosFactura: members,
    });
  });
  const totalPendingObligations = pendingObligationsForDisplay.reduce(
    (total, obligation) => total + (isCardDebtInstallment(obligation)
      ? 0
      : getObligationAmount(obligation)),
    0
  );
  const obligationGroups = [
    {
      id: "normal",
      title: "Obligaciones normales",
      description: "Pagos y compromisos del mes.",
      items: pendingObligationsForDisplay.filter((obligation) =>
        obligation.tipo !== "pago_tarjeta" && !obligation.deudaId
      ),
    },
    {
      id: "statements",
      title: "Extractos de tarjetas",
      description: "Totales pendientes de pago en tus tarjetas.",
      items: pendingObligationsForDisplay.filter((obligation) => obligation.tipo === "pago_tarjeta"),
    },
    {
      id: "debts",
      title: "Cuotas de deudas",
      description: "Pagos programados que reducen el saldo de una deuda.",
      items: pendingObligationsForDisplay.filter((obligation) =>
        obligation.tipo !== "pago_tarjeta" && Boolean(obligation.deudaId)
      ),
    },
  ].map((group) => ({
    ...group,
    total: group.items.reduce((total, obligation) =>
      total + getObligationAmount(obligation), 0
    ),
  })).filter((group) => group.items.length > 0);

  const getQuickPayAccounts = (obligation) => accounts.filter((account) => {
    const accountType = account.tipoCuenta || "gastos";
    if (accountType === "gastos") return true;
    return accountType === "credito" && obligation &&
      !obligation.miembrosFactura &&
      obligation.tipo !== "pago_tarjeta" &&
      !isCardDebtInstallment(obligation);
  });
  const quickPayAccounts = getQuickPayAccounts(quickPayObligation);
  const quickPayAmountValue = Number(quickPayAmount.replace(/\./g, ""));
  const hasValidQuickPayAmount = Number.isSafeInteger(quickPayAmountValue) && quickPayAmountValue > 0;
  const selectedQuickPayAccount = quickPayAccounts.find((account) => account.id === quickPayAccountId);
  const isQuickPayAccountInsufficient = (account) => {
    const balance = Number(account.saldo || 0);
    return hasValidQuickPayAmount && (!Number.isSafeInteger(balance) || balance < quickPayAmountValue);
  };
  const openQuickPay = (obligation) => {
    if (isCardDebtInstallment(obligation)) {
      showToast("Esta cuota se paga al registrar el pago del extracto de la tarjeta", "info");
      return;
    }

    const suggestedAccountId = obligation.tipo === "pago_tarjeta"
      ? ""
      : obligation.miembrosFactura
        ? obligation.miembrosFactura[0]?.cuentaId
        : obligation.cuentaId;
    const paymentAccounts = getQuickPayAccounts(obligation);
    const selectedAccount = paymentAccounts.find((account) => account.id === suggestedAccountId)
      || paymentAccounts.find((account) => account.esDefault)
      || paymentAccounts[0];
    const amount = obligation.tipo === "pago_tarjeta"
      ? Number(obligation.montoPendiente ?? obligation.valor ?? 0)
      : obligation.miembrosFactura
        ? obligation.miembrosFactura.reduce((total, member) => total + Number(member.valor || 0), 0)
        : Number(obligation.plannedAmount ?? obligation.valor ?? 0);

    setQuickPayObligation(obligation);
    setQuickPayAccountId(selectedAccount?.id || "");
    setQuickPayAmount(String(amount));
  };

  const closeQuickPay = () => {
    if (savingQuickPay) return;
    setQuickPayObligation(null);
    setQuickPayAccountId("");
    setQuickPayAmount("");
  };

  const handleQuickPay = async (event) => {
    event.preventDefault();
    const user = auth.currentUser;
    const obligation = quickPayObligation;
    const account = quickPayAccounts.find((item) => item.id === quickPayAccountId);
    const amount = Number(quickPayAmount.replace(/\./g, ""));
    if (!user || !obligation) {
      showToast("No se pudo identificar la obligación", "error");
      return;
    }
    if (!account) {
      showToast("Selecciona una cuenta para realizar el pago", "error");
      return;
    }
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      showToast("Ingresa un importe válido para el pago", "error");
      return;
    }
    const availableBalance = Number(account.saldo || 0);
    if (!Number.isSafeInteger(availableBalance) || amount > availableBalance) {
      showToast("Saldo insuficiente en la cuenta seleccionada", "error");
      return;
    }
    if (obligation.miembrosFactura && amount !== Number(obligation.valor)) {
      showToast("El total de la factura debe coincidir con las obligaciones", "error");
      return;
    }

    const sourceRef = doc(db, "cuentas", account.id);
    const movementRef = doc(collection(db, "movimientos"));
    const paymentDate = new Date();
    setSavingQuickPay(true);

    try {
      let reconstructedInstallments = [];
      if (obligation.tipo === "pago_tarjeta" &&
        (!Array.isArray(obligation.cuotasCompra) || obligation.cuotasCompra.length === 0)) {
        const cardAccount = accounts.find((item) => item.id === obligation.tarjetaId);
        if (!cardAccount) throw new Error("CARD_ACCOUNT_UNAVAILABLE");
        const [userMovements, usuarioMovements] = await Promise.all([
          getDocs(query(collection(db, "movimientos"), where("userId", "==", user.uid))),
          getDocs(query(collection(db, "movimientos"), where("usuarioId", "==", user.uid))),
        ]);
        const movementsById = new Map([
          ...userMovements.docs,
          ...usuarioMovements.docs,
        ].map((snapshot) => [snapshot.id, snapshot.data()]));
        reconstructedInstallments = [...movementsById.values()]
          .filter((movement) =>
            movement.cuentaId === cardAccount.id &&
            movement.tipo === "credito_compra" &&
            movement.deudaId &&
            movement.obligacionId
          )
          .flatMap((movement) => {
            const dateValue = movement.fechaHora || movement.fechaCreacion;
            const purchaseDate = typeof dateValue?.toDate === "function"
              ? dateValue.toDate()
              : new Date(dateValue);
            if (Number.isNaN(purchaseDate.getTime())) return [];
            const schedule = getCreditInstallmentSchedule(
              cardAccount,
              Number(movement.valor),
              Number(movement.cuotas || 1),
              purchaseDate
            );
            return (schedule || [])
              .filter((installment) =>
                getLocalDateString(installment.cutoffDate) ===
                String(obligation.fechaCorte).slice(0, 10)
              )
              .map((installment) => ({
                deudaId: movement.deudaId,
                obligacionId: movement.obligacionId,
                numero: installment.installment,
                valor: installment.amount,
                pagada: false,
              }));
          });
      }

      const payment = await runTransaction(db, async (transaction) => {
        const sourceSnapshot = await transaction.get(sourceRef);
        if (!sourceSnapshot.exists()) throw new Error("ACCOUNT_UNAVAILABLE");
        const sourceAccount = sourceSnapshot.data();
        const sourceAccountType = sourceAccount.tipoCuenta || "gastos";
        const isCreditFunding = sourceAccountType === "credito";
        if (sourceAccount.usuarioId !== user.uid ||
          !["gastos", "credito"].includes(sourceAccountType)) {
          throw new Error("ACCOUNT_UNAVAILABLE");
        }
        const sourceBalance = Number(sourceAccount.saldo || 0);

        if (obligation.miembrosFactura) {
          if (isCreditFunding) throw new Error("GROUP_PAYMENT_METHOD_UNAVAILABLE");
          const memberRefs = obligation.miembrosFactura.map((member) => ({
            id: member.id,
            ref: doc(db, "obligaciones", member.id),
          }));
          const memberSnapshots = await Promise.all(
            memberRefs.map(({ ref }) => transaction.get(ref))
          );
          const members = memberRefs.map(({ id, ref }, index) => {
            const snapshot = memberSnapshots[index];
            if (!snapshot.exists()) throw new Error("GROUP_OBLIGATION_UNAVAILABLE");
            const current = snapshot.data();
            if (current.usuarioId !== user.uid || !current.activa || current.anulada ||
              current.tipo === "pago_tarjeta" || current.deudaId ||
              current.grupoPagoId !== obligation.grupoPagoId ||
              (current.frecuencia || "mensual") !== "mensual") {
              throw new Error("GROUP_OBLIGATION_UNAVAILABLE");
            }
            return { id, ref, data: current };
          });
          const dueDate = members[0]?.data.fechaProximoPago;
          if (!dueDate || members.some((member) => member.data.fechaProximoPago !== dueDate)) {
            throw new Error("GROUP_OBLIGATION_SCHEDULE_INVALID");
          }
          const expectedTotal = members.reduce(
            (total, member) => total + Number(member.data.valor || 0),
            0
          );
          if (!Number.isSafeInteger(expectedTotal) || expectedTotal !== amount) {
            throw new Error("GROUP_OBLIGATION_AMOUNT_CHANGED");
          }
          if (!Number.isSafeInteger(sourceBalance) || sourceBalance < amount) {
            throw new Error("INSUFFICIENT_BALANCE");
          }

          const nextDueDay = Number(members[0].data.diaVencimiento) ||
            Number(String(dueDate).slice(-2));
          const nextDueDate = getNextDueDate("mensual", dueDate, nextDueDay);
          members.forEach(({ ref, data }) => transaction.update(ref, {
            fechaUltimoPeriodoPagado: data.fechaProximoPago,
            fechaUltimoPago: serverTimestamp(),
            fechaProximoPago: nextDueDate,
            proximoPagoNumero: 1,
            ultimaActualizacion: serverTimestamp(),
          }));
          transaction.update(sourceRef, {
            saldo: sourceBalance - amount,
            ultimaActualizacion: serverTimestamp(),
          });
          transaction.set(movementRef, {
            userId: user.uid,
            usuarioId: user.uid,
            cuentaId: account.id,
            cuentaBanco: sourceAccount.banco || "",
            cuentaNombre: sourceAccount.nombre || "",
            valor: amount,
            establecimiento: obligation.nombre,
            tags: ["OBLIGACION"],
            obligacionId: members[0].id,
            obligacionAbonos: members.map((member) => ({
              obligacionId: member.id,
              valor: Number(member.data.valor || 0),
            })),
            origen: "obligacion",
            reversionObligacion: {
              obligaciones: members.map((member) => ({
                id: member.id,
                obligacion: captureQuickPayReversalState(
                  member.data,
                  quickPayObligationReversalFields
                ),
              })),
            },
            fechaHora: paymentDate,
            fechaCreacion: serverTimestamp(),
          });
          return {
            kind: "group",
            balance: sourceBalance - amount,
            dueDate,
            nextDueDate,
            memberIds: members.map((member) => member.id),
          };
        }

        const obligationRef = doc(db, "obligaciones", obligation.id);
        const obligationSnapshot = await transaction.get(obligationRef);
        if (!obligationSnapshot.exists()) throw new Error("OBLIGATION_UNAVAILABLE");
        const current = obligationSnapshot.data();
        if (current.usuarioId !== user.uid || !current.activa || current.anulada) {
          throw new Error("OBLIGATION_UNAVAILABLE");
        }

        if (current.tipo === "pago_tarjeta") {
          const cardRef = doc(db, "cuentas", current.tarjetaId);
          const cardSnapshot = await transaction.get(cardRef);
          if (!cardSnapshot.exists()) throw new Error("CARD_ACCOUNT_UNAVAILABLE");
          const card = cardSnapshot.data();
          if (card.usuarioId !== user.uid || card.tipoCuenta !== "credito") {
            throw new Error("CARD_ACCOUNT_UNAVAILABLE");
          }
          if (isCreditFunding) throw new Error("PAYMENT_METHOD_NOT_ALLOWED");
          if (sourceBalance < amount) throw new Error("INSUFFICIENT_BALANCE");
          const creditChanges = applyCreditPayment(card, amount);
          const statementInstallments = Array.isArray(current.cuotasCompra) &&
            current.cuotasCompra.length > 0
            ? current.cuotasCompra
            : reconstructedInstallments;
          const linkedInstallments = statementInstallments.filter((installment) =>
            installment.deudaId && installment.obligacionId && !installment.pagada
          );
          const linkedSnapshots = await Promise.all(linkedInstallments.map(async (installment) => {
            const debtRef = doc(db, "deudas", installment.deudaId);
            const installmentRef = doc(db, "obligaciones", installment.obligacionId);
            const [debtSnapshot, installmentSnapshot] = await Promise.all([
              transaction.get(debtRef),
              transaction.get(installmentRef),
            ]);
            return { installment, debtRef, debtSnapshot, installmentRef, installmentSnapshot };
          }));
          const paidDebtIds = new Set();
          const linkedUpdates = [];
          linkedSnapshots.forEach((linked) => {
            const { installment, debtSnapshot, installmentSnapshot } = linked;
            if (!debtSnapshot.exists() || !installmentSnapshot.exists()) {
              throw new Error("CREDIT_INSTALLMENT_LINK_UNAVAILABLE");
            }
            const debt = debtSnapshot.data();
            const debtObligation = installmentSnapshot.data();
            if (debt.usuarioId !== user.uid || debt.obligacionId !== installment.obligacionId ||
              debtObligation.usuarioId !== user.uid || debtObligation.deudaId !== installment.deudaId) {
              throw new Error("CREDIT_INSTALLMENT_LINK_UNAVAILABLE");
            }
            const currentNumber = Number(debtObligation.proximoPagoNumero || 1);
            if (currentNumber > installment.numero) {
              paidDebtIds.add(installment.deudaId);
              return;
            }
            if (currentNumber !== installment.numero ||
              Number(debtObligation.valor) !== Number(installment.valor)) {
              throw new Error("CREDIT_INSTALLMENT_LINK_INVALID");
            }
            const remainingDebt = Math.max(
              0,
              Number(debt.montoRestante ?? debt.monto ?? 0) - Number(installment.valor)
            );
            const debtPaid = remainingDebt <= 0;
            const nextNumber = currentNumber + 1;
            const nextAmount = debtObligation.valoresCuota?.[nextNumber - 1] ?? null;
            const nextDueDate = debtPaid ? null : getNextDueDate(
              "mensual",
              debtObligation.fechaProximoPago,
              debtObligation.diaVencimiento
            );
            transaction.update(linked.debtRef, {
              montoRestante: remainingDebt,
              pagada: debtPaid,
              proximoPagoNumero: nextNumber,
              ...(nextDueDate ? { proximaFechaPago: nextDueDate } : {}),
              ultimaActualizacion: serverTimestamp(),
            });
            transaction.update(linked.installmentRef, {
              deudaRestante: remainingDebt,
              deudaPagada: debtPaid,
              activa: !debtPaid,
              fechaUltimoPeriodoPagado: debtObligation.fechaProximoPago,
              fechaUltimoPago: serverTimestamp(),
              ...(nextDueDate ? {
                fechaProximoPago: nextDueDate,
                proximoPagoNumero: nextNumber,
                ...(nextAmount ? { valor: nextAmount } : {}),
              } : {}),
              ultimaActualizacion: serverTimestamp(),
            });
            paidDebtIds.add(installment.deudaId);
            linkedUpdates.push({
              id: installment.obligacionId,
              activa: !debtPaid,
              deudaPagada: debtPaid,
              deudaRestante: remainingDebt,
              fechaUltimoPeriodoPagado: debtObligation.fechaProximoPago,
              fechaUltimoPago: paymentDate,
              ...(nextDueDate ? {
                fechaProximoPago: nextDueDate,
                proximoPagoNumero: nextNumber,
                ...(nextAmount ? { valor: nextAmount } : {}),
              } : {}),
            });
          });
          const updatedInstallments = (current.cuotasCompra || []).map((installment) =>
            paidDebtIds.has(installment.deudaId) ? { ...installment, pagada: true } : installment
          );
          transaction.update(sourceRef, {
            saldo: sourceBalance - amount,
            ultimaActualizacion: serverTimestamp(),
          });
          transaction.update(cardRef, {
            ...creditChanges,
            ultimaActualizacion: serverTimestamp(),
          });
          transaction.update(obligationRef, {
            activa: false,
            montoPendiente: 0,
            montoPagadoReal: amount,
            fechaUltimoPago: serverTimestamp(),
            fechaUltimoPeriodoPagado: current.fechaCorte,
            ...(updatedInstallments.length > 0 ? { cuotasCompra: updatedInstallments } : {}),
            ultimaActualizacion: serverTimestamp(),
          });
          transaction.set(movementRef, {
            userId: user.uid,
            usuarioId: user.uid,
            cuentaId: account.id,
            cuentaBanco: sourceAccount.banco || "",
            cuentaNombre: sourceAccount.nombre || "",
            cuentaDestinoId: current.tarjetaId,
            cuentaDestinoBanco: card.banco || "",
            cuentaDestinoNombre: card.nombre || "",
            valor: amount,
            descripcion: `PAGO EXTRACTO TARJETA ${card.nombre || ""}`.trim(),
            tipo: "pago_tarjeta",
            origen: "obligacion_tarjeta",
            obligacionAbonos: [{ obligacionId: obligation.id, valor: amount }],
            fechaHora: paymentDate,
            fechaCreacion: serverTimestamp(),
          });
          return {
            kind: "card",
            sourceBalance: sourceBalance - amount,
            cardId: current.tarjetaId,
            cardBalance: creditChanges.saldo,
            cardDebt: creditChanges.deudaActual,
            obligationId: obligation.id,
            linkedUpdates,
            updatedInstallments,
          };
        }

        if (isCardDebtInstallment(current)) {
          throw new Error("PAYMENT_WITH_STATEMENT");
        }
        if (!isCreditFunding && sourceBalance < amount) {
          throw new Error("INSUFFICIENT_BALANCE");
        }
        const debtRef = current.deudaId ? doc(db, "deudas", current.deudaId) : null;
        const debtSnapshot = debtRef ? await transaction.get(debtRef) : null;
        let remainingDebt = null;
        let debtPaid = false;
        if (debtRef) {
          if (!debtSnapshot?.exists()) throw new Error("DEBT_UNAVAILABLE");
          const debt = debtSnapshot.data();
          if (debt.usuarioId !== user.uid || debt.obligacionId !== obligation.id) {
            throw new Error("DEBT_UNAVAILABLE");
          }
          if (["compra_tarjeta", "avance_tarjeta"].includes(debt.origen) &&
            Array.isArray(debt.valoresCuota)) {
            const installmentIndex = Number(current.proximoPagoNumero || 1) - 1;
            if (amount !== Number(debt.valoresCuota[installmentIndex])) {
              throw new Error("CREDIT_INSTALLMENT_AMOUNT_MISMATCH");
            }
          }
          remainingDebt = Number(debt.montoRestante ?? debt.monto ?? 0);
          if (remainingDebt <= 0) throw new Error("DEBT_UNAVAILABLE");
          if (amount > remainingDebt) throw new Error("PAYMENT_EXCEEDS_DEBT");
          remainingDebt -= amount;
          debtPaid = remainingDebt <= 0;
        }
        const nextDueDate = debtPaid ? null : getNextDueDate(
          current.frecuencia || "mensual",
          current.fechaProximoPago,
          current.diaVencimiento,
          current.diaSegundoPago,
          current.proximoPagoNumero || 1
        );
        const nextPaymentNumber = debtRef && Array.isArray(current.valoresCuota)
          ? Number(current.proximoPagoNumero || 1) + 1
          : current.frecuencia === "quincenal"
            ? Number(current.proximoPagoNumero || 1) === 1 ? 2 : 1
            : 1;
        const nextAmount = debtRef && Array.isArray(current.valoresCuota)
          ? current.valoresCuota[Math.min(nextPaymentNumber - 1, current.valoresCuota.length - 1)]
          : null;
        let creditChanges = null;
        let creditStatement = null;
        let creditStatementRef = null;
        if (isCreditFunding) {
          creditChanges = applyCreditPurchase(sourceAccount, amount);
          const statementDates = getCreditStatementForPurchase(sourceAccount, paymentDate);
          if (!statementDates) throw new Error("CREDIT_STATEMENT_DATES_UNAVAILABLE");
          const startDate = getLocalDateString(statementDates.startDate);
          const cutoffDate = getLocalDateString(statementDates.cutoffDate);
          const paymentDueDate = getLocalDateString(statementDates.paymentDate);
          const statementId = `tarjeta-${account.id}-${cutoffDate}`;
          creditStatementRef = doc(db, "obligaciones", statementId);
          const statementSnapshot = await transaction.get(creditStatementRef);
          const previousStatement = statementSnapshot.exists() ? statementSnapshot.data() : null;
          if (previousStatement && (
            previousStatement.usuarioId !== user.uid ||
            previousStatement.tarjetaId !== account.id ||
            previousStatement.tipo !== "pago_tarjeta"
          )) {
            throw new Error("CREDIT_OBLIGATION_CONFLICT");
          }
          creditStatement = {
            id: statementId,
            usuarioId: user.uid,
            tipo: "pago_tarjeta",
            nombre: `PAGO TARJETA ${sourceAccount.nombre || sourceAccount.banco || ""}`.trim(),
            tarjetaId: account.id,
            tarjetaNombre: sourceAccount.nombre || "",
            tarjetaBanco: sourceAccount.banco || "",
            cuentaNombre: `${sourceAccount.banco || ""} · ${sourceAccount.nombre || ""}`.trim(),
            fechaInicioCiclo: startDate,
            fechaCorte: cutoffDate,
            fechaProximoPago: paymentDueDate,
            diaVencimiento: Number(paymentDueDate.slice(-2)),
            frecuencia: "mensual",
            ...addCreditInstallmentToStatement(previousStatement, amount),
            ...(previousStatement?.fechaCreacion
              ? {}
              : { fechaCreacion: serverTimestamp() }),
            ultimaActualizacion: serverTimestamp(),
          };
          transaction.update(sourceRef, {
            ...creditChanges,
            ultimaActualizacion: serverTimestamp(),
          });
          transaction.set(creditStatementRef, creditStatement);
        } else {
          transaction.update(sourceRef, {
            saldo: sourceBalance - amount,
            ultimaActualizacion: serverTimestamp(),
          });
        }
        transaction.update(obligationRef, {
          fechaUltimoPeriodoPagado: current.fechaProximoPago,
          fechaUltimoPago: serverTimestamp(),
          ...(nextDueDate ? {
            fechaProximoPago: nextDueDate,
            proximoPagoNumero: nextPaymentNumber,
            ...(nextAmount ? { valor: nextAmount } : {}),
          } : {}),
          ...(debtRef ? {
            deudaRestante: remainingDebt,
            ...(debtPaid ? { activa: false, deudaPagada: true } : {}),
          } : {}),
        });
        if (debtRef) {
          transaction.update(debtRef, {
            montoRestante: remainingDebt,
            pagada: debtPaid,
            ...(nextDueDate ? {
              proximaFechaPago: nextDueDate,
              ultimaActualizacion: serverTimestamp(),
            } : {}),
          });
        }
        transaction.set(movementRef, isCreditFunding
          ? {
            userId: user.uid,
            usuarioId: user.uid,
            cuentaId: account.id,
            cuentaBanco: sourceAccount.banco || "",
            cuentaNombre: sourceAccount.nombre || "",
            valor: amount,
            establecimiento: current.nombre,
            tags: ["OBLIGACION"],
            tipo: "credito_compra",
            origen: "tarjeta_credito",
            obligacionId: creditStatement.id,
            obligacionPagadaId: obligation.id,
            ...(debtRef ? { deudaId: current.deudaId } : {}),
            cuotas: 1,
            fechaCorteTarjeta: creditStatement.fechaCorte,
            fechaLimitePagoTarjeta: creditStatement.fechaProximoPago,
            fechaHora: paymentDate,
            fechaCreacion: serverTimestamp(),
          }
          : {
            userId: user.uid,
            usuarioId: user.uid,
            cuentaId: account.id,
            cuentaBanco: sourceAccount.banco || "",
            cuentaNombre: sourceAccount.nombre || "",
            valor: amount,
            establecimiento: current.nombre,
            tags: ["OBLIGACION"],
            obligacionId: obligation.id,
            ...(debtRef ? { deudaId: current.deudaId } : {}),
            origen: "obligacion",
            reversionObligacion: {
              obligacion: captureQuickPayReversalState(current, quickPayObligationReversalFields),
              ...(debtSnapshot?.exists()
                ? {
                  deuda: captureQuickPayReversalState(
                    debtSnapshot.data(),
                    quickPayDebtReversalFields
                  ),
                }
                : {}),
            },
            fechaHora: paymentDate,
            fechaCreacion: serverTimestamp(),
          });
        return {
          kind: isCreditFunding ? "credit" : "regular",
          balance: isCreditFunding ? creditChanges.saldo : sourceBalance - amount,
          debt: creditChanges?.deudaActual,
          statement: creditStatement,
          obligationId: obligation.id,
          nextDueDate,
          paymentDate,
          paidPeriod: current.fechaProximoPago,
          nextPaymentNumber,
          nextAmount,
          remainingDebt,
          debtPaid,
          debtId: current.deudaId,
        };
      });

      if (payment.kind === "group") {
        setAccounts((current) => current.map((item) =>
          item.id === account.id ? { ...item, saldo: payment.balance } : item
        ));
        if (defaultAccount?.id === account.id) {
          setDefaultAccount((current) => current ? { ...current, saldo: payment.balance } : current);
        }
        setAllObligations((current) => current.map((item) =>
          payment.memberIds.includes(item.id)
            ? {
              ...item,
              fechaUltimoPeriodoPagado: payment.dueDate,
              fechaUltimoPago: paymentDate,
              fechaProximoPago: payment.nextDueDate,
              proximoPagoNumero: 1,
            }
            : item
        ));
      } else if (payment.kind === "card") {
        setAccounts((current) => current.map((item) => {
          if (item.id === account.id) return { ...item, saldo: payment.sourceBalance };
          if (item.id === payment.cardId) {
            return { ...item, saldo: payment.cardBalance, deudaActual: payment.cardDebt };
          }
          return item;
        }));
        setCreditAccounts((current) => current.map((item) => item.id === payment.cardId
          ? { ...item, saldo: payment.cardBalance, deudaActual: payment.cardDebt }
          : item));
        if (defaultAccount?.id === account.id) {
          setDefaultAccount((current) => current ? { ...current, saldo: payment.sourceBalance } : current);
        }
        setAllObligations((current) => current.map((item) => item.id === payment.obligationId
          ? {
            ...item,
            activa: false,
            montoPendiente: 0,
            montoPagadoReal: amount,
            fechaUltimoPago: paymentDate,
            fechaUltimoPeriodoPagado: obligation.fechaCorte,
            ...(payment.updatedInstallments.length > 0
              ? { cuotasCompra: payment.updatedInstallments }
              : {}),
          }
          : payment.linkedUpdates.find((updated) => updated.id === item.id)
            ? { ...item, ...payment.linkedUpdates.find((updated) => updated.id === item.id) }
            : item));
      } else if (payment.kind === "credit") {
        setAccounts((current) => current.map((item) => item.id === account.id
          ? { ...item, saldo: payment.balance, deudaActual: payment.debt }
          : item));
        setCreditAccounts((current) => current.map((item) => item.id === account.id
          ? { ...item, saldo: payment.balance, deudaActual: payment.debt }
          : item));
        setAllObligations((current) => [
          ...current.filter((item) =>
            item.id !== payment.obligationId && item.id !== payment.statement.id
          ),
          ...current.filter((item) => item.id === payment.obligationId).map((item) => ({
            ...item,
            fechaUltimoPeriodoPagado: payment.paidPeriod,
            fechaUltimoPago: payment.paymentDate,
            ...(payment.nextDueDate ? { fechaProximoPago: payment.nextDueDate } : {}),
            ...(payment.debtPaid ? {
              activa: false,
              deudaPagada: true,
              deudaRestante: 0,
            } : payment.debtId ? {
              deudaRestante: payment.remainingDebt,
              proximoPagoNumero: payment.nextPaymentNumber,
              ...(payment.nextAmount ? { valor: payment.nextAmount } : {}),
            } : {
              proximoPagoNumero: payment.nextPaymentNumber,
            }),
          })),
          payment.statement,
        ]);
      } else {
        setAccounts((current) => current.map((item) =>
          item.id === account.id ? { ...item, saldo: payment.balance } : item
        ));
        if (defaultAccount?.id === account.id) {
          setDefaultAccount((current) => current ? { ...current, saldo: payment.balance } : current);
        }
        setAllObligations((current) => current.map((item) => item.id === payment.obligationId
          ? {
            ...item,
            fechaUltimoPeriodoPagado: payment.paidPeriod,
            fechaUltimoPago: payment.paymentDate,
            ...(payment.nextDueDate ? { fechaProximoPago: payment.nextDueDate } : {}),
            ...(payment.debtPaid ? {
              activa: false,
              deudaPagada: true,
              deudaRestante: 0,
            } : payment.debtId ? {
              deudaRestante: payment.remainingDebt,
              proximoPagoNumero: payment.nextPaymentNumber,
              ...(payment.nextAmount ? { valor: payment.nextAmount } : {}),
            } : {
              proximoPagoNumero: payment.nextPaymentNumber,
            }),
          }
          : item));
      }

      setQuickPayObligation(null);
      setQuickPayAccountId("");
      setQuickPayAmount("");
      showToast(
        obligation.miembrosFactura
          ? `Factura pagada. Próximo vencimiento: ${formatObligationDate(payment.nextDueDate)}`
          : obligation.tipo === "pago_tarjeta"
            ? "Pago rápido registrado; el extracto quedó pagado"
            : payment.kind === "credit"
              ? `Pago registrado con ${account.nombre}; se añadió al extracto de la tarjeta`
              : "Pago rápido registrado correctamente",
        "success"
      );
    } catch (error) {
      console.error("Error en el pago rápido de obligación:", error);
      if (error.message === "INSUFFICIENT_BALANCE") {
        showToast("Saldo insuficiente en la cuenta seleccionada", "error");
      } else if (error.message === "PAYMENT_EXCEEDS_CREDIT_DEBT") {
        showToast("El pago supera la deuda actual de la tarjeta", "error");
      } else if (error.message === "PAYMENT_EXCEEDS_DEBT") {
        showToast("El pago supera el saldo pendiente de la deuda", "error");
      } else if (error.message === "CREDIT_INSTALLMENT_AMOUNT_MISMATCH") {
        showToast("Ingresa el valor exacto de la cuota de esta deuda", "error");
      } else if (error.message === "PAYMENT_WITH_STATEMENT") {
        showToast("Esta cuota se paga al registrar el pago del extracto de la tarjeta", "info");
      } else if (error.message === "GROUP_PAYMENT_METHOD_UNAVAILABLE" ||
        error.message === "PAYMENT_METHOD_NOT_ALLOWED") {
        showToast("El método seleccionado no se puede usar para este tipo de pago", "error");
      } else if (error.message === "CREDIT_LIMIT_EXCEEDED") {
        showToast("La obligación supera el cupo disponible de la tarjeta", "error");
      } else if (error.message === "CREDIT_USAGE_LIMIT_EXCEEDED") {
        showToast("La obligación supera el límite de uso configurado para la tarjeta", "error");
      } else if (error.message === "CREDIT_STATEMENT_DATES_UNAVAILABLE") {
        showToast("Configura las fechas de corte y pago de la tarjeta", "error");
      } else if (error.message === "CREDIT_OBLIGATION_CONFLICT") {
        showToast("No se pudo asociar el pago al extracto de la tarjeta", "error");
      } else if (error.message === "GROUP_OBLIGATION_AMOUNT_CHANGED") {
        showToast("El total de la factura cambió; vuelve a abrir el pago", "error");
      } else if (error.message === "GROUP_OBLIGATION_SCHEDULE_INVALID") {
        showToast("Las obligaciones agrupadas ya no comparten fecha de pago", "error");
      } else if (error.message === "CREDIT_INSTALLMENT_LINK_UNAVAILABLE" ||
        error.message === "CREDIT_INSTALLMENT_LINK_INVALID") {
        showToast("No se pudieron sincronizar las cuotas del extracto", "error");
      } else if (error.message === "OBLIGATION_UNAVAILABLE" ||
        error.message === "GROUP_OBLIGATION_UNAVAILABLE") {
        showToast("La obligación ya no está disponible para pagar", "error");
      } else {
        showToast("No se pudo registrar el pago rápido", "error");
      }
    } finally {
      setSavingQuickPay(false);
    }
  };

  const handlePasteShortcut = async () => {
    if (!navigator.clipboard?.readText) {
      showToast("Este navegador no permite leer el portapapeles", "error");
      return;
    }

    try {
      const clipboardRead = navigator.clipboard.readText();
      setReadingShortcut(true);
      const clipboardText = await clipboardRead;
      const shortcutMovement = parseShortcutMovement(clipboardText);
      const matchedAccount = findWalletAccount(accounts, shortcutMovement.tarjeta);
      const recognizedEstablishment =
        resolvePlaceName(
          shortcutMovement.establecimiento,
          savedPlaces,
          shortcutMovement.ubicacion
        ) || shortcutMovement.establecimiento;
      const matchingTags = getShortcutTagSuggestions(
        movementHistory,
        shortcutMovement.establecimiento,
        shortcutMovement.valor,
        [recognizedEstablishment],
        savedPlaces,
        shortcutMovement.ubicacion
      );
      setSuggestedShortcutTags(matchingTags);
      setShortcutDraft({
        ...shortcutMovement,
        nombreEstablecimiento: recognizedEstablishment,
        cuentaId: matchedAccount?.id || "",
        walletAccountMatched: Boolean(matchedAccount),
        tags: [],
        cuotas: 1,
      });
      setNewShortcutTag("");
    } catch (error) {
      console.error("Error leyendo el movimiento del atajo:", error);
      showToast(error.message || "No se pudo leer el movimiento del atajo", "error");
    } finally {
      setReadingShortcut(false);
    }
  };

  const addShortcutTag = () => {
    const tag = normalizeTagValue(newShortcutTag).replace(/,$/, "");
    if (tag) {
      setShortcutDraft((current) => current
        ? {
          ...current,
          tags: current.tags?.includes(tag)
            ? current.tags
            : [...(current.tags || []), tag],
        }
        : current);
      setNewShortcutTag("");
    }
  };

  const handleShortcutTagKeyDown = (event) => {
    if ([" ", ",", "Enter"].includes(event.key) && newShortcutTag.trim()) {
      event.preventDefault();
      addShortcutTag();
    } else if (event.key === "Backspace" && !newShortcutTag && shortcutDraft?.tags?.length) {
      setShortcutDraft((current) => current
        ? { ...current, tags: current.tags.slice(0, -1) }
        : current);
    }
  };

  const handleConfirmShortcut = async () => {
    if (!user) {
      showToast("Necesitas iniciar sesión", "error");
      return;
    }
    const account = accounts.find((item) => item.id === shortcutDraft?.cuentaId);
    if (!account) {
      showToast("Selecciona el método de pago correcto", "error");
      return;
    }
    if (!["gastos", "credito"].includes(account.tipoCuenta || "gastos")) {
      showToast("Las cuentas de ahorros no se pueden usar para pagos", "error");
      return;
    }

    const legalName = String(shortcutDraft.establecimiento || "").trim().toUpperCase();
    const displayName = String(shortcutDraft.nombreEstablecimiento || "").trim().toUpperCase();
    const amount = Number(shortcutDraft.valor);
    const movementDate = new Date(shortcutDraft.fechaHora);
    const tags = getShortcutTags(shortcutDraft.tags, newShortcutTag);
    const installments = Number(shortcutDraft.cuotas ?? 1);
    if (!legalName || !displayName || !Number.isSafeInteger(amount) || amount <= 0 ||
      Number.isNaN(movementDate.getTime()) || movementDate > new Date() ||
      (account.tipoCuenta === "credito" &&
      (!Number.isSafeInteger(installments) || installments < 1 || installments > 60 || installments > amount))) {
      showToast("Revisa el establecimiento, el importe y la fecha del movimiento", "error");
      return;
    }

    const isCreditAccount = account.tipoCuenta === "credito";
    const reservedAmount = pendingBudgets
      .filter((budget) => budget.cuentaId === account.id)
      .reduce((total, budget) => total + Number(budget.valor || 0), 0);
    if (!isCreditAccount && amount > Number(account.saldo || 0) - reservedAmount) {
      showToast("Saldo disponible insuficiente: hay dinero reservado en presupuestos", "error");
      return;
    }

    setSavingShortcut(true);
    const accountRef = doc(db, "cuentas", account.id);
    const movementRef = doc(collection(db, "movimientos"));
    try {
      const saved = await runTransaction(db, async (transaction) => {
        const accountSnapshot = await transaction.get(accountRef);
        if (!accountSnapshot.exists()) throw new Error("ACCOUNT_UNAVAILABLE");
        const currentAccount = accountSnapshot.data();
        if (currentAccount.usuarioId !== user.uid) throw new Error("ACCOUNT_UNAVAILABLE");
        if (!["gastos", "credito"].includes(currentAccount.tipoCuenta || "gastos")) {
          throw new Error("ACCOUNT_INVALID_TYPE");
        }

        const movement = {
          userId: user.uid,
          usuarioId: user.uid,
          cuentaId: account.id,
          cuentaBanco: currentAccount.banco || "",
          cuentaNombre: currentAccount.nombre || "",
          valor: amount,
          establecimiento: legalName,
          nombreLegal: legalName,
          nombreEstablecimiento: displayName,
          tags,
          ubicacion: shortcutDraft.ubicacion,
          fechaHora: movementDate,
          fechaCreacion: serverTimestamp(),
        };

        if (currentAccount.tipoCuenta === "credito") {
          const creditChanges = applyCreditPurchase(currentAccount, amount);
          const schedule = getCreditInstallmentSchedule(
            currentAccount,
            amount,
            installments,
            movementDate
          );
          if (!schedule) throw new Error("CREDIT_STATEMENT_DATES_UNAVAILABLE");
          const firstInstallment = schedule[0];
          if (installments === 1) {
            const statementDates = getCreditStatementForPurchase(currentAccount, movementDate);
            if (!statementDates) throw new Error("CREDIT_STATEMENT_DATES_UNAVAILABLE");
            const startDate = getLocalDateString(statementDates.startDate);
            const cutoffDate = getLocalDateString(statementDates.cutoffDate);
            const paymentDate = getLocalDateString(statementDates.paymentDate);
            const obligationId = `tarjeta-${account.id}-${cutoffDate}`;
            const obligationRef = doc(db, "obligaciones", obligationId);
            const obligationSnapshot = await transaction.get(obligationRef);
            const previousObligation = obligationSnapshot.exists()
              ? obligationSnapshot.data()
              : null;
            if (previousObligation && (
              previousObligation.usuarioId !== user.uid ||
              previousObligation.tarjetaId !== account.id
            )) {
              throw new Error("CREDIT_OBLIGATION_CONFLICT");
            }
            const statementTotal = Number(previousObligation?.valor || 0) + amount;
            const statementRemaining =
              Number(previousObligation?.montoPendiente ?? previousObligation?.valor ?? 0) + amount;
            const obligation = {
              usuarioId: user.uid,
              tipo: "pago_tarjeta",
              nombre: `PAGO TARJETA ${currentAccount.nombre || currentAccount.banco || ""}`.trim(),
              tarjetaId: account.id,
              tarjetaNombre: currentAccount.nombre || "",
              tarjetaBanco: currentAccount.banco || "",
              cuentaNombre: `${currentAccount.banco || ""} · ${currentAccount.nombre || ""}`.trim(),
              fechaInicioCiclo: startDate,
              fechaCorte: cutoffDate,
              fechaProximoPago: paymentDate,
              diaVencimiento: Number(paymentDate.slice(-2)),
              frecuencia: "mensual",
              valor: statementTotal,
              montoPendiente: statementRemaining,
              activa: statementRemaining > 0,
              anulada: false,
              ...(previousObligation?.fechaCreacion ? {} : { fechaCreacion: serverTimestamp() }),
              ultimaActualizacion: serverTimestamp(),
            };

            transaction.update(accountRef, {
              ...creditChanges,
              ultimaActualizacion: serverTimestamp(),
            });
            transaction.set(obligationRef, obligation);
            transaction.set(movementRef, {
              ...movement,
              tipo: "credito_compra",
              origen: "tarjeta_credito",
              cuotas: 1,
              obligacionId: obligationId,
              fechaCorteTarjeta: cutoffDate,
              fechaLimitePagoTarjeta: paymentDate,
            });
            return {
              accountId: account.id,
              saldo: creditChanges.saldo,
              deudaActual: creditChanges.deudaActual,
              obligation: { ...obligation, id: obligationId },
              installmentAmount: firstInstallment.amount,
            };
          }

          const debtId = movementRef.id;
          const obligationId = `deuda-tarjeta-${movementRef.id}`;
          const debtRef = doc(db, "deudas", debtId);
          const obligationRef = doc(db, "obligaciones", obligationId);
          const firstDueDate = getLocalDateString(firstInstallment.paymentDate);
          const installmentStatements = schedule.map((installment) => {
            const startDate = getLocalDateString(installment.startDate);
            const cutoffDate = getLocalDateString(installment.cutoffDate);
            const paymentDate = getLocalDateString(installment.paymentDate);
            const statementId = `tarjeta-${account.id}-${cutoffDate}`;
            return {
              installment,
              startDate,
              cutoffDate,
              paymentDate,
              ref: doc(db, "obligaciones", statementId),
            };
          });
          const installmentStatementSnapshots = await Promise.all(
            installmentStatements.map(({ ref }) => transaction.get(ref))
          );
          installmentStatements.forEach((statement, index) => {
            const snapshot = installmentStatementSnapshots[index];
            const previousStatement = snapshot.exists() ? snapshot.data() : null;
            if (previousStatement && (
              previousStatement.usuarioId !== user.uid ||
              previousStatement.tarjetaId !== account.id ||
              previousStatement.tipo !== "pago_tarjeta"
            )) {
              throw new Error("CREDIT_OBLIGATION_CONFLICT");
            }
            const statementTotals = addCreditInstallmentToStatement(
              previousStatement,
              statement.installment.amount,
              {
                deudaId: debtId,
                obligacionId: obligationId,
                numero: statement.installment.installment,
                valor: statement.installment.amount,
                pagada: false,
              }
            );
            transaction.set(statement.ref, {
              usuarioId: user.uid,
              tipo: "pago_tarjeta",
              nombre: `PAGO TARJETA ${currentAccount.nombre || currentAccount.banco || ""}`.trim(),
              tarjetaId: account.id,
              tarjetaNombre: currentAccount.nombre || "",
              tarjetaBanco: currentAccount.banco || "",
              cuentaNombre: `${currentAccount.banco || ""} · ${currentAccount.nombre || ""}`.trim(),
              fechaInicioCiclo: statement.startDate,
              fechaCorte: statement.cutoffDate,
              fechaProximoPago: statement.paymentDate,
              diaVencimiento: Number(statement.paymentDate.slice(-2)),
              frecuencia: "mensual",
              ...statementTotals,
              ...(previousStatement?.fechaCreacion ? {} : { fechaCreacion: serverTimestamp() }),
              ultimaActualizacion: serverTimestamp(),
            });
          });
          const debt = {
            usuarioId: user.uid,
            nombre: displayName,
            monto: amount,
            montoRestante: amount,
            fechaAdquisicion: movementDate,
            proximaFechaPago: firstDueDate,
            tieneInteres: false,
            pagada: false,
            cuotas: installments,
            valorCuota: firstInstallment.amount,
            valoresCuota: schedule.map(({ amount: installmentAmount }) => installmentAmount),
            tags,
            cuentaId: account.id,
            tarjetaId: account.id,
            movimientoId: movementRef.id,
            obligacionId: obligationId,
            origen: "compra_tarjeta",
            fechaCreacion: serverTimestamp(),
            ultimaActualizacion: serverTimestamp(),
          };
          const obligation = {
            usuarioId: user.uid,
            tipo: "pago_deuda",
            nombre: displayName,
            valor: firstInstallment.amount,
            cuentaId: account.id,
            cuentaBanco: currentAccount.banco || "",
            cuentaNombre: currentAccount.nombre || "",
            frecuencia: "mensual",
            fechaProximoPago: firstDueDate,
            diaVencimiento: Number(firstDueDate.slice(-2)),
            proximoPagoNumero: 1,
            deudaId: debtId,
            deudaRestante: amount,
            deudaPagada: false,
            cuotas: installments,
            valoresCuota: schedule.map(({ amount: installmentAmount }) => installmentAmount),
            activa: true,
            fechaCreacion: serverTimestamp(),
          };

          transaction.update(accountRef, {
            ...creditChanges,
            ultimaActualizacion: serverTimestamp(),
          });
          transaction.set(debtRef, debt);
          transaction.set(obligationRef, obligation);
          transaction.set(movementRef, {
            ...movement,
            cuentaBanco: currentAccount.banco || "",
            cuentaNombre: currentAccount.nombre || "",
            tipo: "credito_compra",
            origen: "tarjeta_credito",
            cuotas: installments,
            valorCuota: firstInstallment.amount,
            deudaId: debtId,
            obligacionId: obligationId,
            fechaLimitePagoTarjeta: firstDueDate,
          });
          return {
            accountId: account.id,
            saldo: creditChanges.saldo,
            deudaActual: creditChanges.deudaActual,
            debtId,
            obligation: { ...obligation, id: obligationId },
            installmentAmount: firstInstallment.amount,
          };
        }

        const currentBalance = Number(currentAccount.saldo || 0);
        if (!Number.isFinite(currentBalance) || currentBalance < amount) {
          throw new Error("INSUFFICIENT_BALANCE");
        }
        const nextBalance = currentBalance - amount;
        transaction.update(accountRef, {
          saldo: nextBalance,
          ultimaActualizacion: serverTimestamp(),
        });
        transaction.set(movementRef, movement);
        return { accountId: account.id, saldo: nextBalance };
      });

      setAccounts((current) => current.map((item) =>
        item.id === saved.accountId
          ? { ...item, saldo: saved.saldo, ...(saved.deudaActual !== undefined ? { deudaActual: saved.deudaActual } : {}) }
          : item
      ));
      if (saved.deudaActual !== undefined) {
        setCreditAccounts((current) => current.map((item) =>
          item.id === saved.accountId
            ? { ...item, saldo: saved.saldo, deudaActual: saved.deudaActual }
            : item
        ));
      }
      if (defaultAccount?.id === saved.accountId) {
        setDefaultAccount((current) => current ? { ...current, saldo: saved.saldo } : current);
      }
      if (isCreditAccount && installments > 1 && !saved.debtId) {
        throw new Error("CREDIT_DEBT_NOT_CREATED");
      }
      const savedMovement = {
        cuentaId: saved.accountId,
        valor: amount,
        establecimiento: legalName,
        nombreLegal: legalName,
        nombreEstablecimiento: displayName,
        tags,
        ubicacion: shortcutDraft.ubicacion,
        fechaHora: movementDate,
        ...(isCreditAccount ? { tipo: "credito_compra", cuotas: installments } : {}),
      };
      const updatedMovementHistory = [savedMovement, ...movementHistory];
      setMovementHistory(updatedMovementHistory);
      const updatedBudgetRows = activeBudgetRows.map((row) => {
        const budget = pendingBudgets.find((item) => item.id === row.id);
        if (!budget) return row;
        const spent = matchingMovementsForBudget(
          budget,
          budget.cuentaId,
          updatedMovementHistory,
          categoryCatalog
        );
        return { ...row, spent, remaining: Number(budget.valor || 0) - spent };
      });
      setActiveBudgetRows(updatedBudgetRows);
      if (saved.obligation) {
        setAllObligations((current) => {
          return sortObligationsByDueDate([
            ...current.filter((obligation) => obligation.id !== saved.obligation.id),
            saved.obligation,
          ]);
        });
      }
      showToast(isCreditAccount && installments > 1
        ? `Compra registrada como deuda: ${installments} cuotas mensuales de $${formatMoney(saved.installmentAmount)}`
        : "Movimiento registrado correctamente", "success");
      setShortcutDraft(null);
      setNewShortcutTag("");
    } catch (error) {
      console.error("Error confirmando movimiento del atajo:", error);
      const messages = {
        ACCOUNT_UNAVAILABLE: "La cuenta seleccionada ya no está disponible",
        ACCOUNT_INVALID_TYPE: "Las cuentas de ahorros no se pueden usar para pagos",
        INSUFFICIENT_BALANCE: "El saldo de la cuenta ya no es suficiente",
        CREDIT_LIMIT_EXCEEDED: "La compra supera el cupo disponible de la tarjeta",
        CREDIT_USAGE_LIMIT_EXCEEDED: "La compra supera el límite de uso configurado para la tarjeta",
        CREDIT_STATEMENT_DATES_UNAVAILABLE: "Configura las fechas de corte y pago de la tarjeta",
        CREDIT_OBLIGATION_CONFLICT: "No se pudo asociar la compra al extracto de esta tarjeta",
        CREDIT_DEBT_NOT_CREATED: "No se confirmó la creación de la deuda de la compra",
      };
      showToast(
        error.code === "permission-denied"
          ? "Firebase denegó el registro; publica las reglas actualizadas de Firestore"
          : messages[error.message] || "No se pudo registrar el movimiento",
        "error"
      );
    } finally {
      setSavingShortcut(false);
    }
  };

  const categoryPalette = [
    "home-budget-summary__dot--1",
    "home-budget-summary__dot--2",
    "home-budget-summary__dot--3",
    "home-budget-summary__dot--4",
    "home-budget-summary__dot--5",
  ];
  const frequentCreditAccounts = creditAccounts
    .map((account) => {
      const accountMovements = movementHistory.filter(
        (movement) => movement.cuentaId === account.id && isActualCreditMovement(movement)
      );

      return {
        account,
        usageCount: accountMovements.length,
        latestMovement: accountMovements
          .map((movement) => ({ movement, date: getMovementDate(movement) }))
          .filter(({ date }) => date)
          .sort((first, second) => second.date - first.date)[0] || null,
      };
    })
    .sort((first, second) => second.usageCount - first.usageCount);
  const accountOverview = accounts
    .filter((account) => account.tipoCuenta !== "credito")
    .map((account) => ({
      account,
      latestMovement: movementHistory
        .filter((movement) => movement.cuentaId === account.id)
        .map((movement) => ({ movement, date: getMovementDate(movement) }))
        .filter(({ date }) => date)
        .sort((first, second) => second.date - first.date)[0] || null,
    }));
  const latestMovementByAccount = new Map(
    accountOverview.map(({ account, latestMovement }) => [account.id, latestMovement])
  );
  const totalAccountBalance = accountOverview.reduce(
    (total, { account }) => total + (Number(account.saldo) || 0),
    0
  );

  return (
    <div className="home-container">
      {loading && <Loading message="Cargando tu saldo..." />}
      {readingShortcut && <Loading message="Leyendo el movimiento del atajo..." />}
      <section className="home-main-account">
        <span className="home-balance__account">
          {defaultAccount
            ? `${defaultAccount.banco} · ${defaultAccount.nombre}`
            : "Cuenta principal"}
        </span>

        {defaultAccount ? (
          <>
          <div className="home-available" aria-live="polite">
            <div>
              <span className="home-available__label">Saldo libre en tu cuenta</span>
              <span className="home-available__hint">
                Saldo actual ${formatMoney(currentBalance)} · Apartado en presupuestos ${formatMoney(budgetedBalance)}
              </span>
            </div>
            <strong className={availableBalance < 0 ? "home-available__value home-available__value--negative" : "home-available__value"}>
              ${formatMoney(availableBalance)}
            </strong>
          </div>

          {activeBudgetRows.length > 0 && (
            <div className="home-budget-summary">
              <div className="home-budget-summary__header">
                <strong>Gasto de tus presupuestos</strong>
                <span>Lo gastado frente al límite asignado</span>
              </div>
              <div className="home-budget-summary__list">
                {activeBudgetRows.map((row, index) => (
                  <div key={row.id} className="home-budget-summary__item">
                    <span className={`home-budget-summary__dot ${categoryPalette[index % categoryPalette.length]}`} />
                    <div className="home-budget-summary__meta">
                      <strong>{row.name}</strong>
                      <span>Gastado ${formatMoney(row.spent)} de ${formatMoney(row.target)}</span>
                      <div
                        className="home-budget-summary__track"
                        role="progressbar"
                        aria-label={`Gastado del presupuesto ${row.name}`}
                        aria-valuemin="0"
                        aria-valuemax={Math.max(0, Number(row.target) || 0)}
                        aria-valuenow={Math.min(Math.max(0, Number(row.spent) || 0), Math.max(0, Number(row.target) || 0))}
                      >
                        <span
                          className={row.remaining < 0 ? "home-budget-summary__fill home-budget-summary__fill--over" : "home-budget-summary__fill"}
                          style={{ width: `${row.target > 0 ? Math.min(100, Math.max(0, (row.spent / row.target) * 100)) : 0}%` }}
                        />
                      </div>
                    </div>
                    <span className="home-budget-summary__remaining-wrap">
                      <strong className={row.remaining < 0 ? "home-budget-summary__remaining home-budget-summary__remaining--negative" : "home-budget-summary__remaining"}>
                        ${formatMoney(Math.abs(row.remaining))}
                      </strong>
                      <span>{row.remaining < 0 ? "Excedido" : "Restante"}</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {frequentCreditAccounts.length > 0 && (
            <div className="home-credit-quickview">
              <div className="home-credit-quickview__heading">
                <strong>Uso de tus tarjetas</strong>
                <span>Ordenadas por frecuencia de uso</span>
              </div>
              <div className="home-credit-quickview__list">
                {frequentCreditAccounts.map(({ account, usageCount, latestMovement }) => {
                  const limit = Math.max(0, Number(account.limiteCredito) || 0);
                  const debt = Math.max(0, Number(account.deudaActual) || 0);
                  const usageMetrics = getCreditUsageMetrics(account);
                  const spentWidth = limit > 0 ? Math.min(100, debt / limit * 100) : 0;
                  const spendableAmount = Math.min(
                    usageMetrics.remainingToSpend,
                    Math.max(0, limit - debt)
                  );
                  const spendableWidth = limit > 0
                    ? Math.min(100 - spentWidth, spendableAmount / limit * 100)
                    : 0;
                  const reservedAmount = limit > 0
                    ? Math.max(0, limit - Math.min(debt, limit) - spendableAmount)
                    : 0;
                  const availableCredit = spendableAmount + reservedAmount;
                  const reservedWidth = limit > 0 ? reservedAmount / limit * 100 : 0;
                  const latestMovementName = latestMovement?.movement.nombreEstablecimiento ||
                    latestMovement?.movement.establecimiento ||
                    latestMovement?.movement.descripcion ||
                    "Movimiento registrado";

                  return (
                    <article className="home-credit-quickview__item" key={account.id}>
                      <img
                        src={getAccountCardImage(account)}
                        alt=""
                        loading="lazy"
                      />
                      <div className="home-credit-quickview__details">
                        <div className="home-credit-quickview__name">
                          <strong>{account.nombre}</strong>
                          <div className="home-credit-quickview__meta">
                            <span>
                              {account.banco} · {usageCount} {usageCount === 1 ? "movimiento" : "movimientos"}
                            </span>
                            <span className="home-credit-quickview__available">
                              Cupo disponible <strong>${formatMoney(availableCredit)}</strong>
                            </span>
                          </div>
                        </div>
                        <div
                          className="home-credit__track"
                          role="progressbar"
                          aria-label={`Uso del cupo de ${account.nombre}`}
                          aria-valuemin="0"
                          aria-valuemax="100"
                          aria-valuenow={Math.round(spentWidth)}
                          aria-valuetext={`Gastado: $${formatMoney(debt)}. Puedes gastar: $${formatMoney(spendableAmount)}. No puedes gastar: $${formatMoney(reservedAmount)}.`}
                        >
                          <span className="home-credit__track-spent" style={{ width: `${spentWidth}%` }} />
                          <span className="home-credit__track-spendable" style={{ width: `${spendableWidth}%` }} />
                          <span className="home-credit__track-reserved" style={{ width: `${reservedWidth}%` }} />
                        </div>
                        <div className="home-credit-quickview__amounts">
                          <span>Gastado <strong>${formatMoney(debt)}</strong></span>
                          <span>Puedes gastar <strong>${formatMoney(spendableAmount)}</strong></span>
                          <span>No disponible <strong>${formatMoney(reservedAmount)}</strong></span>
                        </div>
                        <div className="home-credit-quickview__last-movement">
                          <Receipt className="home-credit-quickview__last-movement-icon" aria-hidden="true" />
                          <div className="home-credit-quickview__last-movement-content">
                            <span>Último movimiento</span>
                            {latestMovement ? (
                              <>
                                <strong>{latestMovementName}</strong>
                                <div className="home-credit-quickview__last-movement-meta">
                                  <span>{formatMovementDate(latestMovement.date)}</span>
                                  <strong>${formatMoney(latestMovement.movement.valor)}</strong>
                                </div>
                              </>
                            ) : (
                              <strong>Sin movimientos registrados</strong>
                            )}
                          </div>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          )}
        </>
        ) : (
          <p className="home-empty">
            Aún no tienes una cuenta principal configurada.
          </p>
        )}
      </section>

      {creditAccounts.length === 0 && (
        <section className="home-account-overview" aria-labelledby="home-account-overview-title">
          <div className="home-account-overview__heading">
            <div>
              <span className="home-savings__eyebrow">Resumen</span>
              <h2 id="home-account-overview-title">Mis cuentas</h2>
            </div>
            {accountOverview.length > 0 && (
              <div className="home-account-overview__total">
                <strong>${formatMoney(totalAccountBalance)}</strong>
                <span>Dinero total en cuentas</span>
              </div>
            )}
          </div>
          {accountOverview.length === 0 ? (
            <p className="home-empty">Aún no tienes cuentas para mostrar.</p>
          ) : (
            <div className="home-account-overview__list">
              {accountOverview.map(({ account, latestMovement }) => {
                const movementName = latestMovement?.movement.nombreEstablecimiento ||
                  latestMovement?.movement.establecimiento ||
                  latestMovement?.movement.descripcion ||
                  "Movimiento registrado";
                return (
                  <article className="home-account-overview__item" key={account.id}>
                    <img src={getAccountCardImage(account)} alt="" loading="lazy" />
                    <div className="home-account-overview__details">
                      <div className="home-account-overview__identity">
                        <strong>{account.nombre || "Cuenta"}</strong>
                        <span>{[account.banco, account.tipoCuenta === "ahorros" ? "Ahorros" : "Cuenta"]
                          .filter(Boolean).join(" · ")}</span>
                      </div>
                      <strong className="home-account-overview__balance">
                        ${formatMoney(account.saldo)}
                      </strong>
                      <div className="home-account-overview__last-movement">
                        <Receipt aria-hidden="true" />
                        <div>
                          <span>Último movimiento</span>
                          {latestMovement ? (
                            <>
                              <strong>{movementName}</strong>
                              <small>
                                {formatMovementDate(latestMovement.date)}
                                {" · "}${formatMoney(Math.abs(Number(latestMovement.movement.valor) || 0))}
                              </small>
                            </>
                          ) : (
                            <strong>Sin movimientos registrados</strong>
                          )}
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      <section className="home-obligations" aria-labelledby="home-obligations-title">
        <div className="home-obligations__heading">
          <div>
            <span className="home-savings__eyebrow">Pagos recurrentes</span>
            <h2 id="home-obligations-title">Obligaciones por pagar</h2>
            <p className="home-obligations__description">
              Consulta los pagos y extractos previstos para cada mes.
            </p>
          </div>
          <span className="home-obligations__count">{pendingObligationsForDisplay.length}</span>
        </div>
        <div className="home-obligations__month-nav" aria-label="Mes de las obligaciones">
          <button
            type="button"
            className="home-obligations__month-button"
            onClick={() => changeObligationMonth(-1)}
            aria-label="Ver obligaciones del mes anterior"
          >
            <ChevronLeft size={18} aria-hidden="true" />
          </button>
          <strong aria-live="polite">{selectedMonthLabel}</strong>
          <button
            type="button"
            className="home-obligations__month-button"
            onClick={() => changeObligationMonth(1)}
            aria-label="Ver obligaciones del mes siguiente"
          >
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="home-obligations__total">
          <span>Total previsto para {selectedMonthLabel}</span>
          <strong>${formatMoney(totalPendingObligations)}</strong>
        </div>
        {pendingObligationsForDisplay.length === 0 ? (
          <p className="home-empty">No hay obligaciones pendientes para {selectedMonthLabel}.</p>
        ) : (
          <div className="home-obligations__groups">
            {obligationGroups.map((group) => (
              <section
                className={`home-obligations__group home-obligations__group--${group.id}`}
                key={group.id}
                aria-labelledby={`home-obligations-${group.id}`}
              >
                <div className="home-obligations__group-heading">
                  <div>
                    <h3 id={`home-obligations-${group.id}`}>{group.title}</h3>
                    <p>{group.description}</p>
                  </div>
                  <div className="home-obligations__group-summary">
                    <strong>${formatMoney(group.total)}</strong>
                    <span>{group.items.length}</span>
                  </div>
                </div>
                <div className="home-obligations__list">
                  {group.items.map((obligation) => {
                    const daysUntilDue = getDaysUntilObligationDue(obligation, currentDate);
                    const isOverdue = daysUntilDue !== null && daysUntilDue < 0;
                    const isDueSoon = daysUntilDue !== null && daysUntilDue >= 0 && daysUntilDue <= 2;
                    const overdueDays = isOverdue ? Math.abs(daysUntilDue) : 0;
                    const overdueStrength = Math.min(10 + overdueDays * 1.25, 40);
                    const urgencyStyle = isOverdue
                      ? {
                        "--overdue-strength": `${overdueStrength}%`,
                        "--overdue-pulse-strength": `${Math.max(overdueStrength - 6, 6)}%`,
                      }
                      : undefined;

                    return (
                      <article
                        className={`home-obligation${obligation.miembrosFactura ? " home-obligation--grouped" : ""}${isDueSoon ? " home-obligation--due-soon" : ""}${isOverdue ? " home-obligation--overdue" : ""}`}
                        key={obligation.id}
                        style={urgencyStyle}
                      >
                      <div className="home-obligation__details">
                        <strong>{obligation.nombre}</strong>
                        <span>
                          {obligation.tipo === "pago_tarjeta"
                            ? obligation.fechaInicioCiclo
                              ? `Ciclo de corte: ${formatObligationDate(obligation.fechaInicioCiclo)} – ${formatObligationDate(obligation.fechaCorte)}`
                              : `Extracto con corte ${formatObligationDate(obligation.fechaCorte)}`
                            : formatObligationSchedule(obligation)}
                          {" · "}{String(obligation.fechaProximoPago).slice(0, 10) < currentDate ? "Venció" : "Vence"} {formatObligationDate(obligation.fechaProximoPago)}
                          {" · "}{obligation.tipo === "pago_tarjeta"
                            ? `${obligation.tarjetaBanco || ""} ${obligation.tarjetaNombre || ""}`.trim()
                            : obligation.cuentaNombre}
                          {obligation.deudaId && obligation.cuotas
                            ? ` · Cuota ${obligation.numeroCuota || obligation.proximoPagoNumero || 1} de ${obligation.cuotas}`
                            : ""}
                          {isCardDebtInstallment(obligation)
                            ? " · Esta cuota ya está incluida en el extracto de la tarjeta"
                            : ""}
                        </span>
                        {obligation.miembrosFactura && (
                          <span>{obligation.miembrosFactura.length} obligaciones incluidas en esta factura</span>
                        )}
                      </div>
                      {obligation.tipo === "pago_tarjeta" ? (
                        <div className="home-obligation__totals">
                          <strong className="home-obligation__amount">
                            Estimado del extracto: ${formatMoney(obligation.valor || 0)}
                          </strong>
                          <span className="home-obligation__remaining">
                            Pendiente estimado: ${formatMoney(obligation.montoPendiente ?? obligation.valor ?? 0)}
                          </span>
                        </div>
                      ) : (
                        <>
                          <div className="home-obligation__totals">
                            <strong className="home-obligation__amount">
                              {obligation.miembrosFactura ? "Total factura" : "Cuota"}: ${formatMoney(getObligationAmount(obligation))}
                            </strong>
                            {isCardDebtInstallment(obligation) && (
                              <span className="home-obligation__remaining">
                                Incluida en el extracto de la tarjeta
                              </span>
                            )}
                          </div>
                          {obligation.miembrosFactura && (
                            <div className={`home-obligation__invoice-info${expandedInvoiceId === obligation.grupoPagoId ? " home-obligation__invoice-info--open" : ""}`}>
                              <button
                                type="button"
                                className="home-obligation__invoice-info-button"
                                aria-label={`Ver conceptos de ${obligation.nombre}`}
                                aria-expanded={expandedInvoiceId === obligation.grupoPagoId}
                                aria-controls={`home-invoice-details-${obligation.grupoPagoId}`}
                                title="Ver obligaciones incluidas"
                                onClick={() => setExpandedInvoiceId((current) =>
                                  current === obligation.grupoPagoId ? "" : obligation.grupoPagoId
                                )}
                              >
                                <Info size={17} aria-hidden="true" />
                                <span>Info</span>
                              </button>
                              <div
                                className="home-obligation__invoice-popover"
                                id={`home-invoice-details-${obligation.grupoPagoId}`}
                                role="tooltip"
                              >
                                <strong>Obligaciones incluidas</strong>
                                <ul>
                                  {obligation.miembrosFactura.map((member) => (
                                    <li key={member.id}>
                                      <span>{member.nombre}</span>
                                      <b>${formatMoney(getObligationAmount(member))}</b>
                                    </li>
                                  ))}
                                </ul>
                                <div className="home-obligation__invoice-popover-total">
                                  <span>Total</span>
                                  <b>${formatMoney(getObligationAmount(obligation))}</b>
                                </div>
                              </div>
                            </div>
                          )}
                        </>
                      )}
                      <button
                        type="button"
                        className="home-obligation__quick-pay"
                        disabled={savingQuickPay || getQuickPayAccounts(obligation).length === 0 ||
                          isCardDebtInstallment(obligation)}
                        title={isCardDebtInstallment(obligation)
                          ? "Esta cuota se paga junto con el extracto de la tarjeta"
                          : "Pagar esta obligación desde Home"}
                        onClick={() => openQuickPay(obligation)}
                      >
                        Pago rápido
                      </button>
                      </article>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
        {paidCardObligationsThisMonth.length > 0 && (
          <div className="home-obligations__paid">
            <h3>Extractos pagados en {selectedMonthLabel}</h3>
            <div className="home-obligations__list">
              {paidCardObligationsThisMonth.map((obligation) => (
                <article className="home-obligation home-obligation--paid" key={obligation.id}>
                  <div className="home-obligation__details">
                    <strong>{obligation.nombre}</strong>
                    <span>
                      Corte {formatObligationDate(obligation.fechaCorte)}
                      {" · "}{obligation.tarjetaBanco || ""} {obligation.tarjetaNombre || ""}
                      {" · Estimado: $"}{formatMoney(obligation.valor)}
                      {" · Pagado realmente: $"}{formatMoney(obligation.montoPagadoReal ?? obligation.valor)}
                      {" · Pagado "}{formatObligationDate(getObligationDateString(obligation.fechaUltimoPago))}
                    </span>
                  </div>
                  <strong className="home-obligation__paid-status">Pagada</strong>
                </article>
              ))}
            </div>
          </div>
        )}
      </section>

      {creditAccounts.length > 0 && (
        <section className="home-credit" aria-labelledby="home-credit-title">
          <div className="home-credit__heading">
            <div>
              <span className="home-savings__eyebrow">Crédito</span>
              <h2 id="home-credit-title">Mis tarjetas</h2>
            </div>
            <div className="home-credit__total">
              <strong>${formatMoney(creditAccounts.reduce((total, account) => total + Number(account.deudaActual || 0), 0))}</strong>
              <span>Deuda total</span>
            </div>
          </div>
          <div className="home-credit__list">
            {creditAccounts.map((account) => {
              const limit = Number(account.limiteCredito || 0);
              const debt = Number(account.deudaActual || 0);
              const utilization = limit > 0 ? Math.min(100, (debt / limit) * 100) : 0;
              const usageMetrics = getCreditUsageMetrics(account);
              const spentWidth = limit > 0 ? utilization : 0;
              const spendableAmount = Math.min(
                usageMetrics.remainingToSpend,
                Math.max(0, limit - debt)
              );
              const spendableWidth = limit > 0
                ? Math.min(100 - spentWidth, (spendableAmount / limit) * 100)
                : 0;
              const amountShownAsReserved = limit > 0
                ? Math.max(0, limit - Math.min(debt, limit) - spendableAmount)
                : 0;
              const reservedWidth = limit > 0 ? (amountShownAsReserved / limit) * 100 : 0;
              return (
                <article className="home-credit__item" key={account.id}>
                  <img
                    className="home-credit__card"
                    src={getAccountCardImage(account)}
                    alt={`Tarjeta de crédito ${account.nombre}`}
                    loading="lazy"
                  />
                  <div className="home-credit__details">
                    <div>
                      <strong>{account.nombre}</strong>
                      <span>{account.banco}</span>
                    </div>
                    <div className="home-credit__usage-heading">
                      <strong>Uso del cupo</strong>
                      <span>Cupo total · ${formatMoney(limit)}</span>
                    </div>
                    <div className="home-credit__usage-values">
                      <div className="home-credit__usage-value home-credit__usage-value--spent">
                        <span>Gastado</span>
                        <strong>${formatMoney(debt)}</strong>
                      </div>
                      <div className="home-credit__usage-value home-credit__usage-value--spendable">
                        <span>Puedes gastar</span>
                        <strong>${formatMoney(spendableAmount)}</strong>
                      </div>
                      <div className="home-credit__usage-value home-credit__usage-value--reserved">
                        <span>No puedes gastar</span>
                        <strong>${formatMoney(amountShownAsReserved)}</strong>
                      </div>
                    </div>
                    <div
                      className="home-credit__track"
                      role="progressbar"
                      aria-label={`Uso del cupo de ${account.nombre}`}
                      aria-valuemin="0"
                      aria-valuemax="100"
                      aria-valuenow={Math.round(utilization)}
                      aria-valuetext={`Gastado: $${formatMoney(debt)}. Puedes gastar: $${formatMoney(spendableAmount)}. Reservado, no gastar: $${formatMoney(amountShownAsReserved)}.`}
                    >
                      <span className="home-credit__track-spent" style={{ width: `${spentWidth}%` }} />
                      <span className="home-credit__track-spendable" style={{ width: `${spendableWidth}%` }} />
                      <span className="home-credit__track-reserved" style={{ width: `${reservedWidth}%` }} />
                    </div>
                    <span className="home-credit__usage-limit">
                      Tope configurado: {usageMetrics.usagePercentage}% · ${formatMoney(usageMetrics.allowedDebt)}
                    </span>
                    <div className="home-credit__conditions">
                      <span>Fecha de corte <strong>{account.fechaCorte ? `Día ${account.fechaCorte}` : "Sin configurar"}</strong></span>
                      <span>Límite de pago <strong>{account.fechaLimitePago ? `Día ${account.fechaLimitePago}` : "Sin configurar"}</strong></span>
                      <span>Tasa mensual <strong>{account.tasaInteresMensual !== null && account.tasaInteresMensual !== undefined ? `${Number(account.tasaInteresMensual).toLocaleString("es-CO", { maximumFractionDigits: 2 })}%` : "Sin configurar"}</strong></span>
                      <span>Tasa E.A. <strong>{account.tasaEfectivaAnual !== null && account.tasaEfectivaAnual !== undefined ? `${Number(account.tasaEfectivaAnual).toLocaleString("es-CO", { maximumFractionDigits: 2 })}%` : "Sin configurar"}</strong></span>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}
      <section className="home-savings" aria-labelledby="home-savings-title">
        <div className="home-savings__heading">
          <div>
            <span className="home-savings__eyebrow">Ahorro</span>
            <h2 id="home-savings-title">Mis alcancías</h2>
          </div>
          <div className="home-savings__summary">
            <strong>${formatMoney(totalAhorrado)}</strong>
            <span>Total ahorrado</span>
          </div>
        </div>
        {savingsAccounts.length === 0 ? (
          <p className="home-empty">Aún no tienes cuentas de ahorros.</p>
        ) : (
          <div className="home-savings__list">
            {savingsAccounts.map((account) => {
              const latestMovement = latestMovementByAccount.get(account.id);
              const movementName = latestMovement?.movement.nombreEstablecimiento ||
                latestMovement?.movement.establecimiento ||
                latestMovement?.movement.descripcion ||
                "Movimiento registrado";
              return (
                <article className="home-savings__item" key={account.id}>
                  <img
                    className="home-savings__card"
                    src={getAccountCardImage(account)}
                    alt={`Tarjeta de ahorros de ${account.nombre}`}
                    loading="lazy"
                  />
                  <div className="home-savings__details">
                    <strong>{account.nombre}</strong>
                    <span>{account.banco}</span>
                  </div>
                  <strong className="home-savings__value">
                    ${formatMoney(account.saldo)}
                  </strong>
                  <div className="home-savings__last-movement">
                    <Receipt aria-hidden="true" />
                    <div>
                      <span>Último movimiento</span>
                      {latestMovement ? (
                        <>
                          <strong>{movementName}</strong>
                          <small>
                            {formatMovementDate(latestMovement.date)}
                            {" · "}${formatMoney(Math.abs(Number(latestMovement.movement.valor) || 0))}
                          </small>
                        </>
                      ) : (
                        <strong>Sin movimientos registrados</strong>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
      {shortcutDraft && (
        <div
          className="home-shortcut-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !savingShortcut) {
              setShortcutDraft(null);
            }
          }}
        >
          <section
            className="home-shortcut-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="home-shortcut-title"
          >
            <header className="home-shortcut-modal__header">
              <div>
                <span className="home-savings__eyebrow">Movimiento detectado</span>
                <h2 id="home-shortcut-title">Confirma tu compra</h2>
              </div>
              <button
                type="button"
                className="home-shortcut-modal__close"
                onClick={() => setShortcutDraft(null)}
                disabled={savingShortcut}
                aria-label="Cerrar"
              >
                <X size={20} />
              </button>
            </header>

            <div className="home-shortcut-modal__summary">
              <div className="home-shortcut-modal__amount">
                <span>Importe</span>
                <strong>${Number(shortcutDraft.valor).toLocaleString("es-CO")}</strong>
              </div>
              <div className="home-shortcut-modal__field">
                <span>Método de pago detectado</span>
                {accounts
                  .filter((account) => ["gastos", "credito"].includes(account.tipoCuenta || "gastos"))
                  .filter((account) => (
                    !shortcutDraft.walletAccountMatched || account.id === shortcutDraft.cuentaId
                  ))
                  .map((account) => {
                    const selected = shortcutDraft.cuentaId === account.id;
                    return (
                      <button
                        type="button"
                        key={account.id}
                        className={`home-shortcut-account${selected ? " home-shortcut-account--selected" : ""}`}
                        onClick={() => setShortcutDraft((current) => ({
                          ...current,
                          cuentaId: account.id,
                          cuotas: account.tipoCuenta === "credito" ? current.cuotas || 1 : 1,
                        }))}
                        disabled={savingShortcut || shortcutDraft.walletAccountMatched}
                        aria-pressed={selected}
                      >
                        <img src={getAccountCardImage(account)} alt="" />
                        <span className="home-shortcut-account__details">
                          <strong>{account.nombre}</strong>
                          <span>{account.banco} · {account.tipoCuenta === "credito" ? "Crédito" : "Débito"}</span>
                          {account.namewallet && <small>Wallet: {account.namewallet}</small>}
                          <small>
                            {account.tipoCuenta === "credito"
                              ? `Disponible: $${Number(account.saldo || 0).toLocaleString("es-CO")}`
                              : `Saldo: $${Number(account.saldo || 0).toLocaleString("es-CO")}`}
                          </small>
                        </span>
                        {selected && <Check size={19} aria-hidden="true" />}
                      </button>
                    );
                  })}
                <small>
                  Atajo: {shortcutDraft.tarjeta}
                </small>
              </div>
            </div>

            <div className="home-shortcut-modal__fields">
              {accounts.find((account) => account.id === shortcutDraft.cuentaId)?.tipoCuenta === "credito" && (
                <label className="home-shortcut-modal__field">
                  <span>Cuotas de esta compra</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    maxLength={2}
                    value={shortcutDraft.cuotas ?? 1}
                    onChange={(event) => {
                      const value = event.target.value;
                      if (/^\d*$/.test(value)) {
                        setShortcutDraft((current) => ({
                          ...current,
                          cuotas: value,
                        }));
                      }
                    }}
                    disabled={savingShortcut}
                  />
                  {shortcutInstallmentAmounts.length > 0 && (
                    <small className="home-shortcut-installment-preview">
                      <strong>
                        {shortcutInstallmentCount} cuotas · desde ${formatMoney(shortcutMonthlyInstallment)} al mes
                      </strong>
                      Total financiado: ${formatMoney(shortcutInstallmentTotal)}
                      {shortcutInstallmentAmounts.some((amount) => amount !== shortcutMonthlyInstallment) &&
                        ` · Cuotas: ${shortcutInstallmentAmounts.map((amount, index) =>
                          `${index + 1}: $${formatMoney(amount)}`
                        ).join(" · ")}`}
                    </small>
                  )}
                </label>
              )}
              <label className="home-shortcut-modal__field">
                <span>Establecimiento legal</span>
                <input type="text" value={shortcutDraft.establecimiento} readOnly />
              </label>
              <label className="home-shortcut-modal__field">
                <span>Nombre para identificarlo</span>
                <input
                  type="text"
                  value={shortcutDraft.nombreEstablecimiento}
                  onChange={(event) => setShortcutDraft((current) => ({
                    ...current,
                    nombreEstablecimiento: event.target.value,
                  }))}
                  placeholder="Ej. Supermercado del barrio"
                  disabled={savingShortcut}
                />
              </label>
              <div className="home-shortcut-modal__location">
                <MapPin size={17} aria-hidden="true" />
                <span>
                  Ubicación · {shortcutDraft.ubicacion.latitud}, {shortcutDraft.ubicacion.longitud}
                </span>
              </div>
              <label className="home-shortcut-modal__field">
                <span>Fecha y hora</span>
                <input
                  type="text"
                  value={new Date(shortcutDraft.fechaHora).toLocaleString("es-CO")}
                  readOnly
                />
              </label>
            </div>

            <div className="home-shortcut-modal__tag-section">
              <div>
                <h3>Tags</h3>
                <p>
                  {suggestedShortcutTags.length > 0
                    ? "Tags existentes. Los más similares a este movimiento aparecen primero."
                    : "Aún no hay tags guardados. Puedes crear uno escribiéndolo abajo."}
                </p>
              </div>
              {suggestedShortcutTags.length > 0 && (
                <div className="home-shortcut-modal__tags">
                  {suggestedShortcutTags.map((tag) => {
                    const isSelected = shortcutDraft.tags?.includes(tag);
                    return (
                      <button
                        type="button"
                        key={tag}
                        className={`home-shortcut-modal__tag${isSelected ? " home-shortcut-modal__tag--selected" : ""}`}
                        aria-pressed={Boolean(isSelected)}
                        onClick={() => setShortcutDraft((current) => ({
                          ...current,
                          tags: isSelected
                            ? (current.tags || []).filter((item) => item !== tag)
                            : normalizeTagList([...(current.tags || []), tag]),
                        }))}
                        disabled={savingShortcut}
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>
              )}
              <div
                className="home-shortcut-modal__tag-input"
                onClick={(event) => event.currentTarget.querySelector("input").focus()}
              >
                {(shortcutDraft.tags || []).map((tag) => (
                  <span className="home-shortcut-modal__tag-chip" key={tag}>
                    {tag}
                    <button
                      type="button"
                      onClick={() => setShortcutDraft((current) => ({
                        ...current,
                        tags: current.tags.filter((item) => item !== tag),
                      }))}
                      aria-label={`Eliminar ${tag}`}
                      disabled={savingShortcut}
                    >
                      ×
                    </button>
                  </span>
                ))}
                <input
                  type="text"
                  value={newShortcutTag}
                  onChange={(event) => setNewShortcutTag(event.target.value.toUpperCase())}
                  onKeyDown={handleShortcutTagKeyDown}
                  placeholder={(shortcutDraft.tags || []).length === 0 ? "Ej. comida, café… (espacio para agregar)" : ""}
                  disabled={savingShortcut}
                />
              </div>
            </div>

            <footer className="home-shortcut-modal__actions">
              <button
                type="button"
                className="home-shortcut-modal__cancel"
                onClick={() => setShortcutDraft(null)}
                disabled={savingShortcut}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="home-shortcut-modal__confirm"
                onClick={handleConfirmShortcut}
                disabled={savingShortcut || !shortcutDraft.cuentaId}
              >
                <Check size={18} aria-hidden="true" />
                {savingShortcut ? "Guardando..." : "Confirmar movimiento"}
              </button>
            </footer>
          </section>
        </div>
      )}
      {quickPayObligation && (
        <div
          className="home-quick-pay-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !savingQuickPay) closeQuickPay();
          }}
        >
          <form
            className="home-quick-pay-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="home-quick-pay-title"
            onClick={(event) => event.stopPropagation()}
            onSubmit={handleQuickPay}
          >
            <header className="home-quick-pay-modal__header">
              <div>
                <span className="home-savings__eyebrow">Pago rápido</span>
                <h2 id="home-quick-pay-title">{quickPayObligation.nombre}</h2>
                <p>
                  {quickPayObligation.tipo === "pago_tarjeta"
                    ? `Estimado del extracto: $${formatMoney(quickPayObligation.montoPendiente ?? quickPayObligation.valor)}`
                    : `Valor previsto: $${formatMoney(quickPayObligation.miembrosFactura
                      ? quickPayObligation.valor
                      : quickPayObligation.plannedAmount ?? quickPayObligation.valor)}`}
                </p>
              </div>
              <button
                type="button"
                className="home-quick-pay-modal__close"
                aria-label="Cerrar pago rápido"
                disabled={savingQuickPay}
                onClick={closeQuickPay}
              >
                <X size={20} aria-hidden="true" />
              </button>
            </header>

            {quickPayObligation.miembrosFactura ? (
              <div className="home-quick-pay-modal__amount-summary">
                <span>Total de la factura agrupada</span>
                <strong>${formatMoney(quickPayObligation.valor)}</strong>
              </div>
            ) : (
              <label className="home-quick-pay-modal__field">
                {quickPayObligation.tipo === "pago_tarjeta"
                  ? "Valor realmente pagado"
                  : "Valor a pagar"}
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  value={formatInterestInput(quickPayAmount)}
                  disabled={savingQuickPay}
                  onChange={(event) => setQuickPayAmount(formatInterestInput(event.target.value))}
                  placeholder="Ingresa el valor"
                />
                {quickPayObligation.tipo === "pago_tarjeta" && (
                  <small>Al confirmar, el extracto se marcará como pagado y se aplicará este importe a la tarjeta.</small>
                )}
              </label>
            )}

            <div className="home-quick-pay-modal__methods" role="radiogroup" aria-label="Cuenta de pago">
              <strong>Selecciona la cuenta de pago</strong>
              {quickPayAccounts.map((account) => {
                const isSelected = quickPayAccountId === account.id;
                const isInsufficient = isQuickPayAccountInsufficient(account);
                const accountType = account.tipoCuenta || "gastos";
                const accountTypeLabel = accountType === "credito"
                  ? "Tarjeta de crédito"
                  : "Cuenta de gastos";
                return (
                  <button
                    key={account.id}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    className={`home-quick-pay-method${isSelected ? " home-quick-pay-method--selected" : ""}${isInsufficient ? " home-quick-pay-method--insufficient" : ""}`}
                    disabled={savingQuickPay || isInsufficient}
                    title={isInsufficient ? "Saldo insuficiente para cubrir este pago" : undefined}
                    onClick={() => setQuickPayAccountId(account.id)}
                  >
                    <img src={getAccountCardImage(account)} alt="" />
                    <span>
                      <strong>{account.nombre}</strong>
                      <small>
                        {accountTypeLabel}{account.banco ? ` · ${account.banco}` : ""}
                        {isInsufficient ? " · Saldo insuficiente" : ""}
                      </small>
                    </span>
                    <b>${formatMoney(account.saldo)}</b>
                  </button>
                );
              })}
              {quickPayAccounts.length === 0 && (
                <p>No tienes cuentas débito disponibles para realizar este pago.</p>
              )}
            </div>

            <footer className="home-quick-pay-modal__actions">
              <button
                type="button"
                className="home-quick-pay-modal__cancel"
                disabled={savingQuickPay}
                onClick={closeQuickPay}
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="home-quick-pay-modal__confirm"
                disabled={savingQuickPay || !quickPayAccountId ||
                  !Number.isSafeInteger(Number(quickPayAmount.replace(/\./g, ""))) ||
                  Number(quickPayAmount.replace(/\./g, "")) <= 0 ||
                  isQuickPayAccountInsufficient(selectedQuickPayAccount || { saldo: 0 })}
              >
                {savingQuickPay ? "Procesando..." : "Confirmar pago"}
              </button>
            </footer>
          </form>
        </div>
      )}
      {quickIncomeOpen && (
        <div
          className="home-interest-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !savingQuickIncome) {
              closeQuickIncome();
            }
          }}
        >
          <form
            className="home-interest-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="home-quick-income-title"
            onClick={(event) => event.stopPropagation()}
            onSubmit={handleQuickIncome}
          >
            <header className="home-interest-modal__header">
              <div>
                <h2 id="home-quick-income-title">Ingreso de dinero rápido</h2>
                <p>Selecciona el motivo y escribe cuánto recibiste. Las cuentas se abonan según la configuración.</p>
              </div>
              <button
                type="button"
                className="home-interest-modal__close"
                aria-label="Cerrar ingreso rápido"
                disabled={savingQuickIncome}
                onClick={closeQuickIncome}
              >
                ×
              </button>
            </header>

            <label className="home-interest-modal__field" htmlFor="home-quick-income-template">
              Ingreso rápido
              <select
                id="home-quick-income-template"
                value={quickIncomeId}
                disabled={savingQuickIncome || activeQuickIncomes.length === 1}
                required
                onChange={(event) => setQuickIncomeId(event.target.value)}
              >
                {activeQuickIncomes.length !== 1 && <option value="">Selecciona un ingreso</option>}
                {activeQuickIncomes.map((income) => {
                  const account = accounts.find((item) => item.id === income.cuentaId);
                  const accountLabel = [account?.banco, account?.nombre].filter(Boolean).join(" · ");
                  return (
                    <option key={income.id} value={income.id}>
                      {income.nombre} · {accountLabel || "Cuenta"}
                    </option>
                  );
                })}
              </select>
            </label>

            {selectedQuickIncome && (
              <>
                <small className="home-interest-modal__hint home-quick-income__account">
                  {selectedQuickIncome.cuentaDestinoId ? (
                    <>Se abonará {Number(selectedQuickIncome.porcentajeCuenta)}% a {quickIncomePrimaryAccountLabel} y el resto a {quickIncomeSecondaryAccountLabel}.</>
                  ) : (
                    <>Se abonará todo a {quickIncomePrimaryAccountLabel}.</>
                  )}
                </small>
                <label className="home-interest-modal__field" htmlFor="home-quick-income-amount">
                  Valor recibido
                  <input
                    id="home-quick-income-amount"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    autoFocus
                    required
                    value={quickIncomeAmount}
                    disabled={savingQuickIncome}
                    placeholder="Ej. 2.500.000"
                    onChange={handleQuickIncomeAmountChange}
                  />
                </label>
                {quickIncomeAmountValue > 0 && (
                  <div className="home-interest-summary" aria-live="polite">
                    <div>
                      <span>A la primera cuenta</span>
                      <strong>${formatMoney(quickIncomeMainAmount)}</strong>
                    </div>
                    {selectedQuickIncome.cuentaDestinoId && (
                      <div>
                        <span>A la segunda cuenta</span>
                        <strong>${formatMoney(quickIncomeSecondaryAmount)}</strong>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}

            <footer className="home-interest-modal__actions">
              <button
                type="button"
                className="home-interest-modal__cancel"
                disabled={savingQuickIncome}
                onClick={closeQuickIncome}
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="home-interest-modal__submit"
                disabled={savingQuickIncome || !selectedQuickIncome ||
                  !Number.isSafeInteger(quickIncomeAmountValue) || quickIncomeAmountValue <= 0 ||
                  (Boolean(selectedQuickIncome?.cuentaDestinoId) &&
                    (quickIncomeSecondaryAmount <= 0 || quickIncomeMainAmount <= 0))}
              >
                {savingQuickIncome ? "Registrando..." : "Aceptar"}
              </button>
            </footer>
          </form>
        </div>
      )}
      {interestModalOpen && (
        <div
          className="home-interest-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !savingInterest) {
              setInterestModalOpen(false);
            }
          }}
        >
          <form
            className="home-interest-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="home-interest-title"
            onClick={(event) => event.stopPropagation()}
            onSubmit={handleRegisterInterest}
          >
            <header className="home-interest-modal__header">
              <div>
                <h2 id="home-interest-title">Ingresar intereses</h2>
                <p>Registra el interés ganado para sumarlo al saldo de una cuenta de ahorros.</p>
              </div>
              <button
                type="button"
                className="home-interest-modal__close"
                aria-label="Cerrar ingreso de intereses"
                disabled={savingInterest}
                onClick={() => setInterestModalOpen(false)}
              >
                ×
              </button>
            </header>

            <div className="home-interest-modal__accounts" role="group" aria-label="Cuenta de ahorros">
              {savingsAccounts.map((account) => {
                const isSelected = interestAccountId === account.id;
                return (
                  <button
                    className={`home-interest-account${isSelected ? " home-interest-account--selected" : ""}`}
                    type="button"
                    aria-pressed={isSelected}
                    key={account.id}
                    disabled={savingInterest}
                    onClick={() => {
                      setInterestAccountId(account.id);
                      if (interestEntryMode === "balance") {
                        setInterestAmount(formatInterestInput(String(Number(account.saldo || 0))));
                      }
                    }}
                  >
                    <span className="home-interest-account__name">
                      <strong>{account.nombre}</strong>
                      <small>{account.banco || "Cuenta de ahorros"}</small>
                    </span>
                    <span className="home-interest-account__balance">
                      Saldo <strong>${formatMoney(account.saldo)}</strong>
                    </span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              className="home-interest-modal__toggle"
              aria-pressed={interestEntryMode === "balance"}
              disabled={!selectedInterestAccount || savingInterest}
              onClick={() => {
                const nextMode = interestEntryMode === "interest" ? "balance" : "interest";
                setInterestEntryMode(nextMode);
                setInterestAmount(nextMode === "balance"
                  ? formatInterestInput(String(Number(selectedInterestAccount?.saldo || 0)))
                  : "");
              }}
            >
              {interestEntryMode === "interest"
                ? "Cambiar a ingreso por saldo de cuenta"
                : "Cambiar a ingreso manual de intereses"}
            </button>

            <label className="home-interest-modal__field" htmlFor="home-interest-amount">
              {interestEntryMode === "balance"
                ? "Saldo actual que muestra el banco"
                : "Intereses ganados que vas a agregar"}
              <input
                id="home-interest-amount"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                required
                value={interestAmount}
                disabled={savingInterest}
                placeholder={interestEntryMode === "balance"
                  ? "Ingresa el saldo total"
                  : "Ej. 25.000"}
                onChange={(event) => setInterestAmount(formatInterestInput(event.target.value))}
              />
            </label>
            {interestEntryMode === "balance" && (
              <small className="home-interest-modal__hint">
                Los intereses se calculan como el saldo ingresado menos el saldo actual guardado.
              </small>
            )}

            {selectedInterestAccount && (
              <div className="home-interest-summary" aria-live="polite">
                <div>
                  <span>Saldo actual</span>
                  <strong>${formatMoney(selectedInterestAccount.saldo)}</strong>
                </div>
                <div>
                  <span>Intereses ganados</span>
                  <strong>
                    {validInterestAmount
                      ? `$${formatMoney(parsedInterestAmount)}`
                      : interestEntryMode === "balance" &&
                        Number.isSafeInteger(enteredInterestValue) &&
                        parsedInterestAmount <= 0
                        ? "No hay diferencia positiva"
                        : "Ingresa el valor"}
                  </strong>
                </div>
                <div className="home-interest-summary__total">
                  <span>Saldo después del abono</span>
                  <strong>${formatMoney(projectedInterestBalance)}</strong>
                </div>
              </div>
            )}

            <footer className="home-interest-modal__actions">
              <button
                type="button"
                className="home-interest-modal__cancel"
                disabled={savingInterest}
                onClick={() => setInterestModalOpen(false)}
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="home-interest-modal__submit"
                disabled={savingInterest || !selectedInterestAccount ||
                  !validInterestAmount || !Number.isSafeInteger(projectedInterestBalance)}
              >
                {savingInterest
                  ? "Agregando..."
                  : interestEntryMode === "balance"
                    ? "Agregar diferencia como intereses"
                    : "Agregar intereses a la cuenta"}
              </button>
            </footer>
          </form>
        </div>
      )}
      <button
        type="button"
        className={`home-action-menu__overlay${actionMenuOpen ? " home-action-menu__overlay--open" : ""}`}
        aria-hidden="true"
        tabIndex={-1}
        onClick={() => setActionMenuOpen(false)}
      />
      <div className={`home-action-menu${actionMenuOpen ? " home-action-menu--open" : ""}`}>
        <div
          id="home-action-menu-options"
          className="home-action-menu__options"
          role="group"
          aria-label="Acciones rápidas"
          aria-hidden={!actionMenuOpen}
        >
          <button
            type="button"
            className="home-action-menu__option home-action-menu__option--payment"
            onClick={() => {
              setActionMenuOpen(false);
              onQuickPayment();
            }}
            disabled={loading}
            tabIndex={actionMenuOpen ? 0 : -1}
            aria-label="Registrar pago rápido"
            title="Registrar pago rápido"
          >
            <CreditCard size={21} aria-hidden="true" />
            <span>Pagar rápido</span>
          </button>
          <button
            type="button"
            className="home-action-menu__option home-action-menu__option--income"
            onClick={() => {
              setActionMenuOpen(false);
              openQuickIncome();
            }}
            disabled={loading}
            tabIndex={actionMenuOpen ? 0 : -1}
            aria-label="Registrar ingreso rápido"
            title={activeQuickIncomes.length === 0
              ? "Configura primero un ingreso rápido en Obligaciones"
              : "Registrar ingreso rápido"}
          >
            <Banknote size={21} aria-hidden="true" />
            <span>Ingreso rápido</span>
          </button>
          <button
            type="button"
            className="home-action-menu__option home-action-menu__option--interest"
            onClick={() => {
              setActionMenuOpen(false);
              openInterestModal();
            }}
            disabled={loading || savingsAccounts.length === 0}
            tabIndex={actionMenuOpen ? 0 : -1}
            aria-label="Ingresar intereses a una cuenta de ahorros"
            title={savingsAccounts.length === 0
              ? "Necesitas una cuenta de ahorros"
              : "Ingresar intereses"}
          >
            <TrendingUp size={21} aria-hidden="true" />
            <span>Ingresar intereses</span>
          </button>
          <button
            type="button"
            className="home-action-menu__option home-action-menu__option--shortcut"
            onClick={() => {
              setActionMenuOpen(false);
              handlePasteShortcut();
            }}
            disabled={readingShortcut || loading}
            tabIndex={actionMenuOpen ? 0 : -1}
            aria-label="Pegar movimiento desde el atajo"
            title="Pegar movimiento desde el atajo"
          >
            <ClipboardPaste size={23} aria-hidden="true" />
            <span>Pegar movimiento</span>
          </button>
        </div>
        <button
          type="button"
          className="home-action-menu__toggle"
          onClick={() => setActionMenuOpen((isOpen) => !isOpen)}
          aria-label={actionMenuOpen ? "Cerrar menú de acciones" : "Abrir menú de acciones"}
          aria-expanded={actionMenuOpen}
          aria-controls="home-action-menu-options"
          title={actionMenuOpen ? "Cerrar acciones" : "Acciones rápidas"}
        >
          <Plus className={actionMenuOpen ? "home-action-menu__toggle-icon--open" : ""} size={25} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};

export default Home;