-- Only after the venue writer is fenced, all later money is reconciled into the
-- intended target and an independent reviewer verifies the rollback boundary.
DO $$
DECLARE t record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM bp_venue_cutover.identity WHERE db=current_database()
      AND db=current_setting('bp_venue.expected_db',true) AND org=current_setting('bp_venue.expected_org',true))
     OR current_setting('bp_venue.rollback_verified',true) IS DISTINCT FROM 'yes' THEN
    RAISE EXCEPTION 'Missing destination identity or reconciled rollback declaration';
  END IF;
  FOR t IN SELECT * FROM bp_venue_cutover.fenced_relations ORDER BY name LOOP
    IF to_regclass(format('public.%I',t.name))::oid IS DISTINCT FROM t.rel THEN
      RAISE EXCEPTION 'Fence relation identity has changed';
    END IF;
    EXECUTE format('DROP TRIGGER bp_venue_writer_fence ON public.%I',t.name);
  END LOOP;
END $$;
DROP FUNCTION bp_venue_cutover.reject_write();
DROP TABLE bp_venue_cutover.fenced_relations;
DROP TABLE bp_venue_cutover.identity;
DROP SCHEMA bp_venue_cutover;
