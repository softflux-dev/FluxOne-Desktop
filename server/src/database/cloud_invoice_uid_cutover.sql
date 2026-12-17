-- PostgreSQL companion for an existing FluxOne Web branch. Run with psql using
-- -v tenant_id=<uuid> -v branch_id=<uuid> after taking a backup and pausing POS sync.
-- Desktop runs migrations 020 and 021 separately; Electron never runs this script.
\set ON_ERROR_STOP on
BEGIN;
SELECT set_config('fluxone.cutover_tenant', :'tenant_id', true),
       set_config('fluxone.cutover_branch', :'branch_id', true);

LOCK TABLE sales IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE pos_sync_events IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  cutover_tenant uuid := current_setting('fluxone.cutover_tenant')::uuid;
  cutover_branch uuid := current_setting('fluxone.cutover_branch')::uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM branches WHERE id = cutover_branch AND tenant_id = cutover_tenant) THEN
    RAISE EXCEPTION 'The selected branch does not belong to the selected tenant';
  END IF;

  IF EXISTS (
    SELECT 1 FROM sales
    CROSS JOIN LATERAL (VALUES (sale_number), (original_sale_number)) AS refs(number)
    WHERE tenant_id = cutover_tenant AND branch_id = cutover_branch
      AND refs.number LIKE 'INV-%'
      AND refs.number !~ '^INV-0*[1-9][0-9]{0,4}$'
  ) THEN
    RAISE EXCEPTION 'A legacy invoice number cannot fit the five-digit UID format';
  END IF;

  IF EXISTS (
    SELECT 1 FROM sales
    WHERE tenant_id = cutover_tenant AND branch_id = cutover_branch
      AND (sale_number LIKE 'INV-%' OR sale_number LIKE 'FLX-SAL-%')
    GROUP BY CASE WHEN sale_number LIKE 'INV-%'
      THEN 'FLX-SAL-' || lpad(ltrim(substr(sale_number, 5), '0'), 5, '0')
      ELSE sale_number END
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Invoice UID collision: reconcile duplicate sale numbers before cutover';
  END IF;

  UPDATE sales SET
    sale_number = CASE WHEN sale_number LIKE 'INV-%'
      THEN 'FLX-SAL-' || lpad(ltrim(substr(sale_number, 5), '0'), 5, '0')
      ELSE sale_number END,
    original_sale_number = CASE WHEN original_sale_number LIKE 'INV-%'
      THEN 'FLX-SAL-' || lpad(ltrim(substr(original_sale_number, 5), '0'), 5, '0')
      ELSE original_sale_number END,
    updated_at = now()
  WHERE tenant_id = cutover_tenant AND branch_id = cutover_branch
    AND (sale_number LIKE 'INV-%' OR original_sale_number LIKE 'INV-%');

  -- Keep retry deduplication in sync with Desktop without exposing a retired receipt number.
  UPDATE pos_sync_events
  SET client_event_id = 'pos-event-' || encode(sha256(convert_to(client_event_id, 'UTF8')), 'hex')
  WHERE tenant_id = cutover_tenant AND branch_id = cutover_branch
    AND event_type IN ('sale', 'refund')
    AND client_event_id ~ '^pos-(INV-[0-9]+|FLX-SAL-[0-9]{5})-';
END;
$$;

COMMIT;
