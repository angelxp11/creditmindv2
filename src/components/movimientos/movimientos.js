import React, { useState } from "react";
import { Check, X } from "lucide-react";
import { auth, db } from "../../server/api";
import {
  collection,
  addDoc,
  getDoc,
  serverTimestamp,
  query,
  where,
  doc,
  getDocs,
  updateDoc,
  runTransaction,
} from "firebase/firestore";
import Loading from "../../resources/loading/loading";
import { showToast } from "../../resources/toastcontainer/ToastContainer";
import { formatObligationDate, formatObligationSchedule, getLocalDateString, getNextDueDate, isObligationDue } from "./obligaciones/obligationUtils";
import { getAccountCardImage } from "../../resources/imagenes/tarjetas/accountCard";
import { addCreditInstallmentToStatement, applyCreditAdvance, applyCreditPayment, applyCreditPurchase, getCreditInstallmentAmounts, getCreditInstallmentSchedule, getCreditStatementDates, getCreditStatementForPurchase } from "../cuentas/creditAccountUtils";
import { getSimilarMovements } from "./tagSuggestionUtils";
import { calculateIncomeSplit } from "./ingresos/incomeSplitUtils";
import {
  getDefaultCreditInstallments,
  getIdentifiedMovementHistory,
  getIdentifiedMovementNames,
  getShortcutTagSuggestions,
} from "../home/shortcutUtils";
import "./movimientos.css";

const initialForm = {
  valor: "",
  establecimiento: "",
  fechaHora: "",
};

const initialBudget = {
  fechaProgramada: "",
  nombreLegal: "",
};

const obligationReversalFields = [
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
const debtReversalFields = [
  "montoRestante",
  "pagada",
  "proximoPagoNumero",
  "proximaFechaPago",
  "frecuencia",
  "diaVencimiento",
  "diaSegundoPago",
];

const captureReversalState = (data, fields) => ({
  values: fields.reduce((values, field) => {
    if (Object.prototype.hasOwnProperty.call(data, field)) {
      values[field] = data[field];
    }
    return values;
  }, {}),
  missing: fields.filter((field) => !Object.prototype.hasOwnProperty.call(data, field)),
});

const getObligationMonth = (date) => {
  if (typeof date === "string") return date.slice(0, 7);
  const parsedDate = typeof date?.toDate === "function"
    ? date.toDate()
    : date instanceof Date
      ? date
      : null;
  return parsedDate && !Number.isNaN(parsedDate.getTime())
    ? getLocalDateString(parsedDate).slice(0, 7)
    : "";
};

const parseDateOnly = (value) => {
  const [year, month, day] = String(value || "").slice(0, 10).split("-").map(Number);
  if (!year || !month || !day) return null;
  return new Date(year, month - 1, day);
};

const isRecurringIncomeAvailable = (income, today = new Date()) => {
  if (income.frecuencia !== "quincenal") return true;
  const nextDueDate = parseDateOnly(income.fechaProximoPago);
  if (!nextDueDate) return true;
  const unlockDate = new Date(
    nextDueDate.getFullYear(),
    nextDueDate.getMonth(),
    nextDueDate.getDate() - 4
  );
  const todayDate = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return todayDate >= unlockDate;
};

const wasObligationPaidThisMonth = (obligation, month) => {
  if (obligation.tipo === "pago_tarjeta" && obligation.activa) return false;
  return (getObligationMonth(obligation.fechaUltimoPago) ||
    getObligationMonth(obligation.fechaUltimoPeriodoPagado)) === month;
};

const normalizeTags = (list = []) => {
  const values = Array.isArray(list) ? list : [];
  return [...new Set(
    values
      .map((tag) => String(tag).trim().replace(/,$/, "").toUpperCase())
      .filter(Boolean)
  )];
};

const getCurrentDateTimeValue = () => {
  const now = new Date();
  const timezoneOffset = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - timezoneOffset).toISOString().slice(0, 16);
};

const parseMoney = (value) => {
  if (String(value ?? "").trim() === "") return Number.NaN;
  return Number(String(value).replace(/\./g, ""));
};

const Movimientos = ({ isOpen, onClose, quickMode = false }) => {
  const [formValues, setFormValues] = useState(initialForm);
  const [tags, setTags] = useState([]);
  const [tagInput, setTagInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [accounts, setAccounts] = useState([]);
  const [selectedCuentaId, setSelectedCuentaId] = useState("");
  const [selectedAdvanceDestinationId, setSelectedAdvanceDestinationId] = useState("");
  const [historial, setHistorial] = useState([]);
  const [savedPlaces, setSavedPlaces] = useState([]);
  const [sugerencia, setSugerencia] = useState(null);
  const [selectedSuggestionTags, setSelectedSuggestionTags] = useState([]);
  const [selectedIdentifiedName, setSelectedIdentifiedName] = useState("");
  const [newPlaceName, setNewPlaceName] = useState("");
  const [installmentInput, setInstallmentInput] = useState("");
  const [installmentInputTouched, setInstallmentInputTouched] = useState(false);
  const [mode, setMode] = useState("pago");
  const [usePreviousDate, setUsePreviousDate] = useState(false);
  const [budgetForm, setBudgetForm] = useState(initialBudget);
  const [budgets, setBudgets] = useState([]);
  const [obligations, setObligations] = useState([]);
  const [obligationPaymentAmounts, setObligationPaymentAmounts] = useState({});
  const [obligationPaymentAccounts, setObligationPaymentAccounts] = useState({});
  const [obligationPaymentModal, setObligationPaymentModal] = useState(null);
  const [selectedObligationPaymentAccountId, setSelectedObligationPaymentAccountId] = useState("");
  const [keepObligationDate, setKeepObligationDate] = useState(true);
  const [recurringIncomes, setRecurringIncomes] = useState([]);
  const [recurringIncomeAmounts, setRecurringIncomeAmounts] = useState({});

  React.useEffect(() => {
    const fetchAccounts = async () => {
      const user = auth.currentUser;
      if (!user) return;

      setLoading(true);
      try {
        const accountsQuery = query(
          collection(db, "cuentas"),
          where("usuarioId", "==", user.uid)
        );
        const snapshot = await getDocs(accountsQuery);
        const accountDocs = snapshot.docs
          .map((doc) => ({ id: doc.id, ...doc.data() }))
          .sort((a, b) => {
            const aTime = a.fechaCreacion?.toMillis ? a.fechaCreacion.toMillis() : 0;
            const bTime = b.fechaCreacion?.toMillis ? b.fechaCreacion.toMillis() : 0;
            return bTime - aTime;
          });
        setAccounts(accountDocs);
        
        // Seleccionar la cuenta predeterminada
        const spendableAccounts = accountDocs.filter(
          (account) => (account.tipoCuenta || "gastos") === "gastos"
        );
        const receivingAccounts = accountDocs.filter((account) => account.tipoCuenta !== "credito");
        const defaultAccount = spendableAccounts.find((c) => c.esDefault);
        if (defaultAccount) {
          setSelectedCuentaId(defaultAccount.id);
        } else if (spendableAccounts[0]) {
          setSelectedCuentaId(spendableAccounts[0].id);
        }
        const defaultReceivingAccount = receivingAccounts.find((account) => account.esDefault) || receivingAccounts[0];
        setSelectedAdvanceDestinationId(defaultReceivingAccount?.id || "");
        const budgetsSnapshot = await getDocs(
          query(collection(db, "presupuestos"), where("usuarioId", "==", user.uid))
        );
        setBudgets(
          budgetsSnapshot.docs
            .map((budgetDoc) => ({ id: budgetDoc.id, ...budgetDoc.data() }))
            .filter((budget) => budget.estado === "pendiente")
            .sort((a, b) => String(a.fechaProgramada).localeCompare(String(b.fechaProgramada)))
        );

        if (!quickMode) {
          const obligationsSnapshot = await getDocs(
            query(collection(db, "obligaciones"), where("usuarioId", "==", user.uid))
          );
          const recurringIncomesSnapshot = await getDocs(
            query(collection(db, "ingresosRecurrentes"), where("usuarioId", "==", user.uid))
          );
          const currentMonth = getLocalDateString().slice(0, 7);
          const currentObligations = obligationsSnapshot.docs
            .map((obligationDoc) => ({ id: obligationDoc.id, ...obligationDoc.data() }))
            .filter((obligation) =>
              !obligation.anulada && (obligation.activa ||
                wasObligationPaidThisMonth(obligation, currentMonth))
            )
            .sort((a, b) => String(a.fechaProximoPago).localeCompare(String(b.fechaProximoPago)));
          setObligations(currentObligations);
          const defaultFundingAccount = spendableAccounts.find((account) => account.esDefault) || spendableAccounts[0];
          setObligationPaymentAccounts(Object.fromEntries(
            currentObligations
              .filter((obligation) => obligation.tipo === "pago_tarjeta")
              .map((obligation) => [obligation.id, defaultFundingAccount?.id || ""])
          ));
          setObligationPaymentAmounts(Object.fromEntries(
            currentObligations.map((obligation) => [
              obligation.id,
              formatMoneyInput(String(obligation.tipo === "pago_tarjeta"
                ? Number(obligation.montoPendiente ?? obligation.valor ?? 0)
                : Math.min(
                  Number(obligation.valor || 0),
                  Number(obligation.deudaRestante ?? obligation.valor ?? 0)
                ))),
            ])
          ));
          const activeRecurringIncomes = recurringIncomesSnapshot.docs
            .map((incomeDoc) => ({ id: incomeDoc.id, ...incomeDoc.data() }))
            .filter((income) => income.activa)
            .sort((a, b) => String(a.fechaProximoPago).localeCompare(String(b.fechaProximoPago)));
          setRecurringIncomes(activeRecurringIncomes);
          setRecurringIncomeAmounts(Object.fromEntries(
            activeRecurringIncomes.map((income) => [
              income.id,
              formatMoneyInput(String(Number(income.valor || 0))),
            ])
          ));
        }

        // Cargar historial de movimientos
        const [userMovementsSnapshot, usuarioMovementsSnapshot, userSnapshot] = await Promise.all([
          getDocs(query(collection(db, "movimientos"), where("userId", "==", user.uid))),
          getDocs(query(collection(db, "movimientos"), where("usuarioId", "==", user.uid))),
          getDoc(doc(db, "usuarios", user.uid)),
        ]);
        const movementsById = new Map();
        [...userMovementsSnapshot.docs, ...usuarioMovementsSnapshot.docs].forEach((movementDoc) => {
          movementsById.set(movementDoc.id, {
            id: movementDoc.id,
            ...movementDoc.data(),
          });
        });
        const historialMovimientos = [...movementsById.values()];
        setHistorial(historialMovimientos);
        const places = userSnapshot.data()?.lugares;
        setSavedPlaces(Array.isArray(places) ? places : []);
      } catch (error) {
        console.error("Error cargando cuentas:", error);
        showToast("No se pudieron cargar las cuentas", "error");
      } finally {
        setLoading(false);
      }
    };

    if (isOpen) {
      setFormValues({ ...initialForm, fechaHora: getCurrentDateTimeValue() });
      setTags([]);
      setTagInput("");
      setSugerencia(null);
      setSelectedSuggestionTags([]);
      setSelectedIdentifiedName("");
      setNewPlaceName("");
      setInstallmentInput("");
      setInstallmentInputTouched(false);
      setSelectedCuentaId("");
      setSelectedAdvanceDestinationId("");
      setMode("pago");
      setUsePreviousDate(false);
      setBudgetForm(initialBudget);
      setBudgets([]);
      setObligations([]);
      setObligationPaymentAmounts({});
      setObligationPaymentAccounts({});
      setObligationPaymentModal(null);
      setSelectedObligationPaymentAccountId("");
      setRecurringIncomes([]);
      setRecurringIncomeAmounts({});
      fetchAccounts();
    }
  }, [isOpen, quickMode]);

  const formatMoneyInput = (value) => {
    const digits = value.replace(/\D/g, "");
    return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  };

  // Para mostrar saldos — preserva el signo negativo
  const formatMoney = (value) => {
    const num = Number(value);
    const abs = String(Math.abs(num)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    return num < 0 ? `-${abs}` : abs;
  };

  const currentMonth = getLocalDateString().slice(0, 7);
  const paidObligationsThisMonth = obligations.filter((obligation) =>
    !obligation.anulada && wasObligationPaidThisMonth(obligation, currentMonth)
  );
  const pendingObligations = obligations.filter((obligation) => {
    if (!obligation.activa || obligation.anulada) return false;
    if (obligation.tipo === "pago_tarjeta") {
      return isObligationDue(obligation.fechaProximoPago, `${currentMonth}-31`);
    }
    const paidThisMonth = wasObligationPaidThisMonth(obligation, currentMonth);
    const nextDueMonth = getObligationMonth(obligation.fechaProximoPago);
    return !paidThisMonth || nextDueMonth <= currentMonth;
  });
  const pendingObligationRows = [];
  const renderedGroupIds = new Set();
  pendingObligations.forEach((obligation) => {
    if (!obligation.grupoPagoId) {
      pendingObligationRows.push({
        ...obligation,
        members: [obligation],
        esGrupoPago: false,
      });
      return;
    }
    if (renderedGroupIds.has(obligation.grupoPagoId)) return;
    renderedGroupIds.add(obligation.grupoPagoId);
    const members = pendingObligations.filter((item) =>
      item.grupoPagoId === obligation.grupoPagoId
    );
    pendingObligationRows.push({
      id: obligation.grupoPagoId,
      grupoPagoId: obligation.grupoPagoId,
      nombre: obligation.grupoPagoNombre || "Factura agrupada",
      valor: members.reduce((total, item) => total + Number(item.valor || 0), 0),
      cuentaId: members[0].cuentaId,
      cuentaNombre: members[0].cuentaNombre,
      fechaProximoPago: members[0].fechaProximoPago,
      frecuencia: "mensual",
      esGrupoPago: true,
      grupoIncompleto: members.length < 2,
      members,
    });
  });

  /* ── Función para obtener sugerencias ── */
  const obtenerSugerencia = (establecimiento, valor, selectedName = "") => {
    const query = String(establecimiento || "").trim();
    const matchingNames = getIdentifiedMovementNames(historial, query, savedPlaces);
    const identifiedName = selectedName && matchingNames.includes(selectedName)
      ? selectedName
      : matchingNames.length === 1
        ? matchingNames[0]
        : "";
    if (!identifiedName) {
      setSugerencia(null);
      setSelectedSuggestionTags([]);
      return;
    }
    const identifiedHistory = getIdentifiedMovementHistory(historial, savedPlaces);
    const matchingTags = getShortcutTagSuggestions(
      identifiedHistory,
      identifiedName,
      valor
    );
    const similares = getSimilarMovements(identifiedHistory, identifiedName, valor);

    setSugerencia({
      establecimiento: (similares[0]?.nombreEstablecimiento || identifiedName).toUpperCase(),
      tags: matchingTags,
      confianza: Math.min(
        99,
        Math.round((similares.length / historial.length) * 300)
      ),
    });
    setSelectedSuggestionTags([]);
  };

  const handleChange = (event) => {
    const { name, value } = event.target;

    if (name === "valor") {
      const valorFormateado = value ? formatMoneyInput(value) : "";
      setFormValues((prev) => {
        const nuevo = {
          ...prev,
          valor: valorFormateado,
        };
        obtenerSugerencia(nuevo.establecimiento, nuevo.valor, selectedIdentifiedName);
        return nuevo;
      });
      return;
    }

    if (name === "establecimiento") {
      const mayuscula = value.toUpperCase();
      setSelectedIdentifiedName("");
      setNewPlaceName(mayuscula);
      setFormValues((prev) => {
        const nuevo = {
          ...prev,
          establecimiento: mayuscula,
        };
        obtenerSugerencia(nuevo.establecimiento, nuevo.valor);
        return nuevo;
      });
      return;
    }

    setFormValues((prev) => ({ ...prev, [name]: value }));
  };

  const handleTagKeyDown = (e) => {
    if ((e.key === " " || e.key === "," || e.key === "Enter") && tagInput.trim()) {
      e.preventDefault();
      const newTag = tagInput.trim().replace(/,$/, "").toUpperCase();
      if (newTag) {
        setTags((prev) => normalizeTags([...prev, newTag]));
      }
      setTagInput("");
    } else if (e.key === "Backspace" && !tagInput && tags.length > 0) {
      setTags((prev) => prev.slice(0, -1));
    }
  };

  const removeTag = (index) => {
    setTags((prev) => prev.filter((_, i) => i !== index));
  };

  const getAvailableBalance = (accountId) => {
    const account = accounts.find((item) => item.id === accountId);
    const reserved = budgets
      .filter((budget) => budget.cuentaId === accountId)
      .reduce((total, budget) => total + Number(budget.valor || 0), 0);
    return Number(account?.saldo || 0) - reserved;
  };

  const selectedAccount = accounts.find((account) => account.id === selectedCuentaId);
  const advanceDestinationAccounts = accounts.filter((account) =>
    account.id !== selectedCuentaId && account.tipoCuenta !== "credito"
  );
  const spendableAccounts = accounts.filter((account) => (account.tipoCuenta || "gastos") === "gastos");
  const obligationPaymentMethods = accounts.filter((account) =>
    ["gastos", "credito"].includes(account.tipoCuenta || "gastos")
  );
  const defaultSpendableAccount = spendableAccounts.find((account) => account.esDefault) || spendableAccounts[0];

  const openObligationPaymentModal = (obligation) => {
    const suggestedAccountId = obligation.tipo === "pago_tarjeta"
      ? obligationPaymentAccounts[obligation.id]
      : obligation.esGrupoPago
        ? obligation.members[0]?.cuentaId
        : obligation.cuentaId;
    const selectedAccount = spendableAccounts.find((account) => account.id === suggestedAccountId)
      || defaultSpendableAccount;
    setSelectedObligationPaymentAccountId(selectedAccount?.id || "");
    setKeepObligationDate(true);
    if (obligation.esGrupoPago) {
      setObligationPaymentAmounts((current) => ({
        ...current,
        [obligation.id]: formatMoneyInput(String(obligation.valor)),
      }));
    }
    setObligationPaymentModal(obligation);
  };

  const payFullCardStatement = (obligation) => {
    setObligationPaymentAmounts((current) => ({
      ...current,
      [obligation.id]: formatMoneyInput(String(
        Number(obligation.montoPendiente ?? obligation.valor ?? 0)
      )),
    }));
    openObligationPaymentModal(obligation);
  };

  const confirmObligationPayment = async () => {
    if (!obligationPaymentModal) return;
    const obligation = obligationPaymentModal;
    const amount = Number((obligationPaymentAmounts[obligation.id] || "").replace(/\./g, ""));
    if (obligation.esGrupoPago) {
      await handlePayObligationGroup(
        obligation,
        amount,
        selectedObligationPaymentAccountId,
        !keepObligationDate
      );
      return;
    }
    await handlePayObligation(
      obligation,
      amount,
      selectedObligationPaymentAccountId,
      !keepObligationDate
    );
  };

  const resetForm = () => {
    setFormValues({ ...initialForm, fechaHora: getCurrentDateTimeValue() });
    setTags([]);
    setTagInput("");
    setSugerencia(null);
    setSelectedSuggestionTags([]);
    setSelectedIdentifiedName("");
    setNewPlaceName("");
    setInstallmentInput("");
    setInstallmentInputTouched(false);
    setUsePreviousDate(false);
    setBudgetForm(initialBudget);
  };

  const changeMode = (nextMode) => {
    setMode(nextMode);
    if (nextMode !== mode) {
      setUsePreviousDate(false);
    }
    if (nextMode === "avance") {
      const selectedCreditAccount = accounts.find(
        (account) => account.id === selectedCuentaId && account.tipoCuenta === "credito"
      );
      const firstCreditAccount = accounts.find((account) => account.tipoCuenta === "credito");
      if (!selectedCreditAccount && firstCreditAccount) {
        setSelectedCuentaId(firstCreditAccount.id);
      }
    }
  };

  const handleCreateBudget = async () => {
    const valor = Number(formValues.valor.replace(/\./g, ""));
    const establecimiento = formValues.establecimiento.trim().toUpperCase();
    const user = auth.currentUser;
    const finalTags = normalizeTags(tagInput.trim() ? [...tags, tagInput.trim()] : tags);

    if (!user) { showToast("Necesitas iniciar sesión", "error"); return; }
    if (!selectedCuentaId) { showToast("Selecciona una cuenta para presupuestar", "error"); return; }
    if (!valor || !establecimiento || !budgetForm.fechaProgramada) {
      showToast("Completa el valor, establecimiento y fecha", "error"); return;
    }

    const cuentaSeleccionada = accounts.find((c) => c.id === selectedCuentaId);
    if (!cuentaSeleccionada) { showToast("Cuenta inválida", "error"); return; }
    if ((cuentaSeleccionada.tipoCuenta || "gastos") !== "gastos") {
      showToast("Las cuentas de ahorros son una alcancía y no se pueden usar para pagos", "error"); return;
    }
    if (valor > getAvailableBalance(selectedCuentaId)) {
      showToast("El presupuesto supera el saldo disponible después de las reservas", "error"); return;
    }

    setLoading(true);
    try {
      const budgetData = {
        usuarioId: user.uid,
        cuentaId: selectedCuentaId,
        cuentaBanco: cuentaSeleccionada.banco,
        cuentaNombre: cuentaSeleccionada.nombre,
        valor,
        establecimiento,
        tags: finalTags,
        fechaProgramada: budgetForm.fechaProgramada,
        nombreLegal: budgetForm.nombreLegal.trim().toUpperCase(),
        estado: "pendiente",
        fechaCreacion: serverTimestamp(),
      };
      const budgetRef = await addDoc(collection(db, "presupuestos"), budgetData);
      setBudgets((prev) => [{ id: budgetRef.id, ...budgetData }, ...prev]);
      showToast("Presupuesto guardado. El saldo no ha cambiado", "success");
      resetForm();
    } catch (error) {
      console.error("Error guardando presupuesto:", error);
      showToast("No se pudo guardar el presupuesto", "error");
    } finally {
      setLoading(false);
    }
  };

  const handleAcceptBudget = async (budget) => {
    const cuentaSeleccionada = accounts.find((c) => c.id === budget.cuentaId);
    if (!cuentaSeleccionada) { showToast("La cuenta del presupuesto ya no existe", "error"); return; }
    if ((cuentaSeleccionada.tipoCuenta || "gastos") !== "gastos") {
      showToast("Este presupuesto pertenece a una cuenta de ahorros", "error"); return;
    }
    if (Number(budget.valor) > Number(cuentaSeleccionada.saldo || 0)) {
      showToast("Saldo insuficiente para aceptar este presupuesto", "error"); return;
    }

    setLoading(true);
    try {
      const nuevoSaldo = Number(cuentaSeleccionada.saldo || 0) - Number(budget.valor);
      await updateDoc(doc(db, "cuentas", budget.cuentaId), {
        saldo: nuevoSaldo,
        ultimaActualizacion: serverTimestamp(),
      });
      await addDoc(collection(db, "movimientos"), {
        userId: auth.currentUser.uid,
        usuarioId: auth.currentUser.uid,
        cuentaId: budget.cuentaId,
        cuentaBanco: cuentaSeleccionada.banco,
        cuentaNombre: cuentaSeleccionada.nombre,
        valor: Number(budget.valor),
        establecimiento: budget.nombreLegal || budget.establecimiento,
        tags: budget.tags || [],
        fechaHora: new Date(),
        fechaCreacion: serverTimestamp(),
      });
      await updateDoc(doc(db, "presupuestos", budget.id), {
        estado: "aceptado",
        fechaAceptacion: serverTimestamp(),
      });
      setAccounts((prev) => prev.map((account) =>
        account.id === budget.cuentaId ? { ...account, saldo: nuevoSaldo } : account
      ));
      setBudgets((prev) => prev.filter((item) => item.id !== budget.id));
      showToast("Presupuesto aceptado y pago registrado", "success");
    } catch (error) {
      console.error("Error aceptando presupuesto:", error);
      showToast("No se pudo aceptar el presupuesto", "error");
    } finally {
      setLoading(false);
    }
  };

  const handlePayObligationWithCredit = async (
    obligation,
    amount,
    paymentAccount,
    adjustScheduleToPaymentDate = false
  ) => {
    const user = auth.currentUser;
    if (!user) {
      showToast("Necesitas iniciar sesión", "error");
      return;
    }
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      showToast("Ingresa el valor realmente pagado", "error");
      return;
    }

    const obligationRef = doc(db, "obligaciones", obligation.id);
    const accountRef = doc(db, "cuentas", paymentAccount.id);
    const movementRef = doc(collection(db, "movimientos"));
    const paymentDate = new Date();
    setLoading(true);

    try {
      const payment = await runTransaction(db, async (transaction) => {
        const obligationSnapshot = await transaction.get(obligationRef);
        const accountSnapshot = await transaction.get(accountRef);
        if (!obligationSnapshot.exists() || !accountSnapshot.exists()) {
          throw new Error("PAYMENT_DATA_UNAVAILABLE");
        }

        const currentObligation = obligationSnapshot.data();
        const account = accountSnapshot.data();
        if (!currentObligation.activa || currentObligation.usuarioId !== user.uid) {
          throw new Error("OBLIGATION_UNAVAILABLE");
        }
        if (account.usuarioId !== user.uid || account.tipoCuenta !== "credito") {
          throw new Error("ACCOUNT_UNAVAILABLE");
        }

        const debtRef = currentObligation.deudaId
          ? doc(db, "deudas", currentObligation.deudaId)
          : null;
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
            const installmentIndex = Number(currentObligation.proximoPagoNumero || 1) - 1;
            if (amount !== Number(debt.valoresCuota[installmentIndex])) {
              throw new Error("CREDIT_INSTALLMENT_AMOUNT_MISMATCH");
            }
          }
          remainingDebt = Number(debt.montoRestante ?? debt.monto ?? 0);
          if (remainingDebt <= 0) throw new Error("DEBT_ALREADY_PAID");
          if (amount > remainingDebt) throw new Error("PAYMENT_EXCEEDS_DEBT");
          remainingDebt -= amount;
          debtPaid = remainingDebt <= 0;
        }

        const rebaseMonthlySchedule = adjustScheduleToPaymentDate &&
          currentObligation.tipo !== "pago_tarjeta";
        const paymentDateString = getLocalDateString(paymentDate);
        const nextDueDay = rebaseMonthlySchedule
          ? paymentDate.getDate()
          : currentObligation.diaVencimiento;
        const nextDueDate = debtPaid ? null : getNextDueDate(
          rebaseMonthlySchedule ? "mensual" : currentObligation.frecuencia,
          rebaseMonthlySchedule ? paymentDateString : currentObligation.fechaProximoPago,
          nextDueDay,
          rebaseMonthlySchedule ? null : currentObligation.diaSegundoPago,
          currentObligation.proximoPagoNumero || 1
        );
        const nextPaymentNumber = debtRef && Array.isArray(currentObligation.valoresCuota)
          ? Number(currentObligation.proximoPagoNumero || 1) + 1
          : !rebaseMonthlySchedule && currentObligation.frecuencia === "quincenal"
            ? (currentObligation.proximoPagoNumero || 1) === 1 ? 2 : 1
            : 1;
        const nextInstallmentAmount = debtRef && Array.isArray(currentObligation.valoresCuota)
          ? currentObligation.valoresCuota[Math.min(
            nextPaymentNumber - 1,
            currentObligation.valoresCuota.length - 1
          )]
          : null;
        const creditChanges = applyCreditPurchase(account, amount);
        const statementDates = getCreditStatementForPurchase(account, paymentDate);
        if (!statementDates) throw new Error("CREDIT_STATEMENT_DATES_UNAVAILABLE");

        const startDate = getLocalDateString(statementDates.startDate);
        const cutoffDate = getLocalDateString(statementDates.cutoffDate);
        const statementPaymentDate = getLocalDateString(statementDates.paymentDate);
        const statementId = `tarjeta-${paymentAccount.id}-${cutoffDate}`;
        const statementRef = doc(db, "obligaciones", statementId);
        const statementSnapshot = await transaction.get(statementRef);
        const previousStatement = statementSnapshot.exists() ? statementSnapshot.data() : null;
        if (previousStatement && (
          previousStatement.usuarioId !== user.uid ||
          previousStatement.tarjetaId !== paymentAccount.id
        )) {
          throw new Error("CREDIT_OBLIGATION_CONFLICT");
        }

        const totalStatement = Number(previousStatement?.valor || 0) + amount;
        const remainingStatement =
          Number(previousStatement?.montoPendiente ?? previousStatement?.valor ?? 0) + amount;
        const statementName = `PAGO TARJETA ${account.nombre || account.banco || ""}`.trim();
        const statement = {
          id: statementId,
          usuarioId: user.uid,
          tipo: "pago_tarjeta",
          nombre: statementName,
          tarjetaId: paymentAccount.id,
          tarjetaNombre: account.nombre || "",
          tarjetaBanco: account.banco || "",
          cuentaNombre: `${account.banco || ""} · ${account.nombre || ""}`.trim(),
          fechaInicioCiclo: startDate,
          fechaCorte: cutoffDate,
          fechaProximoPago: statementPaymentDate,
          diaVencimiento: Number(statementPaymentDate.slice(-2)),
          frecuencia: "mensual",
          valor: totalStatement,
          montoPendiente: remainingStatement,
          activa: remainingStatement > 0,
          anulada: false,
        };

        transaction.update(accountRef, {
          ...creditChanges,
          ultimaActualizacion: serverTimestamp(),
        });
        transaction.update(obligationRef, {
          fechaUltimoPeriodoPagado: currentObligation.fechaProximoPago,
          fechaUltimoPago: serverTimestamp(),
          ...(nextDueDate ? {
            fechaProximoPago: nextDueDate,
            ...(rebaseMonthlySchedule ? {
              frecuencia: "mensual",
              diaVencimiento: nextDueDay,
              diaSegundoPago: null,
            } : {}),
            proximoPagoNumero: nextPaymentNumber,
            ...(nextInstallmentAmount ? { valor: nextInstallmentAmount } : {}),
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
              ...(rebaseMonthlySchedule ? {
                frecuencia: "mensual",
                diaVencimiento: nextDueDay,
                diaSegundoPago: null,
              } : {}),
            } : {}),
            ultimaActualizacion: serverTimestamp(),
          });
        }
        transaction.set(statementRef, {
          ...statement,
          ...(previousStatement?.fechaCreacion ? {} : { fechaCreacion: serverTimestamp() }),
          ultimaActualizacion: serverTimestamp(),
        });
        transaction.set(movementRef, {
          userId: user.uid,
          usuarioId: user.uid,
          cuentaId: paymentAccount.id,
          cuentaBanco: account.banco || "",
          cuentaNombre: account.nombre || "",
          valor: amount,
          establecimiento: currentObligation.nombre,
          tags: ["OBLIGACION"],
          tipo: "credito_compra",
          origen: "tarjeta_credito",
          obligacionId: statementId,
          obligacionPagadaId: obligation.id,
          ...(debtRef ? { deudaId: currentObligation.deudaId } : {}),
          fechaCorteTarjeta: cutoffDate,
          fechaLimitePagoTarjeta: statementPaymentDate,
          fechaHora: paymentDate,
          fechaCreacion: serverTimestamp(),
        });

        return {
          accountBalance: creditChanges.saldo,
          accountDebt: creditChanges.deudaActual,
          nextDueDate,
          nextDueDay,
          rebaseMonthlySchedule,
          nextPaymentNumber,
          nextInstallmentAmount,
          remainingDebt,
          debtPaid,
          paidPeriod: currentObligation.fechaProximoPago,
          statement,
        };
      });

      setAccounts((current) => current.map((account) => account.id === paymentAccount.id
        ? { ...account, saldo: payment.accountBalance, deudaActual: payment.accountDebt }
        : account));
      setObligations((current) => [
        ...current.map((item) => item.id === obligation.id
          ? {
            ...item,
            ...(payment.debtPaid ? { activa: false, deudaPagada: true, deudaRestante: 0 } : {}),
            fechaUltimoPago: paymentDate,
            fechaUltimoPeriodoPagado: payment.paidPeriod,
            ...(payment.nextDueDate ? { fechaProximoPago: payment.nextDueDate } : {}),
            ...(payment.rebaseMonthlySchedule ? {
              frecuencia: "mensual",
              diaVencimiento: payment.nextDueDay,
              diaSegundoPago: null,
            } : {}),
            proximoPagoNumero: payment.nextPaymentNumber,
            ...(payment.nextInstallmentAmount ? { valor: payment.nextInstallmentAmount } : {}),
            ...(obligation.deudaId ? { deudaRestante: payment.remainingDebt } : {}),
          }
          : item),
        payment.statement,
      ].filter((item, index, list) =>
        list.findIndex((candidate) => candidate.id === item.id) === index
      ).sort((a, b) => String(a.fechaProximoPago).localeCompare(String(b.fechaProximoPago))));
      if (payment.debtPaid) {
        setObligationPaymentAmounts((current) => ({ ...current, [obligation.id]: "0" }));
      } else if (obligation.deudaId) {
        setObligationPaymentAmounts((current) => ({
          ...current,
          [obligation.id]: formatMoneyInput(String(Math.min(
            Number(payment.nextInstallmentAmount || obligation.valor || 0),
            payment.remainingDebt
          ))),
        }));
      }
      setObligationPaymentAmounts((current) => ({
        ...current,
        [payment.statement.id]: formatMoneyInput(String(payment.statement.montoPendiente)),
      }));
      setObligationPaymentModal(null);
      showToast(`Pago registrado con ${paymentAccount.nombre}; se sumó al extracto de la tarjeta`, "success");
    } catch (error) {
      console.error("Error pagando obligación con tarjeta:", error);
      if (error.message === "CREDIT_LIMIT_EXCEEDED") {
        showToast("La obligación supera el cupo disponible de la tarjeta", "error");
      } else if (error.message === "CREDIT_USAGE_LIMIT_EXCEEDED") {
        showToast("La obligación supera el límite de uso configurado para la tarjeta", "error");
      } else if (error.message === "CREDIT_STATEMENT_DATES_UNAVAILABLE") {
        showToast("Configura las fechas de corte y pago de la tarjeta", "error");
      } else if (error.message === "CREDIT_OBLIGATION_CONFLICT") {
        showToast("No se pudo asociar el pago al extracto de esta tarjeta", "error");
      } else if (error.message === "PAYMENT_EXCEEDS_DEBT") {
        showToast("El pago no puede superar el saldo pendiente de la deuda", "error");
      } else if (error.message === "CREDIT_INSTALLMENT_AMOUNT_MISMATCH") {
        showToast("Para esta compra debes pagar el valor exacto de la cuota mensual", "error");
      } else if (error.message === "DEBT_UNAVAILABLE" || error.message === "DEBT_ALREADY_PAID") {
        showToast("La deuda asociada ya no está pendiente", "error");
      } else if (error.message === "OBLIGATION_UNAVAILABLE") {
        showToast("Esta obligación ya no está activa", "error");
      } else {
        showToast("No se pudo pagar la obligación con tarjeta", "error");
      }
    } finally {
      setLoading(false);
    }
  };

  const handlePayObligationGroup = async (
    group,
    amount,
    paymentAccountId,
    adjustScheduleToPaymentDate = false
  ) => {
    const user = auth.currentUser;
    if (!user) {
      showToast("Necesitas iniciar sesión", "error");
      return;
    }
    if (!group || group.members.length < 2) {
      showToast("La factura debe tener al menos dos obligaciones activas", "error");
      return;
    }
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      showToast("El total de la factura no es válido", "error");
      return;
    }

    const accountRef = doc(db, "cuentas", paymentAccountId);
    const obligationRefs = group.members.map((member) => ({
      id: member.id,
      ref: doc(db, "obligaciones", member.id),
    }));
    const movementRef = doc(collection(db, "movimientos"));
    const paymentDate = new Date();
    setLoading(true);
    try {
      const payment = await runTransaction(db, async (transaction) => {
        const [accountSnapshot, ...obligationSnapshots] = await Promise.all([
          transaction.get(accountRef),
          ...obligationRefs.map(({ ref }) => transaction.get(ref)),
        ]);
        if (!accountSnapshot.exists()) throw new Error("ACCOUNT_UNAVAILABLE");
        const account = accountSnapshot.data();
        if (account.usuarioId !== user.uid || (account.tipoCuenta || "gastos") !== "gastos") {
          throw new Error("ACCOUNT_UNAVAILABLE");
        }

        const currentMembers = obligationRefs.map(({ id }, index) => {
          const snapshot = obligationSnapshots[index];
          if (!snapshot.exists()) throw new Error("GROUP_OBLIGATION_UNAVAILABLE");
          const current = snapshot.data();
          if (
            current.usuarioId !== user.uid ||
            !current.activa ||
            current.anulada ||
            current.tipo === "pago_tarjeta" ||
            current.deudaId ||
            current.grupoPagoId !== group.grupoPagoId ||
            (current.frecuencia || "mensual") !== "mensual"
          ) {
            throw new Error("GROUP_OBLIGATION_UNAVAILABLE");
          }
          return { id, ref: doc(db, "obligaciones", id), data: current };
        });
        const dueDate = currentMembers[0].data.fechaProximoPago;
        if (currentMembers.some((item) => item.data.fechaProximoPago !== dueDate)) {
          throw new Error("GROUP_OBLIGATION_SCHEDULE_INVALID");
        }
        const expectedTotal = currentMembers.reduce(
          (total, item) => total + Number(item.data.valor || 0),
          0
        );
        if (!Number.isSafeInteger(expectedTotal) || amount !== expectedTotal) {
          throw new Error("GROUP_OBLIGATION_AMOUNT_CHANGED");
        }

        const balance = Number(account.saldo || 0);
        if (!Number.isSafeInteger(balance) || balance < amount) {
          throw new Error("INSUFFICIENT_BALANCE");
        }
        const paymentDateString = getLocalDateString(paymentDate);
        const nextDueDay = adjustScheduleToPaymentDate
          ? paymentDate.getDate()
          : Number(currentMembers[0].data.diaVencimiento) ||
            Number(String(dueDate).slice(-2));
        const nextDueDate = getNextDueDate(
          "mensual",
          adjustScheduleToPaymentDate ? paymentDateString : dueDate,
          nextDueDay
        );

        currentMembers.forEach(({ ref, data }) => {
          transaction.update(ref, {
            fechaUltimoPeriodoPagado: data.fechaProximoPago,
            fechaUltimoPago: serverTimestamp(),
            fechaProximoPago: nextDueDate,
            ...(adjustScheduleToPaymentDate ? { diaVencimiento: nextDueDay } : {}),
            proximoPagoNumero: 1,
            ultimaActualizacion: serverTimestamp(),
          });
        });
        transaction.update(accountRef, {
          saldo: balance - amount,
          ultimaActualizacion: serverTimestamp(),
        });
        transaction.set(movementRef, {
          userId: user.uid,
          usuarioId: user.uid,
          cuentaId: paymentAccountId,
          cuentaBanco: account.banco || "",
          cuentaNombre: account.nombre || "",
          valor: amount,
          establecimiento: group.nombre,
          tags: ["OBLIGACION"],
          obligacionId: currentMembers[0].id,
          obligacionAbonos: currentMembers.map((item) => ({
            obligacionId: item.id,
            valor: Number(item.data.valor || 0),
          })),
          origen: "obligacion",
          reversionObligacion: {
            obligaciones: currentMembers.map((item) => ({
              id: item.id,
              obligacion: captureReversalState(item.data, obligationReversalFields),
            })),
          },
          fechaHora: paymentDate,
          fechaCreacion: serverTimestamp(),
        });
        return {
          balance: balance - amount,
          nextDueDate,
          paidPeriod: dueDate,
          paidAt: paymentDate,
          memberIds: currentMembers.map((item) => item.id),
        };
      });

      setAccounts((current) => current.map((account) => account.id === paymentAccountId
        ? { ...account, saldo: payment.balance }
        : account));
      setObligations((current) => current.map((item) => payment.memberIds.includes(item.id)
        ? {
          ...item,
          fechaUltimoPeriodoPagado: payment.paidPeriod,
          fechaUltimoPago: payment.paidAt,
          fechaProximoPago: payment.nextDueDate,
          ...(adjustScheduleToPaymentDate
            ? { diaVencimiento: paymentDate.getDate() }
            : {}),
          proximoPagoNumero: 1,
        }
        : item).sort((first, second) =>
        String(first.fechaProximoPago).localeCompare(String(second.fechaProximoPago))
      ));
      setObligationPaymentModal(null);
      showToast(
        `Factura pagada. Próximo vencimiento: ${formatObligationDate(payment.nextDueDate)}`,
        "success"
      );
    } catch (error) {
      console.error("Error pagando factura agrupada:", error);
      if (error.message === "INSUFFICIENT_BALANCE") {
        showToast("Saldo insuficiente para pagar esta factura", "error");
      } else if (error.message === "ACCOUNT_UNAVAILABLE") {
        showToast("Selecciona una cuenta débito disponible", "error");
      } else if (error.message === "GROUP_OBLIGATION_AMOUNT_CHANGED") {
        showToast("El total de la factura cambió; vuelve a abrir el pago", "error");
      } else if (error.message === "GROUP_OBLIGATION_SCHEDULE_INVALID") {
        showToast("Las obligaciones ya no comparten la misma fecha de pago", "error");
      } else {
        showToast("Una obligación de la factura ya no está disponible", "error");
      }
    } finally {
      setLoading(false);
    }
  };

  const handlePayObligation = async (
    obligation,
    amount,
    paymentAccountId,
    adjustScheduleToPaymentDate = false
  ) => {
    if (obligation.tipo === "pago_tarjeta") {
      await handlePayCreditObligation(obligation, amount, paymentAccountId);
      return;
    }
    if (obligation.deudaId && obligation.cuotas) {
      showToast("Esta cuota se actualiza al pagar el extracto de la tarjeta", "info");
      return;
    }

    const user = auth.currentUser;
    if (!user) {
      showToast("Necesitas iniciar sesión", "error");
      return;
    }
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      showToast("Ingresa el valor realmente pagado", "error");
      return;
    }

    const paymentAccount = accounts.find((account) => account.id === paymentAccountId);
    if (!paymentAccount || !["gastos", "credito"].includes(paymentAccount.tipoCuenta || "gastos")) {
      showToast("Selecciona una cuenta débito o crédito para pagar esta obligación", "error");
      return;
    }
    if (paymentAccount.tipoCuenta === "credito") {
      await handlePayObligationWithCredit(
        obligation,
        amount,
        paymentAccount,
        adjustScheduleToPaymentDate
      );
      return;
    }

    const obligationRef = doc(db, "obligaciones", obligation.id);
    const accountRef = doc(db, "cuentas", paymentAccountId);
    const movementRef = doc(collection(db, "movimientos"));
    const paymentDate = new Date();
    setLoading(true);

    try {
      const payment = await runTransaction(db, async (transaction) => {
        const obligationSnapshot = await transaction.get(obligationRef);
        if (!obligationSnapshot.exists() || !obligationSnapshot.data().activa) {
          throw new Error("OBLIGATION_UNAVAILABLE");
        }
        const currentObligation = obligationSnapshot.data();
        if (currentObligation.usuarioId !== user.uid) {
          throw new Error("OBLIGATION_UNAVAILABLE");
        }
        const debtRef = currentObligation.deudaId
          ? doc(db, "deudas", currentObligation.deudaId)
          : null;
        const accountSnapshot = await transaction.get(accountRef);
        if (!accountSnapshot.exists()) {
          throw new Error("ACCOUNT_UNAVAILABLE");
        }
        const debtSnapshot = debtRef ? await transaction.get(debtRef) : null;

        const account = accountSnapshot.data();
        const balance = Number(account.saldo || 0);
        if (account.usuarioId !== user.uid || (account.tipoCuenta || "gastos") !== "gastos") {
          throw new Error("ACCOUNT_UNAVAILABLE");
        }
        if (balance < amount) {
          throw new Error("INSUFFICIENT_BALANCE");
        }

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
            const installmentIndex = Number(currentObligation.proximoPagoNumero || 1) - 1;
            if (amount !== Number(debt.valoresCuota[installmentIndex])) {
              throw new Error("CREDIT_INSTALLMENT_AMOUNT_MISMATCH");
            }
          }
          remainingDebt = Number(debt.montoRestante ?? debt.monto ?? 0);
          if (remainingDebt <= 0) throw new Error("DEBT_ALREADY_PAID");
          if (amount > remainingDebt) throw new Error("PAYMENT_EXCEEDS_DEBT");
          remainingDebt -= amount;
          debtPaid = remainingDebt <= 0;
        }

        const rebaseMonthlySchedule = adjustScheduleToPaymentDate &&
          currentObligation.tipo !== "pago_tarjeta";
        const paymentDateString = getLocalDateString(paymentDate);
        const nextDueDay = rebaseMonthlySchedule
          ? paymentDate.getDate()
          : currentObligation.diaVencimiento;
        const nextDueDate = debtPaid ? null : getNextDueDate(
          rebaseMonthlySchedule ? "mensual" : currentObligation.frecuencia,
          rebaseMonthlySchedule ? paymentDateString : currentObligation.fechaProximoPago,
          nextDueDay,
          rebaseMonthlySchedule ? null : currentObligation.diaSegundoPago,
          currentObligation.proximoPagoNumero || 1
        );
        const nextPaymentNumber = debtRef && Array.isArray(currentObligation.valoresCuota)
          ? Number(currentObligation.proximoPagoNumero || 1) + 1
          : !rebaseMonthlySchedule && currentObligation.frecuencia === "quincenal"
            ? (currentObligation.proximoPagoNumero || 1) === 1 ? 2 : 1
            : 1;
        const nextInstallmentAmount = debtRef && Array.isArray(currentObligation.valoresCuota)
          ? currentObligation.valoresCuota[Math.min(
            nextPaymentNumber - 1,
            currentObligation.valoresCuota.length - 1
          )]
          : null;
        transaction.update(accountRef, {
          saldo: balance - amount,
          ultimaActualizacion: serverTimestamp(),
        });
        transaction.update(obligationRef, {
          fechaUltimoPeriodoPagado: currentObligation.fechaProximoPago,
          fechaUltimoPago: serverTimestamp(),
          ...(nextDueDate ? {
            fechaProximoPago: nextDueDate,
            ...(rebaseMonthlySchedule ? {
              frecuencia: "mensual",
              diaVencimiento: nextDueDay,
              diaSegundoPago: null,
            } : {}),
            proximoPagoNumero: nextPaymentNumber,
            ...(nextInstallmentAmount ? { valor: nextInstallmentAmount } : {}),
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
              ...(rebaseMonthlySchedule ? {
                frecuencia: "mensual",
                diaVencimiento: nextDueDay,
                diaSegundoPago: null,
              } : {}),
            } : {}),
            ultimaActualizacion: serverTimestamp(),
          });
        }
        transaction.set(movementRef, {
          userId: user.uid,
          usuarioId: user.uid,
          cuentaId: paymentAccountId,
          cuentaBanco: account.banco || "",
          cuentaNombre: account.nombre || "",
          valor: amount,
          establecimiento: currentObligation.nombre,
          tags: ["OBLIGACION"],
          obligacionId: obligation.id,
          ...(debtRef ? { deudaId: currentObligation.deudaId } : {}),
          origen: "obligacion",
          reversionObligacion: {
            obligacion: captureReversalState(currentObligation, obligationReversalFields),
            ...(debtSnapshot?.exists()
              ? { deuda: captureReversalState(debtSnapshot.data(), debtReversalFields) }
              : {}),
          },
          fechaHora: paymentDate,
          fechaCreacion: serverTimestamp(),
        });

        return {
          balance: balance - amount,
          nextDueDate,
          nextDueDay,
          rebaseMonthlySchedule,
          nextPaymentNumber,
          nextInstallmentAmount,
          remainingDebt,
          debtPaid,
          debtId: currentObligation.deudaId || null,
          paidPeriod: currentObligation.fechaProximoPago,
          paidAt: paymentDate,
        };
      });

      setAccounts((current) => current.map((account) => account.id === paymentAccountId
        ? { ...account, saldo: payment.balance }
        : account));
      setObligationPaymentModal(null);
      if (payment.debtPaid) {
        setObligations((current) => current.map((item) => item.id === obligation.id
          ? {
            ...item,
            activa: false,
            deudaPagada: true,
            deudaRestante: 0,
            fechaUltimoPago: payment.paidAt,
            fechaUltimoPeriodoPagado: payment.paidPeriod,
          }
          : item));
        setObligationPaymentAmounts((current) => ({ ...current, [obligation.id]: "0" }));
        showToast("🎉 Deuda pagada completamente; la obligación se desactivó", "success");
      } else {
        setObligations((current) => current.map((item) => item.id === obligation.id
          ? {
            ...item,
            fechaUltimoPago: payment.paidAt,
            fechaUltimoPeriodoPagado: payment.paidPeriod,
            ...(payment.nextDueDate ? { fechaProximoPago: payment.nextDueDate } : {}),
            ...(payment.rebaseMonthlySchedule ? {
              frecuencia: "mensual",
              diaVencimiento: payment.nextDueDay,
              diaSegundoPago: null,
            } : {}),
            proximoPagoNumero: payment.nextPaymentNumber,
            ...(payment.nextInstallmentAmount ? { valor: payment.nextInstallmentAmount } : {}),
            ...(obligation.deudaId ? { deudaRestante: payment.remainingDebt } : {}),
          }
          : item).sort((a, b) => String(a.fechaProximoPago).localeCompare(String(b.fechaProximoPago))));
        if (obligation.deudaId) {
          setObligationPaymentAmounts((current) => ({
            ...current,
            [obligation.id]: formatMoneyInput(String(Math.min(
              Number(payment.nextInstallmentAmount || obligation.valor || 0),
              payment.remainingDebt
            ))),
          }));
        }
        showToast(`Obligación cubierta. Próximo pago: ${formatObligationDate(payment.nextDueDate)}`, "success");
      }
    } catch (error) {
      console.error("Error pagando obligación:", error);
      if (error.message === "INSUFFICIENT_BALANCE") {
        showToast("Saldo insuficiente para pagar esta obligación", "error");
      } else if (error.message === "PAYMENT_EXCEEDS_DEBT") {
        showToast("El pago no puede superar el saldo pendiente de la deuda", "error");
      } else if (error.message === "CREDIT_INSTALLMENT_AMOUNT_MISMATCH") {
        showToast("Para esta compra debes pagar el valor exacto de la cuota mensual", "error");
      } else if (error.message === "DEBT_UNAVAILABLE" || error.message === "DEBT_ALREADY_PAID") {
        showToast("La deuda asociada ya no está pendiente", "error");
      } else if (error.message === "OBLIGATION_UNAVAILABLE") {
        showToast("Esta obligación ya no está activa", "error");
      } else {
        showToast("No se pudo pagar la obligación", "error");
      }
    } finally {
      setLoading(false);
    }
  };

  const handlePayCreditObligation = async (obligation, amount, paymentAccountId) => {
    const user = auth.currentUser;
    const sourceAccountId = paymentAccountId;
    const sourceAccount = accounts.find((account) => account.id === sourceAccountId);
    if (!user) {
      showToast("Necesitas iniciar sesión", "error");
      return;
    }
    if (!sourceAccount || sourceAccount.tipoCuenta === "credito") {
      showToast("Selecciona una cuenta de gastos para pagar la tarjeta", "error");
      return;
    }
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      showToast("Ingresa el valor realmente pagado", "error");
      return;
    }

    const obligationRef = doc(db, "obligaciones", obligation.id);
    const sourceRef = doc(db, "cuentas", sourceAccountId);
    const movementRef = doc(collection(db, "movimientos"));
    const paymentDate = new Date();
    setLoading(true);
    try {
      let reconstructedInstallments = [];
      if (!Array.isArray(obligation.cuotasCompra) || obligation.cuotasCompra.length === 0) {
        const cardAccount = accounts.find((account) => account.id === obligation.tarjetaId);
        if (cardAccount && obligation.fechaCorte) {
          const [userMovements, usuarioMovements] = await Promise.all([
            getDocs(query(collection(db, "movimientos"), where("userId", "==", user.uid))),
            getDocs(query(collection(db, "movimientos"), where("usuarioId", "==", user.uid))),
          ]);
          const movementsById = new Map([
            ...userMovements.docs,
            ...usuarioMovements.docs,
          ].map((movementSnapshot) => [
            movementSnapshot.id,
            movementSnapshot.data(),
          ]));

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
      }

      const payment = await runTransaction(db, async (transaction) => {
        const obligationSnapshot = await transaction.get(obligationRef);
        if (!obligationSnapshot.exists()) throw new Error("OBLIGATION_UNAVAILABLE");
        const currentObligation = obligationSnapshot.data();
        if (!currentObligation.activa || currentObligation.usuarioId !== user.uid ||
          currentObligation.tipo !== "pago_tarjeta") {
          throw new Error("OBLIGATION_UNAVAILABLE");
        }
        const cardRef = doc(db, "cuentas", currentObligation.tarjetaId);
        const sourceSnapshot = await transaction.get(sourceRef);
        const cardSnapshot = await transaction.get(cardRef);
        if (!sourceSnapshot.exists() || !cardSnapshot.exists()) {
          throw new Error("ACCOUNT_UNAVAILABLE");
        }

        const fundingAccount = sourceSnapshot.data();
        const cardAccount = cardSnapshot.data();
        if (fundingAccount.usuarioId !== user.uid || (fundingAccount.tipoCuenta || "gastos") !== "gastos" ||
          cardAccount.usuarioId !== user.uid || cardAccount.tipoCuenta !== "credito") {
          throw new Error("ACCOUNT_UNAVAILABLE");
        }
        const balance = Number(fundingAccount.saldo || 0);
        if (balance < amount) throw new Error("INSUFFICIENT_BALANCE");
        const creditChanges = applyCreditPayment(cardAccount, amount);
        const remaining = 0;
        const paid = true;
        const statementInstallments = Array.isArray(currentObligation.cuotasCompra) &&
          currentObligation.cuotasCompra.length > 0
          ? currentObligation.cuotasCompra
          : reconstructedInstallments;
        const linkedInstallments = paid
          ? statementInstallments.filter((installment) =>
            installment.deudaId && installment.obligacionId && !installment.pagada
          )
          : [];
        const linkedInstallmentSnapshots = await Promise.all(linkedInstallments.map(async (installment) => {
          const debtRef = doc(db, "deudas", installment.deudaId);
          const installmentObligationRef = doc(db, "obligaciones", installment.obligacionId);
          const [debtSnapshot, installmentObligationSnapshot] = await Promise.all([
            transaction.get(debtRef),
            transaction.get(installmentObligationRef),
          ]);
          return {
            installment,
            debtRef,
            debtSnapshot,
            installmentObligationRef,
            installmentObligationSnapshot,
          };
        }));
        const paidInstallmentIds = new Set();
        const updatedInstallmentObligations = [];
        linkedInstallmentSnapshots.forEach((linked) => {
          const { installment, debtSnapshot, installmentObligationSnapshot } = linked;
          if (!debtSnapshot.exists() || !installmentObligationSnapshot.exists()) {
            throw new Error("CREDIT_INSTALLMENT_LINK_UNAVAILABLE");
          }
          const debt = debtSnapshot.data();
          const debtObligation = installmentObligationSnapshot.data();
          if (debt.usuarioId !== user.uid || debt.obligacionId !== installment.obligacionId ||
            debtObligation.usuarioId !== user.uid || debtObligation.deudaId !== installment.deudaId) {
            throw new Error("CREDIT_INSTALLMENT_LINK_UNAVAILABLE");
          }

          const currentInstallmentNumber = Number(debtObligation.proximoPagoNumero || 1);
          if (currentInstallmentNumber > installment.numero) {
            paidInstallmentIds.add(installment.deudaId);
            return;
          }
          if (currentInstallmentNumber !== installment.numero ||
            Number(debtObligation.valor) !== Number(installment.valor)) {
            throw new Error("CREDIT_INSTALLMENT_LINK_INVALID");
          }

          const remainingDebt = Math.max(
            0,
            Number(debt.montoRestante ?? debt.monto ?? 0) - Number(installment.valor)
          );
          const debtPaid = remainingDebt <= 0;
          const nextInstallmentNumber = currentInstallmentNumber + 1;
          const nextInstallmentAmount = debtObligation.valoresCuota?.[nextInstallmentNumber - 1] ?? null;
          const nextDueDate = debtPaid
            ? null
            : getNextDueDate(
              "mensual",
              debtObligation.fechaProximoPago,
              debtObligation.diaVencimiento
            );

          transaction.update(linked.debtRef, {
            montoRestante: remainingDebt,
            pagada: debtPaid,
            proximoPagoNumero: nextInstallmentNumber,
            ...(nextDueDate ? { proximaFechaPago: nextDueDate } : {}),
            ultimaActualizacion: serverTimestamp(),
          });
          transaction.update(linked.installmentObligationRef, {
            deudaRestante: remainingDebt,
            deudaPagada: debtPaid,
            activa: !debtPaid,
            fechaUltimoPeriodoPagado: debtObligation.fechaProximoPago,
            fechaUltimoPago: serverTimestamp(),
            ...(nextDueDate ? {
              fechaProximoPago: nextDueDate,
              proximoPagoNumero: nextInstallmentNumber,
              ...(nextInstallmentAmount ? { valor: nextInstallmentAmount } : {}),
            } : {}),
            ultimaActualizacion: serverTimestamp(),
          });
          paidInstallmentIds.add(installment.deudaId);
          updatedInstallmentObligations.push({
            id: installment.obligacionId,
            activa: !debtPaid,
            deudaPagada: debtPaid,
            deudaRestante: remainingDebt,
            fechaUltimoPeriodoPagado: debtObligation.fechaProximoPago,
            fechaUltimoPago: paymentDate,
            ...(nextDueDate ? {
              fechaProximoPago: nextDueDate,
              proximoPagoNumero: nextInstallmentNumber,
              ...(nextInstallmentAmount ? { valor: nextInstallmentAmount } : {}),
            } : {}),
          });
        });
        const updatedPurchaseInstallments = (currentObligation.cuotasCompra || []).map((installment) =>
          paidInstallmentIds.has(installment.deudaId)
            ? { ...installment, pagada: true }
            : installment
        );

        transaction.update(sourceRef, {
          saldo: balance - amount,
          ultimaActualizacion: serverTimestamp(),
        });
        transaction.update(cardRef, {
          ...creditChanges,
          ultimaActualizacion: serverTimestamp(),
        });
        transaction.update(obligationRef, {
          montoPendiente: remaining,
          montoPagadoReal: amount,
          activa: !paid,
          fechaUltimoPago: serverTimestamp(),
          ...(updatedPurchaseInstallments.length > 0
            ? { cuotasCompra: updatedPurchaseInstallments }
            : {}),
          ...(paid ? { fechaUltimoPeriodoPagado: currentObligation.fechaCorte } : {}),
          ultimaActualizacion: serverTimestamp(),
        });
        transaction.set(movementRef, {
          userId: user.uid,
          usuarioId: user.uid,
          cuentaId: sourceAccountId,
          cuentaBanco: fundingAccount.banco || "",
          cuentaNombre: fundingAccount.nombre || "",
          cuentaDestinoId: currentObligation.tarjetaId,
          cuentaDestinoBanco: cardAccount.banco || "",
          cuentaDestinoNombre: cardAccount.nombre || "",
          valor: amount,
          descripcion: `PAGO EXTRACTO TARJETA ${cardAccount.nombre || ""}`.trim(),
          tipo: "pago_tarjeta",
          origen: "obligacion_tarjeta",
          obligacionAbonos: [{ obligacionId: obligation.id, valor: amount }],
          fechaHora: paymentDate,
          fechaCreacion: serverTimestamp(),
        });

        return {
          sourceBalance: balance - amount,
          cardBalance: creditChanges.saldo,
          cardDebt: creditChanges.deudaActual,
          remaining,
          paid,
          paidAmount: amount,
          paidAt: paymentDate,
          cutoffDate: currentObligation.fechaCorte,
          cardId: currentObligation.tarjetaId,
          updatedInstallmentObligations,
          updatedPurchaseInstallments,
        };
      });

      setAccounts((current) => current.map((account) => {
        if (account.id === sourceAccountId) return { ...account, saldo: payment.sourceBalance };
        if (account.id === payment.cardId) {
          return { ...account, saldo: payment.cardBalance, deudaActual: payment.cardDebt };
        }
        return account;
      }));
      setObligations((current) => current.map((item) => item.id === obligation.id
        ? {
          ...item,
          montoPendiente: payment.remaining,
          montoPagadoReal: payment.paidAmount,
          activa: !payment.paid,
          fechaUltimoPago: payment.paidAt,
          ...(payment.updatedPurchaseInstallments.length > 0
            ? { cuotasCompra: payment.updatedPurchaseInstallments }
            : {}),
          ...(payment.paid ? { fechaUltimoPeriodoPagado: payment.cutoffDate } : {}),
        }
        : payment.updatedInstallmentObligations.find((updated) => updated.id === item.id)
          ? { ...item, ...payment.updatedInstallmentObligations.find((updated) => updated.id === item.id) }
          : item));
      setObligationPaymentAmounts((current) => ({
        ...current,
        [obligation.id]: payment.paid ? "0" : formatMoneyInput(String(payment.remaining)),
      }));
      setObligationPaymentAccounts((current) => ({
        ...current,
        [obligation.id]: sourceAccountId,
      }));
      setObligationPaymentModal(null);
      showToast(payment.paid
        ? "Pago del extracto registrado; tarjeta abonada"
        : `Abono registrado. Saldo del extracto: $${formatMoney(payment.remaining)}`, "success");
    } catch (error) {
      console.error("Error pagando extracto de tarjeta:", error);
      if (error.message === "INSUFFICIENT_BALANCE") {
        showToast("Saldo insuficiente en la cuenta para este pago", "error");
      } else if (error.message === "PAYMENT_EXCEEDS_CREDIT_DEBT") {
        showToast("El saldo actual de la tarjeta no permite aplicar este pago", "error");
      } else if (error.message === "CREDIT_INSTALLMENT_LINK_UNAVAILABLE" ||
        error.message === "CREDIT_INSTALLMENT_LINK_INVALID") {
        showToast("No se pudo sincronizar la cuota financiada con el extracto", "error");
      } else if (error.message === "OBLIGATION_UNAVAILABLE") {
        showToast("Este extracto ya no está pendiente", "error");
      } else {
        showToast("No se pudo pagar el extracto de la tarjeta", "error");
      }
    } finally {
      setLoading(false);
    }
  };

  const handleAcceptRecurringIncome = async (income, amount) => {
    const user = auth.currentUser;
    if (!user) {
      showToast("Necesitas iniciar sesión", "error");
      return;
    }
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      showToast("Ingresa el valor realmente recibido", "error");
      return;
    }

    const incomeRef = doc(db, "ingresosRecurrentes", income.id);
    const accountRef = doc(db, "cuentas", income.cuentaId);
    const savingsAccountRef = income.cuentaAhorroId
      ? doc(db, "cuentas", income.cuentaAhorroId)
      : null;
    const movementRef = doc(collection(db, "movimientos"));
    const savingsMovementRef = income.cuentaAhorroId
      ? doc(collection(db, "movimientos"))
      : null;
    const receivedAt = new Date();

    setLoading(true);
    try {
      const payment = await runTransaction(db, async (transaction) => {
        const incomeSnapshot = await transaction.get(incomeRef);
        if (!incomeSnapshot.exists() || !incomeSnapshot.data().activa ||
          incomeSnapshot.data().usuarioId !== user.uid) {
          throw new Error("RECURRING_INCOME_UNAVAILABLE");
        }
        const accountSnapshot = await transaction.get(accountRef);
        if (!accountSnapshot.exists()) throw new Error("ACCOUNT_UNAVAILABLE");
        const savingsAccountSnapshot = savingsAccountRef
          ? await transaction.get(savingsAccountRef)
          : null;
        const currentIncome = incomeSnapshot.data();
        const account = accountSnapshot.data();
        if (currentIncome.cuentaId !== income.cuentaId ||
          (currentIncome.cuentaAhorroId || "") !== (income.cuentaAhorroId || "")) {
          throw new Error("RECURRING_INCOME_CHANGED");
        }
        if (account.usuarioId !== user.uid || account.tipoCuenta === "credito") {
          throw new Error("ACCOUNT_UNAVAILABLE");
        }
        const balance = Number(account.saldo || 0);
        const splitPercent = Number(currentIncome.porcentajeAhorro || 0);
        const { mainAmount, savingsAmount } = calculateIncomeSplit(
          amount,
          currentIncome.cuentaAhorroId || "",
          splitPercent
        );
        if (!Number.isSafeInteger(balance + mainAmount)) {
          throw new Error("INVALID_INCOME_AMOUNT");
        }
        let savingsAccount;
        let savingsBalance = 0;
        if (savingsAccountRef) {
          if (!savingsAccountSnapshot?.exists()) throw new Error("SAVINGS_ACCOUNT_UNAVAILABLE");
          savingsAccount = savingsAccountSnapshot.data();
          if (savingsAccount.usuarioId !== user.uid ||
            savingsAccount.tipoCuenta !== "ahorros" ||
            currentIncome.cuentaAhorroId === currentIncome.cuentaId) {
            throw new Error("SAVINGS_ACCOUNT_UNAVAILABLE");
          }
          savingsBalance = Number(savingsAccount.saldo || 0);
          if (!Number.isSafeInteger(savingsBalance + savingsAmount)) {
            throw new Error("INVALID_INCOME_AMOUNT");
          }
        }
        if (currentIncome.frecuencia === "quincenal" &&
          !isRecurringIncomeAvailable(currentIncome, receivedAt)) {
          throw new Error("INCOME_TOO_EARLY");
        }

        const currentPaymentNumber = Number(currentIncome.proximoPagoNumero || 1);
        const nextPaymentNumber = currentIncome.frecuencia === "quincenal"
          ? currentPaymentNumber === 1 ? 2 : 1
          : 1;
        const nextDueDate = getNextDueDate(
          currentIncome.frecuencia || "mensual",
          currentIncome.fechaProximoPago,
          currentIncome.diaVencimiento,
          currentIncome.diaSegundoPago,
          currentPaymentNumber
        );
        transaction.update(accountRef, {
          saldo: balance + mainAmount,
          ultimaActualizacion: serverTimestamp(),
        });
        if (savingsAccountRef) {
          transaction.update(savingsAccountRef, {
            saldo: savingsBalance + savingsAmount,
            ultimaActualizacion: serverTimestamp(),
          });
        }
        transaction.update(incomeRef, {
          fechaUltimoIngreso: currentIncome.fechaProximoPago,
          fechaUltimoPago: serverTimestamp(),
          fechaProximoPago: nextDueDate,
          proximoPagoNumero: nextPaymentNumber,
        });
        const movementData = (targetAccount, targetAccountId, value, portion) => ({
          userId: user.uid,
          usuarioId: user.uid,
          cuentaId: targetAccountId,
          cuentaBanco: targetAccount.banco || "",
          cuentaNombre: targetAccount.nombre || "",
          valor: value,
          descripcion: currentIncome.nombre,
          tipo: "ingreso_recurrente",
          origen: "ingreso_rapido",
          ingresoRecurrenteId: income.id,
          valorIngresoTotal: amount,
          parteIngreso: portion,
          fechaHora: receivedAt,
          fechaCreacion: serverTimestamp(),
        });
        transaction.set(
          movementRef,
          movementData(account, currentIncome.cuentaId, mainAmount, savingsAmount ? "principal" : "completo")
        );
        if (savingsMovementRef && savingsAccount) {
          transaction.set(
            savingsMovementRef,
            movementData(savingsAccount, currentIncome.cuentaAhorroId, savingsAmount, "ahorro")
          );
        }
        return {
          balance: balance + mainAmount,
          savingsBalance: savingsBalance + savingsAmount,
          savingsAmount,
          savingsAccountId: currentIncome.cuentaAhorroId || "",
          nextDueDate,
          nextPaymentNumber,
        };
      });

      setAccounts((current) => current.map((account) => account.id === income.cuentaId
        ? { ...account, saldo: payment.balance }
        : account.id === payment.savingsAccountId
          ? { ...account, saldo: payment.savingsBalance }
        : account));
      setRecurringIncomes((current) => current.map((item) => item.id === income.id
        ? {
          ...item,
          fechaProximoPago: payment.nextDueDate,
          proximoPagoNumero: payment.nextPaymentNumber,
        }
        : item).sort((a, b) => String(a.fechaProximoPago).localeCompare(String(b.fechaProximoPago))));
      setRecurringIncomeAmounts((current) => ({
        ...current,
        [income.id]: formatMoneyInput(String(Number(income.valor || 0))),
      }));
      showToast(
        payment.savingsAccountId
          ? `Ingreso registrado; se separaron $${Number(payment.savingsAmount).toLocaleString("es-CO")} a ahorros. Próximo: ${formatObligationDate(payment.nextDueDate)}`
          : `Ingreso registrado. Próximo: ${formatObligationDate(payment.nextDueDate)}`,
        "success"
      );
    } catch (error) {
      console.error("Error aceptando ingreso recurrente:", error);
      if (error.message === "RECURRING_INCOME_UNAVAILABLE") {
        showToast("Este ingreso recurrente ya no está activo", "error");
      } else if (error.message === "ACCOUNT_UNAVAILABLE") {
        showToast("La cuenta receptora ya no está disponible", "error");
      } else if (error.message === "INVALID_INCOME_AMOUNT") {
        showToast("El saldo resultante supera el valor permitido", "error");
      } else if (error.message === "SAVINGS_ACCOUNT_UNAVAILABLE") {
        showToast("La cuenta de ahorros configurada ya no está disponible", "error");
      } else if (error.message === "INCOME_SPLIT_AMOUNT_TOO_SMALL") {
        showToast("El importe debe ser suficiente para dividirlo entre ambas cuentas", "error");
      } else if (error.message === "INVALID_INCOME_SPLIT") {
        showToast("La configuración del reparto no es válida", "error");
      } else if (error.message === "RECURRING_INCOME_CHANGED") {
        showToast("La configuración del ingreso cambió; vuelve a cargar la página", "error");
      } else if (error.message === "INCOME_TOO_EARLY") {
        showToast("Este ingreso se habilitará 4 días antes del próximo pago", "error");
      } else {
        showToast("No se pudo registrar el ingreso", "error");
      }
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (event) => {
    event.preventDefault();

    if (mode === "presupuesto") {
      await handleCreateBudget();
      return;
    }

    const valor = Number(formValues.valor.replace(/\./g, ""));
    const establecimiento = formValues.establecimiento.trim().toUpperCase();
    const matchingIdentifiedNames = getIdentifiedMovementNames(historial, establecimiento, savedPlaces);
    const identifiedNameForInstallments = selectedIdentifiedName ||
      (matchingIdentifiedNames.length === 1 ? matchingIdentifiedNames[0] : establecimiento);
    const defaultInstallments = getDefaultCreditInstallments(
      historial,
      identifiedNameForInstallments
    );
    const installments = installmentInputTouched
      ? Number(installmentInput)
      : Number(installmentInput || defaultInstallments);
    const nombreEstablecimiento = (
      selectedIdentifiedName ||
      (matchingIdentifiedNames.length === 1 ? matchingIdentifiedNames[0] : "") ||
      newPlaceName.trim().toUpperCase() ||
      establecimiento
    );
    const fechaHora = usePreviousDate
      ? new Date(formValues.fechaHora)
      : new Date();
    const finalTags = normalizeTags(tagInput.trim() ? [...tags, tagInput.trim()] : tags);

    const user = auth.currentUser;
    if (!user) { showToast("Necesitas iniciar sesión", "error"); return; }
    if (!selectedCuentaId) { showToast("Selecciona una cuenta para pagar", "error"); return; }
    if (!valor || !establecimiento) { showToast("Completa todos los campos del movimiento", "error"); return; }
    if (usePreviousDate && (!formValues.fechaHora || Number.isNaN(fechaHora.getTime()))) {
      showToast("Selecciona una fecha y hora válidas", "error"); return;
    }
    if (usePreviousDate && fechaHora > new Date()) {
      showToast("La fecha y hora no pueden estar en el futuro", "error"); return;
    }

    const cuentaSeleccionada = accounts.find((c) => c.id === selectedCuentaId);
    if (!cuentaSeleccionada) { showToast("Cuenta inválida", "error"); return; }
    const isCreditAccount = cuentaSeleccionada.tipoCuenta === "credito";
    if (mode === "pago" && isCreditAccount &&
      ((installmentInputTouched && !installmentInput) ||
        !Number.isSafeInteger(installments) || installments < 1 ||
        installments > 60 || installments > valor)) {
      showToast("Las cuotas deben ser un número entero entre 1 y 60 y no superar el valor de la compra", "error");
      return;
    }
    if (mode === "avance") {
      if (cuentaSeleccionada.tipoCuenta !== "credito") {
        showToast("Selecciona una tarjeta de crédito para registrar el avance", "error");
        return;
      }
      const cuentaDestino = advanceDestinationAccounts.find(
        (account) => account.id === selectedAdvanceDestinationId
      );
      if (!cuentaDestino) {
        showToast("Selecciona la cuenta donde recibir el dinero del avance", "error");
        return;
      }

      const cargoAvance = Number(cuentaSeleccionada.cargoAvance);
      const cuotas = Number(cuentaSeleccionada.maximoCuotasAvance);
      if (!Number.isSafeInteger(cargoAvance) || cargoAvance < 0 ||
        !Number.isSafeInteger(cuotas) || cuotas < 1) {
        showToast("Configura el cargo por avance y el máximo de cuotas en la cuenta", "error");
        return;
      }

      setLoading(true);
      try {
        const accountRef = doc(db, "cuentas", selectedCuentaId);
        const destinationRef = doc(db, "cuentas", selectedAdvanceDestinationId);
        const movementRef = doc(collection(db, "movimientos"));
        const creditResult = await runTransaction(db, async (transaction) => {
          const accountSnapshot = await transaction.get(accountRef);
          const destinationSnapshot = await transaction.get(destinationRef);
          if (!accountSnapshot.exists()) throw new Error("CREDIT_ACCOUNT_NOT_FOUND");
          if (!destinationSnapshot.exists()) throw new Error("ADVANCE_DESTINATION_NOT_FOUND");

          const account = accountSnapshot.data();
          if (account.usuarioId !== user.uid || account.tipoCuenta !== "credito") {
            throw new Error("CREDIT_ACCOUNT_INVALID");
          }
          const destinationAccount = destinationSnapshot.data();
          if (destinationAccount.usuarioId !== user.uid ||
            destinationAccount.tipoCuenta === "credito" ||
            selectedAdvanceDestinationId === selectedCuentaId) {
            throw new Error("ADVANCE_DESTINATION_INVALID");
          }
          const currentDestinationBalance = Number(destinationAccount.saldo || 0);
          if (!Number.isSafeInteger(currentDestinationBalance) || currentDestinationBalance < 0 ||
            !Number.isSafeInteger(currentDestinationBalance + valor)) {
            throw new Error("ADVANCE_DESTINATION_INVALID");
          }
          const creditChanges = applyCreditAdvance(account, valor);
          const destinationBalance = currentDestinationBalance + valor;
          const cargoConfigurado = Number(account.cargoAvance);
          const cuotasConfiguradas = Number(account.maximoCuotasAvance);
          if (!Number.isSafeInteger(cuotasConfiguradas) ||
            cuotasConfiguradas < 1 || cuotasConfiguradas > 60) {
            throw new Error("INVALID_CREDIT_ADVANCE_INSTALLMENTS");
          }
          const valorTotal = valor + cargoConfigurado;
          if (cuotasConfiguradas > valorTotal) {
            throw new Error("CREDIT_ADVANCE_INSTALLMENT_AMOUNT_INVALID");
          }
          const installmentSchedule = getCreditInstallmentSchedule(
            account,
            valorTotal,
            cuotasConfiguradas,
            fechaHora
          );
          if (!installmentSchedule) throw new Error("CREDIT_STATEMENT_DATES_UNAVAILABLE");
          const firstInstallment = installmentSchedule[0];
          const firstDueDate = getLocalDateString(firstInstallment.paymentDate);
          const debtId = movementRef.id;
          const obligationId = `deuda-tarjeta-${movementRef.id}`;
          const debtRef = doc(db, "deudas", debtId);
          const obligationRef = doc(db, "obligaciones", obligationId);
          const installmentStatements = installmentSchedule.map((installment) => {
            const startDate = getLocalDateString(installment.startDate);
            const cutoffDate = getLocalDateString(installment.cutoffDate);
            const paymentDate = getLocalDateString(installment.paymentDate);
            const statementId = `tarjeta-${selectedCuentaId}-${cutoffDate}`;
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
          const statementObligations = installmentStatements.map((statement, index) => {
            const previousStatement = installmentStatementSnapshots[index].exists()
              ? installmentStatementSnapshots[index].data()
              : null;
            if (previousStatement && (
              previousStatement.usuarioId !== user.uid ||
              previousStatement.tarjetaId !== selectedCuentaId ||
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
                cuotas: cuotasConfiguradas,
                valor: statement.installment.amount,
                pagada: false,
              }
            );
            return {
              id: `tarjeta-${selectedCuentaId}-${statement.cutoffDate}`,
              usuarioId: user.uid,
              tipo: "pago_tarjeta",
              nombre: `PAGO TARJETA ${account.nombre || account.banco || ""}`.trim(),
              tarjetaId: selectedCuentaId,
              tarjetaNombre: account.nombre || "",
              tarjetaBanco: account.banco || "",
              cuentaNombre: `${account.banco || ""} · ${account.nombre || ""}`.trim(),
              fechaInicioCiclo: statement.startDate,
              fechaCorte: statement.cutoffDate,
              fechaProximoPago: statement.paymentDate,
              diaVencimiento: Number(statement.paymentDate.slice(-2)),
              frecuencia: "mensual",
              ...statementTotals,
              ...(previousStatement?.fechaCreacion ? {} : { fechaCreacion: serverTimestamp() }),
              ultimaActualizacion: serverTimestamp(),
            };
          });
          const debt = {
            usuarioId: user.uid,
            nombre: nombreEstablecimiento || establecimiento,
            monto: valorTotal,
            montoRestante: valorTotal,
            fechaAdquisicion: fechaHora,
            proximaFechaPago: firstDueDate,
            tieneInteres: false,
            pagada: false,
            cuotas: cuotasConfiguradas,
            valorCuota: firstInstallment.amount,
            valoresCuota: installmentSchedule.map(({ amount }) => amount),
            tags: finalTags,
            cuentaId: selectedCuentaId,
            tarjetaId: selectedCuentaId,
            movimientoId: movementRef.id,
            obligacionId: obligationId,
            origen: "avance_tarjeta",
            fechaCreacion: serverTimestamp(),
            ultimaActualizacion: serverTimestamp(),
          };
          const debtObligation = {
            usuarioId: user.uid,
            nombre: debt.nombre,
            tipo: "pago_deuda",
            valor: firstInstallment.amount,
            cuentaId: selectedCuentaId,
            cuentaBanco: account.banco || "",
            cuentaNombre: account.nombre || "",
            tarjetaId: selectedCuentaId,
            frecuencia: "mensual",
            fechaProximoPago: firstDueDate,
            diaVencimiento: Number(firstDueDate.slice(-2)),
            proximoPagoNumero: 1,
            deudaId: debtId,
            deudaRestante: valorTotal,
            deudaPagada: false,
            cuotas: cuotasConfiguradas,
            valoresCuota: installmentSchedule.map(({ amount }) => amount),
            activa: true,
            fechaCreacion: serverTimestamp(),
          };

          transaction.update(accountRef, {
            ...creditChanges,
            ultimaActualizacion: serverTimestamp(),
          });
          transaction.update(destinationRef, {
            saldo: destinationBalance,
            ultimaActualizacion: serverTimestamp(),
          });
          transaction.set(debtRef, debt);
          transaction.set(obligationRef, debtObligation);
          installmentStatements.forEach((statement, index) => {
            const { id, ...statementData } = statementObligations[index];
            transaction.set(statement.ref, statementData);
          });
          transaction.set(movementRef, {
            userId: user.uid,
            usuarioId: user.uid,
            cuentaId: selectedCuentaId,
            cuentaBanco: account.banco || "",
            cuentaNombre: account.nombre || "",
            cuentaDestinoId: selectedAdvanceDestinationId,
            cuentaDestinoBanco: destinationAccount.banco || "",
            cuentaDestinoNombre: destinationAccount.nombre || "",
            valor: valorTotal,
            valorAvance: valor,
            cargoAvance: cargoConfigurado,
            cuotas: cuotasConfiguradas,
            valorCuota: firstInstallment.amount,
            establecimiento,
            nombreEstablecimiento,
            tags: finalTags,
            tipo: "credito_avance",
            origen: "tarjeta_credito",
            obligacionId: obligationId,
            deudaId: debtId,
            fechaCorteTarjeta: installmentStatements[0].cutoffDate,
            fechaLimitePagoTarjeta: firstDueDate,
            fechaHora,
            fechaCreacion: serverTimestamp(),
          });

          return {
            available: creditChanges.saldo,
            debt: creditChanges.deudaActual,
            destinationBalance,
            valorTotal,
            installments: cuotasConfiguradas,
            debtId,
            obligation: { ...debtObligation, id: obligationId },
            statementObligations,
          };
        });

        setAccounts((current) => current.map((account) => {
          if (account.id === selectedCuentaId) {
            return { ...account, saldo: creditResult.available, deudaActual: creditResult.debt };
          }
          if (account.id === selectedAdvanceDestinationId) {
            return { ...account, saldo: creditResult.destinationBalance };
          }
          return account;
        }));
        setObligations((current) => [
          ...current.filter((obligation) =>
            obligation.id !== creditResult.obligation.id &&
            !creditResult.statementObligations.some((statement) => statement.id === obligation.id)
          ),
          creditResult.obligation,
          ...creditResult.statementObligations,
        ].sort((first, second) =>
          String(first.fechaProximoPago).localeCompare(String(second.fechaProximoPago))
        ));
        setObligationPaymentAmounts((current) => ({
          ...current,
          [creditResult.obligation.id]: formatMoneyInput(String(creditResult.obligation.valor)),
        }));
        setHistorial((current) => [...current, {
          id: Date.now().toString(),
          establecimiento,
          nombreEstablecimiento,
          valor: creditResult.valorTotal,
          cuotas: creditResult.installments,
          valorCuota: creditResult.obligation.valor,
          tags: finalTags,
        }]);
        showToast(
          `Avance de $${formatMoney(valor)} abonado a ${cuentaDestino.nombre || cuentaDestino.banco}; tarjeta cargada por $${formatMoney(creditResult.valorTotal)} en ${creditResult.installments} cuotas`,
          "success"
        );
        resetForm();
        return;
      } catch (error) {
        console.error("Error guardando avance de tarjeta:", error);
        showToast(error.message === "CREDIT_LIMIT_EXCEEDED"
          ? "El avance y su cargo superan el cupo disponible de la tarjeta"
          : error.message === "CREDIT_USAGE_LIMIT_EXCEEDED"
          ? "El avance y su cargo superan el límite de uso configurado para la tarjeta"
          : error.message === "INVALID_CREDIT_ADVANCE_INSTALLMENTS"
          ? "Configura un máximo de cuotas entre 1 y 60 en la tarjeta"
          : error.message === "CREDIT_ADVANCE_INSTALLMENT_AMOUNT_INVALID"
          ? "El valor del avance no alcanza para dividirse en el máximo de cuotas configurado"
          : error.message === "CREDIT_STATEMENT_DATES_UNAVAILABLE"
          ? "Configura las fechas de corte y pago de la tarjeta"
          : error.message === "CREDIT_OBLIGATION_CONFLICT"
          ? "No se pudo asociar el avance a uno de los extractos de la tarjeta"
          : error.message === "ADVANCE_DESTINATION_INVALID" ||
            error.message === "ADVANCE_DESTINATION_NOT_FOUND"
          ? "No se pudo validar la cuenta receptora del avance"
          : "No se pudo registrar el avance", "error");
        return;
      } finally {
        setLoading(false);
      }
    }
    if (cuentaSeleccionada.tipoCuenta === "ahorros") {
      showToast("Las cuentas de ahorros no se pueden usar para pagos", "error"); return;
    }
    if (!isCreditAccount && valor > getAvailableBalance(selectedCuentaId)) {
      showToast("Saldo disponible insuficiente: hay dinero reservado en presupuestos", "error"); return;
    }

    setLoading(true);
    try {
      if (isCreditAccount) {
        const accountRef = doc(db, "cuentas", selectedCuentaId);
        const movementRef = doc(collection(db, "movimientos"));
        const creditResult = await runTransaction(db, async (transaction) => {
          const accountSnapshot = await transaction.get(accountRef);
          if (!accountSnapshot.exists()) throw new Error("CREDIT_ACCOUNT_NOT_FOUND");

          const account = accountSnapshot.data();
          if (account.usuarioId !== user.uid || account.tipoCuenta !== "credito") {
            throw new Error("CREDIT_ACCOUNT_INVALID");
          }
          const creditChanges = applyCreditPurchase(account, valor);
          const installmentSchedule = getCreditInstallmentSchedule(
            account,
            valor,
            installments,
            fechaHora
          );
          if (!installmentSchedule) throw new Error("CREDIT_STATEMENT_DATES_UNAVAILABLE");
          const firstInstallment = installmentSchedule[0];
          if (installments === 1) {
            const statementDates = getCreditStatementForPurchase(account, fechaHora);
            if (!statementDates) throw new Error("CREDIT_STATEMENT_DATES_UNAVAILABLE");
            const startDate = getLocalDateString(statementDates.startDate);
            const cutoffDate = getLocalDateString(statementDates.cutoffDate);
            const paymentDate = getLocalDateString(statementDates.paymentDate);
            const obligationId = `tarjeta-${selectedCuentaId}-${cutoffDate}`;
            const obligationRef = doc(db, "obligaciones", obligationId);
            const obligationSnapshot = await transaction.get(obligationRef);
            const previousObligation = obligationSnapshot.exists()
              ? obligationSnapshot.data()
              : null;
            if (previousObligation && (
              previousObligation.usuarioId !== user.uid ||
              previousObligation.tarjetaId !== selectedCuentaId
            )) {
              throw new Error("CREDIT_OBLIGATION_CONFLICT");
            }
            const totalStatement = Number(previousObligation?.valor || 0) + valor;
            const remainingStatement =
              Number(previousObligation?.montoPendiente ?? previousObligation?.valor ?? 0) + valor;
            const obligation = {
              usuarioId: user.uid,
              tipo: "pago_tarjeta",
              nombre: `PAGO TARJETA ${account.nombre || account.banco || ""}`.trim(),
              tarjetaId: selectedCuentaId,
              tarjetaNombre: account.nombre || "",
              tarjetaBanco: account.banco || "",
              cuentaNombre: `${account.banco || ""} · ${account.nombre || ""}`.trim(),
              fechaInicioCiclo: startDate,
              fechaCorte: cutoffDate,
              fechaProximoPago: paymentDate,
              diaVencimiento: Number(paymentDate.slice(-2)),
              frecuencia: "mensual",
              valor: totalStatement,
              montoPendiente: remainingStatement,
              activa: remainingStatement > 0,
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
              userId: user.uid,
              usuarioId: user.uid,
              cuentaId: selectedCuentaId,
              cuentaBanco: account.banco || "",
              cuentaNombre: account.nombre || "",
              valor,
              establecimiento,
              nombreEstablecimiento,
              tags: finalTags,
              tipo: "credito_compra",
              origen: "tarjeta_credito",
              cuotas: 1,
              "obligacionId": obligationId,
              fechaCorteTarjeta: cutoffDate,
              fechaLimitePagoTarjeta: paymentDate,
              fechaHora,
              fechaCreacion: serverTimestamp(),
            });

            return {
              available: creditChanges.saldo,
              debt: creditChanges.deudaActual,
              obligation: { ...obligation, id: obligationId },
              installmentAmount: valor,
            };
          }

          const debtId = movementRef.id;
          const obligationId = `deuda-tarjeta-${movementRef.id}`;
          const debtRef = doc(db, "deudas", debtId);
          const obligationRef = doc(db, "obligaciones", obligationId);
          const firstDueDate = getLocalDateString(firstInstallment.paymentDate);
          const installmentStatements = installmentSchedule.map((installment) => {
            const startDate = getLocalDateString(installment.startDate);
            const cutoffDate = getLocalDateString(installment.cutoffDate);
            const paymentDate = getLocalDateString(installment.paymentDate);
            const statementId = `tarjeta-${selectedCuentaId}-${cutoffDate}`;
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
              previousStatement.tarjetaId !== selectedCuentaId ||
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
              nombre: `PAGO TARJETA ${account.nombre || account.banco || ""}`.trim(),
              tarjetaId: selectedCuentaId,
              tarjetaNombre: account.nombre || "",
              tarjetaBanco: account.banco || "",
              cuentaNombre: `${account.banco || ""} · ${account.nombre || ""}`.trim(),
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
            nombre: nombreEstablecimiento || establecimiento,
            monto: valor,
            montoRestante: valor,
            fechaAdquisicion: fechaHora,
            proximaFechaPago: firstDueDate,
            tieneInteres: false,
            pagada: false,
            cuotas: installments,
            valorCuota: firstInstallment.amount,
            valoresCuota: installmentSchedule.map(({ amount }) => amount),
            tags: finalTags,
            cuentaId: selectedCuentaId,
            tarjetaId: selectedCuentaId,
            movimientoId: movementRef.id,
            obligacionId: obligationId,
            origen: "compra_tarjeta",
            fechaCreacion: serverTimestamp(),
            ultimaActualizacion: serverTimestamp(),
          };
          const obligation = {
            usuarioId: user.uid,
            nombre: debt.nombre,
            tipo: "pago_deuda",
            valor: firstInstallment.amount,
            cuentaId: selectedCuentaId,
            cuentaBanco: account.banco || "",
            cuentaNombre: account.nombre || "",
            frecuencia: "mensual",
            fechaProximoPago: firstDueDate,
            diaVencimiento: Number(firstDueDate.slice(-2)),
            proximoPagoNumero: 1,
            deudaId: debtId,
            deudaRestante: valor,
            deudaPagada: false,
            cuotas: installments,
            valoresCuota: installmentSchedule.map(({ amount }) => amount),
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
            userId: user.uid,
            usuarioId: user.uid,
            cuentaId: selectedCuentaId,
            cuentaBanco: account.banco || "",
            cuentaNombre: account.nombre || "",
            valor,
            establecimiento,
            nombreEstablecimiento,
            tags: finalTags,
            tipo: "credito_compra",
            origen: "tarjeta_credito",
            cuotas: installments,
            valorCuota: firstInstallment.amount,
            deudaId: debtId,
            obligacionId: obligationId,
            fechaLimitePagoTarjeta: firstDueDate,
            fechaHora,
            fechaCreacion: serverTimestamp(),
          });

          return {
            available: creditChanges.saldo,
            debt: creditChanges.deudaActual,
            debtId,
            obligation: { ...obligation, id: obligationId },
            installmentAmount: firstInstallment.amount,
          };
        });
        if (installments > 1 && !creditResult.debtId) {
          throw new Error("CREDIT_DEBT_NOT_CREATED");
        }

        setAccounts((current) => current.map((account) => account.id === selectedCuentaId
          ? { ...account, saldo: creditResult.available, deudaActual: creditResult.debt }
          : account));
        setObligations((current) => [
          ...current.filter((item) =>
            item.id !== creditResult.obligation.id
          ),
          creditResult.obligation,
        ].sort((a, b) => String(a.fechaProximoPago).localeCompare(String(b.fechaProximoPago))));
        setObligationPaymentAmounts((current) => ({
          ...current,
          [creditResult.obligation.id]: formatMoneyInput(String(creditResult.obligation.valor)),
        }));
        setHistorial((current) => [...current, {
          id: Date.now().toString(),
          establecimiento,
          nombreEstablecimiento,
          valor,
          cuotas: installments,
          valorCuota: creditResult.obligation.valor,
          tags: finalTags,
        }]);
        showToast(installments > 1
          ? `Compra registrada como deuda: ${installments} cuotas mensuales de $${formatMoney(creditResult.installmentAmount)}`
          : "Compra registrada con tarjeta de crédito", "success");
        resetForm();
        if (quickMode) onClose();
        return;
      }

      const cuentaRef = doc(db, "cuentas", selectedCuentaId);
      await updateDoc(cuentaRef, {
        saldo: cuentaSeleccionada.saldo - valor,
        ultimaActualizacion: serverTimestamp(),
      });

      await addDoc(collection(db, "movimientos"), {
        userId: user.uid,
        cuentaId: selectedCuentaId,
        cuentaBanco: cuentaSeleccionada.banco,
        cuentaNombre: cuentaSeleccionada.nombre,
        valor,
        establecimiento,
        nombreEstablecimiento,
        fechaHora,
        tags: finalTags,
        fechaCreacion: serverTimestamp(),
      });

      // Actualizar estado local de la cuenta para reflejar el nuevo saldo
      setAccounts((prev) =>
        prev.map((cuenta) =>
          cuenta.id === selectedCuentaId
            ? { ...cuenta, saldo: cuenta.saldo - valor }
            : cuenta
        )
      );

      // Actualizar historial local
      setHistorial((prev) => [
        ...prev,
        {
          id: Date.now().toString(),
          establecimiento,
          nombreEstablecimiento,
          valor,
          tags: finalTags,
        },
      ]);

      showToast("Movimiento registrado correctamente", "success");
      resetForm();
      if (quickMode) onClose();
      // El registro normal mantiene el formulario abierto.
    } catch (error) {
      console.error("Error guardando movimiento:", error);
      showToast(error.message === "CREDIT_LIMIT_EXCEEDED"
        ? "La compra supera el cupo disponible de la tarjeta"
        : error.message === "CREDIT_USAGE_LIMIT_EXCEEDED"
        ? "La compra supera el límite de uso configurado para la tarjeta"
        : error.message === "CREDIT_STATEMENT_DATES_UNAVAILABLE"
        ? "Configura las fechas de corte y pago de la tarjeta"
        : error.message === "CREDIT_OBLIGATION_CONFLICT"
        ? "No se pudo asociar la compra al extracto de esta tarjeta"
          : error.message === "CREDIT_DEBT_NOT_CREATED"
          ? "No se confirmó la creación de la deuda de la compra"
          : error.code === "permission-denied"
        ? "Firebase denegó el registro; publica las reglas actualizadas de Firestore"
        : "No se pudo crear el movimiento", "error");
    } finally {
      setLoading(false);
    }
  };

  const identifiedNameMatches = getIdentifiedMovementNames(
    historial,
    formValues.establecimiento,
    savedPlaces
  );
  const identifiedNameForInstallments = selectedIdentifiedName ||
    (identifiedNameMatches.length === 1 ? identifiedNameMatches[0] : formValues.establecimiento);
  const displayedInstallmentDefault = getDefaultCreditInstallments(
    historial,
    identifiedNameForInstallments
  );
  const installmentPreviewCount = Number(
    installmentInputTouched ? installmentInput : installmentInput || displayedInstallmentDefault
  );
  const installmentPreviewTotal = Number(formValues.valor.replace(/\./g, ""));
  const installmentPreview = Number.isSafeInteger(installmentPreviewTotal) &&
    installmentPreviewTotal > 0 &&
    Number.isSafeInteger(installmentPreviewCount) &&
    installmentPreviewCount > 1 &&
    installmentPreviewCount <= installmentPreviewTotal &&
    installmentPreviewCount <= 60
    ? getCreditInstallmentAmounts(installmentPreviewTotal, installmentPreviewCount)
    : [];
  const installmentPreviewMonthlyAmount = installmentPreview.length > 0
    ? installmentPreview[0]
    : 0;

  if (!isOpen) {
    return null;
  }

  return (
    <div
      className={`mov-page${quickMode ? " mov-page--quick" : ""}`}
      onMouseDown={(event) => {
        if (quickMode && event.target === event.currentTarget && !loading) onClose();
      }}
    >
      {loading && <Loading message="Procesando movimiento..." />}
      <div className="mov-panel">

        {/* HEADER */}
        <div className="mov-header">
          <div className="mov-header-text">
            <h2>{quickMode ? "Pago rápido" : mode === "pago" ? "Registrar pago" : mode === "avance" ? "Registrar avance" : "Crear presupuesto"}</h2>
            <p>
              {quickMode
                ? "Selecciona la cuenta, el valor, el lugar y los tags para registrar el pago."
                : mode === "pago"
                ? "Llena los datos de la compra y pulsa Pagar."
                : mode === "avance"
                ? "Registra un avance con tarjeta, elige dónde recibir el dinero y difiere el cargo al máximo de cuotas."
                : "Reserva una parte de tu saldo y decide después cuándo aceptarla."}
            </p>
          </div>
          <button
            type="button"
            className="mov-close"
            aria-label={quickMode ? "Cerrar pago rápido" : "Cerrar"}
            disabled={quickMode && loading}
            onClick={onClose}
          >
            {quickMode ? <X size={20} aria-hidden="true" /> : "Cerrar"}
          </button>
        </div>

        {!quickMode && <div className="mov-mode-switch" role="tablist" aria-label="Tipo de movimiento">
          <button
            type="button"
            className={mode === "pago" ? "mov-mode-btn mov-mode-btn--active" : "mov-mode-btn"}
            onClick={() => changeMode("pago")}
          >
            Pagar ahora
          </button>
          <button
            type="button"
            className={mode === "avance" ? "mov-mode-btn mov-mode-btn--active" : "mov-mode-btn"}
            onClick={() => changeMode("avance")}
          >
            Avance de tarjeta
          </button>
          <button
            type="button"
            className={mode === "presupuesto" ? "mov-mode-btn mov-mode-btn--active" : "mov-mode-btn"}
            onClick={() => changeMode("presupuesto")}
          >
            Crear presupuesto
          </button>
        </div>}

        {/* FORM */}
        <form className="mov-form" onSubmit={handleSubmit}>

          {/* Cuenta */}
          <div className="mov-field">
            <span className="mov-label">{mode === "avance" ? "Tarjeta de crédito" : "Cuenta"}</span>
            <div className="mov-account-picker" role="radiogroup" aria-label="Selecciona una cuenta">
              {accounts
                .filter((cuenta) => mode === "pago"
                  ? ["gastos", "credito"].includes(cuenta.tipoCuenta || "gastos")
                  : mode === "avance"
                  ? cuenta.tipoCuenta === "credito"
                  : (cuenta.tipoCuenta || "gastos") === "gastos")
                .map((cuenta) => {
                  const isSelected = selectedCuentaId === cuenta.id;
                  const creditDates = cuenta.tipoCuenta === "credito"
                    ? getCreditStatementDates(cuenta)
                    : null;
                  return (
                    <button
                      className={`mov-account-option${isSelected ? " mov-account-option--selected" : ""}`}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      key={cuenta.id}
                      onClick={() => setSelectedCuentaId(cuenta.id)}
                    >
                      <img src={getAccountCardImage(cuenta)} alt="" />
                      <span className="mov-account-option__details">
                        <span>{cuenta.banco}</span>
                        <strong>{cuenta.nombre}</strong>
                        <span className="mov-account-option__metrics">
                          {cuenta.tipoCuenta === "credito" ? (
                            <>
                              <span className="mov-account-option__data-row">
                                <small>Cupo disponible</small>
                                <strong>${formatMoney(cuenta.saldo)}</strong>
                              </span>
                              <span className="mov-account-option__data-row">
                                <small>Deuda actual</small>
                                <strong>${formatMoney(cuenta.deudaActual)}</strong>
                              </span>
                            </>
                          ) : (
                            <span className="mov-account-option__data-row">
                              <small>Saldo</small>
                              <strong>${formatMoney(cuenta.saldo)}</strong>
                            </span>
                          )}
                        </span>
                        {creditDates && (
                          <span className="mov-account-option__billing">
                            <span className="mov-account-option__data-row">
                              <small>Fecha de corte</small>
                              <strong>{creditDates.cutoffDate.toLocaleDateString("es-CO", { day: "numeric", month: "long" })}</strong>
                            </span>
                            <span className="mov-account-option__data-row">
                              <small>Límite de pago</small>
                              <strong>{creditDates.paymentDate.toLocaleDateString("es-CO", { day: "numeric", month: "long" })}</strong>
                            </span>
                          </span>
                        )}
                      </span>
                      <span className="mov-account-option__check" aria-hidden="true">
                        {isSelected && <Check size={17} strokeWidth={2.5} />}
                      </span>
                    </button>
                  );
                })}
            </div>
          </div>

          {mode === "avance" && (
            <div className="mov-field mov-field--full">
              <span className="mov-label">Cuenta donde se recibe el dinero</span>
              {advanceDestinationAccounts.length > 0 ? (
                <div className="mov-account-picker" role="radiogroup" aria-label="Selecciona la cuenta receptora del avance">
                  {advanceDestinationAccounts.map((cuenta) => {
                    const isSelected = selectedAdvanceDestinationId === cuenta.id;
                    return (
                      <button
                        className={`mov-account-option${isSelected ? " mov-account-option--selected" : ""}`}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        key={cuenta.id}
                        onClick={() => setSelectedAdvanceDestinationId(cuenta.id)}
                      >
                        <img src={getAccountCardImage(cuenta)} alt="" />
                        <span className="mov-account-option__details">
                          <span>{cuenta.banco}</span>
                          <strong>{cuenta.nombre}</strong>
                          <span className="mov-account-option__metrics">
                            <span className="mov-account-option__data-row">
                              <small>Saldo actual</small>
                              <strong>${formatMoney(cuenta.saldo)}</strong>
                            </span>
                          </span>
                        </span>
                        <span className="mov-account-option__check" aria-hidden="true">
                          {isSelected && <Check size={17} strokeWidth={2.5} />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <small>Necesitas una cuenta distinta a la tarjeta para recibir el avance.</small>
              )}
            </div>
          )}

          {/* Valor */}
          <div className="mov-field">
            <label className="mov-label" htmlFor="movement-value">
              {mode === "avance" ? "Valor del avance" : "Valor"}
            </label>
            <input
              id="movement-value"
              className="mov-input"
              name="valor"
              type="text"
              inputMode="numeric"
              value={formValues.valor}
              onChange={handleChange}
              placeholder="0"
            />
          </div>

          {mode === "pago" && selectedAccount?.tipoCuenta === "credito" && (
            <div className="mov-field">
              <label className="mov-label" htmlFor="purchase-installments">Cuotas</label>
              <input
                id="purchase-installments"
                className="mov-input"
                type="text"
                inputMode="numeric"
                value={installmentInputTouched ? installmentInput : installmentInput || displayedInstallmentDefault}
                onChange={(event) => {
                  const value = event.target.value;
                  if (/^\d*$/.test(value)) {
                    setInstallmentInputTouched(true);
                    setInstallmentInput(value);
                  }
                }}
              />
              <small>
                {Number(installmentInput || displayedInstallmentDefault) > 1
                  ? `Se registrará una cuota mensual en la deuda de la tarjeta durante ${Number(installmentInput || displayedInstallmentDefault)} meses.`
                  : "La compra se cargará en una sola cuota mensual."}
              </small>
              {installmentPreview.length > 0 && (
                <div className="mov-installment-preview" aria-live="polite">
                  <strong>
                    {installmentPreviewCount} cuotas · desde ${formatMoney(installmentPreviewMonthlyAmount)} al mes
                  </strong>
                  <span>
                    Total financiado: ${formatMoney(installmentPreviewTotal)}
                  </span>
                  <small>
                    {installmentPreview.every((amount) => amount === installmentPreviewMonthlyAmount)
                      ? `Cada una de las ${installmentPreviewCount} cuotas será de $${formatMoney(installmentPreviewMonthlyAmount)}.`
                      : `Cuotas: ${installmentPreview.map((amount, index) =>
                        `${index + 1}. $${formatMoney(amount)}`
                      ).join(" · ")}`}
                  </small>
                </div>
              )}
            </div>
          )}

          {mode === "avance" && (
            <div className="mov-field">
              <span className="mov-label">Detalle del avance</span>
              <div className="mov-account-option__metrics">
                <span className="mov-account-option__data-row">
                  <small>Cargo por avance</small>
                  <strong>${formatMoney(selectedAccount?.cargoAvance || 0)}</strong>
                </span>
                <span className="mov-account-option__data-row">
                  <small>Máximo de cuotas</small>
                  <strong>{selectedAccount?.maximoCuotasAvance || "Sin configurar"}</strong>
                </span>
                <span className="mov-account-option__data-row">
                  <small>Total cargado a la tarjeta</small>
                  <strong>
                    ${formatMoney(Number(formValues.valor.replace(/\./g, "") || 0) + Number(selectedAccount?.cargoAvance || 0))}
                  </strong>
                </span>
              </div>
            </div>
          )}

          {!quickMode && (mode === "pago" || mode === "avance") && (
            <div className="mov-field">
              <label className="mov-checkbox-label" htmlFor="usePreviousDate">
                <input
                  id="usePreviousDate"
                  type="checkbox"
                  checked={usePreviousDate}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setUsePreviousDate(checked);
                    if (checked && !formValues.fechaHora) {
                      setFormValues((prev) => ({
                        ...prev,
                        fechaHora: getCurrentDateTimeValue(),
                      }));
                    }
                  }}
                />
                <span>
                  {mode === "avance" ? "Registrar con una fecha anterior" : "Registrar como pago anterior"}
                </span>
              </label>

              {usePreviousDate && (
                <>
                  <label className="mov-label" htmlFor="fechaHora">
                    {mode === "avance" ? "Fecha y hora del avance" : "Fecha y hora del pago"}
                  </label>
                  <input
                    id="fechaHora"
                    className="mov-input"
                    name="fechaHora"
                    type="datetime-local"
                    max={getCurrentDateTimeValue()}
                    value={formValues.fechaHora}
                    onChange={handleChange}
                  />
                </>
              )}
            </div>
          )}

          {mode === "presupuesto" && (
            <div className="mov-field">
              <label className="mov-label" htmlFor="fechaProgramada">Fecha programada</label>
              <input
                id="fechaProgramada"
                className="mov-input"
                type="date"
                min={new Date().toISOString().slice(0, 10)}
                value={budgetForm.fechaProgramada}
                onChange={(event) => setBudgetForm((prev) => ({ ...prev, fechaProgramada: event.target.value }))}
              />
            </div>
          )}

          {mode === "presupuesto" && (
            <div className="mov-field mov-field--full">
              <label className="mov-label" htmlFor="nombreLegal">Nombre legal del establecimiento</label>
              <input
                id="nombreLegal"
                className="mov-input"
                type="text"
                value={budgetForm.nombreLegal}
                onChange={(event) => setBudgetForm((prev) => ({
                  ...prev,
                  nombreLegal: event.target.value.toUpperCase(),
                }))}
                placeholder="Nombre como aparece en las transacciones (opcional)"
              />
            </div>
          )}

          {/* Establecimiento */}
          <div className="mov-field mov-field--full">
            <span className="mov-label">Establecimiento</span>
            <input
              className="mov-input"
              name="establecimiento"
              type="text"
              value={formValues.establecimiento}
              onChange={handleChange}
              placeholder={mode === "avance" ? "Cajero o descripción del avance" : "Nombre del comercio"}
            />

            {formValues.establecimiento.trim().length >= 3 &&
              identifiedNameMatches.length > 1 &&
              !selectedIdentifiedName && (
                <div className="mov-suggestion">
                  <strong>Selecciona el lugar para usar sus tags:</strong>
                  <div className="mov-suggestion-tags">
                    {identifiedNameMatches.map((name) => (
                      <button
                        key={name}
                        type="button"
                        className="mov-suggestion-tag"
                        onClick={() => {
                          setSelectedIdentifiedName(name);
                          obtenerSugerencia(formValues.establecimiento, formValues.valor, name);
                        }}
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                </div>
              )}

            {formValues.establecimiento.trim().length >= 3 &&
              identifiedNameMatches.length === 0 && (
                <div className="mov-suggestion">
                  <strong>Primera vez comprando aquí</strong>
                  <span className="mov-suggestion-hint">
                    Registra un nombre para identificar este lugar y encontrarlo en tus próximos movimientos.
                  </span>
                  <label className="mov-label" htmlFor="nombreEstablecimiento">
                    Nombre para identificarlo
                  </label>
                  <input
                    id="nombreEstablecimiento"
                    className="mov-input"
                    type="text"
                    value={newPlaceName}
                    onChange={(event) => setNewPlaceName(event.target.value.toUpperCase())}
                    placeholder="Ej. EDS LA FLORA"
                  />
                </div>
              )}

            {/* Sugerencia */}
            {sugerencia && (
              <div className="mov-suggestion">
                <div className="mov-suggestion-header">
                  <strong>🏪 {sugerencia.establecimiento}</strong>
                </div>
                {sugerencia.tags.length ? (
                  <>
                    <div className="mov-suggestion-tags">
                      <span className="mov-suggestion-label">Tags sugeridos:</span>
                      {sugerencia.tags.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          className={`mov-suggestion-tag${selectedSuggestionTags.includes(tag) ? " mov-suggestion-tag--selected" : ""}`}
                          aria-pressed={selectedSuggestionTags.includes(tag)}
                          onClick={() => setSelectedSuggestionTags((current) =>
                            current.includes(tag)
                              ? current.filter((selectedTag) => selectedTag !== tag)
                              : [...current, tag]
                          )}
                        >
                          {tag}
                        </button>
                      ))}
                    </div>
                    <span className="mov-suggestion-hint">Selecciona los tags que quieras agregar.</span>
                    <div className="mov-suggestion-confidence">
                      📈 Confianza: {sugerencia.confianza}%
                    </div>
                    <button
                      type="button"
                      className="mov-apply-suggestion"
                      onClick={() => {
                        setTags((current) => normalizeTags([...current, ...selectedSuggestionTags]));
                        setSelectedSuggestionTags([]);
                      }}
                      disabled={selectedSuggestionTags.length === 0}
                    >
                      ✓ Agregar tags seleccionados
                    </button>
                  </>
                ) : (
                  <span className="mov-suggestion-hint">
                    Este lugar está registrado, pero aún no tiene tags anteriores. Puedes agregarlos abajo.
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Tags */}
          <div className="mov-field mov-field--full">
            <span className="mov-label">Tags</span>
            <div
              className="mov-tags-wrapper"
              onClick={(e) => e.currentTarget.querySelector("input").focus()}
            >
              {tags.map((tag, i) => (
                <span key={i} className="mov-tag-chip">
                  {tag}
                  <button
                    type="button"
                    className="mov-tag-chip__remove"
                    onClick={() => removeTag(i)}
                    aria-label={`Eliminar ${tag}`}
                  >
                    ✕
                  </button>
                </span>
              ))}
              <input
                className="mov-tags-input"
                type="text"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value.toUpperCase())}
                onKeyDown={handleTagKeyDown}
                placeholder={tags.length === 0 ? "Ej. comida, café… (espacio para agregar)" : ""}
              />
            </div>
          </div>

          <button className="mov-submit" type="submit">
            {quickMode ? "Aceptar pago" : mode === "pago" ? "Pagar" : mode === "avance" ? "Registrar avance" : "Guardar presupuesto"}
          </button>
        </form>

        {!quickMode && budgets.length > 0 && (
          <section className="mov-budgets" aria-labelledby="budgets-title">
            <div className="mov-budgets__heading">
              <div>
                <h3 id="budgets-title">Presupuestos pendientes</h3>
                <p>El saldo se descuenta únicamente al aceptar.</p>
              </div>
              <span className="mov-budgets__count">{budgets.length}</span>
            </div>
            <div className="mov-budgets__list">
              {budgets.map((budget) => (
                <article className="mov-budget" key={budget.id}>
                  <div>
                    <strong>{budget.establecimiento}</strong>
                    {budget.nombreLegal && <span>Nombre legal: {budget.nombreLegal}</span>}
                    <span>
                      ${formatMoney(budget.valor)} · {budget.cuentaNombre} · {budget.fechaProgramada}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="mov-budget__accept"
                    onClick={() => handleAcceptBudget(budget)}
                  >
                    Aceptar y pagar
                  </button>
                </article>
              ))}
            </div>
          </section>
        )}

        {!quickMode && (pendingObligations.length > 0 || paidObligationsThisMonth.length > 0) && (
          <section className="mov-budgets mov-obligations" aria-labelledby="obligations-title">
            <div className="mov-budgets__heading">
              <div>
                <h3 id="obligations-title">Obligaciones · pagar después</h3>
                <p>Al pagar, se registra el movimiento y se programa el siguiente periodo.</p>
              </div>
              <span className="mov-budgets__count">{pendingObligationRows.length}</span>
            </div>
            {pendingObligations.length > 0 && (
              <div className="mov-budgets__list">
                {pendingObligationRows.map((obligation) => (
                  <article className="mov-budget" key={`pending-${obligation.id}`}>
                    <div>
                      <strong>{obligation.nombre}</strong>
                      {obligation.esGrupoPago && (
                        <span>
                          Incluye: {obligation.members
                            .map((member) => `${member.nombre} $${formatMoney(member.valor)}`)
                            .join(" · ")}
                        </span>
                      )}
                      <span>
                        {obligation.tipo === "pago_tarjeta"
                          ? `Estimado del extracto: $${formatMoney(obligation.montoPendiente ?? obligation.valor)}`
                          : `$${formatMoney(obligation.valor)}`}
                        {obligation.deudaId && obligation.cuotas
                          ? ` · Cuota ${obligation.proximoPagoNumero || 1} de ${obligation.cuotas}`
                          : ""}
                        {obligation.deudaId && obligation.cuotas
                          ? " · Incluida en el extracto de la tarjeta"
                          : ""}
                        {" · "}{obligation.tipo === "pago_tarjeta"
                          ? `${obligation.tarjetaBanco} · ${obligation.tarjetaNombre} · Corte ${formatObligationDate(obligation.fechaCorte)}`
                          : `${obligation.cuentaNombre} · ${formatObligationSchedule(obligation)}`}
                        {" · Próximo: "}{formatObligationDate(obligation.fechaProximoPago)}
                      </span>
                      {obligation.deudaId && (
                        <span>Saldo de la deuda pendiente: ${formatMoney(obligation.deudaRestante)}</span>
                      )}
                      {obligation.esGrupoPago && (
                        <span>
                          {obligation.grupoIncompleto
                            ? "Factura incompleta · revisa la agrupación en Pagos recurrentes"
                            : `${obligation.members.length} obligaciones · un solo pago mensual`}
                        </span>
                      )}
                    </div>
                    <div className="mov-obligation-payment">
                      <label>
                        {obligation.esGrupoPago ? "Total de la factura" : "Valor realmente pagado"}
                        <input
                          type="text"
                          inputMode="numeric"
                          required
                          disabled={obligation.esGrupoPago || Boolean(obligation.deudaId && obligation.cuotas)}
                          aria-label={`Valor realmente pagado de ${obligation.nombre}`}
                          value={obligation.esGrupoPago
                            ? formatMoneyInput(String(obligation.valor))
                            : obligationPaymentAmounts[obligation.id] ?? ""}
                          placeholder={obligation.tipo === "pago_tarjeta"
                            ? "Ingresa el pago real"
                            : obligation.deudaId
                              ? `Máximo $${formatMoney(obligation.deudaRestante)}`
                              : ""}
                          onChange={(event) => setObligationPaymentAmounts((current) => ({
                            ...current,
                            [obligation.id]: formatMoneyInput(event.target.value),
                          }))}
                        />
                      </label>
                      <button
                        type="button"
                        className="mov-budget__accept"
                        disabled={loading || obligation.grupoIncompleto ||
                          Boolean(obligation.deudaId && obligation.cuotas)}
                        onClick={() => openObligationPaymentModal(obligation)}
                      >
                        {obligation.esGrupoPago
                          ? obligation.grupoIncompleto ? "Revisar factura" : "Pagar factura"
                          : obligation.deudaId && obligation.cuotas
                          ? "Se actualiza con el extracto"
                          : obligation.tipo === "pago_tarjeta" ? "Registrar pago real" : "Continuar pago"}
                      </button>
                      {obligation.tipo === "pago_tarjeta" && (
                          <button
                            type="button"
                            className="mov-budget__accept mov-card-statement__full-payment"
                            disabled={loading || Number(
                              obligation.montoPendiente ?? obligation.valor ?? 0
                            ) <= 0}
                            onClick={() => payFullCardStatement(obligation)}
                          >
                            Usar estimado y pagar
                          </button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
            {paidObligationsThisMonth.length > 0 && (
              <div className="mov-obligations__paid">
                <h4>Pagadas este mes</h4>
                <div className="mov-budgets__list">
                  {paidObligationsThisMonth.map((obligation) => (
                    <article className="mov-budget mov-budget--paid" key={`paid-${obligation.id}`}>
                      <div>
                        <strong>{obligation.nombre}</strong>
                        <span>
                          {obligation.tipo === "pago_tarjeta"
                            ? `Estimado: $${formatMoney(obligation.valor)} · Pagado realmente: $${formatMoney(obligation.montoPagadoReal ?? obligation.valor)}`
                            : `$${formatMoney(obligation.valor)}`}
                          {" · "}{obligation.cuentaNombre} · Periodo pagado: {formatObligationDate(obligation.fechaUltimoPeriodoPagado)}
                        </span>
                      </div>
                      <span className="mov-obligations__paid-status">Pagada</span>
                    </article>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {!quickMode && recurringIncomes.length > 0 && (
          <section className="mov-budgets mov-recurring-incomes" aria-labelledby="recurring-incomes-title">
            <div className="mov-budgets__heading">
              <div>
                <h3 id="recurring-incomes-title">Ingresos mensuales · aceptar</h3>
                <p>Ingresa el valor que recibiste realmente este mes.</p>
              </div>
              <span className="mov-budgets__count">{recurringIncomes.length}</span>
            </div>
            <div className="mov-budgets__list">
              {recurringIncomes.map((income) => {
                const incomeAvailable = isRecurringIncomeAvailable(income);
                return (
                <article
                  className={`mov-budget${income.frecuencia === "quincenal" && !incomeAvailable ? " mov-budget--received" : ""}`}
                  key={income.id}
                >
                  <div>
                    <strong>{income.nombre}</strong>
                    <span>
                      Base: ${formatMoney(income.valor)} · {income.cuentaNombre} · Próximo: {formatObligationDate(income.fechaProximoPago)}
                    </span>
                    {income.frecuencia === "quincenal" && (
                      <span>
                        {incomeAvailable
                          ? "Listo para recibir"
                          : "Recibido · Se habilita 4 días antes del próximo pago"}
                      </span>
                    )}
                    <span>
                      Valor recibido: {
                        Number.isSafeInteger(parseMoney(recurringIncomeAmounts[income.id] ?? "")) &&
                        parseMoney(recurringIncomeAmounts[income.id] ?? "") > 0
                          ? `$${formatMoney(parseMoney(recurringIncomeAmounts[income.id] ?? ""))}`
                          : "—"
                      }
                    </span>
                  </div>
                  <div className="mov-obligation-payment">
                    <label>
                      Valor recibido
                      <input
                        type="text"
                        inputMode="numeric"
                        required
                        aria-label={`Valor recibido del ingreso ${income.nombre}`}
                        value={recurringIncomeAmounts[income.id] ?? ""}
                        disabled={!incomeAvailable}
                        onChange={(event) => setRecurringIncomeAmounts((current) => ({
                          ...current,
                          [income.id]: formatMoneyInput(event.target.value),
                        }))}
                      />
                    </label>
                    <button
                      type="button"
                      className="mov-budget__accept"
                      disabled={loading || !incomeAvailable ||
                        !Number.isSafeInteger(parseMoney(recurringIncomeAmounts[income.id] ?? "")) ||
                        parseMoney(recurringIncomeAmounts[income.id] ?? "") <= 0}
                      onClick={() => handleAcceptRecurringIncome(
                        income,
                        parseMoney(recurringIncomeAmounts[income.id] ?? "")
                      )}
                    >
                      {incomeAvailable ? "Aceptar ingreso" : "Ya recibido"}
                    </button>
                  </div>
                </article>
                );
              })}
            </div>
          </section>
        )}

      </div>
      {!quickMode && obligationPaymentModal && (
        <div
          className="mov-obligation-modal-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !loading) setObligationPaymentModal(null);
          }}
        >
          <section
            className="mov-obligation-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="obligation-payment-title"
            aria-describedby="obligation-payment-description"
          >
            <div className="mov-obligation-modal__header">
              <div>
                <h2 id="obligation-payment-title">Confirma el método de pago</h2>
                <p id="obligation-payment-description">
                  {obligationPaymentModal.nombre} · Valor: ${formatMoney(Number(
                    (obligationPaymentAmounts[obligationPaymentModal.id] || "").replace(/\./g, "")
                  ))}
                </p>
              </div>
              <button
                type="button"
                className="mov-obligation-modal__close"
                aria-label="Cerrar selección del método de pago"
                disabled={loading}
                onClick={() => setObligationPaymentModal(null)}
              >
                ×
              </button>
            </div>
            <p className="mov-obligation-modal__hint">
              Método seleccionado en la obligación:{" "}
              <strong>
                {accounts.find((account) => account.id === (
                  obligationPaymentModal.tipo === "pago_tarjeta"
                    ? obligationPaymentAccounts[obligationPaymentModal.id]
                    : obligationPaymentModal.cuentaId
                ))?.nombre
                  || obligationPaymentModal.cuentaNombre
                  || "No definido"}
              </strong>
              . Puedes cambiarlo para este pago.
            </p>
            {obligationPaymentModal.tipo === "pago_tarjeta" && (
              <p className="mov-obligation-modal__hint">
                Se aplicará este importe al saldo de la tarjeta y el extracto quedará marcado como pagado, aunque difiera del estimado.
              </p>
            )}
            <div className="mov-obligation-modal__methods" role="radiogroup" aria-label="Método de pago">
              {obligationPaymentMethods.map((account) => {
                const isSelected = selectedObligationPaymentAccountId === account.id;
                const isCreditAccount = account.tipoCuenta === "credito";
                const isUnavailableForStatement =
                  (obligationPaymentModal.tipo === "pago_tarjeta" ||
                    obligationPaymentModal.esGrupoPago) && isCreditAccount;
                return (
                  <button
                    key={account.id}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    aria-disabled={isUnavailableForStatement || loading}
                    className={`mov-account-option mov-obligation-method${isSelected ? " mov-account-option--selected" : ""}${isUnavailableForStatement ? " mov-obligation-method--disabled" : ""}`}
                    disabled={loading || isUnavailableForStatement}
                    onClick={() => setSelectedObligationPaymentAccountId(account.id)}
                  >
                    <img src={getAccountCardImage(account)} alt="" />
                    <span className="mov-account-option__details">
                      <span>
                        {isCreditAccount ? "Tarjeta de crédito" : "Tarjeta débito"}
                        {account.banco ? ` · ${account.banco}` : ""}
                      </span>
                      <strong>{account.nombre}</strong>
                      <span className="mov-account-option__metrics">
                        <span className="mov-account-option__data-row">
                          <small>{isCreditAccount ? "Cupo disponible" : "Saldo disponible"}</small>
                          <strong>${formatMoney(account.saldo)}</strong>
                        </span>
                        {isCreditAccount && (
                          <span className="mov-account-option__data-row">
                            <small>Deuda actual</small>
                            <strong>${formatMoney(account.deudaActual)}</strong>
                          </span>
                        )}
                      </span>
                      {isUnavailableForStatement && (
                        <span>
                          {obligationPaymentModal.esGrupoPago
                            ? "Las facturas agrupadas se pagan desde una cuenta débito."
                            : "Los extractos de tarjeta se pagan desde una cuenta débito."}
                        </span>
                      )}
                    </span>
                    <span className="mov-account-option__check" aria-hidden="true">
                      {isSelected && <Check size={17} strokeWidth={2.5} />}
                    </span>
                  </button>
                );
              })}
            </div>
            {obligationPaymentMethods.length === 0 && (
              <p className="mov-obligation-modal__hint">No tienes tarjetas o cuentas disponibles para pagar.</p>
            )}
            {obligationPaymentModal.tipo !== "pago_tarjeta" && (
              <label className="mov-obligation-date-adjust">
                <input
                  type="checkbox"
                  checked={keepObligationDate}
                  disabled={loading}
                  onChange={(event) => setKeepObligationDate(event.target.checked)}
                />
                <span>
                  <strong>Continuar con la fecha de vencimiento</strong>
                  <small>
                    Marcada, el siguiente vencimiento se calcula desde la fecha programada. Desmárcala para fijarlo un mes desde hoy y continuar cada mes desde ese nuevo día.
                  </small>
                </span>
              </label>
            )}
            <div className="mov-obligation-modal__actions">
              <button
                type="button"
                className="mov-obligation-modal__cancel"
                disabled={loading}
                onClick={() => setObligationPaymentModal(null)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="mov-budget__accept"
                disabled={loading || !selectedObligationPaymentAccountId || !Number.isSafeInteger(Number(
                  (obligationPaymentAmounts[obligationPaymentModal.id] || "").replace(/\./g, "")
                )) || Number((obligationPaymentAmounts[obligationPaymentModal.id] || "").replace(/\./g, "")) <= 0}
                onClick={confirmObligationPayment}
              >
                {obligationPaymentModal.esGrupoPago
                  ? "Confirmar pago de factura"
                  : obligationPaymentModal.tipo === "pago_tarjeta" ? "Confirmar pago del extracto" : "Confirmar pago"}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
};

export default Movimientos;