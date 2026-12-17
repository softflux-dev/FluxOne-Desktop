/**
 * Employees + assigned POS cashier (Admin)
 */
import { connectDb } from '../config/database.js';

const EMPLOYEE_FIELDS = `
  id,
  user_id AS userId,
  name,
  role,
  email,
  picture_url AS pictureUrl,
  branch_id AS branchId,
  cashier_profile AS profile,
  is_active AS cloudActive,
  local_blocked AS localBlocked,
  (is_active = 1 AND local_blocked = 0) AS isActive
`;

function employeeWithProfile(row) {
  const { profile, ...employee } = row;
  return { ...employee, cashierProfile: JSON.parse(profile), isActive: Boolean(row.isActive) };
}

export function runTx(fn) {
  return connectDb().transaction(fn)();
}

export function getBranchStaffRoster(branchId) {
  const row = connectDb().prepare(
    'SELECT staff_json FROM branch_staff_roster WHERE branch_id = ?'
  ).get(branchId);
  return row ? JSON.parse(row.staff_json) : null;
}

export function listEmployees(role, branchId) {
  const db = connectDb();
  const rows = role
    ? db
        .prepare(
          `
      SELECT ${EMPLOYEE_FIELDS}
      FROM employees
      WHERE role = ? AND branch_id = ?
      ORDER BY name COLLATE NOCASE, id
    `
        )
        .all(role, branchId)
    : db
        .prepare(
          `
      SELECT ${EMPLOYEE_FIELDS}
      FROM employees
      WHERE branch_id = ?
      ORDER BY role ASC, name COLLATE NOCASE, id
    `
        )
        .all(branchId);
  return rows.map(employeeWithProfile);
}

export function findEmployeeById(id) {
  const db = connectDb();
  const row = db
    .prepare(
      `
    SELECT ${EMPLOYEE_FIELDS}
    FROM employees
    WHERE id = ?
    LIMIT 1
  `
    )
    .get(id);
  if (!row) return null;
  return employeeWithProfile(row);
}

export function getCurrentCashier() {
  const db = connectDb();
  const row = db
    .prepare(
      `
    SELECT e.id, e.user_id AS userId, e.name, e.role, e.email,
           e.picture_url AS pictureUrl, e.branch_id AS branchId,
           (e.is_active = 1 AND e.local_blocked = 0) AS isActive,
           a.assigned_at AS assignedAt, a.assigned_by AS assignedBy,
           ab.name AS assignedByName
    FROM assigned_cashier a
    JOIN employees e ON e.id = a.employee_id
    LEFT JOIN employees ab ON ab.id = a.assigned_by
    WHERE a.id = 1
    LIMIT 1
  `
    )
    .get();
  if (!row) return null;
  return { ...row, isActive: Boolean(row.isActive) };
}

export function assignCashier({ employeeId, assignedBy }) {
  const db = connectDb();
  db.prepare(
    `
    INSERT INTO assigned_cashier (id, employee_id, assigned_by)
    VALUES (1, @employeeId, @assignedBy)
    ON CONFLICT(id) DO UPDATE SET
      employee_id = excluded.employee_id,
      assigned_by = excluded.assigned_by,
      assigned_at = datetime('now')
  `
  ).run({ employeeId, assignedBy });
  return getCurrentCashier();
}

export function listActiveCashiers(branchId = null) {
  const db = connectDb();
  return db
    .prepare(
      `
    SELECT id, user_id AS userId, name, role, picture_url AS pictureUrl
    FROM employees
    WHERE role = 'cashier' AND is_active = 1 AND local_blocked = 0
      AND (? IS NULL OR branch_id = ?)
    ORDER BY name ASC
  `
    )
    .all(branchId, branchId);
}

export function updateEmployee(id, patch = {}) {
  const existing = findEmployeeById(id);
  if (!existing) return null;

  const next = {
    id,
    name: patch.name !== undefined ? String(patch.name).trim() : existing.name,
    userId:
      patch.userId !== undefined ? String(patch.userId).trim() : existing.userId,
    pictureUrl:
      patch.pictureUrl !== undefined
        ? patch.pictureUrl === '' || patch.pictureUrl == null
          ? null
          : String(patch.pictureUrl).trim()
        : existing.pictureUrl,
    localBlocked:
      patch.isActive !== undefined
        ? patch.isActive
          ? 0
          : 1
        : existing.localBlocked,
  };

  if (!next.name) {
    const err = new Error('Name is required');
    err.statusCode = 400;
    throw err;
  }
  if (!next.userId) {
    const err = new Error('User ID is required');
    err.statusCode = 400;
    throw err;
  }

  if (next.userId !== existing.userId) {
    const db = connectDb();
    const clash = db
      .prepare(`SELECT id FROM employees WHERE user_id = ? LIMIT 1`)
      .get(next.userId);
    if (clash && clash.id !== id) {
      const err = new Error('User ID already in use');
      err.statusCode = 409;
      throw err;
    }
  }

  const db = connectDb();
  db.prepare(
    `
    UPDATE employees SET
      name = @name,
      user_id = @userId,
      picture_url = @pictureUrl,
      local_blocked = @localBlocked,
      updated_at = datetime('now')
    WHERE id = @id
  `
  ).run(next);
  return findEmployeeById(id);
}
