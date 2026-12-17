-- Store the prefix with the tenant UUID that supplied it.
ALTER TABLE store_profile ADD COLUMN company_prefix TEXT
  CHECK (company_prefix GLOB '[A-Z][A-Z][A-Z]');
ALTER TABLE store_profile ADD COLUMN company_prefix_tenant_id TEXT
  CHECK ((company_prefix IS NULL) = (company_prefix_tenant_id IS NULL));
