ALTER TABLE employees ADD COLUMN branch_id TEXT;
ALTER TABLE employees ADD COLUMN cashier_profile TEXT NOT NULL DEFAULT '{}';
ALTER TABLE employees ADD COLUMN local_blocked INTEGER NOT NULL DEFAULT 0 CHECK (local_blocked IN (0, 1));

CREATE INDEX idx_employees_branch_role ON employees (branch_id, role);
