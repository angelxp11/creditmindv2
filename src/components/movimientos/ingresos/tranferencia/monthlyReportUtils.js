const incomeTypes = new Set([
	"ingreso",
	"ingreso_interes",
	"ingreso_recurrente",
	"ingreso_rapido",
	"devolucion_prestamo",
]);

const getMovementDate = (movement) => {
	const value = movement.fechaHora || movement.fechaCreacion;
	const date = typeof value?.toDate === "function" ? value.toDate() : new Date(value);
	return Number.isNaN(date.getTime()) ? null : date;
};

const getMovementAmount = (value) => {
	if (typeof value === "number") return value;
	return Number(String(value ?? "").replace(/\./g, "").replace(",", ".")) || 0;
};

const getAccountLabel = (movement, accountsById) => {
	const account = accountsById.get(movement.cuentaId);
	if (account) return [account.banco, account.nombre].filter(Boolean).join(" · ");
	return [movement.cuentaBanco, movement.cuentaNombre].filter(Boolean).join(" · ") || "Cuenta no identificada";
};

const getIncomeReason = (movement) =>
	String(movement.descripcion || movement.nombre || movement.tipo || "Ingreso sin descripción").trim();

const getExpenseReason = (movement) => {
	if (movement.establecimiento) return String(movement.establecimiento).trim();
	if (movement.nombreEstablecimiento) return String(movement.nombreEstablecimiento).trim();
	if (movement.descripcion) return String(movement.descripcion).trim();
	if (movement.tipo === "prestamo") return `Préstamo a ${movement.destinatarioNombre || "persona"}`;
	if (movement.destinatarioNombre) return `Transferencia a ${movement.destinatarioNombre}`;
	return String(movement.tipo || "Salida sin descripción").replace(/_/g, " ");
};

const getPaymentMethodLabel = (movement, accountsById) =>
	getAccountLabel(movement, accountsById);

const getEstablishmentName = (movement) => {
	if (["pago_deuda", "pago_tarjeta", "prestamo", "transferencia"].includes(movement.tipo)) return "";
	return String(movement.nombreEstablecimiento || movement.establecimiento || "").trim();
};

const isIncome = (movement) =>
	incomeTypes.has(movement.tipo) ||
	(!movement.tipo && Boolean(movement.descripcion) && !movement.establecimiento);

const isMonthlyObligationPayment = (movement) =>
	movement.tipo === "pago_deuda" ||
	movement.origen === "obligacion" ||
	movement.origen === "obligacion_tarjeta" ||
	(Array.isArray(movement.obligacionAbonos) && movement.obligacionAbonos.length > 0);

const addReason = (reasonMap, description, amount) => {
	const reason = String(description || "Movimiento sin descripción").trim();
	const key = reason.toLocaleUpperCase("es-CO");
	const current = reasonMap.get(key) || { description: reason, amount: 0, count: 0, values: [] };
	current.amount += amount;
	current.count += 1;
	current.values.push(amount);
	reasonMap.set(key, current);
};

export const getLocalMonth = (date = new Date()) =>
	`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;

export const getMonthlyReportData = (movements, accounts, month, obligationsList = []) => {
	const accountsById = new Map(accounts.map((account) => [account.id, account]));
	const obligationsById = new Map(obligationsList.map((obligation) => [obligation.id, obligation]));
	const incomes = new Map();
	const expenses = new Map();
	const obligations = new Map();
	const paymentMethods = new Map();
	const expenseTypes = new Map();
	const antExpenseGroups = new Map();
	const establishments = new Map();
	const loans = [];
	const expenseTransactions = [];
	let totalIncome = 0;
	let totalExpenses = 0;
	let totalObligations = 0;

	movements.forEach((movement) => {
		const date = getMovementDate(movement);
		const amount = getMovementAmount(movement.valor);
		if (!date || getLocalMonth(date) !== month || amount <= 0) return;

		if (movement.tipo === "transferencia" && movement.cuentaDestinoId) return;

		const account = getAccountLabel(movement, accountsById);
		if (isIncome(movement)) {
			const current = incomes.get(account) || { account, amount: 0, reasons: new Map() };
			current.amount += amount;
			addReason(current.reasons, getIncomeReason(movement), amount);
			incomes.set(account, current);
			totalIncome += amount;
			return;
		}

		totalExpenses += amount;
		const currentExpense = expenses.get(account) || { account, amount: 0, reasons: new Map() };
		currentExpense.amount += amount;
		const expenseReason = getExpenseReason(movement);
		addReason(currentExpense.reasons, expenseReason, amount);
		expenses.set(account, currentExpense);
		expenseTransactions.push({ description: expenseReason, account, amount });

		const paymentMethod = getPaymentMethodLabel(movement, accountsById);
		const currentMethod = paymentMethods.get(paymentMethod) || { label: paymentMethod, amount: 0 };
		currentMethod.amount += amount;
		paymentMethods.set(paymentMethod, currentMethod);

		const expenseType = movement.tipo === "prestamo"
			? "PRÉSTAMOS"
			: isMonthlyObligationPayment(movement)
				? "OBLIGACIONES"
				: movement.tipo === "pago_tarjeta"
					? "PAGOS DE TARJETA"
					: movement.tipo === "transferencia"
						? "TRANSFERENCIAS"
						: "GASTOS Y COMPRAS";
		const currentType = expenseTypes.get(expenseType) || { label: expenseType, amount: 0 };
		currentType.amount += amount;
		expenseTypes.set(expenseType, currentType);
		const establishmentName = getEstablishmentName(movement);
		if (establishmentName) {
			const establishmentKey = establishmentName.toLocaleUpperCase("es-CO");
			const currentEstablishment = establishments.get(establishmentKey) || {
				name: establishmentName,
				amount: 0,
				count: 0,
				values: [],
			};
			currentEstablishment.amount += amount;
			currentEstablishment.count += 1;
			currentEstablishment.values.push(amount);
			establishments.set(establishmentKey, currentEstablishment);
		}
		if (expenseType === "GASTOS Y COMPRAS") {
			const key = `${account}|${expenseReason.toLocaleUpperCase("es-CO")}`;
			const currentAntExpense = antExpenseGroups.get(key) || {
				account,
				reasons: new Map(),
			};
			addReason(currentAntExpense.reasons, expenseReason, amount);
			antExpenseGroups.set(key, currentAntExpense);
		}

		if (movement.tipo === "prestamo") {
			loans.push({
				person: movement.destinatarioNombre || "Persona sin identificar",
				account,
				returnable: Boolean(movement.prestamoRetornable),
				returnDate: movement.fechaPosibleRetorno || "",
				amount,
			});
		}

		if (isMonthlyObligationPayment(movement)) {
			const payments = Array.isArray(movement.obligacionAbonos) && movement.obligacionAbonos.length
				? movement.obligacionAbonos.map((payment) => ({
					description: obligationsById.get(payment.obligacionId)?.nombre ||
						movement.establecimiento || movement.descripcion || movement.nombre || "Pago de obligación",
					amount: getMovementAmount(payment.valor),
				}))
				: [{
					description: obligationsById.get(movement.obligacionId)?.nombre ||
						movement.establecimiento || movement.descripcion || movement.nombre || "Pago de obligación",
					amount,
				}];
			payments.forEach(({ description, amount: obligationAmount }) => {
				if (obligationAmount <= 0) return;
				const key = `${description.toLocaleUpperCase("es-CO")}|${account.toLocaleUpperCase("es-CO")}`;
				const currentObligation = obligations.get(key) || {
					description,
					account,
					amount: 0,
					count: 0,
					values: [],
				};
				currentObligation.amount += obligationAmount;
				currentObligation.count += 1;
				currentObligation.values.push(obligationAmount);
				obligations.set(key, currentObligation);
				totalObligations += obligationAmount;
			});
		}
	});

	const sortByAmount = (first, second) => second.amount - first.amount;
	const withSortedReasons = (groups) => [...groups.values()]
		.map((group) => ({
			...group,
			reasons: [...group.reasons.values()].sort(sortByAmount),
		}))
		.sort(sortByAmount);
	const incomesByAccount = withSortedReasons(incomes);
	const expensesByAccount = withSortedReasons(expenses);
	const repeatedExpenseReasons = [...antExpenseGroups.values()].flatMap(({ account, reasons }) =>
		[...reasons.values()]
			.filter((reason) => reason.count > 1)
			.map((reason) => ({ ...reason, account }))
	);
	const loansByPerson = new Map();
	loans.forEach((loan) => {
		const person = String(loan.person).trim();
		const key = person.toLocaleUpperCase("es-CO");
		const current = loansByPerson.get(key) || { person, amount: 0, count: 0, values: [] };
		current.amount += loan.amount;
		current.count += 1;
		current.values.push(loan.amount);
		loansByPerson.set(key, current);
	});
	const expensesByValue = [...expenseTransactions].sort((first, second) => first.amount - second.amount);
	const loansByPersonList = [...loansByPerson.values()].sort(sortByAmount);
	const establishmentsByAmount = [...establishments.values()].sort(sortByAmount);
	const establishmentsByCount = [...establishments.values()].sort(
		(first, second) => second.count - first.count || second.amount - first.amount
	);
	return {
		incomesByAccount,
		expensesByAccount,
		paymentMethods: [...paymentMethods.values()].sort(sortByAmount),
		expenseTypes: [...expenseTypes.values()].sort(sortByAmount),
		establishments: establishmentsByAmount,
		obligations: [...obligations.values()].sort(sortByAmount),
		loans: loans.sort(sortByAmount),
		summary: {
			antExpensesTotal: repeatedExpenseReasons.reduce((total, reason) => total + reason.amount, 0),
			repeatedExpenseReasons: repeatedExpenseReasons.sort(sortByAmount),
			mostExpensiveExpense: expensesByValue[expensesByValue.length - 1] || null,
			leastExpensiveExpense: expensesByValue[0] || null,
			topIncomeAccount: incomesByAccount[0] || null,
			topLoanRecipient: loansByPersonList[0] || null,
			topPaymentMethod: [...paymentMethods.values()].sort(sortByAmount)[0] || null,
			topSpentEstablishment: establishmentsByAmount[0] || null,
			topPaymentsEstablishment: establishmentsByCount[0] || null,
		},
		totalIncome,
		totalExpenses,
		totalObligations,
	};
};
