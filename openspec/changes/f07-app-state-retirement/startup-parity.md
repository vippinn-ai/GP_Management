# Startup snapshot parity · staging

**Passed** on 27 November 2026, 15:06:01–15:06:06 IST. The baseline `efc3995` and candidate `45babd6` returned identical normalized startup snapshots using the same authenticated staging Admin. The complete snapshot included the source marker, version 767, all 18 application data fields, every record and array order. Its SHA-256 across all four runs was `ca7ff48eca0137dd123a54221ea251b0eec5006f6c2ac33eaf7ca3f9214337fa`.

The probe independently compiled each revision's gateway and called its normal `loadAppDataSnapshot()` entry point with normalized bootstrap enabled. After sign-in, it allowed only GETs on the staging project's PostgREST tables. Access to app_state was limited to its id, version and update timestamp. It compared live baseline, live candidate, candidate replay, and a second live baseline in that order. Replay reused the baseline response for identical request signatures and the candidate's captured response for the new signatures. All 37 shared candidate reads returned byte-identical bodies in the two live runs. The baseline issued 45 table GETs and the candidate issued 40.

Strict recursive comparison covered data types, keys and record order. The digest sorts object keys and preserves array order. Response bodies and authentication data stayed in process memory. The table lists record counts for the entire compared appData.

| Collection | Count | Collection | Count |
|---|---:|---|---:|
| Users | 108 | Business profile | 1 object |
| Inventory categories | 10 | Stations | 9 |
| Pricing rules | 10 | Sessions | 1 |
| Session pause logs | 0 | Customers | 1,529 |
| Customer tabs | 0 | Inventory items | 168 |
| Combos | 9 | Stock movements | 806 |
| Bills | 62 | Payments | 9 |
| Audit logs | 20 | Expenses | 23 |
| Expense templates | 10 | Expense template overrides | 0 |

This comparison covers the observed staging data and permissions at one point in time. Empty collections verify their empty representation. Browser readiness, reconnect and other roles require separate end-to-end evidence.
