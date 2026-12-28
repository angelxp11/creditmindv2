import { getLocalMonth, getMonthlyReportData } from "./monthlyReportUtils";

describe("monthly report utilities", () => {
	it("counts quick income entries on both split accounts as income", () => {
		const report = getMonthlyReportData([
			{
				tipo: "ingreso_rapido",
				descripcion: "Pago semanal",
				cuentaId: "checking",
				valor: 70000,
				fechaHora: "2026-12-03T10:00:00",
			},
			{
				tipo: "ingreso_rapido",
				descripcion: "Pago semanal",
				cuentaId: "savings",
				valor: 30000,
				fechaHora: "2026-12-03T10:00:00",
			},
		], [
			{ id: "checking", banco: "Banco A", nombre: "Corriente" },
			{ id: "savings", banco: "Banco B", nombre: "Ahorros" },
		], "2026-12");

		expect(report.totalIncome).toBe(100000);
		expect(report.incomesByAccount.map(({ account, amount }) => ({ account, amount }))).toEqual([
			{ account: "Banco A · Corriente", amount: 70000 },
			{ account: "Banco B · Ahorros", amount: 30000 },
		]);
	});

	it("summarizes monthly income, account outflows, loans, and obligation payments without internal transfers", () => {
		const movements = [
			{
				tipo: "ingreso_recurrente",
				descripcion: "Salario",
				cuentaId: "checking",
				valor: 2000000,
				fechaHora: "2026-12-03T10:00:00",
			},
			{
				tipo: "ingreso_interes",
				descripcion: "Intereses de ahorro",
				cuentaId: "checking",
				valor: 50000,
				fechaHora: "2026-12-05T10:00:00",
			},
			{
				tipo: "transferencia",
				cuentaId: "checking",
				cuentaDestinoId: "savings",
				valor: 300000,
				fechaHora: "2026-12-04T10:00:00",
			},
			{
				tipo: "pago_deuda",
				descripcion: "Cuota crédito",
				cuentaId: "checking",
				valor: 250000,
				fechaHora: "2026-12-06T10:00:00",
			},
			{
				tipo: "prestamo",
				destinatarioNombre: "Ana",
				prestamoRetornable: true,
				fechaPosibleRetorno: "2027-01-15",
				cuentaId: "savings",
				valor: 100000,
				fechaHora: "2026-12-08T10:00:00",
			},
			{
				tipo: "pago_tarjeta",
				descripcion: "Pago tarjeta",
				cuentaId: "checking",
				valor: 500000,
				obligacionAbonos: [{ obligacionId: "bill-1", valor: 450000 }],
				fechaHora: "2026-12-10T10:00:00",
			},
			{
				origen: "obligacion",
				obligacionId: "bill-2",
				establecimiento: "Servicio eléctrico",
				cuentaId: "checking",
				valor: 150000,
				fechaHora: "2026-12-11T10:00:00",
			},
			{
				origen: "obligacion",
				obligacionId: "bill-3",
				establecimiento: "Agua",
				cuentaId: "checking",
				valor: 100000,
				fechaHora: "2026-12-12T10:00:00",
			},
			{
				origen: "obligacion",
				obligacionId: "bill-4",
				establecimiento: "Arriendo",
				cuentaId: "checking",
				valor: 200000,
				fechaHora: "2026-12-13T10:00:00",
			},
		];

		const report = getMonthlyReportData(movements, [
			{ id: "checking", banco: "Banco A", nombre: "Corriente", tipoCuenta: "gastos" },
			{ id: "savings", banco: "Banco B", nombre: "Ahorros", tipoCuenta: "ahorros" },
		], "2026-12", [
			{ id: "bill-1", nombre: "Internet" },
			{ id: "bill-2", nombre: "Energía" },
			{ id: "bill-3", nombre: "Acueducto" },
			{ id: "bill-4", nombre: "Arriendo" },
		]);

		expect(report.totalIncome).toBe(2050000);
		expect(report.totalExpenses).toBe(1300000);
		expect(report.totalObligations).toBe(1150000);
		expect(report.incomesByAccount).toEqual([{
			account: "Banco A · Corriente",
			amount: 2050000,
			reasons: [
				{ description: "Salario", amount: 2000000, count: 1, values: [2000000] },
				{ description: "Intereses de ahorro", amount: 50000, count: 1, values: [50000] },
			],
		}]);
		expect(report.expensesByAccount).toEqual(expect.arrayContaining([
			expect.objectContaining({
				account: "Banco A · Corriente",
				amount: 1200000,
				reasons: expect.arrayContaining([
					{ description: "Cuota crédito", amount: 250000, count: 1, values: [250000] },
					{ description: "Pago tarjeta", amount: 500000, count: 1, values: [500000] },
				]),
			}),
			expect.objectContaining({
				account: "Banco B · Ahorros",
				amount: 100000,
				reasons: [{ description: "Préstamo a Ana", amount: 100000, count: 1, values: [100000] }],
			}),
		]));
		expect(report.paymentMethods).toEqual(expect.arrayContaining([
			{ label: "Banco A · Corriente", amount: 1200000 },
			{ label: "Banco B · Ahorros", amount: 100000 },
		]));
		expect(report.expenseTypes).toEqual(expect.arrayContaining([
			{ label: "OBLIGACIONES", amount: 1200000 },
			{ label: "PRÉSTAMOS", amount: 100000 },
		]));
		expect(report.obligations).toHaveLength(5);
		expect(report.obligations).toEqual(expect.arrayContaining([
			{ description: "Cuota crédito", account: "Banco A · Corriente", amount: 250000, count: 1, values: [250000] },
			{ description: "Internet", account: "Banco A · Corriente", amount: 450000, count: 1, values: [450000] },
			{ description: "Energía", account: "Banco A · Corriente", amount: 150000, count: 1, values: [150000] },
			{ description: "Acueducto", account: "Banco A · Corriente", amount: 100000, count: 1, values: [100000] },
			{ description: "Arriendo", account: "Banco A · Corriente", amount: 200000, count: 1, values: [200000] },
		]));
		expect(report.loans).toEqual([{
			person: "Ana",
			account: "Banco B · Ahorros",
			returnable: true,
			returnDate: "2027-01-15",
			amount: 100000,
		}]);
	});

	it("uses local year and month for the report selector", () => {
		expect(getLocalMonth(new Date(2026, 0, 3))).toBe("2026-01");
	});

	it("groups repeated reasons with their individual values and calculates monthly highlights", () => {
		const movements = [
			{ descripcion: "Nómina", cuentaId: "checking", valor: 100000, fechaHora: "2026-12-01T10:00:00" },
			{ descripcion: "Venta", cuentaId: "savings", valor: 250000, fechaHora: "2026-12-02T10:00:00" },
			...Array.from({ length: 5 }, (_, index) => ({
				establecimiento: "Café",
				nombreEstablecimiento: "Café",
				cuentaId: "checking",
				valor: 5000 + index * 1000,
				fechaHora: `2026-12-${String(index + 3).padStart(2, "0")}T10:00:00`,
			})),
			{ establecimiento: "Compra grande", nombreEstablecimiento: "Tienda Central", cuentaId: "checking", valor: 90000, fechaHora: "2026-12-10T10:00:00" },
			{ establecimiento: "Agua", nombreEstablecimiento: "Café", cuentaId: "checking", valor: 500, fechaHora: "2026-12-11T10:00:00" },
			{ tipo: "prestamo", destinatarioNombre: "Ana", cuentaId: "checking", valor: 60000, fechaHora: "2026-12-12T10:00:00" },
			{ tipo: "prestamo", destinatarioNombre: "Ana", cuentaId: "checking", valor: 60000, fechaHora: "2026-12-13T10:00:00" },
			{ tipo: "prestamo", destinatarioNombre: "Bea", cuentaId: "checking", valor: 50000, fechaHora: "2026-12-14T10:00:00" },
		];

		const report = getMonthlyReportData(movements, [
			{ id: "checking", banco: "Banco A", nombre: "Corriente", tipoCuenta: "gastos" },
			{ id: "savings", banco: "Banco B", nombre: "Ahorros", tipoCuenta: "ahorros" },
		], "2026-12");

		const expenses = report.expensesByAccount.find((item) => item.account === "Banco A · Corriente");
		expect(expenses.reasons).toContainEqual({
			description: "Café",
			amount: 35000,
			count: 5,
			values: [5000, 6000, 7000, 8000, 9000],
		});
		expect(report.summary.antExpensesTotal).toBe(35000);
		expect(report.summary.repeatedExpenseReasons).toHaveLength(1);
		expect(report.summary.mostExpensiveExpense).toMatchObject({
			description: "Compra grande",
			amount: 90000,
		});
		expect(report.summary.leastExpensiveExpense).toMatchObject({
			description: "Agua",
			amount: 500,
		});
		expect(report.summary.topIncomeAccount).toMatchObject({
			account: "Banco B · Ahorros",
			amount: 250000,
		});
		expect(report.summary.topLoanRecipient).toMatchObject({
			person: "Ana",
			count: 2,
			amount: 120000,
			values: [60000, 60000],
		});
		expect(report.summary.topSpentEstablishment).toMatchObject({
			name: "Tienda Central",
			amount: 90000,
		});
		expect(report.summary.topPaymentsEstablishment).toMatchObject({
			name: "Café",
			count: 6,
			amount: 35500,
		});
		expect(report.summary.topPaymentMethod).toMatchObject({
			label: "Banco A · Corriente",
		});
	});
});
