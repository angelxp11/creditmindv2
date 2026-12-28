import React, { useEffect, useState } from "react";
import { addDoc, collection, deleteField, deleteDoc, doc, getDocs, query, runTransaction, serverTimestamp, updateDoc, where, writeBatch } from "firebase/firestore";
import { auth, db } from "../../../server/api";
import Loading from "../../../resources/loading/loading";
import { showToast } from "../../../resources/toastcontainer/ToastContainer";
import { getAccountCardImage } from "../../../resources/imagenes/tarjetas/accountCard";
import {
	getCreditMovementStatementAmount,
	getCreditInstallmentSchedule,
	getCreditStatementForPurchase,
} from "../../cuentas/creditAccountUtils";
import {
	formatObligationDate,
	formatObligationSchedule,
	getDebtInstallmentAmounts,
	getDebtNextInstallmentNumber,
	getDebtTotalAmount,
	getLocalDateString,
	getNextCardStatements,
	getObligationAmount,
	getObligationIncomePlan,
	getMonthlyCommitmentSummary,
	getUniqueDebtObligations,
	sortObligationsByAmount,
} from "./obligationUtils";
import "./obligaciones.css";

const initialForm = () => ({
	nombre: "",
	valor: "",
	cuentaId: "",
	deudaId: "",
	frecuencia: "mensual",
	fechaProximoPago: getLocalDateString(),
	fechaPrimerPago: "",
	fechaSegundoPago: "",
});

const formatMoneyInput = (value) => {
	const digits = value.replace(/\D/g, "");
	return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
};

const getDateForDay = (dateValue, day) => {
	const [year, month] = String(dateValue || getLocalDateString()).slice(0, 7).split("-").map(Number);
	const lastDay = new Date(year, month, 0).getDate();
	const selectedDay = Math.min(Number(day), lastDay);
	return `${year}-${String(month).padStart(2, "0")}-${String(selectedDay).padStart(2, "0")}`;
};

const getCardStatementCycles = (account) => {
	const currentStatement = getCreditStatementForPurchase(account, new Date());
	if (!currentStatement) return [];

	return [-1, 0, 1].map((offset) => {
		const cutoffMonth = new Date(
			currentStatement.cutoffDate.getFullYear(),
			currentStatement.cutoffDate.getMonth() + offset,
			1
		);
		const schedule = getCreditInstallmentSchedule(
			account,
			1,
			1,
			cutoffMonth
		);
		if (!schedule) return null;
		const cycle = schedule[0];
		const cycleName = offset === -1 ? "Anterior" : offset === 0 ? "Vigente" : "Siguiente";
		return {
			...cycle,
			key: getLocalDateString(cycle.cutoffDate),
			name: cycleName,
			label: `${cycleName} · ${formatObligationDate(getLocalDateString(cycle.startDate))} – ${formatObligationDate(getLocalDateString(cycle.cutoffDate))} · vence ${formatObligationDate(getLocalDateString(cycle.paymentDate))}`,
		};
	}).filter(Boolean);
};

const getMovementDate = (movement) => {
	const value = movement.fechaHora || movement.fechaCreacion;
	const date = typeof value?.toDate === "function" ? value.toDate() : new Date(value);
	return Number.isNaN(date.getTime()) ? null : date;
};

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
}[character]));

const formatStatementDate = (value) => {
	if (!value) return "—";
	const date = value instanceof Date ? value : new Date(`${String(value).slice(0, 10)}T12:00:00`);
	return Number.isNaN(date.getTime())
		? "—"
		: date.toLocaleDateString("es-CO", { day: "2-digit", month: "long", year: "numeric" });
};

const formatStatementMoney = (value) =>
	`$${Number(value || 0).toLocaleString("es-CO")}`;

const initialIncomeForm = () => ({
	nombre: "",
	valor: "",
	cuentaId: "",
	cuentaAhorroId: "",
	porcentajeAhorro: "50",
	frecuencia: "mensual",
	fechaProximoPago: getLocalDateString(),
	fechaPrimerPago: "",
	fechaSegundoPago: "",
});

const initialQuickIncomeForm = () => ({
	nombre: "",
	cuentaId: "",
	cuentaDestinoId: "",
	porcentajeCuenta: "50",
});

const Obligaciones = ({ isOpen, onClose, onOpenCuentas }) => {
	const [form, setForm] = useState(initialForm);
	const [editingId, setEditingId] = useState("");
	const [accounts, setAccounts] = useState([]);
	const [debts, setDebts] = useState([]);
	const [obligations, setObligations] = useState([]);
	const [incomeForm, setIncomeForm] = useState(initialIncomeForm);
	const [editingIncomeId, setEditingIncomeId] = useState("");
	const [recurringIncomes, setRecurringIncomes] = useState([]);
	const [quickIncomes, setQuickIncomes] = useState([]);
	const [quickIncomeForm, setQuickIncomeForm] = useState(initialQuickIncomeForm);
	const [editingQuickIncomeId, setEditingQuickIncomeId] = useState("");
	const [incomeSection, setIncomeSection] = useState("recurring");
	const [activeView, setActiveView] = useState("obligations");
	const [obligationPlanMode, setObligationPlanMode] = useState("incomePlan");
	const [compensateIncomeSurplus, setCompensateIncomeSurplus] = useState(false);
	const [loading, setLoading] = useState(false);
	const [statementGeneratorOpen, setStatementGeneratorOpen] = useState(false);
	const [statementAccountId, setStatementAccountId] = useState("");
	const [statementCycleKey, setStatementCycleKey] = useState("");
	const [editingGroupId, setEditingGroupId] = useState("");
	const [groupName, setGroupName] = useState("");
	const [groupDueDate, setGroupDueDate] = useState(getLocalDateString());
	const [groupMemberIds, setGroupMemberIds] = useState([]);

	useEffect(() => {
		if (!isOpen) return;

		const fetchData = async () => {
			const user = auth.currentUser;
			if (!user) return;

			setLoading(true);
			try {
				const [accountsSnapshot, obligationsSnapshot, incomesSnapshot, quickIncomesSnapshot, debtsSnapshot] = await Promise.all([
					getDocs(query(collection(db, "cuentas"), where("usuarioId", "==", user.uid))),
					getDocs(query(collection(db, "obligaciones"), where("usuarioId", "==", user.uid))),
					getDocs(query(collection(db, "ingresosRecurrentes"), where("usuarioId", "==", user.uid))),
					getDocs(query(collection(db, "ingresosRapidos"), where("usuarioId", "==", user.uid))),
					getDocs(query(collection(db, "deudas"), where("usuarioId", "==", user.uid))),
				]);
				setAccounts(accountsSnapshot.docs
					.map((accountDoc) => ({ id: accountDoc.id, ...accountDoc.data() })));
				setObligations(obligationsSnapshot.docs
					.map((obligationDoc) => ({ id: obligationDoc.id, ...obligationDoc.data() }))
					.sort((a, b) => String(a.fechaProximoPago).localeCompare(String(b.fechaProximoPago))));
				setRecurringIncomes(incomesSnapshot.docs
					.map((incomeDoc) => ({ id: incomeDoc.id, ...incomeDoc.data() }))
					.sort((a, b) => String(a.fechaProximoPago).localeCompare(String(b.fechaProximoPago))));
				setQuickIncomes(quickIncomesSnapshot.docs
					.map((incomeDoc) => ({ id: incomeDoc.id, ...incomeDoc.data() }))
					.sort((a, b) => String(a.nombre).localeCompare(String(b.nombre), "es")));
				setDebts(debtsSnapshot.docs
					.map((debtDoc) => ({ id: debtDoc.id, ...debtDoc.data() })));
			} catch (error) {
				console.error("Error cargando obligaciones:", error);
				showToast("No se pudieron cargar las obligaciones", "error");
			} finally {
				setLoading(false);
			}
		};

		setForm(initialForm());
		setEditingId("");
		setIncomeForm(initialIncomeForm());
		setEditingIncomeId("");
		setQuickIncomeForm(initialQuickIncomeForm());
		setEditingQuickIncomeId("");
		setIncomeSection("recurring");
		setActiveView("obligations");
		setStatementGeneratorOpen(false);
		setStatementAccountId("");
		setStatementCycleKey("");
		setEditingGroupId("");
		setGroupName("");
		setGroupDueDate(getLocalDateString());
		setGroupMemberIds([]);
		fetchData();
	}, [isOpen]);

	const creditAccounts = accounts.filter((account) => account.tipoCuenta === "credito");
	const selectedStatementAccount = creditAccounts.find((account) => account.id === statementAccountId);
	const statementCycles = selectedStatementAccount
		? getCardStatementCycles(selectedStatementAccount)
		: [];
	const selectedStatementCycle = statementCycles.find((cycle) => cycle.key === statementCycleKey);

	const openStatementGenerator = () => {
		const defaultAccount = creditAccounts[0];
		const cycles = defaultAccount ? getCardStatementCycles(defaultAccount) : [];
		setEditingId("");
		setEditingIncomeId("");
		setStatementAccountId(defaultAccount?.id || "");
		setStatementCycleKey(cycles.find((cycle) => cycle.label.startsWith("Vigente"))?.key || "");
		setStatementGeneratorOpen(true);
	};

	const generateCardStatement = async (event) => {
		event.preventDefault();
		const user = auth.currentUser;
		const account = creditAccounts.find((item) => item.id === statementAccountId);
		const cycle = getCardStatementCycles(account || {}).find((item) => item.key === statementCycleKey);
		if (!user || !account || !cycle) {
			showToast("Selecciona una tarjeta y un ciclo válido", "error");
			return;
		}

		setLoading(true);
		try {
			const [userIdMovementsSnapshot, usuarioIdMovementsSnapshot] = await Promise.all([
				getDocs(query(
					collection(db, "movimientos"),
					where("userId", "==", user.uid)
				)),
				getDocs(query(
					collection(db, "movimientos"),
					where("usuarioId", "==", user.uid)
				)),
			]);
			const movementsById = new Map([
				...userIdMovementsSnapshot.docs,
				...usuarioIdMovementsSnapshot.docs,
			].map((movementDoc) => [
				movementDoc.id,
				{ id: movementDoc.id, ...movementDoc.data() },
			]));
			const movements = [...movementsById.values()]
				.filter((movement) =>
					movement.cuentaId === account.id &&
					["credito_compra", "credito_avance"].includes(movement.tipo) &&
					movement.origen !== "obligacion"
				);
			const cycleInstallments = [];
			const total = movements.reduce((sum, movement) => {
				const purchaseDate = getMovementDate(movement);
				if (!purchaseDate) {
					throw new Error("INVALID_CARD_MOVEMENT");
				}
				const movementAmount = getCreditMovementStatementAmount(
					account,
					movement,
					purchaseDate,
					cycle.key
				);
				if (["credito_compra", "credito_avance"].includes(movement.tipo) &&
					movement.deudaId && movement.obligacionId) {
					const schedule = getCreditInstallmentSchedule(
						account,
						Number(movement.valor),
						Number(movement.cuotas || 1),
						purchaseDate
					);
					if (!schedule) throw new Error("CREDIT_STATEMENT_DATES_UNAVAILABLE");
					schedule
						.filter((installment) =>
							getLocalDateString(installment.cutoffDate) === cycle.key
						)
						.forEach((installment) => cycleInstallments.push({
							deudaId: movement.deudaId,
							obligacionId: movement.obligacionId,
							numero: installment.installment,
							cuotas: Number(movement.cuotas || 1),
							valor: installment.amount,
						}));
				}
				return sum + movementAmount;
			}, 0);

			if (total <= 0) {
				showToast("No hay movimientos de tarjeta para ese ciclo", "info");
				return;
			}

			const cutoffDate = cycle.key;
			const obligationId = `tarjeta-${account.id}-${cutoffDate}`;
			const obligationRef = doc(db, "obligaciones", obligationId);
			const savedObligation = await runTransaction(db, async (transaction) => {
				const snapshot = await transaction.get(obligationRef);
				const installmentObligationSnapshots = await Promise.all(
					cycleInstallments.map((installment) =>
						transaction.get(doc(db, "obligaciones", installment.obligacionId))
					)
				);
				const previous = snapshot.exists() ? snapshot.data() : null;
				if (previous && (
					previous.usuarioId !== user.uid ||
					previous.tarjetaId !== account.id ||
					previous.tipo !== "pago_tarjeta"
				)) {
					throw new Error("CREDIT_OBLIGATION_CONFLICT");
				}
				const installmentLinks = cycleInstallments.map((installment, index) => {
					const installmentObligationSnapshot = installmentObligationSnapshots[index];
					if (!installmentObligationSnapshot.exists()) {
						throw new Error("CREDIT_INSTALLMENT_LINK_UNAVAILABLE");
					}
					const installmentObligation = installmentObligationSnapshot.data();
					if (installmentObligation.usuarioId !== user.uid ||
						installmentObligation.deudaId !== installment.deudaId) {
						throw new Error("CREDIT_INSTALLMENT_LINK_UNAVAILABLE");
					}
					return {
						...installment,
						pagada: Number(installmentObligation.proximoPagoNumero || 1) > installment.numero,
					};
				});
				const recordedPayments = [...movementsById.values()].reduce((sum, movement) =>
					sum + (movement.obligacionAbonos || []).reduce((movementSum, payment) =>
						payment.obligacionId === obligationId
							? movementSum + Number(payment.valor || 0)
							: movementSum, 0
					), 0);
				const previousPaidAmount = previous
					? Math.max(0, Number(previous.valor || 0) -
						Number(previous.montoPendiente ?? previous.valor ?? 0))
					: 0;
				const paidAmount = Math.max(previousPaidAmount, recordedPayments);
				const pendingAmount = Math.max(0, total - paidAmount);
				const data = {
					usuarioId: user.uid,
					tipo: "pago_tarjeta",
					nombre: `PAGO TARJETA ${account.nombre || account.banco || ""}`.trim(),
					tarjetaId: account.id,
					tarjetaNombre: account.nombre || "",
					tarjetaBanco: account.banco || "",
					cuentaNombre: `${account.banco || ""} · ${account.nombre || ""}`.trim(),
					fechaInicioCiclo: getLocalDateString(cycle.startDate),
					fechaCorte: cutoffDate,
					fechaProximoPago: getLocalDateString(cycle.paymentDate),
					diaVencimiento: Number(getLocalDateString(cycle.paymentDate).slice(-2)),
					frecuencia: "mensual",
					valor: total,
					montoPendiente: pendingAmount,
					activa: pendingAmount > 0,
					anulada: pendingAmount <= 0,
					cuotasCompra: installmentLinks,
					...(previous?.fechaCreacion ? {} : { fechaCreacion: serverTimestamp() }),
					ultimaActualizacion: serverTimestamp(),
				};
				transaction.set(obligationRef, data);
				return { ...data, id: obligationId };
			});
			setObligations((current) => [
				...current.filter((item) => item.id !== savedObligation.id),
				savedObligation,
			].sort((first, second) =>
				String(first.fechaProximoPago).localeCompare(String(second.fechaProximoPago))
			));
			setStatementGeneratorOpen(false);
			showToast("Extracto de tarjeta generado desde sus movimientos", "success");
		} catch (error) {
			console.error("Error generando extracto de tarjeta:", error);
			showToast(error.message === "CREDIT_OBLIGATION_CONFLICT"
				? "Ya existe una obligación distinta para ese ciclo"
				: error.message === "CREDIT_INSTALLMENT_LINK_UNAVAILABLE"
					? "No se pudo vincular una compra financiada con su deuda"
				: error.message === "CREDIT_STATEMENT_DATES_UNAVAILABLE"
					? "Configura las fechas de corte y pago de la tarjeta"
					: error.message === "INVALID_CARD_MOVEMENT"
						? "Hay movimientos de tarjeta con datos inválidos"
						: "No se pudo generar el extracto de tarjeta", "error");
		} finally {
			setLoading(false);
		}
	};

	const openCardStatementPdf = async (obligation) => {
		const user = auth.currentUser;
		const account = creditAccounts.find((item) => item.id === obligation.tarjetaId);
		if (!user || !account || obligation.tipo !== "pago_tarjeta") {
			showToast("No se pudo identificar la tarjeta de este extracto", "error");
			return;
		}

		const printWindow = window.open("", "_blank");
		if (!printWindow) {
			showToast("Permite las ventanas emergentes para abrir el extracto", "error");
			return;
		}
		printWindow.document.write("<title>Preparando extracto…</title><p>Preparando extracto de tarjeta…</p>");
		printWindow.document.close();

		setLoading(true);
		try {
			const [userIdSnapshot, usuarioIdSnapshot] = await Promise.all([
				getDocs(query(collection(db, "movimientos"), where("userId", "==", user.uid))),
				getDocs(query(collection(db, "movimientos"), where("usuarioId", "==", user.uid))),
			]);
			const movementById = new Map([
				...userIdSnapshot.docs,
				...usuarioIdSnapshot.docs,
			].map((movementDoc) => [movementDoc.id, {
				id: movementDoc.id,
				...movementDoc.data(),
			}]));
			const cutoffDate = String(obligation.fechaCorte || "").slice(0, 10);
			const movements = [...movementById.values()]
				.filter((movement) =>
					movement.cuentaId === account.id &&
					["credito_compra", "credito_avance"].includes(movement.tipo)
				)
				.map((movement) => {
					const date = getMovementDate(movement);
					if (!date) return null;
					const amount = getCreditMovementStatementAmount(
						account,
						movement,
						date,
						cutoffDate
					);
					return amount > 0 ? { ...movement, statementAmount: amount, date } : null;
				})
				.filter(Boolean)
				.sort((first, second) => first.date - second.date);
			const cardName = `${account.banco || ""} · ${account.nombre || ""}`.trim();
			const statementName = obligation.nombre || `Extracto ${cardName}`;
			const totalAmount = Number(obligation.valor || 0);
			const pendingAmount = Number(obligation.montoPendiente ?? totalAmount);
			const paidAmount = Math.max(0, totalAmount - pendingAmount);
			const rows = movements.length
				? movements.map((movement) => {
					const installments = Math.max(1, Number(movement.cuotas || 1));
					const advanceInstallment = movement.tipo === "credito_avance" && movement.deudaId
						? getCreditInstallmentSchedule(
							account,
							Number(movement.valor),
							installments,
							movement.date
						)?.find((installment) =>
							getLocalDateString(installment.cutoffDate) === cutoffDate
						)
						: null;
					const description = movement.nombreEstablecimiento ||
						movement.establecimiento ||
						(movement.tipo === "credito_avance" ? "Avance de tarjeta" : "Compra con tarjeta");
					return `<tr>
						<td>${escapeHtml(formatStatementDate(movement.date))}</td>
						<td>${escapeHtml(description)}</td>
						<td>${movement.tipo === "credito_avance" ? "Avance" : "Compra"}</td>
						<td>${movement.tipo === "credito_avance"
							? advanceInstallment
								? `Cuota ${advanceInstallment.installment} de ${installments}`
								: "—"
							: `${installments} cuota${installments === 1 ? "" : "s"}`}</td>
						<td class="amount">${escapeHtml(formatStatementMoney(movement.statementAmount))}</td>
					</tr>`;
				}).join("")
				: `<tr><td class="empty" colspan="5">No se encontraron movimientos registrados para este ciclo.</td></tr>`;

			printWindow.document.open();
			printWindow.document.write(`<!doctype html>
				<html lang="es">
				<head>
					<meta charset="utf-8">
					<meta name="viewport" content="width=device-width, initial-scale=1">
					<title>${escapeHtml(statementName)}</title>
					<style>
						:root { color-scheme: light; font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #172033; }
						* { box-sizing: border-box; }
						body { margin: 0; padding: 36px; background: #edf2f8; }
						.sheet { max-width: 860px; margin: auto; padding: 42px; background: #fff; border-radius: 20px; box-shadow: 0 16px 50px #12213a1c; }
						.topline { display: flex; justify-content: space-between; align-items: flex-start; gap: 20px; padding-bottom: 26px; border-bottom: 1px solid #e3e8f0; }
						.brand { color: #64748b; font-size: 12px; font-weight: 800; letter-spacing: .16em; text-transform: uppercase; }
						h1 { margin: 8px 0 6px; color: #13213a; font-size: 28px; letter-spacing: -.04em; }
						.subtitle { margin: 0; color: #64748b; }
						.badge { padding: 8px 12px; border-radius: 999px; background: #e8f4ff; color: #1762a8; font-size: 12px; font-weight: 800; white-space: nowrap; }
						.meta { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin: 24px 0; }
						.meta article, .summary article { padding: 15px; border: 1px solid #e3e8f0; border-radius: 12px; }
						.meta span, .summary span { display: block; margin-bottom: 7px; color: #718096; font-size: 11px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; }
						.meta strong { color: #1d2b45; font-size: 14px; }
						.summary { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin: 22px 0 30px; }
						.summary article { background: #f8fafc; }
						.summary article:last-child { border-color: #b7daf8; background: #eff8ff; }
						.summary strong { color: #172033; font-size: 20px; font-variant-numeric: tabular-nums; }
						h2 { margin: 0 0 12px; color: #1d2b45; font-size: 16px; }
						table { width: 100%; border-collapse: collapse; }
						th { padding: 11px 10px; background: #f1f5f9; color: #526179; font-size: 10px; letter-spacing: .06em; text-align: left; text-transform: uppercase; }
						td { padding: 13px 10px; border-bottom: 1px solid #e8edf3; color: #25334b; font-size: 12px; }
						td.amount { text-align: right; white-space: nowrap; font-weight: 700; font-variant-numeric: tabular-nums; }
						th:last-child { text-align: right; }
						.empty { padding: 24px; color: #718096; text-align: center; }
						.footer { display: flex; justify-content: space-between; gap: 16px; margin-top: 24px; color: #8390a3; font-size: 10px; }
						.print { display: block; margin: 0 auto 18px; padding: 11px 18px; border: 0; border-radius: 10px; background: #1762a8; color: white; font: inherit; font-weight: 700; cursor: pointer; }
						@media (max-width: 600px) { body { padding: 12px; } .sheet { padding: 22px 16px; border-radius: 12px; } .topline { flex-direction: column; } h1 { font-size: 23px; } .meta, .summary { grid-template-columns: 1fr; } table { font-size: 11px; } th, td { padding: 9px 5px; } }
						@media print { @page { size: A4; margin: 14mm; } body { padding: 0; background: white; } .sheet { max-width: none; padding: 0; border-radius: 0; box-shadow: none; } .print { display: none; } tr { break-inside: avoid; } }
					</style>
				</head>
				<body>
					<button class="print" onclick="window.print()">Imprimir o guardar como PDF</button>
					<main class="sheet">
						<header class="topline">
							<div><div class="brand">CreditMind · Estado de cuenta</div><h1>${escapeHtml(statementName)}</h1><p class="subtitle">${escapeHtml(cardName)}</p></div>
							<span class="badge">TARJETA DE CRÉDITO</span>
						</header>
						<section class="meta">
							<article><span>Periodo facturado</span><strong>${escapeHtml(formatStatementDate(obligation.fechaInicioCiclo))} – ${escapeHtml(formatStatementDate(obligation.fechaCorte))}</strong></article>
							<article><span>Fecha de corte</span><strong>${escapeHtml(formatStatementDate(obligation.fechaCorte))}</strong></article>
							<article><span>Fecha límite de pago</span><strong>${escapeHtml(formatStatementDate(obligation.fechaProximoPago))}</strong></article>
						</section>
						<section class="summary">
							<article><span>Total del extracto</span><strong>${escapeHtml(formatStatementMoney(totalAmount))}</strong></article>
							<article><span>Pagado</span><strong>${escapeHtml(formatStatementMoney(paidAmount))}</strong></article>
							<article><span>Saldo pendiente</span><strong>${escapeHtml(formatStatementMoney(pendingAmount))}</strong></article>
						</section>
						<section>
							<h2>Movimientos del periodo</h2>
							<table>
								<thead><tr><th>Fecha</th><th>Descripción</th><th>Tipo</th><th>Plan</th><th style="text-align:right">Valor en extracto</th></tr></thead>
								<tbody>${rows}</tbody>
							</table>
						</section>
						<footer class="footer"><span>Documento generado el ${escapeHtml(formatStatementDate(new Date()))}</span><span>Valores en pesos colombianos (COP)</span></footer>
					</main>
					<script>window.addEventListener("load", () => setTimeout(() => window.print(), 250));</script>
				</body>
				</html>`);
			printWindow.document.close();
		} catch (error) {
			console.error("Error preparando PDF del extracto:", error);
			printWindow.close();
			showToast("No se pudo preparar el PDF del extracto", "error");
		} finally {
			setLoading(false);
		}
	};

	const handleSubmit = async (event) => {
		event.preventDefault();
		const user = auth.currentUser;
		const account = accounts.find((item) => item.id === form.cuentaId);
		const amount = Number(form.valor.replace(/\./g, ""));
		const name = form.nombre.trim().toUpperCase();
		const firstPaymentDate = form.frecuencia === "quincenal"
			? form.fechaPrimerPago
			: form.fechaProximoPago;
		const secondPaymentDate = form.fechaSegundoPago;
		const selectedDebt = debts.find((debt) => debt.id === form.deudaId);

		if (!user) {
			showToast("Necesitas iniciar sesión", "error");
			return;
		}
		if (!account) {
			showToast("Selecciona una cuenta para esta obligación", "error");
			return;
		}
		if (!name || !Number.isSafeInteger(amount) || amount <= 0 || !firstPaymentDate) {
			showToast("Completa todos los datos de la obligación", "error");
			return;
		}
		if (form.deudaId && !selectedDebt) {
			showToast("Selecciona una deuda válida", "error");
			return;
		}
		if (selectedDebt) {
			const debtBalance = Number(selectedDebt.montoRestante ?? selectedDebt.monto ?? 0);
			if (selectedDebt.pagada || debtBalance <= 0) {
				showToast("Esta deuda ya está saldada", "error");
				return;
			}
			if (amount > debtBalance) {
				showToast("El valor de la cuota no puede superar el saldo de la deuda", "error");
				return;
			}
		}
		if (form.frecuencia === "quincenal") {
			const firstDay = Number(firstPaymentDate.slice(-2));
			const secondDay = Number(secondPaymentDate.slice(-2));
			if (!secondPaymentDate || firstPaymentDate.slice(0, 7) !== secondPaymentDate.slice(0, 7) || firstDay >= secondDay) {
				showToast("Selecciona dos fechas del mismo mes; el segundo pago debe ser posterior al primero", "error");
				return;
			}
		}

		setLoading(true);
		try {
			const existingObligation = editingId
				? obligations.find((item) => item.id === editingId)
				: null;
			if (editingId && !existingObligation) {
				throw new Error("OBLIGATION_UNAVAILABLE");
			}
			const obligationId = editingId || doc(collection(db, "obligaciones")).id;
			const obligationRef = doc(db, "obligaciones", obligationId);
			const oldDebtId = existingObligation?.deudaId || "";
			const debtIds = [...new Set([oldDebtId, form.deudaId].filter(Boolean))];
			const dueDate = form.frecuencia === "quincenal" &&
				Number(existingObligation?.proximoPagoNumero || 1) === 2
				? secondPaymentDate
				: firstPaymentDate;
			const dueDay = Number(firstPaymentDate.slice(-2));
			const secondDueDay = form.frecuencia === "quincenal"
				? Number(secondPaymentDate.slice(-2))
				: null;
			const releasedGroupId = existingObligation?.grupoPagoId &&
				(form.frecuencia !== "mensual" || Boolean(form.deudaId) ||
					dueDate !== existingObligation.fechaProximoPago)
				? existingObligation.grupoPagoId
				: "";
			const releasedGroupMembers = releasedGroupId
				? obligations.filter((item) => item.grupoPagoId === releasedGroupId && item.id !== obligationId)
				: [];

			const updatedData = await runTransaction(db, async (transaction) => {
				const obligationSnapshot = editingId ? await transaction.get(obligationRef) : null;
				if (editingId && (!obligationSnapshot?.exists() ||
					obligationSnapshot.data().usuarioId !== user.uid)) {
					throw new Error("OBLIGATION_UNAVAILABLE");
				}
				const debtSnapshots = await Promise.all(debtIds.map((debtId) =>
					transaction.get(doc(db, "deudas", debtId))
				));
				const groupSnapshots = await Promise.all(releasedGroupMembers.map((member) =>
					transaction.get(doc(db, "obligaciones", member.id))
				));
				groupSnapshots.forEach((snapshot, index) => {
					if (!snapshot.exists() || snapshot.data().usuarioId !== user.uid) {
						throw new Error("OBLIGATION_GROUP_UNAVAILABLE");
					}
					if (snapshot.data().grupoPagoId === releasedGroupId) {
						transaction.update(doc(db, "obligaciones", releasedGroupMembers[index].id), {
							grupoPagoId: deleteField(),
							grupoPagoNombre: deleteField(),
							ultimaActualizacion: serverTimestamp(),
						});
					}
				});
				const debtDataById = new Map(debtIds.map((debtId, index) => [
					debtId,
					debtSnapshots[index]?.exists() ? debtSnapshots[index].data() : null,
				]));
				debtIds.forEach((debtId) => {
					const debtData = debtDataById.get(debtId);
					if (!debtData || debtData.usuarioId !== user.uid) {
						throw new Error("OBLIGATION_DEBT_UNAVAILABLE");
					}
					if (debtId === oldDebtId && debtData.obligacionId &&
						debtData.obligacionId !== obligationId) {
						throw new Error("OBLIGATION_DEBT_LINKED");
					}
				});
				const targetDebt = form.deudaId ? debtDataById.get(form.deudaId) : null;
				if (targetDebt) {
					const targetBalance = Number(targetDebt.montoRestante ?? targetDebt.monto ?? 0);
					if (targetDebt.pagada || targetBalance <= 0) {
						throw new Error("OBLIGATION_DEBT_PAID");
					}
					if (targetDebt.obligacionId && targetDebt.obligacionId !== obligationId) {
						throw new Error("OBLIGATION_DEBT_LINKED");
					}
					if (amount > targetBalance) {
						throw new Error("OBLIGATION_PAYMENT_EXCEEDS_BALANCE");
					}
				}

				const sameDebt = Boolean(form.deudaId && form.deudaId === oldDebtId);
				const data = {
					...(editingId ? {} : { usuarioId: user.uid, activa: true, fechaCreacion: serverTimestamp() }),
					nombre: name,
					valor: amount,
					cuentaId: account.id,
					cuentaBanco: account.banco || "",
					cuentaNombre: account.nombre || "",
					frecuencia: form.frecuencia,
					fechaProximoPago: dueDate,
					diaVencimiento: dueDay,
					diaSegundoPago: secondDueDay,
					proximoPagoNumero: sameDebt && existingObligation.frecuencia === form.frecuencia
						? Number(existingObligation.proximoPagoNumero || 1)
						: existingObligation?.frecuencia === form.frecuencia && !oldDebtId && !form.deudaId
							? Number(existingObligation.proximoPagoNumero || 1)
							: 1,
					ultimaActualizacion: serverTimestamp(),
					...(releasedGroupId ? {
						grupoPagoId: deleteField(),
						grupoPagoNombre: deleteField(),
					} : {}),
				};
				const localData = { ...data };
				if (releasedGroupId) {
					delete localData.grupoPagoId;
					delete localData.grupoPagoNombre;
				}
				if (targetDebt) {
					const debtBalance = Number(targetDebt.montoRestante ?? targetDebt.monto ?? 0);
					const installmentAmounts = getDebtInstallmentAmounts(
						debtBalance,
						amount,
						sameDebt ? Number(existingObligation.proximoPagoNumero || 1) - 1 : 0,
						sameDebt ? existingObligation.valoresCuota || [] : []
					);
					const debtFields = {
						deudaId: form.deudaId,
						deudaTotal: sameDebt
							? Number(existingObligation.deudaTotal || targetDebt.monto || targetDebt.montoRestante)
							: Number(targetDebt.monto || targetDebt.montoRestante),
						deudaRestante: debtBalance,
						deudaPagada: false,
						cuotas: installmentAmounts.length,
						valorCuota: amount,
						valoresCuota: installmentAmounts,
					};
					Object.assign(data, debtFields);
					Object.assign(localData, debtFields);
				} else if (editingId) {
					["deudaId", "deudaTotal", "deudaRestante", "deudaPagada", "cuotas", "valoresCuota"]
						.forEach((field) => {
							data[field] = deleteField();
							delete localData[field];
						});
				}
				if (editingId) {
					transaction.update(obligationRef, data);
				} else {
					transaction.set(obligationRef, data);
				}
				if (oldDebtId && oldDebtId !== form.deudaId) {
					transaction.update(doc(db, "deudas", oldDebtId), {
						obligacionId: deleteField(),
						ultimaActualizacion: serverTimestamp(),
					});
				}
				if (targetDebt) {
					const debtBalance = Number(targetDebt.montoRestante ?? targetDebt.monto ?? 0);
					const installmentAmounts = getDebtInstallmentAmounts(
						debtBalance,
						amount,
						sameDebt ? Number(existingObligation.proximoPagoNumero || 1) - 1 : 0,
						sameDebt ? existingObligation.valoresCuota || [] : []
					);
					const nextInstallmentNumber = sameDebt
						? getDebtNextInstallmentNumber(installmentAmounts, debtBalance)
						: 1;
					transaction.update(doc(db, "deudas", form.deudaId), {
						obligacionId: obligationId,
						proximaFechaPago: dueDate,
						deudaTotal: sameDebt
							? Number(existingObligation.deudaTotal || targetDebt.monto || targetDebt.montoRestante)
							: Number(targetDebt.monto || targetDebt.montoRestante),
						cuotas: installmentAmounts.length,
						valorCuota: amount,
						valoresCuota: installmentAmounts,
						proximoPagoNumero: nextInstallmentNumber,
						ultimaActualizacion: serverTimestamp(),
					});
				}
				return localData;
			});
			setObligations((current) => {
				const next = current.map((item) => releasedGroupMembers.some((member) =>
					member.id === item.id
				) ? { ...item, grupoPagoId: undefined, grupoPagoNombre: undefined } : item)
					.filter((item) => item.id !== obligationId);
				next.push({
					...existingObligation,
					...updatedData,
					...(releasedGroupId
						? { grupoPagoId: undefined, grupoPagoNombre: undefined }
						: {}),
					id: obligationId,
				});
				return next.sort((first, second) =>
					String(first.fechaProximoPago).localeCompare(String(second.fechaProximoPago))
				);
			});
			setDebts((current) => current.map((debt) => {
				if (debt.id === oldDebtId && oldDebtId !== form.deudaId) {
					const unlinkedDebt = { ...debt };
					delete unlinkedDebt.obligacionId;
					return unlinkedDebt;
				}
				return debt.id === form.deudaId
					? {
						...debt,
						obligacionId: obligationId,
						proximaFechaPago: dueDate,
						deudaTotal: updatedData.deudaTotal,
						cuotas: updatedData.cuotas,
						valorCuota: updatedData.valorCuota,
						valoresCuota: updatedData.valoresCuota,
						proximoPagoNumero: updatedData.proximoPagoNumero || 1,
					}
					: debt;
			}));
			setEditingId("");
			showToast(editingId ? "Obligación actualizada" : "Obligación registrada", "success");
			setForm(initialForm());
		} catch (error) {
			console.error("Error guardando obligación:", error);
			const errorMessages = {
				OBLIGATION_UNAVAILABLE: "No se pudo actualizar la obligación",
				OBLIGATION_DEBT_UNAVAILABLE: "No se pudo acceder a la deuda seleccionada",
				OBLIGATION_DEBT_PAID: "Esta deuda ya está saldada",
				OBLIGATION_DEBT_LINKED: "Esta deuda ya está vinculada a otra obligación",
				OBLIGATION_PAYMENT_EXCEEDS_BALANCE: "El valor de la cuota no puede superar el saldo de la deuda",
			};
			showToast(errorMessages[error.message] || "No se pudo guardar la obligación", "error");
		} finally {
			setLoading(false);
		}
	};

	const editObligation = (obligation) => {
		const nextDueDate = obligation.fechaProximoPago || getLocalDateString();
		const frequency = obligation.frecuencia === "quincenal" ? "quincenal" : "mensual";
		const firstDate = frequency === "quincenal"
			? getDateForDay(nextDueDate, obligation.diaVencimiento || nextDueDate.slice(-2))
			: nextDueDate;
		const secondDate = frequency === "quincenal"
			? getDateForDay(nextDueDate, obligation.diaSegundoPago || Number(nextDueDate.slice(-2)) + 15)
			: "";
		setActiveView("obligations");
		setEditingIncomeId("");
		setStatementGeneratorOpen(false);
		setEditingId(obligation.id);
		setForm({
			nombre: obligation.nombre || "",
			valor: formatMoneyInput(String(Number(obligation.valor || 0))),
			cuentaId: obligation.cuentaId || "",
			frecuencia: frequency,
			deudaId: obligation.deudaId || "",
			fechaProximoPago: nextDueDate,
			fechaPrimerPago: firstDate,
			fechaSegundoPago: secondDate,
		});
	};

	const handleIncomeSubmit = async (event) => {
		event.preventDefault();
		const user = auth.currentUser;
		const account = accounts.find((item) => item.id === incomeForm.cuentaId);
		const amount = Number(incomeForm.valor.replace(/\./g, ""));
		const name = incomeForm.nombre.trim().toUpperCase();
		const nextDueDate = incomeForm.frecuencia === "quincenal"
			? incomeForm.fechaPrimerPago
			: incomeForm.fechaProximoPago;
		const secondPaymentDate = incomeForm.fechaSegundoPago;
		const firstDueDay = Number(nextDueDate.slice(-2));
		const secondDueDay = incomeForm.frecuencia === "quincenal"
			? Number(secondPaymentDate.slice(-2))
			: null;

		if (!user) {
			showToast("Necesitas iniciar sesión", "error");
			return;
		}
		if (!account || account.tipoCuenta === "credito") {
			showToast("Selecciona una cuenta válida para recibir el ingreso", "error");
			return;
		}
		const savingsAccount = accounts.find((item) => item.id === incomeForm.cuentaAhorroId);
		const savingsPercent = Number(incomeForm.porcentajeAhorro);
		if (incomeForm.cuentaAhorroId && (
			!savingsAccount ||
			savingsAccount.tipoCuenta !== "ahorros" ||
			savingsAccount.id === account.id ||
			!Number.isInteger(savingsPercent) ||
			savingsPercent < 1 ||
			savingsPercent > 99
		)) {
			showToast("Configura una cuenta de ahorros distinta y un porcentaje entre 1% y 99%", "error");
			return;
		}
		if (!name || !Number.isSafeInteger(amount) || amount <= 0 || !nextDueDate) {
			showToast("Completa los datos del ingreso recurrente", "error");
			return;
		}
		if (incomeForm.frecuencia === "quincenal") {
			const firstDay = Number(nextDueDate.slice(-2));
			const secondDay = Number(secondPaymentDate.slice(-2));
			if (!secondPaymentDate || nextDueDate.slice(0, 7) !== secondPaymentDate.slice(0, 7) || firstDay >= secondDay) {
				showToast("Selecciona dos fechas del mismo mes; la segunda debe ser posterior a la primera", "error");
				return;
			}
		}

		setLoading(true);
		try {
			const incomeData = {
				nombre: name,
				valor: amount,
				cuentaId: account.id,
				cuentaBanco: account.banco || "",
				cuentaNombre: account.nombre || "",
				cuentaAhorroId: incomeForm.cuentaAhorroId || "",
				porcentajeAhorro: incomeForm.cuentaAhorroId ? savingsPercent : 0,
				frecuencia: incomeForm.frecuencia,
				fechaProximoPago: nextDueDate,
				diaVencimiento: firstDueDay,
				diaSegundoPago: secondDueDay,
				proximoPagoNumero: 1,
				ultimaActualizacion: serverTimestamp(),
			};
			if (editingIncomeId) {
				const existingIncome = recurringIncomes.find((item) => item.id === editingIncomeId);
				const sameSchedule = existingIncome &&
					(existingIncome.frecuencia || "mensual") === incomeForm.frecuencia &&
					Number(existingIncome.diaVencimiento) === firstDueDay &&
					Number(existingIncome.diaSegundoPago || 0) === Number(secondDueDay || 0);
				const updatedIncomeData = sameSchedule
					? {
						...incomeData,
						fechaProximoPago: existingIncome.fechaProximoPago,
						proximoPagoNumero: existingIncome.proximoPagoNumero || 1,
					}
					: incomeData;
				await updateDoc(doc(db, "ingresosRecurrentes", editingIncomeId), updatedIncomeData);
				setRecurringIncomes((current) => current.map((item) =>
					item.id === editingIncomeId ? { ...item, ...updatedIncomeData } : item
				).sort((a, b) => String(a.fechaProximoPago).localeCompare(String(b.fechaProximoPago))));
				setEditingIncomeId("");
				showToast("Ingreso recurrente actualizado", "success");
			} else {
				const createdIncomeData = {
					...incomeData,
					usuarioId: user.uid,
					activa: true,
					fechaCreacion: serverTimestamp(),
				};
				const incomeRef = await addDoc(collection(db, "ingresosRecurrentes"), createdIncomeData);
				setRecurringIncomes((current) => [...current, { id: incomeRef.id, ...createdIncomeData }]
					.sort((a, b) => String(a.fechaProximoPago).localeCompare(String(b.fechaProximoPago))));
				showToast("Ingreso recurrente registrado", "success");
			}
			setIncomeForm(initialIncomeForm());
		} catch (error) {
			console.error("Error guardando ingreso recurrente:", error);
			showToast("No se pudo guardar el ingreso recurrente", "error");
		} finally {
			setLoading(false);
		}
	};

	const editRecurringIncome = (income) => {
		const nextDueDate = income.fechaProximoPago || getLocalDateString();
		const frequency = income.frecuencia === "quincenal" ? "quincenal" : "mensual";
		setActiveView("incomes");
		setEditingId("");
		setStatementGeneratorOpen(false);
		setEditingIncomeId(income.id);
		setIncomeForm({
			nombre: income.nombre || "",
			valor: formatMoneyInput(String(Number(income.valor || 0))),
			cuentaId: income.cuentaId || "",
			cuentaAhorroId: income.cuentaAhorroId || "",
			porcentajeAhorro: String(income.porcentajeAhorro || 50),
			frecuencia: frequency,
			fechaProximoPago: nextDueDate,
			fechaPrimerPago: Number(income.proximoPagoNumero || 1) === 2
				? getDateForDay(nextDueDate, income.diaVencimiento)
				: nextDueDate,
			fechaSegundoPago: getDateForDay(nextDueDate, income.diaSegundoPago || income.diaVencimiento),
		});
	};

	const closeIncomeEditor = () => {
		setEditingIncomeId("");
		setIncomeForm(initialIncomeForm());
	};

	const toggleRecurringIncome = async (income) => {
		setLoading(true);
		try {
			await updateDoc(doc(db, "ingresosRecurrentes", income.id), { activa: !income.activa });
			setRecurringIncomes((current) => current.map((item) => item.id === income.id
				? { ...item, activa: !item.activa }
				: item));
			showToast(income.activa ? "Ingreso recurrente pausado" : "Ingreso recurrente reactivado", "success");
		} catch (error) {
			console.error("Error actualizando ingreso recurrente:", error);
			showToast("No se pudo actualizar el ingreso recurrente", "error");
		} finally {
			setLoading(false);
		}
	};

	const toggleActive = async (obligation) => {
		const user = auth.currentUser;
		if (!user) {
			showToast("Necesitas iniciar sesión", "error");
			return;
		}
		setLoading(true);
		try {
			const obligationRef = doc(db, "obligaciones", obligation.id);
			const result = await runTransaction(db, async (transaction) => {
				const obligationSnapshot = await transaction.get(obligationRef);
				if (!obligationSnapshot.exists() || obligationSnapshot.data().usuarioId !== user.uid) {
					throw new Error("OBLIGATION_UNAVAILABLE");
				}
				const currentObligation = obligationSnapshot.data();
				const nextActive = !currentObligation.activa;
				if (nextActive && currentObligation.deudaId) {
					const debtSnapshot = await transaction.get(doc(db, "deudas", currentObligation.deudaId));
					if (!debtSnapshot.exists() || debtSnapshot.data().usuarioId !== user.uid ||
						Number(debtSnapshot.data().montoRestante ?? debtSnapshot.data().monto ?? 0) <= 0) {
						throw new Error("DEBT_ALREADY_PAID");
					}
				}
				const groupMembers = currentObligation.grupoPagoId
					? obligations.filter((item) =>
						item.grupoPagoId === currentObligation.grupoPagoId && item.id !== obligation.id
					)
					: [];
				const groupSnapshots = await Promise.all(groupMembers.map((member) =>
					transaction.get(doc(db, "obligaciones", member.id))
				));
				groupSnapshots.forEach((snapshot, index) => {
					if (!snapshot.exists() || snapshot.data().usuarioId !== user.uid) {
						throw new Error("OBLIGATION_GROUP_UNAVAILABLE");
					}
				});
				transaction.update(obligationRef, {
					activa: nextActive,
					...(currentObligation.grupoPagoId ? {
						grupoPagoId: deleteField(),
						grupoPagoNombre: deleteField(),
					} : {}),
				});
				groupSnapshots.forEach((snapshot, index) => {
					if (snapshot.data().grupoPagoId === currentObligation.grupoPagoId) {
						transaction.update(doc(db, "obligaciones", groupMembers[index].id), {
							grupoPagoId: deleteField(),
							grupoPagoNombre: deleteField(),
							ultimaActualizacion: serverTimestamp(),
						});
					}
				});
				return {
					active: nextActive,
					groupId: currentObligation.grupoPagoId || "",
				};
			});
			setObligations((current) => current.map((item) => item.id === obligation.id
				? { ...item, activa: result.active, grupoPagoId: undefined, grupoPagoNombre: undefined }
				: result.groupId && item.grupoPagoId === result.groupId
					? { ...item, grupoPagoId: undefined, grupoPagoNombre: undefined }
					: item));
			showToast(result.active ? "Obligación reactivada" : "Obligación pausada", "success");
		} catch (error) {
			console.error("Error actualizando obligación:", error);
			showToast(error.message === "DEBT_ALREADY_PAID"
				? "No puedes reactivar una obligación cuya deuda ya está saldada"
				: "No se pudo actualizar la obligación", error.message === "DEBT_ALREADY_PAID" ? "info" : "error");
		} finally {
			setLoading(false);
		}
	};

	const deleteObligation = async (obligation) => {
		const isCardStatement = obligation.tipo === "pago_tarjeta";
		const confirmation = isCardStatement
			? `¿Eliminar el extracto de "${obligation.nombre}"? No se borrarán los movimientos y podrás volver a generarlo desde ellos.`
			: `¿Seguro que deseas eliminar la obligación "${obligation.nombre}"?`;
		if (!window.confirm(confirmation)) return;

		setLoading(true);
		try {
			if (isCardStatement) {
				await deleteDoc(doc(db, "obligaciones", obligation.id));
			} else {
				const batch = writeBatch(db);
				batch.delete(doc(db, "obligaciones", obligation.id));
				if (obligation.grupoPagoId) {
					obligations
						.filter((item) => item.grupoPagoId === obligation.grupoPagoId && item.id !== obligation.id)
						.forEach((member) => {
							batch.update(doc(db, "obligaciones", member.id), {
								grupoPagoId: deleteField(),
								grupoPagoNombre: deleteField(),
								ultimaActualizacion: serverTimestamp(),
							});
						});
				}
				if (obligation.deudaId) {
					batch.update(doc(db, "deudas", obligation.deudaId), {
						obligacionId: deleteField(),
						ultimaActualizacion: serverTimestamp(),
					});
				}
				await batch.commit();
			}
			setObligations((current) => current
				.filter((item) => item.id !== obligation.id)
				.map((item) => item.grupoPagoId === obligation.grupoPagoId && obligation.grupoPagoId
					? { ...item, grupoPagoId: undefined, grupoPagoNombre: undefined }
					: item));
			showToast(isCardStatement ? "Extracto de tarjeta eliminado" : "Obligación eliminada", "success");
		} catch (error) {
			console.error("Error eliminando obligación:", error);
			showToast("No se pudo eliminar la obligación", "error");
		} finally {
			setLoading(false);
		}
	};

	const deleteRecurringIncome = async (income) => {
		if (!window.confirm(`¿Seguro que deseas eliminar el ingreso recurrente "${income.nombre}"?`)) return;

		setLoading(true);
		try {
			await deleteDoc(doc(db, "ingresosRecurrentes", income.id));
			setRecurringIncomes((current) => current.filter((item) => item.id !== income.id));
			showToast("Ingreso recurrente eliminado", "success");
		} catch (error) {
			console.error("Error eliminando ingreso recurrente:", error);
			showToast("No se pudo eliminar el ingreso recurrente", "error");
		} finally {
			setLoading(false);
		}
	};

	const saveQuickIncome = async (event) => {
		event.preventDefault();
		const user = auth.currentUser;
		const name = quickIncomeForm.nombre.trim().toUpperCase();
		const mainAccount = accounts.find((account) => account.id === quickIncomeForm.cuentaId);
		const destinationAccount = accounts.find((account) => account.id === quickIncomeForm.cuentaDestinoId);
		const mainPercent = Number(quickIncomeForm.porcentajeCuenta);
		if (!user) {
			showToast("Necesitas iniciar sesión", "error");
			return;
		}
		if (!name || !mainAccount || mainAccount.tipoCuenta === "credito") {
			showToast("Indica un motivo y una cuenta receptora válida", "error");
			return;
		}
		if (quickIncomeForm.cuentaDestinoId && (
			!destinationAccount ||
			destinationAccount.tipoCuenta === "credito" ||
			destinationAccount.id === mainAccount.id ||
			!Number.isInteger(mainPercent) ||
			mainPercent < 1 ||
			mainPercent > 99
		)) {
			showToast("Selecciona otra cuenta y define un porcentaje entre 1% y 99%", "error");
			return;
		}

		const quickIncomeData = {
			usuarioId: user.uid,
			nombre: name,
			cuentaId: mainAccount.id,
			cuentaDestinoId: quickIncomeForm.cuentaDestinoId || "",
			porcentajeCuenta: quickIncomeForm.cuentaDestinoId ? mainPercent : 100,
			ultimaActualizacion: serverTimestamp(),
		};
		setLoading(true);
		try {
			if (editingQuickIncomeId) {
				await updateDoc(doc(db, "ingresosRapidos", editingQuickIncomeId), quickIncomeData);
				setQuickIncomes((current) => current.map((item) =>
					item.id === editingQuickIncomeId ? { ...item, ...quickIncomeData } : item
				).sort((a, b) => String(a.nombre).localeCompare(String(b.nombre), "es")));
				showToast("Ingreso rápido actualizado", "success");
			} else {
				const createdData = {
					...quickIncomeData,
					activa: true,
					fechaCreacion: serverTimestamp(),
				};
				const quickIncomeRef = await addDoc(collection(db, "ingresosRapidos"), createdData);
				setQuickIncomes((current) => [...current, { id: quickIncomeRef.id, ...createdData }]
					.sort((a, b) => String(a.nombre).localeCompare(String(b.nombre), "es")));
				showToast("Ingreso rápido creado", "success");
			}
			setQuickIncomeForm(initialQuickIncomeForm());
			setEditingQuickIncomeId("");
		} catch (error) {
			console.error("Error guardando ingreso rápido:", error);
			showToast("No se pudo guardar el ingreso rápido", "error");
		} finally {
			setLoading(false);
		}
	};

	const editQuickIncome = (income) => {
		setEditingQuickIncomeId(income.id);
		setQuickIncomeForm({
			nombre: income.nombre || "",
			cuentaId: income.cuentaId || "",
			cuentaDestinoId: income.cuentaDestinoId || "",
			porcentajeCuenta: String(income.porcentajeCuenta ?? 50),
		});
	};

	const deleteQuickIncome = async (income) => {
		if (!window.confirm(`¿Eliminar el ingreso rápido "${income.nombre}"?`)) return;
		setLoading(true);
		try {
			await deleteDoc(doc(db, "ingresosRapidos", income.id));
			setQuickIncomes((current) => current.filter((item) => item.id !== income.id));
			if (editingQuickIncomeId === income.id) {
				setEditingQuickIncomeId("");
				setQuickIncomeForm(initialQuickIncomeForm());
			}
			showToast("Ingreso rápido eliminado", "success");
		} catch (error) {
			console.error("Error eliminando ingreso rápido:", error);
			showToast("No se pudo eliminar el ingreso rápido", "error");
		} finally {
			setLoading(false);
		}
	};

	const uniqueObligations = getUniqueDebtObligations(obligations);
	const obligationGroups = [...new Set(obligations
		.map((obligation) => obligation.grupoPagoId)
		.filter(Boolean))]
		.map((id) => {
			const members = obligations.filter((obligation) => obligation.grupoPagoId === id);
			return {
				id,
				name: members[0]?.grupoPagoNombre || "Factura agrupada",
				members,
			};
		});
	const groupableObligations = uniqueObligations.filter((obligation) =>
		obligation.activa &&
		!obligation.anulada &&
		obligation.tipo !== "pago_tarjeta" &&
		!obligation.deudaId &&
		(obligation.frecuencia || "mensual") === "mensual"
	);
	const collapseObligationGroups = (items) => {
		const result = [];
		const renderedGroupIds = new Set();
		items.forEach((obligation) => {
			if (!obligation.grupoPagoId) {
				result.push(obligation);
				return;
			}
			if (renderedGroupIds.has(obligation.grupoPagoId)) return;
			renderedGroupIds.add(obligation.grupoPagoId);
			const members = items.filter((item) =>
				item.grupoPagoId === obligation.grupoPagoId
			);
			if (members.length < 2) {
				result.push(obligation);
				return;
			}
			const accountNames = [...new Set(members.map((item) => item.cuentaNombre).filter(Boolean))];
			const amount = members.reduce((total, item) => total + Number(item.valor || 0), 0);
			result.push({
				...obligation,
				id: obligation.grupoPagoId,
				nombre: obligation.grupoPagoNombre || "Factura agrupada",
				valor: amount,
				plannedAmount: members.reduce(
					(total, item) => total + Number(item.plannedAmount ?? item.valor ?? 0),
					0
				),
				shortfall: members.reduce((total, item) => total + Number(item.shortfall || 0), 0),
				planId: obligation.planId
					? `${obligation.grupoPagoId}-${obligation.fechaProximoPago}`
					: undefined,
				cuentaNombre: accountNames.length > 1 ? "Varias cuentas" : accountNames[0] || "",
				miembrosGrupo: members,
			});
		});
		return result;
	};
	const selectedGroupTotal = groupableObligations
		.filter((obligation) => groupMemberIds.includes(obligation.id))
		.reduce((total, obligation) => total + Number(obligation.valor || 0), 0);
	const activeRegularObligations = sortObligationsByAmount(uniqueObligations.filter((obligation) =>
		obligation.tipo !== "pago_tarjeta" && obligation.activa
	));
	const activeCardStatements = sortObligationsByAmount(getNextCardStatements(uniqueObligations));
	const pausedObligations = sortObligationsByAmount(uniqueObligations.filter((obligation) =>
		obligation.tipo !== "pago_tarjeta" && !obligation.activa
	));
	const paidCardStatements = sortObligationsByAmount(uniqueObligations.filter((obligation) =>
		obligation.tipo === "pago_tarjeta" && !obligation.activa
	));
	const incomePlan = getObligationIncomePlan(
		uniqueObligations,
		recurringIncomes,
		getLocalDateString(),
		compensateIncomeSurplus
	);
	const monthlyCommitment = getMonthlyCommitmentSummary(
		collapseObligationGroups([...activeRegularObligations, ...activeCardStatements]),
		recurringIncomes
	);

	const selectObligationGroup = (groupId) => {
		setEditingGroupId(groupId);
		if (!groupId) {
			setGroupName("");
			setGroupDueDate(getLocalDateString());
			setGroupMemberIds([]);
			return;
		}
		const group = obligationGroups.find((item) => item.id === groupId);
		setGroupName(group?.name || "");
		setGroupDueDate(group?.members[0]?.fechaProximoPago || getLocalDateString());
		setGroupMemberIds(group?.members.map((item) => item.id) || []);
	};

	const toggleGroupMember = (obligationId) => {
		setGroupMemberIds((current) => current.includes(obligationId)
			? current.filter((id) => id !== obligationId)
			: [...current, obligationId]);
	};

	const saveObligationGroup = async (event) => {
		event.preventDefault();
		const user = auth.currentUser;
		const normalizedName = groupName.trim().toUpperCase();
		const uniqueMemberIds = [...new Set(groupMemberIds)];
		if (!user) {
			showToast("Necesitas iniciar sesión", "error");
			return;
		}
		if (!normalizedName || !groupDueDate || uniqueMemberIds.length < 2) {
			showToast("Asigna un nombre, una fecha y selecciona al menos dos obligaciones", "error");
			return;
		}

		const targetGroupId = editingGroupId || doc(collection(db, "obligaciones")).id;
		const previousMembers = editingGroupId
			? obligations.filter((item) => item.grupoPagoId === editingGroupId)
			: [];
		const affectedIds = [...new Set([
			...previousMembers.map((item) => item.id),
			...uniqueMemberIds,
		])];
		const dueDay = Number(groupDueDate.slice(-2));
		setLoading(true);
		try {
			const updatedMembers = await runTransaction(db, async (transaction) => {
				const snapshots = await Promise.all(affectedIds.map((id) =>
					transaction.get(doc(db, "obligaciones", id))
				));
				const dataById = new Map(affectedIds.map((id, index) => [
					id,
					snapshots[index]?.exists() ? snapshots[index].data() : null,
				]));
				uniqueMemberIds.forEach((id) => {
					const obligation = dataById.get(id);
					if (
						!obligation ||
						obligation.usuarioId !== user.uid ||
						!obligation.activa ||
						obligation.anulada ||
						obligation.tipo === "pago_tarjeta" ||
						obligation.deudaId ||
						(obligation.frecuencia || "mensual") !== "mensual" ||
						(obligation.grupoPagoId && obligation.grupoPagoId !== targetGroupId)
					) {
						throw new Error("OBLIGATION_GROUP_MEMBER_UNAVAILABLE");
					}
				});

				previousMembers.forEach((member) => {
					if (!uniqueMemberIds.includes(member.id)) {
						transaction.update(doc(db, "obligaciones", member.id), {
							grupoPagoId: deleteField(),
							grupoPagoNombre: deleteField(),
							ultimaActualizacion: serverTimestamp(),
						});
					}
				});
				uniqueMemberIds.forEach((id) => {
					transaction.update(doc(db, "obligaciones", id), {
						grupoPagoId: targetGroupId,
						grupoPagoNombre: normalizedName,
						fechaProximoPago: groupDueDate,
						diaVencimiento: dueDay,
						diaSegundoPago: deleteField(),
						proximoPagoNumero: 1,
						ultimaActualizacion: serverTimestamp(),
					});
				});
				return uniqueMemberIds.map((id) => ({
					...dataById.get(id),
					id,
					grupoPagoId: targetGroupId,
					grupoPagoNombre: normalizedName,
					fechaProximoPago: groupDueDate,
					diaVencimiento: dueDay,
					diaSegundoPago: undefined,
					proximoPagoNumero: 1,
				}));
			});

			setObligations((current) => current.map((item) => {
				const updatedMember = updatedMembers.find((member) => member.id === item.id);
				if (updatedMember) return updatedMember;
				if (previousMembers.some((member) => member.id === item.id)) {
					return { ...item, grupoPagoId: undefined, grupoPagoNombre: undefined };
				}
				return item;
			}).sort((first, second) =>
				String(first.fechaProximoPago).localeCompare(String(second.fechaProximoPago))
			));
			setEditingGroupId(targetGroupId);
			setGroupMemberIds(uniqueMemberIds);
			setGroupName(normalizedName);
			showToast("Factura agrupada y fecha de pago actualizada", "success");
		} catch (error) {
			console.error("Error agrupando obligaciones:", error);
			showToast(error.message === "OBLIGATION_GROUP_MEMBER_UNAVAILABLE"
				? "Una obligación ya no está disponible para agrupar"
				: "No se pudo guardar la factura agrupada", "error");
		} finally {
			setLoading(false);
		}
	};

	const removeObligationGroup = async () => {
		if (!editingGroupId) return;
		const user = auth.currentUser;
		if (!user) {
			showToast("Necesitas iniciar sesión", "error");
			return;
		}
		const members = obligations.filter((item) => item.grupoPagoId === editingGroupId);
		setLoading(true);
		try {
			await runTransaction(db, async (transaction) => {
				const snapshots = await Promise.all(members.map((item) =>
					transaction.get(doc(db, "obligaciones", item.id))
				));
				snapshots.forEach((snapshot, index) => {
					if (!snapshot.exists() || snapshot.data().usuarioId !== user.uid) {
						throw new Error("OBLIGATION_GROUP_UNAVAILABLE");
					}
					if (snapshot.data().grupoPagoId === editingGroupId) {
						transaction.update(doc(db, "obligaciones", members[index].id), {
							grupoPagoId: deleteField(),
							grupoPagoNombre: deleteField(),
							ultimaActualizacion: serverTimestamp(),
						});
					}
				});
			});
			setObligations((current) => current.map((item) => item.grupoPagoId === editingGroupId
				? { ...item, grupoPagoId: undefined, grupoPagoNombre: undefined }
				: item));
			selectObligationGroup("");
			showToast("Factura desagrupada; las obligaciones conservan su fecha actual", "success");
		} catch (error) {
			console.error("Error desagrupando obligaciones:", error);
			showToast("No se pudo desagrupar la factura", "error");
		} finally {
			setLoading(false);
		}
	};

	const renderObligationRows = (items) => collapseObligationGroups(items).map((obligation) => (
		(() => {
			const debtTotal = obligation.deudaId ? getDebtTotalAmount(obligation) : 0;
			const debtRemaining = obligation.deudaId
				? Math.max(0, Number(obligation.deudaRestante ?? debtTotal))
				: 0;
			const installmentCount = Math.max(
				0,
				Math.floor(Number(obligation.cuotas || obligation.valoresCuota?.length || 0)) || 0
			);
			const paidInstallments = obligation.deudaPagada
				? installmentCount
				: Math.min(installmentCount, Math.max(0, Number(obligation.proximoPagoNumero || 1) - 1));
			const displayedAmount = obligation.tipo === "pago_tarjeta" && !obligation.activa
				? Number(obligation.montoPagadoReal ?? obligation.valor ?? 0)
				: obligation.deudaId
					? Number(obligation.valor || 0)
					: getObligationAmount(obligation);
			return (
				<article
					className={`obligacion-row${obligation.activa ? "" : " obligacion-row--paused"}`}
					key={obligation.id}
				>
					<div className="obligacion-row__details">
						<strong>{obligation.nombre}</strong>
						<span>
							${displayedAmount.toLocaleString("es-CO")}
							{obligation.deudaId
								? installmentCount > 0
									? ` por cuota · Cuota ${obligation.proximoPagoNumero || 1} de ${installmentCount}`
									: " por pago programado"
								: obligation.tipo === "pago_tarjeta"
									? ` ${obligation.activa ? "estimado pendiente" : "pagado realmente"} · Corte ${formatObligationDate(obligation.fechaCorte)}`
									: ""}
							{" · "}{formatObligationSchedule(obligation)} · {obligation.cuentaNombre}
						</span>
						{obligation.tipo === "pago_tarjeta" && !obligation.activa && (
							<span>Estimado del extracto: ${Number(obligation.valor || 0).toLocaleString("es-CO")}</span>
						)}
						{obligation.miembrosGrupo && (
							<span>
								Incluye: {obligation.miembrosGrupo.map((member) =>
									`${member.nombre} $${Number(member.valor || 0).toLocaleString("es-CO")}`
								).join(" · ")}
							</span>
						)}
						{obligation.deudaId && (
							<div className="obligacion-debt-progress">
								{installmentCount > 0 && (
									<div
										className="obligacion-debt-progress__installments"
										role="progressbar"
										aria-label={`Cuotas pagadas de ${obligation.nombre}`}
										aria-valuemin="0"
										aria-valuemax={installmentCount}
										aria-valuenow={paidInstallments}
									>
										{Array.from({ length: installmentCount }, (_, index) => (
											<span
												key={index}
												className={index < paidInstallments
													? "obligacion-debt-progress__slot obligacion-debt-progress__slot--paid"
													: "obligacion-debt-progress__slot"}
											/>
										))}
									</div>
								)}
								<span>
									{installmentCount > 0
										? `Cuotas pagadas ${paidInstallments} de ${installmentCount}`
										: "Pago programado"}
									{" · "}Pagado ${Math.max(0, debtTotal - debtRemaining).toLocaleString("es-CO")} de ${debtTotal.toLocaleString("es-CO")}
									{" · "}Restante ${debtRemaining.toLocaleString("es-CO")}
								</span>
							</div>
						)}
						{obligation.fechaUltimoPeriodoPagado && (
							<span>Periodo cubierto: {formatObligationDate(obligation.fechaUltimoPeriodoPagado)}</span>
						)}
						{obligation.tipo === "pago_tarjeta" &&
							Array.isArray(obligation.cuotasCompra) &&
							obligation.cuotasCompra.length > 0 && (
								<div className="obligacion-row__statement-installments">
									<strong>Cuotas financiadas incluidas en el extracto</strong>
									{obligation.cuotasCompra.map((installment) => {
										const linkedDebt = debts.find((debt) =>
											debt.id === installment.deudaId
										);
										const linkedObligation = obligations.find((item) =>
											item.id === installment.obligacionId
										);
										return (
											<span key={`${installment.deudaId}-${installment.numero}`}>
												{linkedDebt?.nombre || linkedObligation?.nombre || "Compra financiada"}
												{" · "}cuota {installment.numero}
												{installment.cuotas ? ` de ${installment.cuotas}` : ""}
												{" · "}
												{installment.pagada
													? "Pagada con este extracto"
													: "Incluida en este extracto"}
											</span>
										);
									})}
								</div>
							)}
						<span>
							{obligation.deudaPagada
								? "Deuda saldada"
								: obligation.activa
									? "Próximo vencimiento"
									: obligation.tipo === "pago_tarjeta" ? "Extracto pagado" : "Pausada"}
							{!obligation.deudaPagada && `: ${formatObligationDate(obligation.fechaProximoPago)}`}
						</span>
					</div>
					{obligation.miembrosGrupo ? (
						<button
							type="button"
							onClick={() => {
								selectObligationGroup(obligation.grupoPagoId);
								document.getElementById("obligaciones-bundle-form")
									?.scrollIntoView({ behavior: "smooth", block: "center" });
							}}
							disabled={loading}
						>
							Editar factura
						</button>
					) : obligation.tipo !== "pago_tarjeta" && (
						<>
							<button
								type="button"
								onClick={() => toggleActive(obligation)}
								disabled={loading || obligation.deudaPagada}
							>
								{obligation.deudaPagada ? "Saldada" : obligation.activa ? "Pausar" : "Reactivar"}
							</button>
							<button type="button" onClick={() => editObligation(obligation)} disabled={loading}>
								Editar
							</button>
							<button
								className="obligacion-row__delete"
								type="button"
								onClick={() => deleteObligation(obligation)}
								disabled={loading}
							>
								Eliminar
							</button>
						</>
					)}
					{!obligation.miembrosGrupo && obligation.tipo === "pago_tarjeta" && (
						<button
							className="obligacion-row__delete"
							type="button"
							onClick={() => deleteObligation(obligation)}
							disabled={loading}
						>
							Eliminar extracto
						</button>
					)}
				</article>
			);
		})()
	));

	const renderObligationSection = (title, items, emptyMessage, id, defaultOpen = false) => (
		<details className="obligaciones-group" open={defaultOpen}>
			<summary className="obligaciones-list__heading">
				<h3 id={id}>{title}</h3>
				<span>{items.length}</span>
			</summary>
			<div className="obligaciones-group__content">
				{items.length === 0
					? <p className="obligaciones-empty">{emptyMessage}</p>
					: renderObligationRows(items)}
			</div>
		</details>
	);

	const closeObligationEditor = () => {
		setEditingId("");
		setForm(initialForm());
	};

	const renderObligationFormFields = () => (
		<>
			<label>
				<span>Nombre</span>
				<input required value={form.nombre} onChange={(event) => setForm((current) => ({ ...current, nombre: event.target.value.toUpperCase() }))} placeholder="Arriendo" />
			</label>
			<label>
				<span>{form.deudaId ? "Valor de la cuota" : "Valor del pago"}</span>
				<input required type="text" inputMode="numeric" pattern="[0-9.]+" value={form.valor} onChange={(event) => setForm((current) => ({ ...current, valor: formatMoneyInput(event.target.value) }))} placeholder="500.000" />
			</label>
			<label>
				<span>Relacionar con una deuda (opcional)</span>
				<select value={form.deudaId} onChange={(event) => {
					const debtId = event.target.value;
					const debt = debts.find((item) => item.id === debtId);
					setForm((current) => ({
						...current,
						deudaId: debtId,
						...(debt && !current.nombre.trim()
							? { nombre: debt.nombre || "" }
							: {}),
					}));
				}}>
					<option value="">No vincular · gasto recurrente</option>
					{debts
						.filter((debt) => {
							const balance = Number(debt.montoRestante ?? debt.monto ?? 0);
							return balance > 0 &&
								!debt.pagada &&
								(!debt.obligacionId || debt.obligacionId === editingId);
						})
						.map((debt) => (
							<option key={debt.id} value={debt.id}>
								{debt.nombre} · saldo ${Number(debt.montoRestante ?? debt.monto ?? 0).toLocaleString("es-CO")}
							</option>
						))}
				</select>
				{form.deudaId && (
					<p className="obligaciones-hint">
						El plan repetirá esta cuota hasta cubrir el saldo. Registra cada pago desde Deudas para mantener el saldo actualizado.
					</p>
				)}
			</label>
			<label>
				<span>Cuenta para pagar</span>
				<select required value={form.cuentaId} onChange={(event) => setForm((current) => ({ ...current, cuentaId: event.target.value }))}>
					<option value="">Selecciona una cuenta</option>
					{accounts.filter((account) => (account.tipoCuenta || "gastos") !== "credito").map((account) => (
						<option key={account.id} value={account.id}>{account.banco} · {account.nombre}</option>
					))}
				</select>
			</label>
			<label>
				<span>Frecuencia</span>
				<select value={form.frecuencia} onChange={(event) => setForm((current) => ({ ...current, frecuencia: event.target.value }))}>
					<option value="mensual">Mensual</option>
					<option value="quincenal">Quincenal (cada 15 días)</option>
				</select>
			</label>
			{form.frecuencia === "quincenal" ? (
				<>
					<label>
						<span>Fecha del primer pago</span>
						<input required type="date" value={form.fechaPrimerPago} onChange={(event) => setForm((current) => ({ ...current, fechaPrimerPago: event.target.value }))} />
					</label>
					<label>
						<span>Fecha del segundo pago</span>
						<input required type="date" value={form.fechaSegundoPago} onChange={(event) => setForm((current) => ({ ...current, fechaSegundoPago: event.target.value }))} />
					</label>
				</>
			) : (
				<label>
					<span>Próximo vencimiento</span>
					<input required type="date" value={form.fechaProximoPago} onChange={(event) => setForm((current) => ({ ...current, fechaProximoPago: event.target.value }))} />
				</label>
			)}
			<div className="obligaciones-form__actions">
				<button className="obligaciones-submit" type="submit" disabled={loading || accounts.filter((account) => (account.tipoCuenta || "gastos") !== "credito").length === 0}>
					{editingId ? "Guardar cambios" : "Registrar obligación"}
				</button>
				{editingId && (
					<button className="obligaciones-cancel" type="button" onClick={closeObligationEditor} disabled={loading}>
						Cancelar
					</button>
				)}
			</div>
			{accounts.filter((account) => (account.tipoCuenta || "gastos") !== "credito").length === 0 && (
				<div className="obligaciones-account-empty">
					<p className="obligaciones-hint">Primero crea una cuenta de gastos o ahorros para pagar obligaciones.</p>
					{onOpenCuentas && (
						<button className="obligaciones-cancel" type="button" onClick={onOpenCuentas}>
							Crear cuenta
						</button>
					)}
				</div>
			)}
		</>
	);

	const renderIncomeFields = () => (
		<>
			<label>
				<span>Concepto del ingreso</span>
				<input required value={incomeForm.nombre} onChange={(event) => setIncomeForm((current) => ({ ...current, nombre: event.target.value.toUpperCase() }))} placeholder="Nómina" />
			</label>
			<label>
				<span>Valor esperado</span>
				<input required type="text" inputMode="numeric" pattern="[0-9.]+" value={incomeForm.valor} onChange={(event) => setIncomeForm((current) => ({ ...current, valor: formatMoneyInput(event.target.value) }))} placeholder="2.500.000" />
			</label>
			<label>
				<span>Cuenta donde recibir</span>
				<select required value={incomeForm.cuentaId} onChange={(event) => setIncomeForm((current) => ({
					...current,
					cuentaId: event.target.value,
					...(current.cuentaAhorroId === event.target.value ? { cuentaAhorroId: "" } : {}),
				}))}>
					<option value="">Selecciona una cuenta</option>
					{accounts.filter((account) => account.tipoCuenta !== "credito").map((account) => (
						<option key={account.id} value={account.id}>{account.banco} · {account.nombre}</option>
					))}
				</select>
			</label>
			<label>
				<span>Ahorrar parte del ingreso (opcional)</span>
				<select value={incomeForm.cuentaAhorroId} onChange={(event) => setIncomeForm((current) => ({ ...current, cuentaAhorroId: event.target.value }))}>
					<option value="">No separar a ahorros</option>
					{accounts.filter((account) => account.tipoCuenta === "ahorros" && account.id !== incomeForm.cuentaId).map((account) => (
						<option key={account.id} value={account.id}>{account.banco} · {account.nombre}</option>
					))}
				</select>
			</label>
			{incomeForm.cuentaAhorroId && (
				<label>
					<span>Porcentaje que va a ahorros</span>
					<input
						required
						type="number"
						min="1"
						max="99"
						step="1"
						value={incomeForm.porcentajeAhorro}
						onChange={(event) => setIncomeForm((current) => ({ ...current, porcentajeAhorro: event.target.value }))}
					/>
					<small>Al registrar el ingreso desde Inicio o Movimientos, esta parte se abonará automáticamente a ahorros.</small>
				</label>
			)}
			<label>
				<span>Frecuencia</span>
				<select value={incomeForm.frecuencia} onChange={(event) => setIncomeForm((current) => ({ ...current, frecuencia: event.target.value }))}>
					<option value="mensual">Mensual</option>
					<option value="quincenal">Quincenal</option>
				</select>
			</label>
			{incomeForm.frecuencia === "quincenal" ? (
				<>
					<label>
						<span>Fecha del primer ingreso</span>
						<input required type="date" value={incomeForm.fechaPrimerPago} onChange={(event) => setIncomeForm((current) => ({ ...current, fechaPrimerPago: event.target.value }))} />
					</label>
					<label>
						<span>Fecha del segundo ingreso</span>
						<input required type="date" value={incomeForm.fechaSegundoPago} onChange={(event) => setIncomeForm((current) => ({ ...current, fechaSegundoPago: event.target.value }))} />
					</label>
				</>
			) : (
				<label>
					<span>Próximo ingreso</span>
					<input required type="date" value={incomeForm.fechaProximoPago} onChange={(event) => setIncomeForm((current) => ({ ...current, fechaProximoPago: event.target.value }))} />
				</label>
			)}
			<div className="obligaciones-form__actions">
				<button className="obligaciones-submit" type="submit" disabled={loading || accounts.filter((account) => account.tipoCuenta !== "credito").length === 0}>
					{editingIncomeId ? "Guardar cambios" : "Registrar ingreso recurrente"}
				</button>
				{editingIncomeId && (
					<button className="obligaciones-cancel" type="button" onClick={closeIncomeEditor} disabled={loading}>
						Cancelar
					</button>
				)}
			</div>
		</>
	);

	const renderQuickIncomeFields = () => (
		<>
			<label>
				<span>Motivo del ingreso</span>
				<input
					required
					value={quickIncomeForm.nombre}
					onChange={(event) => setQuickIncomeForm((current) => ({
						...current,
						nombre: event.target.value.toUpperCase(),
					}))}
					placeholder="Nómina, ventas, renta..."
				/>
			</label>
			<label>
				<span>Cuenta que recibe el porcentaje</span>
				<select
					required
					value={quickIncomeForm.cuentaId}
					onChange={(event) => setQuickIncomeForm((current) => ({
						...current,
						cuentaId: event.target.value,
						...(current.cuentaDestinoId === event.target.value ? { cuentaDestinoId: "" } : {}),
					}))}
				>
					<option value="">Selecciona una cuenta</option>
					{accounts.filter((account) => account.tipoCuenta !== "credito").map((account) => (
						<option key={account.id} value={account.id}>{account.banco} · {account.nombre}</option>
					))}
				</select>
			</label>
			<label>
				<span>Cuenta que recibe el resto (opcional)</span>
				<select
					value={quickIncomeForm.cuentaDestinoId}
					onChange={(event) => setQuickIncomeForm((current) => ({
						...current,
						cuentaDestinoId: event.target.value,
					}))}
				>
					<option value="">Todo a la primera cuenta</option>
					{accounts.filter((account) =>
						account.tipoCuenta !== "credito" && account.id !== quickIncomeForm.cuentaId
					).map((account) => (
						<option key={account.id} value={account.id}>{account.banco} · {account.nombre}</option>
					))}
				</select>
			</label>
			{quickIncomeForm.cuentaDestinoId && (
				<label>
					<span>Porcentaje que va a la primera cuenta</span>
					<input
						required
						type="number"
						min="1"
						max="99"
						step="1"
						value={quickIncomeForm.porcentajeCuenta}
						onChange={(event) => setQuickIncomeForm((current) => ({
							...current,
							porcentajeCuenta: event.target.value,
						}))}
					/>
					<small>El porcentaje restante se abonará a la segunda cuenta.</small>
				</label>
			)}
			<div className="obligaciones-form__actions">
				<button
					className="obligaciones-submit"
					type="submit"
					disabled={loading || accounts.filter((account) => account.tipoCuenta !== "credito").length === 0}
				>
					{editingQuickIncomeId ? "Guardar ingreso rápido" : "Crear ingreso rápido"}
				</button>
				{editingQuickIncomeId && (
					<button
						className="obligaciones-cancel"
						type="button"
						onClick={() => {
							setEditingQuickIncomeId("");
							setQuickIncomeForm(initialQuickIncomeForm());
						}}
						disabled={loading}
					>
						Cancelar
					</button>
				)}
			</div>
		</>
	);

	if (!isOpen) return null;

	return (
		<div className="obligaciones-page">
			{loading && <Loading message="Actualizando pagos e ingresos recurrentes..." />}
			<main className="obligaciones-panel">
				<header className="obligaciones-header">
					<div>
						<span className="obligaciones-eyebrow">Pagos recurrentes</span>
						<h1>Pagos e ingresos recurrentes</h1>
						<p>Administra tus obligaciones y los ingresos que recibes cada mes.</p>
					</div>
					<button className="obligaciones-close" type="button" onClick={onClose}>Cerrar</button>
				</header>

				<div className="obligaciones-tabs" role="tablist" aria-label="Tipo de recurrencia">
					<button
						className={activeView === "obligations" ? "obligaciones-tab obligaciones-tab--active" : "obligaciones-tab"}
						type="button"
						role="tab"
						aria-selected={activeView === "obligations"}
						onClick={() => setActiveView("obligations")}
					>
						Obligaciones de pago <span>{collapseObligationGroups(uniqueObligations).length}</span>
					</button>
					<button
						className={activeView === "incomes" ? "obligaciones-tab obligaciones-tab--active" : "obligaciones-tab"}
						type="button"
						role="tab"
						aria-selected={activeView === "incomes"}
						onClick={() => setActiveView("incomes")}
					>
						Ingresos recurrentes <span>{recurringIncomes.length}</span>
					</button>
				</div>

				{activeView === "obligations" && (
					<>
						{!editingId && (
							<form className="obligaciones-form" onSubmit={handleSubmit}>
								{renderObligationFormFields()}
							</form>
						)}
						<div className="obligaciones-statement-tools">
							<button
								className="obligaciones-submit"
								type="button"
								onClick={openStatementGenerator}
								disabled={loading || creditAccounts.length === 0}
							>
								CREAR EXTRACTO DE TARJETA
							</button>
							{creditAccounts.length === 0 && (
								<p className="obligaciones-hint">No tienes tarjetas de crédito configuradas.</p>
							)}
						</div>
						<section className="obligaciones-list" aria-labelledby="obligaciones-list-title">
							<div className="obligaciones-list__heading obligaciones-list__heading--main">
								<h2 id="obligaciones-list-title">Tus obligaciones</h2>
								<span>{collapseObligationGroups(uniqueObligations).length} en total</span>
							</div>
							<form
								id="obligaciones-bundle-form"
								className="obligaciones-bundle"
								onSubmit={saveObligationGroup}
							>
								<div className="obligaciones-bundle__heading">
									<div>
										<h3>{editingGroupId ? "Editar factura agrupada" : "Crear factura agrupada"}</h3>
										<p>
											Une servicios mensuales, como internet y móvil, para pagarlos juntos en una fecha común.
											Se registrará un solo pago con el detalle de cada obligación.
										</p>
									</div>
									{obligationGroups.length > 0 && (
										<label>
											<span>Factura existente (opcional)</span>
											<select
												value={editingGroupId}
												disabled={loading}
												onChange={(event) => selectObligationGroup(event.target.value)}
											>
												<option value="">Crear una factura nueva</option>
												{obligationGroups.map((group) => (
													<option key={group.id} value={group.id}>{group.name}</option>
												))}
											</select>
										</label>
									)}
								</div>
								<div className="obligaciones-bundle__fields">
									<label>
										<span>Nombre de la factura</span>
										<input
											required
											value={groupName}
											disabled={loading}
											onChange={(event) => setGroupName(event.target.value)}
											placeholder="Ej. Internet y móvil"
										/>
									</label>
									<label>
										<span>¿Qué día vence la factura?</span>
										<input
											required
											type="date"
											value={groupDueDate}
											disabled={loading}
											onChange={(event) => setGroupDueDate(event.target.value)}
										/>
									</label>
								</div>
								<div className="obligaciones-bundle__selection-heading">
									<div>
										<strong>Selecciona las obligaciones que pertenecen a la factura</strong>
										<small>Solo puedes unir pagos mensuales activos que no estén vinculados a una deuda.</small>
									</div>
									<span aria-live="polite">
										{groupMemberIds.length} seleccionadas · Total ${selectedGroupTotal.toLocaleString("es-CO")}
									</span>
								</div>
								<div className="obligaciones-bundle__members" role="group" aria-label="Obligaciones para incluir en la factura">
									{groupableObligations.map((obligation) => {
										const belongsToOtherGroup = obligation.grupoPagoId &&
											obligation.grupoPagoId !== editingGroupId;
										const isSelected = groupMemberIds.includes(obligation.id);
										return (
											<label
												className={`obligaciones-bundle__member${isSelected ? " obligaciones-bundle__member--selected" : ""}${belongsToOtherGroup ? " obligaciones-bundle__member--disabled" : ""}`}
												key={obligation.id}
											>
												<input
													type="checkbox"
													checked={isSelected}
													disabled={loading || Boolean(belongsToOtherGroup)}
													onChange={() => toggleGroupMember(obligation.id)}
													aria-label={`Seleccionar ${obligation.nombre}`}
												/>
												<span className="obligaciones-bundle__check" aria-hidden="true" />
												<span className="obligaciones-bundle__member-copy">
													<strong>{obligation.nombre}</strong>
													<small>Mensual · {obligation.cuentaNombre} · vence {formatObligationDate(obligation.fechaProximoPago)}</small>
													<b>${Number(obligation.valor || 0).toLocaleString("es-CO")}</b>
												</span>
												{belongsToOtherGroup && (
													<span className="obligaciones-bundle__locked">
														En factura: {obligation.grupoPagoNombre}
													</span>
												)}
											</label>
										);
									})}
									{groupableObligations.length < 2 && (
										<p className="obligaciones-bundle__empty">
											Necesitas al menos dos obligaciones mensuales activas, sin deuda asociada, para crear una factura agrupada.
										</p>
									)}
								</div>
								<p className="obligaciones-bundle__summary">
									Las obligaciones seleccionadas compartirán la fecha de vencimiento elegida y el total se pagará junto cada mes.
								</p>
								<div className="obligaciones-bundle__actions">
									<button
										className="obligaciones-submit"
										type="submit"
										disabled={loading || groupMemberIds.length < 2}
									>
										{editingGroupId ? "Guardar cambios del grupo" : "Crear factura agrupada"}
									</button>
									{editingGroupId && (
										<button
											className="obligaciones-cancel"
											type="button"
											disabled={loading}
											onClick={removeObligationGroup}
										>
											Desagrupar
										</button>
									)}
								</div>
							</form>
							<section className="obligaciones-income-plan" aria-labelledby="income-plan-title">
								<div className="obligaciones-plan-switch" role="tablist" aria-label="Vista de obligaciones">
									<button
										className={obligationPlanMode === "incomePlan" ? "is-selected" : ""}
										type="button"
										role="tab"
										aria-selected={obligationPlanMode === "incomePlan"}
										onClick={() => setObligationPlanMode("incomePlan")}
									>
										Plan por ingresos
									</button>
									<button
										className={obligationPlanMode === "monthlyCommitment" ? "is-selected" : ""}
										type="button"
										role="tab"
										aria-selected={obligationPlanMode === "monthlyCommitment"}
										onClick={() => setObligationPlanMode("monthlyCommitment")}
									>
										Compromiso mensual
									</button>
								</div>
								{obligationPlanMode === "incomePlan" ? (
									<>
										<label className={`obligaciones-compensate${compensateIncomeSurplus ? " is-enabled" : ""}`}>
											<input
												type="checkbox"
												checked={compensateIncomeSurplus}
												onChange={(event) => setCompensateIncomeSurplus(event.target.checked)}
											/>
											<span className="obligaciones-compensate__copy">
												<strong>Compensar sobrantes</strong>
												<small>Usar solo ingresos de hoy en adelante. El excedente pasa al siguiente pago y lo que sobre queda disponible para ahorrar o usar.</small>
											</span>
											<span className="obligaciones-compensate__switch" aria-hidden="true">
												<span />
											</span>
										</label>
										<div className="obligaciones-list__heading">
											<div>
												<h3 id="income-plan-title">Plan según tus ingresos</h3>
												<p>Incluye obligaciones pendientes desde hoy, incluso si ya vencieron, y proyecta el próximo mes y los vencimientos del 1 al 14 del siguiente. Cada obligación se asigna al ingreso programado más reciente anterior a su vencimiento, aunque ese ingreso ya haya pasado. Las obligaciones futuras sin un ingreso previo quedan sin asignar. Los sobrantes solo se acumulan si activas “Compensar sobrantes”.</p>
											</div>
										</div>
										{incomePlan.allocations.length === 0 && incomePlan.unassigned.length === 0 ? (
											<p className="obligaciones-empty">
												Registra ingresos recurrentes y obligaciones activas para ver cómo se distribuyen.
											</p>
										) : (
											<>
												{incomePlan.allocations.map((plan) => (
													<details className="obligaciones-income-plan__group" key={plan.date}>
														<summary>
															<div>
																<strong>Ingreso del {formatObligationDate(plan.date)}</strong>
																<span>{plan.incomeNames.join(" · ")}</span>
															</div>
															<div className="obligaciones-income-plan__totals">
																<span>Previsto ${plan.amount.toLocaleString("es-CO")}</span>
																{plan.carryIn > 0 && (
																	<span>
																		+ Sobrante anterior ${plan.carryIn.toLocaleString("es-CO")}
																	</span>
																)}
																{compensateIncomeSurplus && (
																	<strong>
																		Disponible ${plan.availableAmount.toLocaleString("es-CO")}
																	</strong>
																)}
																{plan.shortfall > 0 ? (
																	<strong className="obligaciones-income-plan__shortfall">
																		Faltan ${plan.shortfall.toLocaleString("es-CO")}
																	</strong>
																) : compensateIncomeSurplus ? (
																	<strong className="obligaciones-income-plan__covered">
																		Disponible para ahorrar o usar: ${plan.remainingIncome.toLocaleString("es-CO")}
																	</strong>
																) : (
																	<strong className="obligaciones-income-plan__covered">
																		Cubierto
																	</strong>
																)}
															</div>
														</summary>
														<ul>
															{collapseObligationGroups(plan.obligations).map((obligation) => (
																<li key={obligation.planId}>
																	<span>
																		{obligation.nombre}
																		{obligation.miembrosGrupo && (
																			<small>
																				Incluye {obligation.miembrosGrupo.map((member) => member.nombre).join(" · ")}
																			</small>
																		)}
																		<small>Vence {formatObligationDate(obligation.fechaProximoPago)}</small>
																		{obligation.tipo === "pago_tarjeta" && (
																			<button
																				className="obligaciones-income-plan__statement-button"
																				type="button"
																				disabled={loading}
																				onClick={() => openCardStatementPdf(obligation)}
																			>
																				Ver extracto · PDF
																			</button>
																		)}
																	</span>
																	<span>
																		${obligation.plannedAmount.toLocaleString("es-CO")}
																		{obligation.shortfall > 0 && (
																			<small className="obligaciones-income-plan__shortfall">
																				Faltan ${obligation.shortfall.toLocaleString("es-CO")}
																			</small>
																		)}
																	</span>
																</li>
															))}
														</ul>
													</details>
												))}
												{incomePlan.unassigned.length > 0 && (
													<div className="obligaciones-income-plan__unassigned">
														<strong>Sin ingreso programado antes del vencimiento</strong>
														{collapseObligationGroups(incomePlan.unassigned).map((obligation) => (
															<span key={obligation.id}>
																{obligation.nombre}{obligation.miembrosGrupo
																	? ` · ${obligation.miembrosGrupo.length} conceptos`
																	: ""} · vence {formatObligationDate(obligation.fechaProximoPago)}
															</span>
														))}
													</div>
												)}
											</>
										)}
									</>
								) : (
									<>
										<div className="obligaciones-list__heading">
											<div>
												<h3 id="income-plan-title">Compromiso mensual</h3>
												<p>Valores recurrentes normalizados por mes; cada ingreso u obligación quincenal cuenta dos veces. Es una estimación, no mueve dinero.</p>
											</div>
										</div>
										<div className="obligaciones-monthly-summary">
											<article>
												<span>Ingresos mensuales</span>
												<strong>${monthlyCommitment.monthlyIncome.toLocaleString("es-CO")}</strong>
											</article>
											<article>
												<span>Comprometido en obligaciones</span>
												<strong>${monthlyCommitment.monthlyObligations.toLocaleString("es-CO")}</strong>
											</article>
											<article className={monthlyCommitment.remaining < 0 ? "is-short" : "is-available"}>
												<span>{monthlyCommitment.remaining < 0 ? "Faltante estimado" : "Restante estimado"}</span>
												<strong>${Math.abs(monthlyCommitment.remaining).toLocaleString("es-CO")}</strong>
											</article>
										</div>
										{monthlyCommitment.items.length === 0 ? (
											<p className="obligaciones-empty">No tienes obligaciones activas con monto mensual calculable.</p>
										) : (
											<ul className="obligaciones-monthly-list">
												{monthlyCommitment.items.map((obligation) => (
													<li key={obligation.id}>
														<span>
															{obligation.nombre}
															<small>{obligation.frecuencia === "quincenal" ? "Quincenal · x2 al mes" : "Mensual"}</small>
														</span>
														<strong>${obligation.monthlyAmount.toLocaleString("es-CO")}</strong>
													</li>
												))}
											</ul>
										)}
										{monthlyCommitment.incomes.length > 0 && (
											<p className="obligaciones-monthly-income-detail">
												Ingresos considerados: {monthlyCommitment.incomes.map((income) =>
													`${income.nombre} $${income.monthlyAmount.toLocaleString("es-CO")}`
												).join(" · ")}
											</p>
										)}
									</>
								)}
							</section>
							{obligations.length === 0 ? (
								<p className="obligaciones-empty">Todavía no has registrado obligaciones.</p>
							) : (
								<div className="obligaciones-groups">
									{renderObligationSection(
										"Obligaciones activas",
										activeRegularObligations,
										"No tienes obligaciones recurrentes activas.",
										"active-obligations-title",
										true
									)}
									{renderObligationSection(
										"Extractos de tarjetas pendientes",
										activeCardStatements,
										"No tienes extractos de tarjeta pendientes.",
										"card-statements-title",
										true
									)}
									{renderObligationSection(
										"Pausadas o saldadas",
										pausedObligations,
										"No tienes obligaciones pausadas o saldadas.",
										"paused-obligations-title"
									)}
									{renderObligationSection(
										"Extractos de tarjetas pagados",
										paidCardStatements,
										"No tienes extractos de tarjeta pagados.",
										"paid-card-statements-title"
									)}
								</div>
							)}
						</section>
					</>
				)}

				{activeView === "incomes" && (
					<>
						<div className="obligaciones-tabs obligaciones-income-tabs" role="tablist" aria-label="Tipo de ingreso">
							<button
								className={incomeSection === "recurring" ? "obligaciones-tab obligaciones-tab--active" : "obligaciones-tab"}
								type="button"
								role="tab"
								aria-selected={incomeSection === "recurring"}
								onClick={() => setIncomeSection("recurring")}
							>
								Ingresos recurrentes <span>{recurringIncomes.length}</span>
							</button>
							<button
								className={incomeSection === "quick" ? "obligaciones-tab obligaciones-tab--active" : "obligaciones-tab"}
								type="button"
								role="tab"
								aria-selected={incomeSection === "quick"}
								onClick={() => setIncomeSection("quick")}
							>
								Ingresos rápidos <span>{quickIncomes.length}</span>
							</button>
						</div>
						{incomeSection === "recurring" ? (
							<>
								<form className="obligaciones-form" onSubmit={handleIncomeSubmit}>
									{renderIncomeFields()}
								</form>
								<section className="obligaciones-list" aria-labelledby="recurring-incomes-title">
									<div className="obligaciones-list__heading">
										<h2 id="recurring-incomes-title">Tus ingresos recurrentes</h2>
										<span>{recurringIncomes.length}</span>
									</div>
									{recurringIncomes.length === 0 ? (
										<p className="obligaciones-empty">Todavía no has registrado ingresos recurrentes.</p>
									) : recurringIncomes.map((income) => (
										<article className={`obligacion-row${income.activa ? "" : " obligacion-row--paused"}`} key={income.id}>
											<div className="obligacion-row__details">
												<strong>{income.nombre}</strong>
												<span>${Number(income.valor || 0).toLocaleString("es-CO")} · {formatObligationSchedule(income)} · {income.cuentaNombre}</span>
												<span>{income.activa ? "Próximo ingreso" : "Pausado"}: {formatObligationDate(income.fechaProximoPago)}</span>
											</div>
											<button type="button" onClick={() => toggleRecurringIncome(income)} disabled={loading}>
												{income.activa ? "Pausar" : "Reactivar"}
											</button>
											<button type="button" onClick={() => editRecurringIncome(income)} disabled={loading}>
												Editar
											</button>
											<button className="obligacion-row__delete" type="button" onClick={() => deleteRecurringIncome(income)} disabled={loading}>
												Eliminar
											</button>
										</article>
									))}
								</section>
							</>
						) : (
							<>
								<p className="obligaciones-quick-income-intro">
									Define un motivo y cómo se reparte. En Inicio solo seleccionarás este ingreso y escribirás el valor recibido.
								</p>
								<form className="obligaciones-form" onSubmit={saveQuickIncome}>
									{renderQuickIncomeFields()}
								</form>
								<section className="obligaciones-list" aria-labelledby="quick-incomes-title">
									<div className="obligaciones-list__heading">
										<h2 id="quick-incomes-title">Ingresos rápidos configurados</h2>
										<span>{quickIncomes.length}</span>
									</div>
									{quickIncomes.length === 0 ? (
										<p className="obligaciones-empty">Todavía no has configurado ingresos rápidos.</p>
									) : quickIncomes.map((income) => {
										const mainAccount = accounts.find((account) => account.id === income.cuentaId);
										const destinationAccount = accounts.find((account) => account.id === income.cuentaDestinoId);
										const mainAccountLabel = [mainAccount?.banco, mainAccount?.nombre]
											.filter(Boolean).join(" · ") || "Cuenta no disponible";
										const destinationAccountLabel = [destinationAccount?.banco, destinationAccount?.nombre]
											.filter(Boolean).join(" · ") || "Cuenta no disponible";
										return (
											<article className="obligacion-row" key={income.id}>
												<div className="obligacion-row__details">
													<strong>{income.nombre}</strong>
													<span>{mainAccountLabel}{income.cuentaDestinoId
														? ` · ${income.porcentajeCuenta}% / ${100 - Number(income.porcentajeCuenta)}% a ${destinationAccountLabel}`
														: " · 100% a esta cuenta"}</span>
												</div>
												<button type="button" onClick={() => editQuickIncome(income)} disabled={loading}>
													Editar
												</button>
												<button className="obligacion-row__delete" type="button" onClick={() => deleteQuickIncome(income)} disabled={loading}>
													Eliminar
												</button>
											</article>
										);
									})}
								</section>
							</>
						)}
					</>
				)}
			</main>
			{editingId && activeView === "obligations" && (
				<div
					className="obligaciones-modal-overlay"
					onClick={(event) => {
						if (event.target === event.currentTarget && !loading) closeObligationEditor();
					}}
				>
					<form
						className="obligaciones-edit-modal"
						role="dialog"
						aria-modal="true"
						aria-labelledby="edit-obligation-title"
						onClick={(event) => event.stopPropagation()}
						onSubmit={handleSubmit}
					>
						<header className="obligaciones-modal__header">
							<div>
								<h2 id="edit-obligation-title">Editar obligación</h2>
								<p>Edita todos los datos, incluida la frecuencia y la próxima fecha de vencimiento.</p>
							</div>
							<button
								type="button"
								className="obligaciones-modal__close"
								aria-label="Cerrar edición"
								disabled={loading}
								onClick={closeObligationEditor}
							>
								×
							</button>
						</header>
						{renderObligationFormFields()}
					</form>
				</div>
			)}
			{statementGeneratorOpen && !editingId && !editingIncomeId && (
				<div
					className="obligaciones-modal-overlay"
					onClick={(event) => {
						if (event.target === event.currentTarget && !loading) setStatementGeneratorOpen(false);
					}}
				>
					<form
						className="obligaciones-edit-modal"
						role="dialog"
						aria-modal="true"
						aria-labelledby="statement-generator-title"
						onClick={(event) => event.stopPropagation()}
						onSubmit={generateCardStatement}
					>
						<header className="obligaciones-modal__header">
							<div>
								<h2 id="statement-generator-title">Crear extracto de tarjeta</h2>
								<p>Elige una tarjeta y el extracto anterior, vigente o siguiente para reconstruirlo desde los movimientos.</p>
							</div>
							<button
								type="button"
								className="obligaciones-modal__close"
								aria-label="Cerrar"
								disabled={loading}
								onClick={() => setStatementGeneratorOpen(false)}
							>
								×
							</button>
						</header>
						<fieldset className="statement-card-options" aria-label="Selecciona una tarjeta de crédito">
							<legend>Tarjeta de crédito</legend>
							<div className="statement-card-options__grid" role="radiogroup">
								{creditAccounts.map((account) => {
									const selected = statementAccountId === account.id;
									return (
										<button
											key={account.id}
											className={`statement-card-option${selected ? " statement-card-option--selected" : ""}`}
											type="button"
											role="radio"
											aria-checked={selected}
											onClick={() => {
												const cycles = getCardStatementCycles(account);
												setStatementAccountId(account.id);
												setStatementCycleKey(
													cycles.find((cycle) => cycle.name === "Vigente")?.key || ""
												);
											}}
										>
											<img src={getAccountCardImage(account)} alt="" />
											<span className="statement-card-option__details">
												<strong>{account.nombre}</strong>
												<span>{account.banco || "Tarjeta de crédito"}</span>
												<span>
													Corte día {account.fechaCorte || "—"} · Pago día {account.fechaLimitePago || "—"}
												</span>
											</span>
											<span className="statement-card-option__radio" aria-hidden="true" />
										</button>
									);
								})}
							</div>
						</fieldset>
						<fieldset className="statement-cycle-options" aria-label="Selecciona el periodo del extracto">
							<legend>Periodo del extracto</legend>
							<div className="statement-cycle-options__grid" role="radiogroup">
								{statementCycles.map((cycle) => {
									const selected = statementCycleKey === cycle.key;
									return (
										<button
											key={cycle.key}
											className={`statement-cycle-option${selected ? " statement-cycle-option--selected" : ""}`}
											type="button"
											role="radio"
											aria-checked={selected}
											onClick={() => setStatementCycleKey(cycle.key)}
										>
											<span className="statement-cycle-option__radio" aria-hidden="true" />
											<span className="statement-cycle-option__details">
												<strong>{cycle.name}</strong>
												<span>Corte: {formatObligationDate(getLocalDateString(cycle.cutoffDate))}</span>
												<span>Vence: {formatObligationDate(getLocalDateString(cycle.paymentDate))}</span>
												<small>
													{formatObligationDate(getLocalDateString(cycle.startDate))} – {formatObligationDate(getLocalDateString(cycle.cutoffDate))}
												</small>
											</span>
										</button>
									);
								})}
							</div>
						</fieldset>
						{selectedStatementAccount && statementCycles.length === 0 && (
							<p className="obligaciones-hint obligaciones-statement-hint">
								Configura los días de corte y pago de esta tarjeta para reconstruir sus extractos.
							</p>
						)}
						<div className="obligaciones-modal__actions">
							<button
								className="obligaciones-submit"
								type="submit"
								disabled={loading || !selectedStatementAccount || !selectedStatementCycle}
							>
								Generar obligación
							</button>
							<button
								className="obligaciones-cancel"
								type="button"
								disabled={loading}
								onClick={() => setStatementGeneratorOpen(false)}
							>
								Cancelar
							</button>
						</div>
					</form>
				</div>
			)}
			{editingIncomeId && activeView === "incomes" && !editingId && (
				<div className="obligaciones-modal-overlay" onClick={() => !loading && closeIncomeEditor()}>
					<form
						className="obligaciones-edit-modal obligaciones-edit-modal--income"
						role="dialog"
						aria-modal="true"
						aria-labelledby="edit-income-title"
						onClick={(event) => event.stopPropagation()}
						onSubmit={handleIncomeSubmit}
					>
						<header className="obligaciones-modal__header">
							<div>
								<h2 id="edit-income-title">Editar ingreso recurrente</h2>
								<p>Modifica el monto, la cuenta o la frecuencia.</p>
							</div>
							<button type="button" className="obligaciones-modal__close" aria-label="Cerrar" disabled={loading} onClick={closeIncomeEditor}>×</button>
						</header>
						{renderIncomeFields()}
					</form>
				</div>
			)}
		</div>
	);
};

export default Obligaciones;
