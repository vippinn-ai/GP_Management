# Observed-state transport for the U1 test reader

Status: local integration and historical-size capacity tests passed; not admitted
to staging or production. Fresh staging evidence and release signoffs remain required.

This changes test verification transport only. Application source, financial and
operational RPCs, pricing, UI acceptance thresholds and test counts do not change.

## Authority and reconstruction

An explicit supervised package `readerPolicy` selects `u1-observed-projection-v1`
and binds the projection helper's SHA-256 to the package source inventory. The
live reader verifies that exact source before starting a process. Legacy packages
retain the existing full reader.

The first successful read captures the full PostgreSQL state and all 33 protected
groups. Only after complete snapshot validation does the reader retain immutable
raw PostgreSQL JSONB tokens. Expected state is never a cache input.

Subsequent reads use five records: the current state projection, current floor,
and the unchanged three protected-table fragments. All must share the same guarded
repeatable-read database snapshot. Current owned sessions/customers/audit entries
are reconstructed at their observed positions; every unowned sequence and every
other data field must match the observed baseline's framed content hashes. The
complete reconstructed row must match the fresh whole-row SHA-256 and byte count.

The resulting full object goes through the existing business-data oracles. No
fallback, hidden polling or retry is introduced. Incomplete captures, unowned
drift, overlapping calls, budget failure or process errors poison the reader.
Failure postflight cannot bypass that poison by silently reading full state again.

## Evidence and resource accounting

`readEvidence` is embedded in the existing preflight, observed-command and final
postflight records. It contains the exact raw five-record wire, run/source/scope
binding, mode and ordinal. No numbered record is added. Offline reconciliation
replays that wire through the same strict codec and compares the reconstructed
app state, floor, protected groups and provenance before the unchanged oracles.

Hidden cache, active SQL, incoming capture and reconstructed values participate
in the existing logical-state accounting. The limits remain 5-second statements,
15-second reads, 32 MiB records, 128 MiB logical working state, 2 GiB cumulative
evidence and the existing fixed record count. Escaped JSON string storage counts;
process RSS is not substituted for the established logical-size metric.

## Required release evidence

23 November local results: independent integration checks80/80 passed, including
three250-phase workflows and co-rehashed transport-tamper rejection. A separately
reviewed historical-size250-phase case passed in981.116 seconds with1,353 numbered
records totaling1,649,401,142 bytes, maximum record10,027,631 bytes and263,931-byte
index. The reader-only logical peak was37,988,371 bytes; this is not overall
memory or RSS. Actual adapter and replay guards also enforced total128MiB.

The capacity case uses pinned historical inputs in place, not current staging or
production authority. Data serializes to4,899,869 bytes and the full row to
4,900,016 bytes; an earlier preflight assertion confused these domains and failed
before workflow execution. That failed receipt is retained. Synthetic encoding
is not a new native PostgreSQL measurement. All limits remain unchanged.

- Exact recovered prototype passed 14 local checks and 13 native PostgreSQL cases.
  Native evidence is retained outside the published tree; synthetic byte equality
  is not a staging network or UI performance claim.
- Integration requires full33 tamper/identity/failure tests, both existing
  250-phase regressions and a projection-enabled 250-phase replay.
- Representative-size evidence must fit all existing caps; no data may be omitted
  merely to make the test pass.
- Independent reviewer and tester approval precedes fresh staging admission.
- Only measured baseline/candidate UI performance and mapped U1 regressions can
  establish production readiness. This reader optimization alone cannot do so.
