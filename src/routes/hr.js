"use strict";
const { Router } = require("express");
const { authenticate } = require("../middleware/auth");
const { requirePermission } = require("../middleware/authorize");
const { requestAction } = require("../controllers/approvalsController");
const {
  createDepartmentRules, createJobTitleRules, createShiftPatternRules,
  createLeaveTypeRules, submitLeaveRequestRules, approveLeaveRules,
  onboardEmployeeRules, validate,
} = require("../utils/validators");

const setup       = require("../controllers/hrSetupController");
const employees   = require("../controllers/hrEmployeesController");
const documents   = require("../controllers/hrDocumentsController");
const leaves      = require("../controllers/hrLeavesController");
const attendance  = require("../controllers/hrAttendanceController");
const self        = require("../controllers/hrSelfController");
const payroll     = require("../controllers/hrPayrollController");
const performance = require("../controllers/hrPerformanceController");
const holidays    = require("../controllers/hrHolidaysController");
const recruitment = require("../controllers/hrRecruitmentController");

const router = Router();

// All HR routes require authentication
router.use(authenticate);

// ── Self-service routes (authenticate only — no requirePermission) ─────────────
// Any authenticated user with an Employee record can access these.

router.get   ("/self/me",                   self.getMe);
router.get   ("/self/attendance",           self.getMyAttendance);
router.post  ("/self/attendance/checkin",   self.checkIn);
router.post  ("/self/attendance/checkout",  self.checkOut);
router.get   ("/self/leaves/types",         self.getLeaveTypes);
router.get   ("/self/leaves/balances",      self.getMyLeaveBalances);
router.get   ("/self/leaves",               self.getMyLeaves);
router.post  ("/self/leaves",               self.submitLeave);
router.put   ("/self/leaves/:id/cancel",    self.cancelLeave);
router.put   ("/self/leaves/:id/adjust",    self.adjustLeave);
router.get   ("/self/shifts",               self.getMyShifts);
router.get   ("/self/disciplinary",                    self.getMyDisciplinary);
router.get   ("/self/documents",                       self.getMyDocuments);
router.get   ("/self/payroll",                         self.getMyPayroll);
router.get   ("/self/payroll/:id/pdf",                 self.getMyPayrollPdf);
router.get   ("/self/performance",                     self.getMyPerformance);
router.get   ("/self/notifications",                   self.getMyNotifications);
router.put   ("/self/notifications/mark-all-read",     self.markAllNotificationsRead);
router.put   ("/self/notifications/:id/read",          self.markNotificationRead);
router.delete("/self/notifications",                   self.clearNotifications);

// ── Business Setup ────────────────────────────────────────────────────────────

// Departments
router.get   ("/setup/departments",      requirePermission("hr.staff.view"),                                              setup.listDepartments);
router.post  ("/setup/departments",      requirePermission("hr.setup.departments"), createDepartmentRules, validate,      setup.createDepartment);
router.get   ("/setup/departments/tree", requirePermission("hr.staff.view"),                                              setup.getOrgChart);
router.get   ("/setup/departments/:id",  requirePermission("hr.staff.view"),                                              setup.getDepartment);
router.put   ("/setup/departments/:id",  requirePermission("hr.setup.departments"),                                       setup.updateDepartment);
router.delete("/setup/departments/:id",  requirePermission("hr.setup.departments"),                                       setup.deleteDepartment);

// Job Titles
router.get   ("/setup/job-titles",      requirePermission("hr.staff.view"),                                              setup.listJobTitles);
router.post  ("/setup/job-titles",      requirePermission("hr.setup.jobtitles"),  createJobTitleRules, validate,         setup.createJobTitle);
router.get   ("/setup/job-titles/:id",  requirePermission("hr.staff.view"),                                              setup.getJobTitle);
router.put   ("/setup/job-titles/:id",  requirePermission("hr.setup.jobtitles"),                                         setup.updateJobTitle);
router.delete("/setup/job-titles/:id",  requirePermission("hr.setup.jobtitles"),                                         setup.deleteJobTitle);

// Station Modules
router.get("/setup/stations/:stationId/modules", requirePermission("hr.staff.view"),              setup.getStationModules);
router.put("/setup/stations/:stationId/modules", requirePermission("stations.modules.configure"),  setup.updateStationModules);

// ── Employees ─────────────────────────────────────────────────────────────────

router.get   ("/employees",                      requirePermission("hr.staff.view"),    employees.listEmployees);
router.post  ("/employees",                      requirePermission("hr.staff.create"),  onboardEmployeeRules, validate, employees.createEmployee);
router.get   ("/employees/needs-invite",         requirePermission("hr.staff.view"),    employees.listNeedsInvite);
router.get   ("/employees/:id",                  requirePermission("hr.staff.view"),      employees.getEmployee);
router.put   ("/employees/:id",                  requirePermission("hr.staff.edit"),      employees.updateEmployee);
router.post  ("/employees/:id/terminate",        requirePermission("hr.staff.terminate"), employees.terminateEmployee);
router.post  ("/employees/:id/reactivate",       requirePermission("hr.staff.terminate"), employees.reactivateEmployee);
router.delete("/employees/:id",                  requirePermission("hr.staff.terminate"), requestAction("Employee"));

// Documents
router.get   ("/documents",         requirePermission("hr.staff.view"),   documents.listDocuments);
router.post  ("/documents",         requirePermission("hr.staff.edit"),   documents.createDocument);
router.get   ("/documents/:id",     requirePermission("hr.staff.view"),   documents.getDocument);
router.get   ("/documents/:id/download", requirePermission("hr.staff.view"), documents.downloadDocument);
router.put   ("/documents/:id",     requirePermission("hr.staff.edit"),   documents.updateDocument);
router.delete("/documents/:id",     requirePermission("hr.staff.edit"),   requestAction("EmployeeDocument"));

// Disciplinary — station-level list
router.get   ("/disciplinary",                         requirePermission("hr.disciplinary.view"),    employees.listAllDisciplinaryRecords);

// Disciplinary — per-employee
router.get   ("/employees/:id/disciplinary",           requirePermission("hr.disciplinary.view"),    employees.listDisciplinaryRecords);
router.post  ("/employees/:id/disciplinary",           requirePermission("hr.disciplinary.record"),  employees.createDisciplinaryRecord);
router.put   ("/employees/:id/disciplinary/:recordId", requirePermission("hr.disciplinary.record"),  employees.updateDisciplinaryRecord);

// ── Leave Management ──────────────────────────────────────────────────────────

// Public holidays
router.get   ("/holidays",     requirePermission("hr.leaves.view"),       holidays.listHolidays);
router.post  ("/holidays",     requirePermission("hr.setup.holidays"),    holidays.createHoliday);
router.put   ("/holidays/:id", requirePermission("hr.setup.holidays"),    holidays.updateHoliday);
router.delete("/holidays/:id", requirePermission("hr.setup.holidays"),    holidays.deleteHoliday);

// Leave types (admin/manager configure, all can view)
router.get   ("/leaves/types",       requirePermission("hr.leaves.view"),       leaves.listLeaveTypes);
router.post  ("/leaves/types",       requirePermission("hr.setup.leavetypes"), createLeaveTypeRules, validate, leaves.createLeaveType);
router.put   ("/leaves/types/:id",   requirePermission("hr.setup.leavetypes"),  leaves.updateLeaveType);
router.delete("/leaves/types/:id",   requirePermission("hr.setup.leavetypes"),  leaves.deleteLeaveType);

// Leave balances
router.get("/leaves/balances",       requirePermission("hr.leaves.view"),       leaves.getLeaveBalances);

// Leave requests
router.get   ("/leaves",                    requirePermission("hr.leaves.view"),    leaves.listLeaveRequests);
router.post  ("/leaves",                    requirePermission("hr.leaves.view"),    submitLeaveRequestRules, validate, leaves.submitLeaveRequest);
router.get   ("/leaves/export",             requirePermission("hr.leaves.view"),    leaves.exportLeaves);
router.post  ("/leaves/adjust-balance",     requirePermission("hr.leaves.manage"),  leaves.adjustLeaveBalance);
router.get   ("/leaves/:id",                requirePermission("hr.leaves.view"),    leaves.getLeaveRequest);
// No requirePermission — getLeaveSlip does its own access check (HR/manager OR
// the request's own employee), same pattern as the /self/leaves/* routes below.
router.get   ("/leaves/:id/slip",                                                    leaves.getLeaveSlip);
router.put   ("/leaves/:id/approve",        requirePermission("hr.leaves.approve"), approveLeaveRules, validate, leaves.approveLeaveRequest);
router.put   ("/leaves/:id/adjust",         requirePermission("hr.leaves.approve"), leaves.adjustLeaveRequest);
router.put   ("/leaves/:id/cancel",         requirePermission("hr.leaves.view"),    leaves.cancelLeaveRequest);

// ── Shifts ────────────────────────────────────────────────────────────────────

router.get   ("/shifts",                  requirePermission("hr.shifts.view"),   attendance.listShiftPatterns);
router.post  ("/shifts",                  requirePermission("hr.setup.shifts"),  createShiftPatternRules, validate, attendance.createShiftPattern);
router.put   ("/shifts/:id",              requirePermission("hr.setup.shifts"),   attendance.updateShiftPattern);
router.delete("/shifts/:id",              requirePermission("hr.setup.shifts"),   attendance.deleteShiftPattern);

// Shift assignments
router.get   ("/shifts/assignments",      requirePermission("hr.shifts.view"),   attendance.listShiftAssignments);
router.post  ("/shifts/assignments",      requirePermission("hr.shifts.manage"),  attendance.assignShift);

// ── Attendance ────────────────────────────────────────────────────────────────

router.get   ("/attendance",             requirePermission("hr.attendance.view"),    attendance.listAttendance);
router.post  ("/attendance/checkin",     requirePermission("hr.attendance.view"),    attendance.checkIn);
router.post  ("/attendance/checkout",    requirePermission("hr.attendance.view"),    attendance.checkOut);
router.post  ("/attendance/manual",      requirePermission("hr.attendance.record"),  attendance.upsertAttendance);

// ── Banks (public within auth) ────────────────────────────────────────────────

router.get("/banks",                  payroll.getBanks);
router.get("/banks/:code/branches",   payroll.getBankBranches);

// ── Payroll ───────────────────────────────────────────────────────────────────

router.get   ("/payroll/settings",     requirePermission("hr.payroll.view"),    payroll.getPayrollSettings);
router.put   ("/payroll/settings",     requirePermission("hr.payroll.process"), payroll.savePayrollSettings);
router.post  ("/payroll/run",          requirePermission("hr.payroll.process"), payroll.bulkRunPayroll);
router.post  ("/payroll/bulk-create",        requirePermission("hr.payroll.process"), payroll.bulkCreatePayroll);
router.put   ("/payroll/bulk-status",        requirePermission("hr.payroll.process"), payroll.bulkUpdateStatus);
router.post  ("/payroll/bulk-send-payslips", requirePermission("hr.payroll.view"),    payroll.bulkSendPayslips);
// Must come before /payroll/:id so "batches" isn't captured as an :id param.
router.get   ("/payroll/batches",                requirePermission("hr.payroll.view"),    payroll.listPayrollBatches);
router.get   ("/payroll/batches/:id",            requirePermission("hr.payroll.view"),    payroll.getPayrollBatch);
router.get   ("/payroll",                        requirePermission("hr.payroll.view"),    payroll.listPayrolls);
router.post  ("/payroll",                        requirePermission("hr.payroll.process"), payroll.createPayroll);
router.post  ("/payroll/:id/send-payslip",       requirePermission("hr.payroll.view"),    payroll.sendPayslip);
router.get   ("/payroll/:id/pdf",                requirePermission("hr.payroll.view"),    payroll.downloadPayslipPdf);
router.put   ("/payroll/:id",                    requirePermission("hr.payroll.process"), payroll.updatePayroll);
router.delete("/payroll/:id",                    requirePermission("hr.payroll.process"), requestAction("Payroll"));

// ── Performance Tasks ─────────────────────────────────────────────────────────

router.get   ("/performance",       requirePermission("hr.performance.view"),   performance.listTasks);
router.post  ("/performance",       requirePermission("hr.performance.manage"), performance.createTask);
router.put   ("/performance/:id",   requirePermission("hr.performance.manage"), performance.updateTask);
router.delete("/performance/:id",   requirePermission("hr.performance.manage"), performance.deleteTask);

// ── Recruitment ───────────────────────────────────────────────────────────────

// Jobs  (static subroutes before /:id)
router.get   ("/recruitment/jobs",                       requirePermission("hr.recruitment.view"),    recruitment.listJobs);
router.post  ("/recruitment/jobs",                       requirePermission("hr.recruitment.manage"),  recruitment.createJob);
router.post  ("/recruitment/jobs/generate-post",         requirePermission("hr.recruitment.manage"),  recruitment.generateJobPostAI);
router.put   ("/recruitment/jobs/:id",                   requirePermission("hr.recruitment.manage"),  recruitment.updateJob);
router.post  ("/recruitment/jobs/:id/publish",           requirePermission("hr.recruitment.manage"),  recruitment.publishJob);
router.post  ("/recruitment/jobs/:id/close",             requirePermission("hr.recruitment.manage"),  recruitment.closeJob);
router.delete("/recruitment/jobs/:id",                   requirePermission("hr.recruitment.manage"),  recruitment.deleteJob);
router.get   ("/recruitment/jobs/:id",                   requirePermission("hr.recruitment.view"),    recruitment.getJob);

// Applications
router.get   ("/recruitment/applications",               requirePermission("hr.recruitment.view"),    recruitment.listApplications);
router.get   ("/recruitment/applications/:id",           requirePermission("hr.recruitment.view"),    recruitment.getApplication);
router.put   ("/recruitment/applications/:id/stage",     requirePermission("hr.recruitment.manage"),  recruitment.updateApplicationStage);
router.put   ("/recruitment/applications/:id/notes",     requirePermission("hr.recruitment.view"),    recruitment.updateApplicationNotes);

// AI features
router.post  ("/recruitment/applications/:id/screen",   requirePermission("hr.recruitment.manage"),  recruitment.screenApplicationAI);
router.post  ("/recruitment/applications/:id/questions", requirePermission("hr.recruitment.manage"),  recruitment.generateInterviewQuestions);
router.post  ("/recruitment/jobs/:id/batch-screen",     requirePermission("hr.recruitment.manage"),  recruitment.batchScreenAI);

// Careers API keys (external embed access — Settings → Recruitment → API Access)
router.get   ("/recruitment/api-keys",     requirePermission("hr.recruitment.manage"), recruitment.listCareersApiKeys);
router.post  ("/recruitment/api-keys",     requirePermission("hr.recruitment.manage"), recruitment.createCareersApiKey);
router.delete("/recruitment/api-keys/:id", requirePermission("hr.recruitment.manage"), recruitment.revokeCareersApiKey);

module.exports = router;
