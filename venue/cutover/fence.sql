-- Execute inside an explicit transaction after setting the two expected identities.
-- Intended only for a dedicated BP Game database under a schema-change freeze.
DO $$
BEGIN
  IF current_setting('bp_venue.expected_db',true) IS DISTINCT FROM current_database()
     OR nullif(current_setting('bp_venue.expected_org',true),'') IS NULL THEN
    RAISE EXCEPTION 'Specify exact expected database and organization';
  END IF;
  LOCK TABLE public.organizations IN SHARE ROW EXCLUSIVE MODE NOWAIT;
  IF (SELECT count(*) FROM public.organizations) <> 1 OR NOT EXISTS
     (SELECT 1 FROM public.organizations WHERE id=current_setting('bp_venue.expected_org')) THEN
    RAISE EXCEPTION 'Requires a dedicated single-organization database';
  END IF;
  IF to_regclass('public.app_state') IS NULL OR to_regclass('public.bills') IS NULL OR
     to_regclass('public.payments') IS NULL OR to_regclass('public.stock_movements') IS NULL THEN
    RAISE EXCEPTION 'Missing required BP Game relations';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
             WHERE n.nspname='public' AND c.relkind IN ('p','f')) THEN
    RAISE EXCEPTION 'Partitioned/foreign tables require separate qualification';
  END IF;
END $$;

CREATE SCHEMA bp_venue_cutover;
REVOKE ALL ON SCHEMA bp_venue_cutover FROM PUBLIC;
CREATE TABLE bp_venue_cutover.fenced_relations(rel oid PRIMARY KEY, name text UNIQUE NOT NULL);
CREATE TABLE bp_venue_cutover.identity AS SELECT current_database() AS db,
  current_setting('bp_venue.expected_org') AS org,clock_timestamp() AS fenced_at;
CREATE FUNCTION bp_venue_cutover.reject_write() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='Venue cutover: legacy writer is fenced'; END $$;
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT c.oid,c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind='r' AND NOT EXISTS (
      SELECT 1 FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.deptype='e')
    ORDER BY c.relname
  LOOP
    EXECUTE format('LOCK TABLE public.%I IN SHARE ROW EXCLUSIVE MODE NOWAIT',t.relname);
    EXECUTE format('CREATE TRIGGER bp_venue_writer_fence BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION bp_venue_cutover.reject_write()',t.relname);
    EXECUTE format('ALTER TABLE public.%I ENABLE ALWAYS TRIGGER bp_venue_writer_fence',t.relname);
    INSERT INTO bp_venue_cutover.fenced_relations VALUES(t.oid,t.relname);
  END LOOP;
END $$;
