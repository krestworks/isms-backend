"use strict";
const { Router } = require("express");
const { authenticate } = require("../middleware/auth");
const { requirePermission } = require("../middleware/authorize");
const { requireModuleEnabled } = require("../middleware/moduleGate");
const { requestAction } = require("../controllers/approvalsController");
const c = require("../controllers/financeController");

const router = Router();
router.use(authenticate);
router.use(requireModuleEnabled("finance"));

// Revenue
router.get("/revenue",        requirePermission("finance.reports.view"),   c.listRevenue);
router.post("/revenue",       requirePermission("finance.revenue.record"), c.createRevenue);
router.put("/revenue/:id",    requirePermission("finance.revenue.record"), c.updateRevenue);
router.delete("/revenue/:id", requirePermission("finance.revenue.record"), requestAction("FinanceRevenue"));

// Expenses
router.get("/expenses",        requirePermission("finance.expenses.view"),    c.listExpenses);
router.post("/expenses",       requirePermission("finance.expenses.create"),  c.createExpense);
router.put("/expenses/:id",    requirePermission("finance.expenses.create"),  c.updateExpense);
router.delete("/expenses/:id", requirePermission("finance.expenses.approve"), requestAction("FinanceExpense"));

// P&L aggregation
router.get("/pl", requirePermission("finance.reports.view"), c.getProfitLoss);

// Budget
router.get("/budgets",        requirePermission("finance.reports.view"),   c.listBudgets);
router.post("/budgets",       requirePermission("finance.budgets.manage"), c.upsertBudget);
router.delete("/budgets/:id", requirePermission("finance.budgets.manage"), requestAction("FinanceBudget"));

// Budget vs Actual variance
router.get("/variance", requirePermission("finance.reports.view"), c.getVariance);

module.exports = router;
