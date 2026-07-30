"use strict";
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const prisma = require("../config/prisma");
const { config } = require("../config/env");
const { resolveStation, canAccessStation, getAccountStationIds, stationScopeWhere } = require("../middleware/station");
const { sendInviteEmail } = require("../services/emailService");
const { sendSMS } = require("../services/smsService");
const { ensureBalance } = require("../services/leaveAccrualService");

const INVITE_TTL_MS = 48 * 60 * 60 * 1000;
const generateInviteToken = () => crypto.randomBytes(32).toString("hex");

const EMPLOYMENT_TYPES = ["FullTime", "PartTime", "Contract", "Intern"];
const GENDERS          = ["Male", "Female", "Other"];

async function buildEmployeeSummary(emp) {
  return {
    id: emp.id,
    // Display name: prefer linked user, fall back to HR-only name field
    name: emp.user?.name ?? emp.name ?? null,
    employeeNumber: emp.employeeNumber,
    stationId: emp.stationId,
    employmentType: emp.employmentType,
    contractType: emp.contractType,
    startDate: emp.startDate,
    endDate: emp.endDate,
    gender: emp.gender,
    nationalId: emp.nationalId,
    dateOfBirth: emp.dateOfBirth,
    address: emp.address,
    emergencyContact: emp.emergencyContact ? JSON.parse(emp.emergencyContact) : null,
    bankDetails: emp.bankDetails ? JSON.parse(emp.bankDetails) : null,
    kraPin: emp.kraPin,
    shaNo: emp.shaNo,
    nssfNo: emp.nssfNo,
    paymentMethod: emp.paymentMethod,
    salaryGrade: emp.salaryGrade,
    basicSalary: emp.basicSalary,
    workModules: emp.workModules ? JSON.parse(emp.workModules) : null,
    status: emp.status,
    terminatedAt: emp.terminatedAt,
    terminationNote: emp.terminationNote,
    createdAt: emp.createdAt,
    updatedAt: emp.updatedAt,
    user: emp.user
      ? { id: emp.user.id, name: emp.user.name, email: emp.user.email, phone: emp.user.phone, activeRole: emp.user.activeRole, status: emp.user.status }
      : null,
    department: emp.department ? { id: emp.department.id, name: emp.department.name } : null,
    jobTitle: emp.jobTitle ? { id: emp.jobTitle.id, title: emp.jobTitle.title, grade: emp.jobTitle.grade } : null,
  };
}

const EMPLOYEE_INCLUDE = {
  user: { select: { id: true, name: true, email: true, phone: true, activeRole: true, status: true } },
  department: { select: { id: true, name: true } },
  jobTitle: { select: { id: true, title: true, grade: true } },
};

// ── GET /hr/employees ─────────────────────────────────────────────────────────

async function listEmployees(req, res, next) {
  try {
    const stationId = await resolveStation(req);
    const { status, departmentId, employmentType, module: moduleFilter, page = "1", limit = "25" } = req.query;
    const pageNum  = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(500, Math.max(1, parseInt(limit, 10) || 25));

    const where = {};
    if (status)         where.status         = status;
    if (departmentId)   where.departmentId   = departmentId;
    if (employmentType) where.employmentType = employmentType;
    if (moduleFilter)   where.workModules    = { contains: moduleFilter };

    if (stationId) {
      where.stationId = stationId;
    } else if (req.user.accountId) {
      const accountStationIds = await getAccountStationIds(req.user.accountId);
      if (accountStationIds && accountStationIds.length > 0) {
        where.stationId = { in: accountStationIds };
      } else {
        // Account exists but no stations — return nothing
        where.stationId = "__none__";
      }
    }

    const [employees, total] = await prisma.$transaction([
      prisma.employee.findMany({
        where,
        include: EMPLOYEE_INCLUDE,
        orderBy: { createdAt: "desc" },
        skip: (pageNum - 1) * limitNum,
        take: limitNum,
      }),
      prisma.employee.count({ where }),
    ]);

    const data = await Promise.all(employees.map(buildEmployeeSummary));
    res.json({ success: true, data, meta: { page: pageNum, limit: limitNum, total, pages: Math.ceil(total / limitNum) } });
  } catch (err) {
    next(err);
  }
}

// ── POST /hr/employees (onboard) ──────────────────────────────────────────────

async function createEmployee(req, res, next) {
  try {
    const {
      userId,
      email, password, name, phone,
      employeeNumber,
      departmentId, jobTitleId,
      employmentType = "FullTime", contractType,
      startDate, endDate,
      nationalId, dateOfBirth, gender, address,
      emergencyContact, bankDetails,
      kraPin, shaNo, nssfNo, paymentMethod,
      salaryGrade, basicSalary,
      workModules,
    } = req.body;

    // Resolve station: admins use x-station-id header; others use homeLocation.
    // Fall back to body.stationId so that users without a homeLocation can still
    // specify which station to onboard into (the permission check already passed).
    const stationId = (await resolveStation(req)) || req.body.stationId || null;
    if (!stationId) {
      return res.status(422).json({ success: false, message: "Station context required. Select a station in the form, or ask an admin to set your home station." });
    }

    if (!startDate) return res.status(422).json({ success: false, message: "startDate is required" });
    if (!EMPLOYMENT_TYPES.includes(employmentType)) {
      return res.status(422).json({ success: false, message: `employmentType must be one of: ${EMPLOYMENT_TYPES.join(", ")}` });
    }
    if (gender && !GENDERS.includes(gender)) {
      return res.status(422).json({ success: false, message: `gender must be one of: ${GENDERS.join(", ")}` });
    }

    // Mandatory contact/identity details — an employee can never be onboarded
    // without a name, phone, and email. When linking a pre-existing user
    // (userId provided) these are validated against that user's own profile
    // further down, once it's fetched.
    if (!userId) {
      if (!name || !name.trim())   return res.status(422).json({ success: false, message: "Full name is required to onboard an employee" });
      if (!email || !email.trim()) return res.status(422).json({ success: false, message: "Email is required to onboard an employee (used to create their login account)" });
      if (!phone || !phone.trim()) return res.status(422).json({ success: false, message: "Phone number is required to onboard an employee" });
    }

    // Mandatory payment details — an employee can never be onboarded without
    // a way to pay them.
    if (!paymentMethod) {
      return res.status(422).json({ success: false, message: "Payment method is required to onboard an employee" });
    }
    if (basicSalary == null || basicSalary === "" || parseFloat(basicSalary) <= 0) {
      return res.status(422).json({ success: false, message: "Basic salary is required and must be greater than 0" });
    }
    if (paymentMethod === "Bank" && !bankDetails?.accountNo) {
      return res.status(422).json({ success: false, message: "Bank account number is required for the Bank payment method" });
    }
    if (paymentMethod === "MobileMoney" && !bankDetails?.accountNo) {
      return res.status(422).json({ success: false, message: "Mobile money number is required for the Mobile Money payment method" });
    }

    const station = await prisma.station.findUnique({ where: { id: stationId } });
    if (!station) return res.status(404).json({ success: false, message: "Station not found" });

    // Generate or validate employee number — [STATION_PREFIX][YY]-[NNNN]
    let empNumber = employeeNumber?.trim();
    if (!empNumber) {
      // Derive prefix from station name: first 3 uppercase letters
      const prefix = station.name.replace(/[^A-Za-z0-9]/g, "").slice(0, 3).toUpperCase();
      const yy = String(new Date().getFullYear()).slice(-2);
      const stationCount = await prisma.employee.count({ where: { stationId } });
      empNumber = `${prefix}${yy}-${String(stationCount + 1).padStart(4, "0")}`;
    } else {
      const existing = await prisma.employee.findUnique({ where: { employeeNumber: empNumber } });
      if (existing) return res.status(409).json({ success: false, message: "Employee number already in use" });
    }

    let resolvedUserId = userId || null;
    let inviteEmailResult = null;

    if (resolvedUserId) {
      // Mode A: Link to an existing system user
      const existingUser = await prisma.user.findUnique({ where: { id: resolvedUserId } });
      if (!existingUser) return res.status(404).json({ success: false, message: "User not found" });
      if (!existingUser.name || !existingUser.email || !existingUser.phone) {
        return res.status(422).json({
          success: false,
          message: "The selected user is missing a name, email, or phone number. Update their profile before onboarding them as an employee.",
        });
      }
      const alreadyEmployee = await prisma.employee.findUnique({ where: { userId: resolvedUserId } });
      if (alreadyEmployee) return res.status(409).json({ success: false, message: "This user is already linked to an employee record" });
      await prisma.user.update({
        where: { id: resolvedUserId },
        data: { isEmployee: true, employeeId: empNumber, homeLocation: stationId },
      });
    } else if (email) {
      // Mode B: Email provided — create a Pending system user with invite token so they set their own password
      if (!name) return res.status(422).json({ success: false, message: "name is required when creating an account via email" });
      const existingUser = await prisma.user.findUnique({ where: { email } });
      if (existingUser) return res.status(409).json({ success: false, message: "A user with this email already exists" });

      const inviteToken = generateInviteToken();
      const newUser = await prisma.user.create({
        data: {
          email,
          password: "",
          name,
          phone: phone || undefined,
          employeeId: empNumber,
          isEmployee: true,
          activeRole: "Employee",
          homeLocation: stationId,
          status: "Pending",
          inviteToken,
          inviteTokenExpiry: new Date(Date.now() + INVITE_TTL_MS),
        },
      });
      const empRole = await prisma.role.findUnique({ where: { name: "Employee" } });
      if (empRole) {
        await prisma.userRole.create({ data: { userId: newUser.id, roleId: empRole.id, stationId: "global" } });
      }
      resolvedUserId = newUser.id;

      // Send the activation invite — previously this only echoed a dev link and
      // never actually emailed the new employee anything.
      inviteEmailResult = await sendInviteEmail(email, name, inviteToken, "Employee");
      if (phone) {
        const link = `${config.frontendUrl}/activate?token=${inviteToken}`;
        sendSMS(phone, `You've been added to ISMS as Employee. Activate your account: ${link}`).catch(() => {});
      }
      if (!inviteEmailResult.sent) {
        console.error(`[HR] Onboarding invite email failed for ${email}: ${inviteEmailResult.reason}`);
      }
    }
    // Mode C: No userId, no email — HR-only record. userId stays null, name stored in Employee.name.

    const employee = await prisma.employee.create({
      data: {
        userId: resolvedUserId,
        name: resolvedUserId ? null : (name || null), // only store name here when truly unlinked
        employeeNumber: empNumber,
        stationId,
        departmentId: departmentId || null,
        jobTitleId: jobTitleId || null,
        employmentType,
        contractType: contractType || null,
        startDate: new Date(startDate),
        endDate: endDate ? new Date(endDate) : null,
        nationalId: nationalId || null,
        dateOfBirth: dateOfBirth ? new Date(dateOfBirth) : null,
        gender: gender || null,
        address: address || null,
        emergencyContact: emergencyContact ? JSON.stringify(emergencyContact) : null,
        bankDetails: bankDetails ? JSON.stringify(bankDetails) : null,
        kraPin: kraPin || null,
        shaNo: shaNo || null,
        nssfNo: nssfNo || null,
        paymentMethod: paymentMethod || null,
        salaryGrade: salaryGrade || null,
        basicSalary: basicSalary ? parseFloat(basicSalary) : null,
        workModules: Array.isArray(workModules) ? JSON.stringify(workModules) : (workModules || null),
        status: "Active",
      },
      include: EMPLOYEE_INCLUDE,
    });

    // Seed leave balances from active leave types for this station. "annual"
    // types get the full daysAllowed immediately; "monthly" accrual types are
    // pro-rated from the employee's start date instead of front-loaded — see
    // leaveAccrualService.ensureBalance (same logic used when a balance is
    // created lazily later, kept in sync here to avoid a second code path).
    const leaveTypes = await prisma.leaveType.findMany({
      where: { isActive: true, OR: [{ stationId }, { stationId: "global" }] },
    });
    const year = new Date().getFullYear();
    for (const lt of leaveTypes) {
      await ensureBalance(employee, lt, year);
    }

    const summary = await buildEmployeeSummary(employee);

    res.status(201).json({
      success: true,
      message: (inviteEmailResult && !inviteEmailResult.sent)
        ? `Employee onboarded, but the activation invite email failed to send (${inviteEmailResult.reason}). Use "Resend Invite" once the issue is fixed.`
        : "Employee onboarded successfully",
      data: summary,
      ...(inviteEmailResult ? { emailSent: inviteEmailResult.sent } : {}),
    });
  } catch (err) {
    next(err);
  }
}

// ── GET /hr/employees/needs-invite ────────────────────────────────────────────
// Returns employees that have no system account (userId=null) or whose linked
// account is still Pending activation. Used by the "Add User from HR" flow.

async function listNeedsInvite(req, res, next) {
  try {
    const stationId = await resolveStation(req);
    const stationFilter = stationId
      ? { stationId }
      : req.user.accountId
        ? { stationId: { in: await getAccountStationIds(req.user.accountId) ?? [] } }
        : {};

    const where = {
      ...stationFilter,
      OR: [
        { userId: null },
        { user: { status: "Pending" } },
      ],
    };

    const employees = await prisma.employee.findMany({
      where,
      include: EMPLOYEE_INCLUDE,
      orderBy: { createdAt: "desc" },
      take: 500,
    });

    const data = await Promise.all(employees.map(buildEmployeeSummary));
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

// ── GET /hr/employees/:id ─────────────────────────────────────────────────────

async function getEmployee(req, res, next) {
  try {
    const emp = await prisma.employee.findUnique({
      where: { id: req.params.id },
      include: {
        ...EMPLOYEE_INCLUDE,
        leaveBalances: { include: { leaveType: { select: { id: true, name: true, isPaid: true } } } },
        shiftAssignments: {
          include: { shiftPattern: { select: { id: true, name: true, startTime: true, endTime: true } } },
          orderBy: { date: "desc" },
          take: 10,
        },
      },
    });
    if (!emp) return res.status(404).json({ success: false, message: "Employee not found" });

    if (!await canAccessStation(req, emp.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    res.json({ success: true, data: await buildEmployeeSummary(emp) });
  } catch (err) {
    next(err);
  }
}

// ── PUT /hr/employees/:id ─────────────────────────────────────────────────────

async function updateEmployee(req, res, next) {
  try {
    const { id } = req.params;
    const {
      departmentId, jobTitleId,
      employmentType, contractType,
      startDate, endDate,
      nationalId, dateOfBirth, gender, address,
      emergencyContact, bankDetails,
      kraPin, shaNo, nssfNo, paymentMethod,
      salaryGrade, basicSalary,
      workModules,
      // stationId intentionally not accepted — use the admin transfer endpoint
    } = req.body;

    const emp = await prisma.employee.findUnique({ where: { id } });
    if (!emp) return res.status(404).json({ success: false, message: "Employee not found" });
    if (emp.status === "Terminated") {
      return res.status(409).json({ success: false, message: "Cannot edit a terminated employee" });
    }

    if (!await canAccessStation(req, emp.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    if (employmentType && !EMPLOYMENT_TYPES.includes(employmentType)) {
      return res.status(422).json({ success: false, message: `employmentType must be one of: ${EMPLOYMENT_TYPES.join(", ")}` });
    }

    const updated = await prisma.employee.update({
      where: { id },
      data: {
        departmentId:    departmentId   !== undefined ? (departmentId   || null) : undefined,
        jobTitleId:      jobTitleId     !== undefined ? (jobTitleId     || null) : undefined,
        employmentType:  employmentType || undefined,
        contractType:    contractType   !== undefined ? (contractType   || null) : undefined,
        startDate:       startDate ? new Date(startDate) : undefined,
        endDate:         endDate   !== undefined ? (endDate ? new Date(endDate) : null) : undefined,
        nationalId:      nationalId     !== undefined ? (nationalId     || null) : undefined,
        dateOfBirth:     dateOfBirth    !== undefined ? (dateOfBirth ? new Date(dateOfBirth) : null) : undefined,
        gender:          gender         !== undefined ? (gender         || null) : undefined,
        address:         address        !== undefined ? (address        || null) : undefined,
        emergencyContact: emergencyContact !== undefined ? (emergencyContact ? JSON.stringify(emergencyContact) : null) : undefined,
        bankDetails:     bankDetails    !== undefined ? (bankDetails ? JSON.stringify(bankDetails) : null) : undefined,
        kraPin:          kraPin         !== undefined ? (kraPin    || null) : undefined,
        shaNo:           shaNo          !== undefined ? (shaNo     || null) : undefined,
        nssfNo:          nssfNo         !== undefined ? (nssfNo    || null) : undefined,
        paymentMethod:   paymentMethod  !== undefined ? (paymentMethod || null) : undefined,
        salaryGrade:     salaryGrade    !== undefined ? (salaryGrade    || null) : undefined,
        basicSalary:     basicSalary    !== undefined ? (basicSalary ? parseFloat(basicSalary) : null) : undefined,
        workModules:     workModules    !== undefined ? (Array.isArray(workModules) ? JSON.stringify(workModules) : (workModules || null)) : undefined,
      },
      include: EMPLOYEE_INCLUDE,
    });

    res.json({ success: true, message: "Employee updated", data: await buildEmployeeSummary(updated) });
  } catch (err) {
    next(err);
  }
}

// ── POST /hr/employees/:id/terminate ─────────────────────────────────────────

async function terminateEmployee(req, res, next) {
  try {
    const { id } = req.params;
    const { note, terminatedAt } = req.body;

    const emp = await prisma.employee.findUnique({ where: { id }, include: { user: true } });
    if (!emp) return res.status(404).json({ success: false, message: "Employee not found" });
    if (emp.status === "Terminated") {
      return res.status(409).json({ success: false, message: "Employee is already terminated" });
    }

    if (!await canAccessStation(req, emp.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const terminationDate = terminatedAt ? new Date(terminatedAt) : new Date();

    const ops = [
      prisma.employee.update({
        where: { id },
        data: { status: "Terminated", terminatedAt: terminationDate, terminationNote: note || null },
      }),
    ];
    if (emp.userId) {
      ops.push(prisma.user.update({ where: { id: emp.userId }, data: { status: "Inactive" } }));
    }
    await prisma.$transaction(ops);

    res.json({ success: true, message: "Employee terminated", data: { id, terminatedAt: terminationDate } });
  } catch (err) {
    next(err);
  }
}

// ── POST /hr/employees/:id/reactivate ────────────────────────────────────────

async function reactivateEmployee(req, res, next) {
  try {
    const { id } = req.params;
    const emp = await prisma.employee.findUnique({ where: { id }, include: { user: true } });
    if (!emp) return res.status(404).json({ success: false, message: "Employee not found" });
    if (emp.status !== "Terminated") {
      return res.status(409).json({ success: false, message: "Employee is not terminated" });
    }
    if (!await canAccessStation(req, emp.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const ops = [
      prisma.employee.update({
        where: { id },
        data: { status: "Active", terminatedAt: null, terminationNote: null },
      }),
    ];
    if (emp.userId) {
      ops.push(prisma.user.update({ where: { id: emp.userId }, data: { status: "Active" } }));
    }
    await prisma.$transaction(ops);

    res.json({ success: true, message: "Employee reactivated", data: { id, status: "Active" } });
  } catch (err) { next(err); }
}

// ── DELETE /hr/employees/:id ──────────────────────────────────────────────────

// Core delete — extracted so it can run as the `execute` step of an approved
// ApprovalRequest (see approvalRegistrations.js). The station-access check
// that used to live here is now covered twice over by the approval engine:
// once when the request permission is checked (scoped to the requester's
// x-station-id), and again when the approver's permission is checked against
// the same stored stationId at approval time.
async function deleteEmployeeCore(id) {
  const emp = await prisma.employee.findUnique({ where: { id } });
  if (!emp) throw Object.assign(new Error("Employee not found"), { status: 404 });
  if (emp.status !== "Terminated") {
    throw Object.assign(new Error("Only terminated employees can be deleted. Terminate first."), { status: 409 });
  }
  await prisma.employee.delete({ where: { id } });
  return { id };
}

// ── GET /hr/disciplinary (station-level) ──────────────────────────────────────

async function listAllDisciplinaryRecords(req, res, next) {
  try {
    const { employeeId, stage, category } = req.query;
    const where = {};
    if (employeeId) {
      where.employeeId = employeeId;
    } else {
      const scopeWhere = await stationScopeWhere(req);
      if (Object.keys(scopeWhere).length > 0) where.employee = scopeWhere;
    }
    if (stage)    where.stage    = stage;
    if (category) where.category = category;

    const records = await prisma.disciplinaryRecord.findMany({
      where,
      include: {
        employee: {
          select: {
            id: true,
            employeeNumber: true,
            name: true,
            user: { select: { id: true, name: true } },
            department: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: { date: "desc" },
    });

    res.json({ success: true, data: records });
  } catch (err) {
    next(err);
  }
}

// ── GET/POST /hr/employees/:id/disciplinary ───────────────────────────────────

async function listDisciplinaryRecords(req, res, next) {
  try {
    const emp = await prisma.employee.findUnique({ where: { id: req.params.id } });
    if (!emp) return res.status(404).json({ success: false, message: "Employee not found" });

    if (!await canAccessStation(req, emp.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const records = await prisma.disciplinaryRecord.findMany({
      where: { employeeId: req.params.id },
      orderBy: { date: "desc" },
    });

    res.json({ success: true, data: records });
  } catch (err) {
    next(err);
  }
}

async function createDisciplinaryRecord(req, res, next) {
  try {
    const { id: employeeId } = req.params;
    const { category, offence, description, date, reportedBy, stage, outcome, hearingDate, appeal, notes } = req.body;

    if (!description) return res.status(422).json({ success: false, message: "description is required" });

    const emp = await prisma.employee.findUnique({ where: { id: employeeId } });
    if (!emp) return res.status(404).json({ success: false, message: "Employee not found" });

    if (!await canAccessStation(req, emp.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const record = await prisma.disciplinaryRecord.create({
      data: {
        employeeId,
        caseRef: `DISC-${new Date().getFullYear()}-${Date.now().toString(36).toUpperCase()}`,
        category: category || "Misconduct",
        offence:  offence  || null,
        description,
        date:       date        ? new Date(date)        : new Date(),
        reportedBy: reportedBy  || null,
        stage:      stage       || "Informal Action",
        outcome:    outcome     || null,
        hearingDate: hearingDate ? new Date(hearingDate) : null,
        appeal:     appeal      ? JSON.stringify(appeal) : null,
        notes:      notes       || null,
        recordedBy: req.user.sub,
      },
    });

    res.status(201).json({ success: true, message: "Disciplinary record added", data: record });
  } catch (err) {
    next(err);
  }
}

async function updateDisciplinaryRecord(req, res, next) {
  try {
    const { id: employeeId, recordId } = req.params;
    const { category, offence, description, date, reportedBy, stage, outcome, hearingDate, appeal, notes } = req.body;

    const emp = await prisma.employee.findUnique({ where: { id: employeeId } });
    if (!emp) return res.status(404).json({ success: false, message: "Employee not found" });
    if (!await canAccessStation(req, emp.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const data = {};
    if (category    !== undefined) data.category    = category;
    if (offence     !== undefined) data.offence     = offence;
    if (description !== undefined) data.description = description;
    if (date        !== undefined) data.date        = date ? new Date(date) : new Date();
    if (reportedBy  !== undefined) data.reportedBy  = reportedBy;
    if (stage       !== undefined) data.stage       = stage;
    if (outcome     !== undefined) data.outcome     = outcome;
    if (hearingDate !== undefined) data.hearingDate = hearingDate ? new Date(hearingDate) : null;
    if (appeal      !== undefined) data.appeal      = appeal ? JSON.stringify(appeal) : null;
    if (notes       !== undefined) data.notes       = notes;

    const record = await prisma.disciplinaryRecord.update({ where: { id: recordId }, data });
    res.json({ success: true, data: record });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  listEmployees,
  createEmployee,
  getEmployee,
  updateEmployee,
  terminateEmployee,
  reactivateEmployee,
  deleteEmployeeCore,
  listNeedsInvite,
  listAllDisciplinaryRecords,
  listDisciplinaryRecords,
  createDisciplinaryRecord,
  updateDisciplinaryRecord,
};
