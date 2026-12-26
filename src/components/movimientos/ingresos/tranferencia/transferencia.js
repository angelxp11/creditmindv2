import React, { useEffect, useState } from "react";
import { auth, db } from "../../../../server/api";
import {
	collection,
	doc,
	getDocs,
	onSnapshot,
	query,
	runTransaction,
	serverTimestamp,
	where,
} from "firebase/firestore";
import Loading from "../../../../resources/loading/loading";
import { showToast } from "../../../../resources/toastcontainer/ToastContainer";
import { applyCreditPayment } from "../../../cuentas/creditAccountUtils";
import { getMonthlyReportData, getLocalMonth } from "./monthlyReportUtils";
import "./transferencia.css";

const initialForm = { valor: "", descripcion: "", persona: "" };

const formatMoney = (value) =>
	String(Math.abs(Number(value) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");

const getLocalDate = (date = new Date()) =>
	`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
}[character]));

const formatReportMoney = (value) => `$${Number(value || 0).toLocaleString("es-CO")}`;

const reportChartColors = ["#0f766e", "#2563eb", "#d97706", "#7c3aed", "#db2777", "#0891b2", "#65a30d"];
const uppercase = (value) => String(value ?? "").toLocaleUpperCase("es-CO");

const createReportRows = (items, columns, emptyMessage) => items.length
	? items.map((item) => `<tr>${columns.map((column) =>
		`<td>${column.render ? column.render(item) : escapeHtml(column.value(item))}</td>`
	).join("")}</tr>`).join("")
	: `<tr><td colspan="${columns.length}" class="empty">${escapeHtml(emptyMessage)}</td></tr>`;

const createReasonList = (reasons) => reasons.length
	? `<ul class="detail-list">${reasons.map((reason) =>
		`<li><span><span class="reason-title"><b>${escapeHtml(uppercase(reason.description))}</b>${reason.count > 1 ? `<em class="repeat-badge">×${reason.count}</em>` : ""}</span><small>VALORES: ${reason.values.map(formatReportMoney).map(escapeHtml).join(" · ")}</small></span><strong>${escapeHtml(formatReportMoney(reason.amount))}</strong></li>`
	).join("")}</ul>`
	: "—";

const createAntSummaryCard = (summary) => `
	<article class="insight-card insight-card--ant">
		<span>GASTOS HORMIGA · MOTIVOS REPETIDOS</span>
		<strong>${escapeHtml(formatReportMoney(summary.antExpensesTotal))}</strong>
		<ul class="ant-list">${summary.repeatedExpenseReasons.length
			? summary.repeatedExpenseReasons.map((reason) =>
				`<li><span><b>${escapeHtml(uppercase(reason.description))}</b><em class="repeat-badge">×${reason.count}</em><small>${escapeHtml(uppercase(reason.account))} · VALORES: ${reason.values.map(formatReportMoney).map(escapeHtml).join(" · ")}</small></span><strong>${escapeHtml(formatReportMoney(reason.amount))}</strong></li>`
			).join("")
			: "<li><small>NO HAY MOTIVOS REPETIDOS ESTE MES.</small></li>"}</ul>
	</article>`;

const createSummaryCard = (title, value, detail, modifier = "") => `
	<article class="insight-card ${modifier}">
		<span>${escapeHtml(uppercase(title))}</span>
		<strong>${escapeHtml(value)}</strong>
		<small>${escapeHtml(uppercase(detail || "SIN DATOS PARA ESTE MES"))}</small>
	</article>`;

const createDonutChart = (items, accessibleLabel) => {
	const radius = 68;
	const circumference = 2 * Math.PI * radius;
	const total = items.reduce((sum, item) => sum + item.amount, 0);
	let offset = 0;
	const segments = items.map((item, index) => {
		const segmentLength = total > 0 ? item.amount / total * circumference : 0;
		const segment = `<circle cx="90" cy="90" r="${radius}" fill="none" stroke="${reportChartColors[index % reportChartColors.length]}" stroke-width="24" stroke-dasharray="${segmentLength} ${circumference - segmentLength}" stroke-dashoffset="${-offset}"/>`;
		offset += segmentLength;
		return segment;
	}).join("");
	const chart = items.length
		? segments
		: `<circle cx="90" cy="90" r="${radius}" fill="none" stroke="#e2e8f0" stroke-width="24"/>`;

	return `<svg class="donut" viewBox="0 0 180 180" role="img" aria-label="${escapeHtml(accessibleLabel)}"><g transform="rotate(-90 90 90)">${chart}</g><text x="90" y="86" text-anchor="middle" class="donut-total">${escapeHtml(formatReportMoney(total))}</text><text x="90" y="105" text-anchor="middle" class="donut-caption">TOTAL</text></svg>`;
};

const createChartLegend = (items) => {
	if (!items.length) return `<p class="chart-empty">SIN MOVIMIENTOS REGISTRADOS</p>`;
	const total = items.reduce((sum, item) => sum + item.amount, 0);
	return `<ul class="chart-legend">${items.map((item, index) => {
		const percentage = total > 0 ? Math.round((item.amount / total) * 100) : 0;
		return `<li><span class="legend-name"><i style="--legend-color:${reportChartColors[index % reportChartColors.length]}"></i>${escapeHtml(uppercase(item.label))}</span><strong>${escapeHtml(formatReportMoney(item.amount))}<small>${percentage}%</small></strong></li>`;
	}).join("")}</ul>`;
};

const createChartCard = (title, items) => `
	<section class="chart-card">
		<h2>${escapeHtml(uppercase(title))}</h2>
		<div class="chart-content">${createDonutChart(items, title)}${createChartLegend(items)}</div>
	</section>`;

const createMonthlyReportHtml = (data, month) => {
	const monthLabel = uppercase(new Date(`${month}-15T12:00:00`).toLocaleDateString("es-CO", {
		month: "long",
		year: "numeric",
	}));
	const incomeRows = createReportRows(data.incomesByAccount, [
		{ value: (item) => uppercase(item.account) },
		{ render: (item) => createReasonList(item.reasons) },
		{ value: (item) => formatReportMoney(item.amount) },
	], "SIN INGRESOS REGISTRADOS ESTE MES.");
	const expenseRows = createReportRows(data.expensesByAccount, [
		{ value: (item) => uppercase(item.account) },
		{ render: (item) => createReasonList(item.reasons) },
		{ value: (item) => formatReportMoney(item.amount) },
	], "SIN SALIDAS REGISTRADAS ESTE MES.");
	const obligationRows = createReportRows(data.obligations, [
		{ render: (item) => createReasonList([item]) },
		{ value: (item) => uppercase(item.account) },
		{ value: (item) => formatReportMoney(item.amount) },
	], "SIN PAGOS DE OBLIGACIONES ESTE MES.");
	const establishmentRows = createReportRows(data.establishments, [
		{ value: (item) => uppercase(item.name) },
		{ render: (item) => `<span class="repeat-badge">${item.count} ${item.count === 1 ? "PAGO" : "PAGOS"}</span>` },
		{ value: (item) => item.values.map(formatReportMoney).join(" · ") },
		{ value: (item) => formatReportMoney(item.amount) },
	], "SIN ESTABLECIMIENTOS REGISTRADOS ESTE MES.");
	const loanRows = createReportRows(data.loans, [
		{ value: (item) => uppercase(item.person) },
		{ value: (item) => uppercase(item.account) },
		{ value: (item) => item.returnable ? "SÍ" : "NO" },
		{ value: (item) => item.returnDate || "—" },
		{ value: (item) => formatReportMoney(item.amount) },
	], "SIN PRÉSTAMOS REGISTRADOS ESTE MES.");
	const incomeChartItems = data.incomesByAccount.map((item) => ({ label: item.account, amount: item.amount }));
	const accountChartItems = data.expensesByAccount.map((item) => ({ label: item.account, amount: item.amount }));
	const summary = data.summary;
	const mostExpensive = summary.mostExpensiveExpense;
	const leastExpensive = summary.leastExpensiveExpense;
	const mostIncome = summary.topIncomeAccount;
	const topLoan = summary.topLoanRecipient;
	const topPaymentMethod = summary.topPaymentMethod;
	const topSpentEstablishment = summary.topSpentEstablishment;
	const topPaymentsEstablishment = summary.topPaymentsEstablishment;

	return `<!doctype html>
	<html lang="es">
	<head>
		<meta charset="utf-8">
		<meta name="color-scheme" content="light">
		<title>Reporte financiero · ${escapeHtml(monthLabel)}</title>
		<style>
			* { box-sizing: border-box; }
		html { color-scheme: light; background-color: #fff !important; }
		body { margin: 0; padding: 28px; color: #172033 !important; background-color: #fff !important; font: 14px Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
		.sheet { max-width: 960px; margin: auto; padding: 34px; color: #172033 !important; background-color: #fff !important; border-radius: 14px; box-shadow: 0 8px 30px #17203318; }
			.header { display: flex; justify-content: space-between; gap: 20px; align-items: flex-start; border-bottom: 2px solid #e2e8f0; padding-bottom: 18px; }
			.brand { color: #0e7490; font-size: 12px; font-weight: bold; letter-spacing: .08em; }
			h1 { margin: 7px 0; color: #0f172a; font-size: 25px; }
			.subtitle, .footer { color: #64748b; }
			.summary { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin: 22px 0; }
			.metric { padding: 15px; border: 1px solid #e2e8f0; border-top: 4px solid #2563eb; border-radius: 10px; background: #f8fafc; }
			.metric--income { border-top-color: #059669; background: #ecfdf5; }
			.metric--expense { border-top-color: #dc2626; background: #fef2f2; }
			.metric--obligation { border-top-color: #d97706; background: #fffbeb; }
			.metric span { display: block; color: #475569; font-size: 12px; font-weight: bold; }
			.metric strong { display: block; margin-top: 7px; color: #0f172a; font-size: 20px; }
			h2 { margin: 25px 0 9px; font-size: 15px; }
			.chart-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; margin: 20px 0; }
			.chart-card { min-width: 0; padding: 15px; color: #172033 !important; border: 1px solid #dbeafe; border-radius: 12px; background-color: #fff !important; break-inside: avoid; }
			.chart-card h2 { margin: 0 0 10px; color: #334155; font-size: 12px; }
			.chart-content { display: flex; align-items: center; gap: 10px; }
			.donut { flex: 0 0 135px; width: 135px; max-width: 42%; overflow: visible; }
			.donut-total { fill: #0f172a; font-size: 12px; font-weight: bold; }
			.donut-caption { fill: #64748b; font-size: 9px; font-weight: bold; }
			.chart-legend { flex: 1; min-width: 0; margin: 0; padding: 0; list-style: none; }
			.chart-legend li { display: flex; justify-content: space-between; gap: 7px; padding: 7px 0; border-bottom: 1px solid #e2e8f0; font-size: 10px; }
			.legend-name { display: flex; align-items: center; gap: 6px; min-width: 0; }
			.legend-name i { flex: 0 0 9px; width: 9px; height: 9px; border-radius: 50%; background: var(--legend-color); }
			.chart-legend strong { flex-shrink: 0; text-align: right; }
			.chart-legend small { display: block; margin-top: 2px; color: #64748b; font-size: 9px; }
			.chart-empty { color: #64748b; font-size: 10px; text-align: center; }
			table { width: 100%; border-collapse: collapse; }
			th, td { padding: 9px 10px; text-align: left; border-bottom: 1px solid #e2e8f0; }
			th { color: #475569; font-size: 10px; letter-spacing: .04em; }
			thead th { background: #e2e8f0; color: #1e293b; }
			tbody tr:nth-child(odd) td { background: #fff; }
			tbody tr:nth-child(even) td { background: #f1f5f9; }
			td:last-child, th:last-child { text-align: right; }
			.total-row th { background: #e2e8f0; }
			.detail-list { margin: 0; padding: 0; list-style: none; }
			.detail-list li { display: flex; justify-content: space-between; gap: 12px; padding: 3px 0; }
			.detail-list li + li { border-top: 1px dashed #e2e8f0; }
			.detail-list span { color: #475569; }
			.detail-list small { display: block; margin-top: 3px; color: #64748b; font-size: 9px; font-weight: normal; }
			.detail-list strong { flex-shrink: 0; color: #0f172a; font-size: 13px; }
			.total-row th { padding-top: 12px; padding-bottom: 12px; background: #fffbeb; color: #92400e; font-size: 12px; font-weight: bold; }
			.reason-title { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; }
			.repeat-badge { display: inline-block; flex-shrink: 0; padding: 4px 9px; border: 1px solid #99f6e4; border-radius: 999px; background: #ccfbf1; color: #115e59; font-size: 12px; font-style: normal; font-weight: 800; line-height: 1.15; white-space: nowrap; }
			.ant-list { margin: 8px 0 0; padding: 0; list-style: none; }
			.ant-list li { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; padding: 7px 0; border-top: 1px solid #fde68a; }
			.ant-list li > span { min-width: 0; }
			.ant-list b { color: #334155; font-size: 11px; }
			.ant-list small { display: block; margin-top: 4px; color: #64748b; font-size: 9px; line-height: 1.4; }
			.ant-list strong { flex-shrink: 0; color: #0f172a; font-size: 12px; }
			.empty { color: #64748b; text-align: center !important; }
			.final-summary { margin-top: 28px; padding-top: 8px; border-top: 2px solid #cbd5e1; }
			.final-summary > h2 { color: #0f172a; font-size: 17px; }
			.insight-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
			.insight-card { min-width: 0; padding: 13px; border: 1px solid #dbeafe; border-left: 4px solid #2563eb; border-radius: 9px; background: #f8fafc; break-inside: avoid; }
			.insight-card--ant { border-left-color: #d97706; background: #fffbeb; }
			.insight-card--max { border-left-color: #dc2626; background: #fef2f2; }
			.insight-card--income { border-left-color: #059669; background: #ecfdf5; }
			.insight-card span, .insight-card small { display: block; color: #475569; font-size: 10px; font-weight: bold; }
			.insight-card strong { display: block; margin: 6px 0; color: #0f172a; font-size: 16px; }
			.insight-card small { color: #64748b; font-weight: normal; line-height: 1.4; overflow-wrap: anywhere; }
			.footer { display: flex; justify-content: space-between; gap: 12px; margin-top: 26px; font-size: 11px; }
			.print { display: block; margin: 0 auto 20px; border: 0; border-radius: 8px; padding: 10px 16px; background: #0e7490; color: white; font-weight: bold; cursor: pointer; }
			@media (max-width: 700px) { body { padding: 10px; } .sheet { padding: 18px 12px; } .summary { grid-template-columns: 1fr; } .chart-grid { grid-template-columns: 1fr; } table { font-size: 11px; } th, td { padding: 7px 4px; } .chart-content { gap: 4px; } .donut { flex-basis: 110px; } }
			@media (max-width: 700px) { .insight-grid { grid-template-columns: 1fr; } }
			@media print { @page { size: A4; margin: 12mm; } html, body { color: #172033 !important; background-color: #fff !important; } .sheet, .chart-card { color: #172033 !important; background-color: #fff !important; } thead th, tfoot th { color: #1e293b !important; background-color: #e2e8f0 !important; } tbody tr:nth-child(odd) td { color: #172033 !important; background-color: #fff !important; } tbody tr:nth-child(even) td { color: #172033 !important; background-color: #f1f5f9 !important; } .metric { color: #172033 !important; background-color: #f8fafc !important; } .metric--income, .insight-card--income { background-color: #ecfdf5 !important; } .metric--expense, .insight-card--max { background-color: #fef2f2 !important; } .metric--obligation, .insight-card--ant { background-color: #fffbeb !important; } .insight-card { color: #172033 !important; background-color: #f8fafc !important; } .sheet { max-width: none; padding: 0; border-radius: 0; box-shadow: none; } .print { display: none; } tr { break-inside: avoid; } .chart-grid { gap: 8px; } .chart-card { padding: 10px; } }
		</style>
	</head>
	<body>
		<button class="print" onclick="window.print()">IMPRIMIR O GUARDAR COMO PDF</button>
		<main class="sheet">
			<header class="header"><div><div class="brand">CREDITMIND · REPORTE MENSUAL</div><h1>${escapeHtml(monthLabel)}</h1><p class="subtitle">RESUMEN DE INGRESOS Y SALIDAS POR FUENTE.</p></div></header>
			<section class="summary">
				<div class="metric metric--income"><span>TOTAL DE INGRESOS</span><strong>${formatReportMoney(data.totalIncome)}</strong></div>
				<div class="metric metric--expense"><span>TOTAL DE SALIDAS</span><strong>${formatReportMoney(data.totalExpenses)}</strong></div>
				<div class="metric metric--obligation"><span>TOTAL GASTADO EN OBLIGACIONES</span><strong>${formatReportMoney(data.totalObligations)}</strong></div>
			</section>
			<div class="chart-grid">
				${createChartCard("INGRESOS POR CUENTA RECEPTORA", incomeChartItems)}
				${createChartCard("MÉTODOS DE PAGO", data.paymentMethods)}
				${createChartCard("SALIDAS POR CUENTA", accountChartItems)}
				${createChartCard("TIPOS DE SALIDA", data.expenseTypes)}
			</div>
			<h2>INGRESOS POR CUENTA RECEPTORA</h2><table><thead><tr><th>CUENTA DONDE INGRESÓ EL DINERO</th><th>MOTIVO DEL INGRESO</th><th>VALOR TOTAL</th></tr></thead><tbody>${incomeRows}</tbody></table>
			<h2>SALIDAS POR CUENTA DE ORIGEN</h2><table><thead><tr><th>CUENTA DE ORIGEN</th><th>MOTIVO DE CADA SALIDA</th><th>VALOR TOTAL</th></tr></thead><tbody>${expenseRows}</tbody></table>
			<h2>PAGOS DE OBLIGACIONES MENSUALES</h2><table><thead><tr><th>OBLIGACIÓN</th><th>CUENTA DE PAGO</th><th>VALOR</th></tr></thead><tbody>${obligationRows}</tbody><tfoot><tr class="total-row"><th colspan="2">TOTAL GASTADO EN OBLIGACIONES</th><th>${formatReportMoney(data.totalObligations)}</th></tr></tfoot></table>
			<h2>GASTOS POR ESTABLECIMIENTO</h2><table><thead><tr><th>ESTABLECIMIENTO</th><th>CANTIDAD DE PAGOS</th><th>VALORES</th><th>TOTAL PAGADO</th></tr></thead><tbody>${establishmentRows}</tbody></table>
			<h2>PRÉSTAMOS REALIZADOS</h2><table><thead><tr><th>PERSONA</th><th>CUENTA DE ORIGEN</th><th>RETORNABLE</th><th>FECHA POSIBLE DE RETORNO</th><th>VALOR</th></tr></thead><tbody>${loanRows}</tbody></table>
			<section class="final-summary">
				<h2>RESUMEN DESTACADO DEL MES</h2>
				<div class="insight-grid">
					${createSummaryCard("GASTO MÁS CARO", mostExpensive ? formatReportMoney(mostExpensive.amount) : "—", mostExpensive ? `${mostExpensive.description} · ${mostExpensive.account}` : "SIN GASTOS REGISTRADOS", "insight-card--max")}
					${createSummaryCard("GASTO MÁS BARATO", leastExpensive ? formatReportMoney(leastExpensive.amount) : "—", leastExpensive ? `${leastExpensive.description} · ${leastExpensive.account}` : "SIN GASTOS REGISTRADOS")}
					${createSummaryCard("CUENTA CON MÁS INGRESOS", mostIncome ? formatReportMoney(mostIncome.amount) : "—", mostIncome?.account || "SIN INGRESOS REGISTRADOS", "insight-card--income")}
					${createSummaryCard("PERSONA A QUIEN MÁS PRESTASTE", topLoan ? formatReportMoney(topLoan.amount) : "—", topLoan ? `${topLoan.person} · ${topLoan.count} PRÉSTAMO(S)` : "SIN PRÉSTAMOS REGISTRADOS")}
					${createSummaryCard("MÉTODO DE PAGO MÁS USADO", topPaymentMethod ? formatReportMoney(topPaymentMethod.amount) : "—", topPaymentMethod?.label || "SIN SALIDAS REGISTRADAS")}
					${createSummaryCard("ESTABLECIMIENTO CON MÁS GASTO", topSpentEstablishment ? formatReportMoney(topSpentEstablishment.amount) : "—", topSpentEstablishment?.name || "SIN ESTABLECIMIENTOS REGISTRADOS", "insight-card--max")}
					${createSummaryCard("ESTABLECIMIENTO CON MÁS PAGOS", topPaymentsEstablishment ? `${topPaymentsEstablishment.count} PAGOS` : "—", topPaymentsEstablishment ? `${topPaymentsEstablishment.name} · ${formatReportMoney(topPaymentsEstablishment.amount)}` : "SIN ESTABLECIMIENTOS REGISTRADOS")}
					${createAntSummaryCard(summary)}
				</div>
			</section>
			<footer class="footer"><span>GENERADO EL ${escapeHtml(new Date().toLocaleDateString("es-CO"))}</span><span>VALORES EN PESOS COLOMBIANOS (COP)</span></footer>
		</main>
	</body>
	</html>`;
};

const Transferencia = ({ isOpen, onClose }) => {
	const [accounts, setAccounts] = useState([]);
	const [sourceAccountId, setSourceAccountId] = useState("");
	const [destinationAccountId, setDestinationAccountId] = useState("");
	const [transferMode, setTransferMode] = useState("cuentas");
	const [formValues, setFormValues] = useState(initialForm);
	const [loanReturnable, setLoanReturnable] = useState(false);
	const [loanReturnDate, setLoanReturnDate] = useState("");
	const [reportMonth, setReportMonth] = useState(getLocalMonth());
	const [loading, setLoading] = useState(false);
	const sourceAccounts = accounts.filter((account) => account.tipoCuenta !== "credito");
	const destinationAccounts = accounts.filter((account) => account.id !== sourceAccountId);
	const selectedDestination = accounts.find((account) => account.id === destinationAccountId) || null;

	useEffect(() => {
		if (!isOpen) return undefined;

		const user = auth.currentUser;
		if (!user) return undefined;

		setSourceAccountId("");
		setDestinationAccountId("");
		setTransferMode("cuentas");
		setFormValues(initialForm);
		setLoanReturnable(false);
		setLoanReturnDate("");
		setReportMonth(getLocalMonth());
		setLoading(true);

		const accountsQuery = query(
			collection(db, "cuentas"),
			where("usuarioId", "==", user.uid)
		);
		return onSnapshot(accountsQuery, (snapshot) => {
			setAccounts(snapshot.docs.map((accountDoc) => ({
				id: accountDoc.id,
				...accountDoc.data(),
			})));
			setLoading(false);
		}, (error) => {
			console.error("Error cargando cuentas para transferir:", error);
			showToast("No se pudieron cargar las cuentas", "error");
			setLoading(false);
		});
	}, [isOpen]);

	const handleChange = (event) => {
		const { name, value } = event.target;
		if (name === "valor") {
			const digits = value.replace(/\D/g, "");
			setFormValues((previous) => ({
				...previous,
				valor: digits.replace(/\B(?=(\d{3})+(?!\d))/g, "."),
			}));
			return;
		}
		setFormValues((previous) => ({
			...previous,
			[name]: name === "descripcion" || name === "persona" ? value.toUpperCase() : value,
		}));
	};

	const handleSubmit = async (event) => {
		event.preventDefault();
		const user = auth.currentUser;
		const valor = Number(formValues.valor.replace(/\./g, ""));
		const source = accounts.find((account) => account.id === sourceAccountId);
		const destination = transferMode === "cuentas"
			? accounts.find((account) => account.id === destinationAccountId)
			: null;
		const persona = formValues.persona.trim();
		const descripcion = formValues.descripcion.trim();
		const isLoan = transferMode === "prestamo";

		if (!user) { showToast("Necesitas iniciar sesión", "error"); return; }
		if (!source) { showToast("Selecciona una cuenta de origen", "error"); return; }
		if (source.tipoCuenta === "credito") { showToast("Una tarjeta de crédito no puede ser origen de una transferencia", "error"); return; }
		if (transferMode === "cuentas" && !destination) { showToast("Selecciona una cuenta de destino", "error"); return; }
		if (destination && source.id === destination.id) { showToast("El origen y el destino deben ser diferentes", "error"); return; }
		if (transferMode !== "cuentas" && !persona) {
			showToast(isLoan ? "Indica a quién le prestas el dinero" : "Indica quién recibe la transferencia", "error");
			return;
		}
		if (transferMode === "persona" && !descripcion) {
			showToast("Indica el motivo de la transferencia", "error");
			return;
		}
		if (!Number.isSafeInteger(valor) || valor <= 0) { showToast("Ingresa un valor válido", "error"); return; }
		if (valor > Number(source.saldo || 0)) { showToast("Saldo insuficiente en la cuenta de origen", "error"); return; }
		if (isLoan) {
			if (loanReturnable && (!loanReturnDate || loanReturnDate < getLocalDate())) {
				showToast("Selecciona una fecha de posible retorno válida", "error");
				return;
			}
			setLoading(true);
			try {
				const sourceRef = doc(db, "cuentas", source.id);
				const movementRef = doc(collection(db, "movimientos"));
				await runTransaction(db, async (transaction) => {
					const sourceSnapshot = await transaction.get(sourceRef);
					if (!sourceSnapshot.exists()) throw new Error("CUENTA_NO_ENCONTRADA");
					const sourceData = sourceSnapshot.data();
					const sourceBalance = Number(sourceData.saldo || 0);
					if (sourceData.usuarioId !== user.uid || sourceData.tipoCuenta === "credito") {
						throw new Error("CUENTA_NO_ENCONTRADA");
					}
					if (valor > sourceBalance) throw new Error("SALDO_INSUFICIENTE");
					transaction.update(sourceRef, {
						saldo: sourceBalance - valor,
						ultimaActualizacion: serverTimestamp(),
					});
					transaction.set(movementRef, {
						userId: user.uid,
						usuarioId: user.uid,
						cuentaId: source.id,
						cuentaBanco: sourceData.banco || "",
						cuentaNombre: sourceData.nombre || "",
						tipo: "prestamo",
						valor,
						destinatarioNombre: persona.toUpperCase(),
						prestamoRetornable: loanReturnable,
						...(loanReturnable ? { fechaPosibleRetorno: loanReturnDate } : {}),
						descripcion: descripcion
							? `PRÉSTAMO A ${persona.toUpperCase()} · ${descripcion.toUpperCase()}`
							: `PRÉSTAMO A ${persona.toUpperCase()}`,
						fechaHora: new Date(),
						fechaCreacion: serverTimestamp(),
					});
				});
				setAccounts((current) => current.map((account) =>
					account.id === source.id
						? { ...account, saldo: Number(account.saldo || 0) - valor }
						: account
				));
				showToast("Préstamo registrado correctamente", "success");
				setFormValues(initialForm);
				setSourceAccountId("");
				setLoanReturnable(false);
				setLoanReturnDate("");
			} catch (error) {
				console.error("Error registrando préstamo:", error);
				showToast(
					error.message === "SALDO_INSUFICIENTE"
						? "Saldo insuficiente en la cuenta de origen"
						: error.message === "CUENTA_NO_ENCONTRADA"
							? "La cuenta de origen ya no está disponible"
							: "No se pudo registrar el préstamo",
					"error"
				);
			} finally {
				setLoading(false);
			}
			return;
		}
		const isCreditCardPayment = destination?.tipoCuenta === "credito";
		if (isCreditCardPayment && valor > Number(destination.deudaActual || 0)) {
			showToast("El abono no puede superar la deuda actual de la tarjeta", "error");
			return;
		}

		setLoading(true);
		try {
			const sourceRef = doc(db, "cuentas", source.id);
			const destinationRef = destination ? doc(db, "cuentas", destination.id) : null;
			const movementRef = doc(collection(db, "movimientos"));
			const statementObligations = isCreditCardPayment
				? (await getDocs(query(
					collection(db, "obligaciones"),
					where("usuarioId", "==", user.uid),
					where("tarjetaId", "==", destination.id),
					where("tipo", "==", "pago_tarjeta")
				))).docs
				.map((obligationDoc) => ({ id: obligationDoc.id, ref: obligationDoc.ref }))
				: [];

			await runTransaction(db, async (transaction) => {
				const sourceSnapshot = await transaction.get(sourceRef);
				const destinationSnapshot = destinationRef
					? await transaction.get(destinationRef)
					: null;
				if (!sourceSnapshot.exists() || (destinationSnapshot && !destinationSnapshot.exists())) {
					throw new Error("CUENTA_NO_ENCONTRADA");
				}
				const obligationSnapshots = await Promise.all(statementObligations.map(({ ref }) => transaction.get(ref)));

				const sourceData = sourceSnapshot.data();
				const destinationData = destinationSnapshot?.data();
				if (sourceData.tipoCuenta === "credito") throw new Error("TARJETA_NO_ES_ORIGEN");
				const sourceBalance = Number(sourceData.saldo || 0);
				if (valor > sourceBalance) throw new Error("SALDO_INSUFICIENTE");

				transaction.update(sourceRef, {
					saldo: sourceBalance - valor,
					ultimaActualizacion: serverTimestamp(),
				});
				if (destinationRef && destinationData) {
					if (destinationData.tipoCuenta === "credito") {
						const creditChanges = applyCreditPayment(destinationData, valor);
						transaction.update(destinationRef, {
							...creditChanges,
							ultimaActualizacion: serverTimestamp(),
						});
					} else {
						transaction.update(destinationRef, {
							saldo: Number(destinationData.saldo || 0) + valor,
							ultimaActualizacion: serverTimestamp(),
						});
					}
				}
				const obligationAbonos = [];
				if (isCreditCardPayment) {
					let unappliedPayment = valor;
					const currentStatements = obligationSnapshots
						.map((snapshot, index) => ({
							snapshot,
							...statementObligations[index],
						}))
						.filter(({ snapshot }) => snapshot.exists() && snapshot.data().activa)
						.sort((first, second) =>
							String(first.snapshot.data().fechaProximoPago)
								.localeCompare(String(second.snapshot.data().fechaProximoPago))
						);
					currentStatements.forEach(({ snapshot, id, ref }) => {
						const statement = snapshot.data();
						if (statement.usuarioId !== user.uid || statement.tarjetaId !== destination.id ||
							unappliedPayment <= 0) return;
						const currentAmount = Number(statement.montoPendiente ?? statement.valor ?? 0);
						const amountApplied = Math.min(currentAmount, unappliedPayment);
						if (amountApplied <= 0) return;
						const remaining = currentAmount - amountApplied;
						const paid = remaining <= 0;
						transaction.update(ref, {
							montoPendiente: remaining,
							activa: !paid,
							fechaUltimoPago: serverTimestamp(),
							...(paid ? { fechaUltimoPeriodoPagado: statement.fechaCorte } : {}),
							ultimaActualizacion: serverTimestamp(),
						});
						obligationAbonos.push({ obligacionId: id, valor: amountApplied });
						unappliedPayment -= amountApplied;
					});
				}
				transaction.set(movementRef, {
					userId: user.uid,
					usuarioId: user.uid,
					cuentaId: source.id,
					cuentaBanco: sourceData.banco,
					cuentaNombre: sourceData.nombre,
					...(destinationData ? {
						cuentaDestinoId: destination.id,
						cuentaDestinoBanco: destinationData.banco,
						cuentaDestinoNombre: destinationData.nombre,
					} : {
						tipoTransferencia: "externa",
						destinatarioNombre: persona.toUpperCase(),
					}),
					tipo: isCreditCardPayment ? "pago_tarjeta" : "transferencia",
					valor,
					...(obligationAbonos.length > 0 ? { obligacionAbonos: obligationAbonos } : {}),
					descripcion: descripcion.toUpperCase() || (isCreditCardPayment ? "ABONO TARJETA DE CREDITO" : "TRANSFERENCIA"),
					fechaHora: new Date(),
					fechaCreacion: serverTimestamp(),
				});
			});

			showToast(isCreditCardPayment ? "Abono aplicado; cupo de la tarjeta liberado" : "Transferencia registrada correctamente", "success");
			setFormValues(initialForm);
			setSourceAccountId("");
			setDestinationAccountId("");
		} catch (error) {
			console.error("Error registrando transferencia:", error);
			showToast(
					error.message === "SALDO_INSUFICIENTE"
					? "Saldo insuficiente en la cuenta de origen"
						: error.message === "PAYMENT_EXCEEDS_CREDIT_DEBT"
						? "El abono no puede superar la deuda actual de la tarjeta"
					: "No se pudo registrar la transferencia",
				"error"
			);
		} finally {
			setLoading(false);
		}
	};

	const handleGenerateMonthlyReport = async () => {
		const user = auth.currentUser;
		if (!user) {
			showToast("Necesitas iniciar sesión", "error");
			return;
		}
		if (!/^\d{4}-\d{2}$/.test(reportMonth)) {
			showToast("Selecciona un mes válido", "error");
			return;
		}
		const reportWindow = window.open("", "_blank");
		if (!reportWindow) {
			showToast("Permite las ventanas emergentes para generar el reporte", "error");
			return;
		}
		reportWindow.document.write("<title>Preparando reporte</title><p>Preparando reporte mensual...</p>");
		setLoading(true);
		try {
			const [byUserId, byUsuarioId, obligationsSnapshot] = await Promise.all([
				getDocs(query(collection(db, "movimientos"), where("userId", "==", user.uid))),
				getDocs(query(collection(db, "movimientos"), where("usuarioId", "==", user.uid))),
				getDocs(query(collection(db, "obligaciones"), where("usuarioId", "==", user.uid))),
			]);
			const movementsById = new Map(
				[...byUserId.docs, ...byUsuarioId.docs].map((movementDoc) => [
					movementDoc.id,
					{ id: movementDoc.id, ...movementDoc.data() },
				])
			);
			const obligations = obligationsSnapshot.docs.map((obligationDoc) => ({
				id: obligationDoc.id,
				...obligationDoc.data(),
			}));
			const reportData = getMonthlyReportData(
				[...movementsById.values()],
				accounts,
				reportMonth,
				obligations
			);
			reportWindow.document.open();
			reportWindow.document.write(createMonthlyReportHtml(reportData, reportMonth));
			reportWindow.document.close();
		} catch (error) {
			console.error("Error generando reporte mensual:", error);
			reportWindow.close();
			showToast("No se pudo generar el reporte mensual", "error");
		} finally {
			setLoading(false);
		}
	};

	if (!isOpen) return null;

	return (
		<div className="transfer-page">
			{loading && <Loading message="Procesando movimiento..." />}
			<section className="transfer-panel">
				<header className="transfer-header">
					<div>
						<h2>Transferir dinero</h2>
						<p>Mueve dinero entre tus cuentas o envíalo a otra persona.</p>
					</div>
					<button className="transfer-close" type="button" onClick={onClose}>Cerrar</button>
				</header>

				<div className="transfer-mode" role="tablist" aria-label="Tipo de movimiento">
					<button
						type="button"
						role="tab"
						aria-selected={transferMode === "cuentas"}
						className={transferMode === "cuentas" ? "transfer-mode__button is-active" : "transfer-mode__button"}
						onClick={() => { setTransferMode("cuentas"); setDestinationAccountId(""); }}
					>
						Entre mis cuentas
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={transferMode === "persona"}
						className={transferMode === "persona" ? "transfer-mode__button is-active" : "transfer-mode__button"}
						onClick={() => { setTransferMode("persona"); setDestinationAccountId(""); }}
					>
						A otra persona
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={transferMode === "prestamo"}
						className={transferMode === "prestamo" ? "transfer-mode__button is-active" : "transfer-mode__button"}
						onClick={() => { setTransferMode("prestamo"); setDestinationAccountId(""); }}
					>
						Prestar dinero
					</button>
				</div>

				<form className="transfer-form" onSubmit={handleSubmit}>
					<div className="transfer-field">
						<label htmlFor="transfer-source">Desde</label>
						<select id="transfer-source" value={sourceAccountId} onChange={(event) => setSourceAccountId(event.target.value)}>
							<option value="">Selecciona cuenta de origen</option>
							{sourceAccounts.map((account) => (
								<option key={account.id} value={account.id}>
									{account.banco} - {account.nombre} (${formatMoney(account.saldo)})
								</option>
							))}
						</select>
					</div>

					{transferMode === "cuentas" ? (
						<div className="transfer-field">
							<label htmlFor="transfer-destination">Hacia</label>
							<select id="transfer-destination" value={destinationAccountId} onChange={(event) => setDestinationAccountId(event.target.value)}>
								<option value="">Selecciona cuenta de destino</option>
								{destinationAccounts.map((account) => (
									<option key={account.id} value={account.id}>
										{account.banco} - {account.nombre} ({account.tipoCuenta === "credito"
											? `Disponible $${formatMoney(account.saldo)} · Deuda $${formatMoney(account.deudaActual)}`
											: `$${formatMoney(account.saldo)}`})
									</option>
								))}
							</select>
						</div>
					) : (
						<div className="transfer-field">
							<label htmlFor="transfer-person">
								{transferMode === "prestamo" ? "Persona a quien prestas" : "Persona"}
							</label>
							<input
								id="transfer-person"
								name="persona"
								type="text"
								placeholder="Nombre de quien recibe"
								value={formValues.persona}
								onChange={handleChange}
								required
							/>
						</div>
					)}

					<div className="transfer-field">
						<label htmlFor="transfer-value">Valor</label>
						<input
							id="transfer-value"
							name="valor"
							type="text"
							inputMode="numeric"
							placeholder="0"
							value={formValues.valor}
							onChange={handleChange}
						/>
					</div>

					<div className="transfer-field">
						<label htmlFor="transfer-description">
							{transferMode === "prestamo" ? "Motivo (opcional)" : transferMode === "persona" ? "Motivo" : "Descripción (opcional)"}
						</label>
						<input
							id="transfer-description"
							name="descripcion"
							type="text"
							placeholder={transferMode === "prestamo"
								? "Ej. Ayuda para una emergencia"
								: transferMode === "persona" ? "Ej. Pago de préstamo" : "Ej. Ahorro mensual"}
							value={formValues.descripcion}
							onChange={handleChange}
							required={transferMode === "persona"}
						/>
					</div>

					{transferMode === "prestamo" && (
						<>
							<label className="transfer-returnable">
								<input
									type="checkbox"
									checked={loanReturnable}
									onChange={(event) => {
										setLoanReturnable(event.target.checked);
										if (!event.target.checked) setLoanReturnDate("");
									}}
								/>
								<span>
									<strong>Préstamo retornable</strong>
									<small>Actívalo si la persona podría devolverte el dinero.</small>
								</span>
							</label>
							{loanReturnable && (
								<div className="transfer-field transfer-field--date">
									<label htmlFor="transfer-return-date">Fecha posible de retorno</label>
									<input
										id="transfer-return-date"
										type="date"
										min={getLocalDate()}
										value={loanReturnDate}
										onChange={(event) => setLoanReturnDate(event.target.value)}
										required
									/>
									<small>Indica una fecha estimada; podrás ajustarla según lo acordado.</small>
								</div>
							)}
						</>
					)}

					<button className="transfer-submit" type="submit" disabled={loading || sourceAccounts.length < 1 || (transferMode === "cuentas" && destinationAccounts.length < 1)}>
						{transferMode === "prestamo"
							? "Registrar préstamo"
							: transferMode === "persona" ? "Enviar transferencia" : selectedDestination?.tipoCuenta === "credito" ? "Abonar tarjeta" : "Transferir"}
					</button>
					{(sourceAccounts.length < 1 || (transferMode === "cuentas" && destinationAccounts.length < 1)) && !loading && (
						<p className="transfer-hint">
							{transferMode === "cuentas"
								? "Necesitas una cuenta de origen y otra cuenta o tarjeta de destino."
								: "Necesitas al menos una cuenta para enviar dinero."}
						</p>
					)}
				</form>

				<section className="transfer-report">
					<div>
						<h3>Reporte mensual</h3>
						<p>Consulta ingresos, salidas por cuenta y pagos de obligaciones para guardar el reporte como PDF.</p>
					</div>
					<label htmlFor="transfer-report-month">Mes del reporte</label>
					<div className="transfer-report__controls">
						<input
							id="transfer-report-month"
							type="month"
							value={reportMonth}
							onChange={(event) => setReportMonth(event.target.value)}
						/>
						<button type="button" onClick={handleGenerateMonthlyReport} disabled={loading}>
							Generar reporte PDF
						</button>
					</div>
				</section>
			</section>
		</div>
	);
};

export default Transferencia;
