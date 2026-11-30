# ADR-0004: One capability per service

> **Transport note (2026-09-30):** The Kafka transport described below is superseded by
> [ADR-0005](0005-replace-kafka-with-http-and-postgres-notify.md). The capability boundaries remain
> valid.
>
> **Capability note (2026-11-20):** [ADR-0008](0008-backend-owned-team-notifications.md) widens the
> backend's capability to present data to Teams as notifications as well, and adds
> `appsec-notifiers` to the map.
>
> **Amendment (2026-11-30):** The capability boundaries remain unchanged. The previous rule that
> specialised services must not call each other is replaced by the collaboration rule below:
> services may delegate to another service's capability through an explicit API contract.

Each TPT service owns exactly one named capability. New functionality belongs in an existing service
only if it falls squarely within that service's capability; otherwise it goes in a new service.

## Context

ADR-0003 established a specific split: the backend owns vulnerability enrichment, user context, and
presentation; the data collector owns new data sources and data types that are not vulnerability
enrichment. That decision works well, but it is an instance of a more general principle the team
applies — or should apply — every time a new responsibility appears.

As TPT grows (whodis for ownership resolution, tpt-graph for graph access, future services for
notifications, etc.) we needed a stable, reusable rule so placement decisions don't get relitigated
each time.

## Decision

**Every service in the TPT stack owns exactly one capability. A capability is what the service does,
named in one sentence without an "and".**

Current capability map:

| Service | Capability |
|---|---|
| `tpt-backend` | Aggregate vulnerability and findings data, risk-score it, resolve user context, and present it to Teams, in the frontend or as notifications (ADR-0008). |
| `tpt-data-collector` | Collect findings data from external sources (GitHub, platform, …) and deliver it to the backend. |
| `tpt-graph` | Serve graph-derived data (attack paths, infrastructure relationships) from the Cartography/Neo4j graph. |
| `whodis` | Resolve ownership — map workloads, repositories, and teams to the people and groups responsible for them. |
| `appsec-notifiers` | Deliver a given message to a team channel. (Added by ADR-0008.) |

**"Concern" is capability-shaped, not integration-shaped.** The data collector's concern is
*findings collection* — not "GitHub". It may integrate with GitHub today and the Nais platform
tomorrow; that is not two concerns, because the capability (collect and publish findings data) stays
the same. A new integration is just the collector growing, not a reason to split.

**The backend is the permanent aggregation hub.** It fans out to specialised services, composes
their data, and hands results to the frontend. It owns persistence of TPT's aggregated data; the
data collector fetches data and delivers it to the backend without owning that storage.

**Capability ownership does not prohibit service-to-service calls.** Services may call each other
through explicit API contracts when delegating work to the service that owns that capability.
For example, the data collector calls Whodis to resolve ownership rather than duplicating its
GitHub, Nais, and Teamkatalogen ownership logic. The backend delegates notification rendering and
delivery to `appsec-notifiers` under the planned ADR-0008 contract, while retaining the decision
about what warrants a notification. Services must not duplicate another service's capability or
access its internal storage. These calls do not move aggregation or persistence out of the backend.

**Placement rule for new work:** name the capability of what you're building in one sentence. If
that sentence matches an existing service's capability, it belongs there. If it introduces an "and",
or if no existing service's capability covers it, it belongs in a new service.

## Consequences

**Positive**

- Placement decisions have a stable, shared decision rule rather than a case-by-case debate.
- Each service stays focused; scope creep is visible as a capability violation, not just a feeling.
- New services are easy to justify — the rule explains *why* a Slack notifier, for example, is its
  own service rather than a backend endpoint.

**Negative / trade-offs**

- The rule does not resolve every edge case. "Does this belong in the collector or the backend?"
  still requires judgment when data is both a new source *and* touches vulnerability enrichment;
  ADR-0003 provides the tie-breaker for that specific boundary.
- More services mean more operational overhead (deployment, auth, observability). The rule says
  *where* to put something, not *when* to build a new service — that is still a team judgment.
- Direct service dependencies introduce failure propagation and contract coordination; callers
  must handle dependency failures explicitly rather than assuming a lookup always succeeds.

## Related

- ADR-0003 — the backend/collector split is the first concrete application of this principle.
- ADR-0002 — user context ownership is another application: resolving identity is a backend
  capability, so it stays there even though it touches external systems (Entra ID, Nais Console).
- `CONTEXT.md` → repository map and "Architectural intent".
