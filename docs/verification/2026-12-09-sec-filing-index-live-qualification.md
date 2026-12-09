# SEC filing index live qualification (2026-12-08/09)

This report records the live verification of the shared SEC filing index and the pinned SEC transport described in [SEC filing index](../../context/TECH.md#sec-filing-index) and [SEC retry admission](../../context/TECH.md#sec-retry-admission). Two paid backend qualification lots ran framing on `z-ai/glm-5.3-flash` (recommended reasoning) with live Exa and SEC access on a local deployment, and a browser check exercised preflight and dossier creation through the public application. The uncommitted candidate is identified by candidate hash `46c4dca23e9c6eea7002f09adbcbb82e149eb581a644bcbce2f936e924dba347`. The campaign manifests, run logs, manual assessment and native campaign archive records are preserved in the [verified archive record](../../scripts/evaluations/archives/20261208T234630604Z-sec-filing-index-live-qualification/record.json); the archive bytes are stored locally only.

## Verified live

| Path | Observation |
| --- | --- |
| Framing miss on an annex filing | For NVIDIA's 2019 10-K, the framing read downloaded the recent submissions file, then only annex `CIK0001045810-submissions-001.json` (1998-03-06 to 2020-10-05), each once. The filing read succeeded with one reading, and the model received the 2019-02-21 filing date with SEC origin. |
| Shared index hit | For NVIDIA's 2026 10-K, indexed by an earlier dossier, the read caused no filing-list download and the model received the 2026-02-25 filing date. |
| Unknown accession | A well-formed but nonexistent accession downloaded only the recent file, because no annex period covers 2025 or 2026. The filing read failed as `source_read_unavailable`, the date stayed unknown and the reply said the filing could not be read. |
| Preflight before admission | An anonymous Adobe preflight recorded `filingIndexDeferred` and indexed nothing; after the access code, dossier creation downloaded and indexed the recent file (`filing_index_dossier_creation`). |
| Admitted preflight | A ServiceNow preflight by the admitted visitor indexed the recent file directly (`filing_index_preflight`). |
| Unchanged rows | A second download of NVIDIA's recent file left the 2026 10-K row on its original fetch record. |
| Model input | No fetch identifier appeared in any dispatched model request. |

The automated reviewer passed 9 of 11 checks in the second lot; the backend index rows and fetch records were inspected directly after each lot.

## Not verified live

- The persisted fetch record on framing captures: the qualification export omits framing captures and cleanup removes the run's data, so this link is covered by deterministic tests only.
- Research-start revalidation and the Sources preparation SEC path, which would require a paid Sources mission.
- Filing rows without a primary document are not indexed: 30 NVIDIA annex rows from 1998 to 2000 have no filing date in the index.

## Findings outside the index

- In the first lot, the model framed two analyst-supplied SEC filings without acquiring them, reasoning that no reading operation was offered. Reading operations appear only after a first acquisition, and the acquisition description does not say so. Explicit read requests in the second lot were followed. This predates the index change.
- The first lot's automated review stopped after 18 requests because each request reserves the model's maximum cost (USD 3.28) and the lot allowance was USD 3.50; its manual assessment was refused as stale evidence and the lot remains unassessed.

Known charges were about USD 0.90: USD 0.03 of workflow inference, USD 0.86 of automated review and USD 0.02 for the browser check.
