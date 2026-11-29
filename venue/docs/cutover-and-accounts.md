# Venue cutover and accounts

## Rehearse on a dedicated clone

Build and provision the venue service using [Venue service operation](venue-service.md). Keep the provisioned database free of sales. Assign a local receptionist or admin login to each owner. Record the business date and exact instant of handoff. The venue day begins at 07:00 Asia/Kolkata.

Stop legacy application writers, scheduled jobs and schema changes. Use a dedicated single-organization database. In a psql session on the rehearsal clone, set the expected identities to the independently checked database name and organization ID. Run from the repository root.

~~~sql
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL bp_venue.expected_db = 'replace_with_clone_database';
SET LOCAL bp_venue.expected_org = 'replace_with_organization_id';
\i venue/cutover/fence.sql
COMMIT;
SELECT row_to_json(proof) FROM (
  SELECT i.db, i.org, i.fenced_at,
    (SELECT json_agg(name ORDER BY name) FROM bp_venue_cutover.fenced_relations) AS tables
  FROM bp_venue_cutover.identity i
) proof;
~~~

Verify independent legacy cashier and background writer sessions reject changes while historical reads still work. Capture the evidence and export the complete normalized BP Game AppData snapshot at that instant. Keep the source, fence proof and historical reports together under access controls. Supply the exact SHA-256 of the exported file bytes as exportDigest. A raw database dump or a partial browser cache requires conversion and comparison to the owning database before use.

Build the plan JSON following the executable example in [cutover-admission.py](../../tests/venue-e2e/cutover-admission.py). Enter sourceVenue, cutoverAt, reportFrom, reportTo, exportDigest and fenceEvidence. Map every outstanding bill to a local owner in billOwners. Map every open customer tab, active session and unbilled hopped session to its venue tab ID in mapping.customerTabs and mapping.sessions. In destinations record each new tab's owner, customer, table, occupancy and starting print mode. Check names against the stable customer IDs. Retain the historical database backup and any original receipt files separately.

~~~sh
python3 venue/cutover/admit.py normalized-export.json handoff-plan.json provisioned.db rehearsal.db
python3 venue/reconcile.py --db rehearsal.db --from 2026-12-01 --to 2026-12-13
~~~

Admission publishes a new database only after validating the source fingerprint, source links, opening dues and stock. Confirm open tabs, clocks and stock reservations with staff. Have a second person compare original bill IDs and balances, payments by date/tender, and historical Gross Revenue status exclusions with the source. Resolve discrepancies before activating the venue writer.

## Close a shift

Billed sales use the issue date. Collections use the actual receipt date, collector, till and tender. Refunds and sale credits use their own dates. A ₹400 payment against an ₹850 invoice contributes ₹400 to collections and leaves ₹450 outstanding. An advance taken before issue belongs to collections and remains an advance until applied. Inspect opening dues plus net sales minus collections, with separate movements for advances, monetary reversals and sales adjustments. Review the original entry for each difference. Periods spanning handoff require the retained legacy totals.

Export normalized statement rows for the same payments and their associated payout batches. The provider CSV requires entry_id, batch, kind, tender, reference, gross_paise, fee_paise and fee_tax_paise. Use positive gross for payment and negative gross for refund. The bank CSV requires bank_entry_id, batch and net_paise. Run the comparison after obtaining all linked payouts, including credits that arrived on a later day.

~~~sh
python3 venue/reconcile.py --db rehearsal.db --from 2026-12-13 --to 2026-12-13 --provider provider.csv --bank bank.csv
~~~

## Backup, archive and hand back control

Use the verified backup and isolated restore commands in the service guide. Rotate encrypted off-site full backups and test restored ledgers, documents, users and fencing before relying on them. The replica holds ordered financial events. A full database backup also retains the settings and credentials required to reopen service.

Provision a separate archive receiver with TLS, protected storage and a dedicated BP_VENUE_REPLICA_TOKEN shared with the sender. Deploy the receiver separately from both writers.

~~~sh
python3 venue/replicate.py --db archive.db receive --host 0.0.0.0 --cert archive.pem --key archive.key
python3 venue/replicate.py --db rehearsal.db send --url https://archive.example:8899/archive --ca archive-ca.pem --interval 30
~~~

For handback, halt the venue and workers, check paper and pending captures, reconcile both ledgers, and verify the replica cursor. Freeze the venue database using the last independently recorded digest. Back up the frozen database. Rehearse a restore and verify that it still rejects a financial command.

~~~sh
python3 venue/cutover/local_fence.py rehearsal.db --expected-digest VERIFIED_SHA256
~~~

After post-handoff sales, money, refunds and stock have been transferred and independently reconciled into the target, the database owner may run release.sql on the clone inside an explicit psql transaction with ON_ERROR_STOP, the same expected identities and bp_venue.rollback_verified set locally to 'yes'. Until that transfer is proven, keep the legacy writer fenced. The release SQL removes only the recorded legacy fence. It does not import venue transactions. A live cutover or handback requires Vipin's approval.

## Fiscal qualification

The default documents are operational records. The optional tax-inclusive retail profile supports a finalization-of-supply issue trigger and example-tested line classifications. Qualify signed examples with the accountant, including numbering, rounding, buyer details, credit notes, retention, and gaming, food and alcohol treatment. Each unsupported document class or trigger needs implementation and accountant review before fiscal use.

~~~sh
python3 venue/fiscal.py reviewed-profile.json
python3 venue/fiscal.py reviewed-profile.json --db rehearsal.db
~~~

Run the second command only on the intended qualified database. Fiscal snapshots preserve the profile revision and line tax values at issue. The profile rejects unclassified lines and unsupported credit-note flows.
