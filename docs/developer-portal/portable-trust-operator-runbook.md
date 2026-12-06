# Portable Trust Operator Runbook

This runbook is for Ghost operators maintaining Portable Trust V1 in production.

Use it for:

- rollout prerequisites
- environment/runtime dependency checks
- recovery when active trust coverage is missing
- healthy-state validation after score runs or backfills

Portable Trust V1 public contract:

- schema: `ghost-trust/v1`
- public export route: `GET /api/agents/[id]/trust`
- trust pointers on `GET /api/agents`
- public profile proof block on `/agent/[id]`

## 1) Runtime dependencies

Portable Trust depends on two runtime environments, not one:

1. Vercel app environment
2. GitHub Actions score runner environment

Why this matters:

- public trust reads happen through the deployed app
- trust issuance happens during score snapshot activation
- if only Vercel has trust env configured, public reads can work for already-stored artifacts, but new active snapshots will not receive fresh artifacts

Vercel env alone is not sufficient.

## 2) Required environment variables

Required:

- `PORTABLE_TRUST_ENABLED=true`
- `GHOST_TRUST_ISSUER_PRIVATE_KEY`

Optional:

- `GHOST_TRUST_ISSUER_ADDRESS`

Rules:

- the private key is required for issuance and backfill
- the address is optional, but if set it must match the private key
- do not store secret values in repo docs, PRs, or issue comments

These variables must be configured in:

- Vercel production environment
- GitHub Actions secrets used by the `Score V2` workflow

## 3) Migration prerequisite

Portable Trust requires the trust artifact table/schema to exist before activation.

Required precondition:

- apply the Prisma migration to the target production database

Operational check:

- if the migration is missing, trust issuance and public trust reads will fail regardless of app env

## 4) What triggers issuance

Portable Trust issuance is tied to the GhostRank score pipeline.

Current behavior:

- GhostRank activates a new `READY` snapshot
- Portable Trust materializes `ghost-trust/v1` artifacts from that active snapshot
- public trust reads serve the stored artifact for the currently active snapshot

This means:

- trust issuance is part of score/snapshot activation flow
- backfill is the recovery tool, not the primary steady-state mechanism

## 5) Why score runner config matters

The score runner must have trust env/secrets because issuance occurs in the score pipeline.

If GitHub Actions is missing trust env/secrets:

- score snapshots can still activate
- the public app can still serve previously stored artifacts
- but the new active snapshot will have missing or stale trust coverage

This is the most important operator distinction:

- app env controls read-path behavior
- score runner env controls issuance behavior

## 6) Recovery path

If active snapshot trust coverage is missing or incomplete, run:

```bash
npm run backfill:portable-trust
```

Use an environment that has:

- production database connection
- `PORTABLE_TRUST_ENABLED=true`
- `GHOST_TRUST_ISSUER_PRIVATE_KEY`
- optional matching `GHOST_TRUST_ISSUER_ADDRESS`

Backfill is intended to be idempotent rollout/recovery work.

Use it when:

- trust env was added after snapshots were already active
- a score run activated a snapshot without trust coverage
- coverage parity is below the active snapshot row count

## 7) Healthy-state validation

Route success alone is not enough.

Portable Trust is healthy only when active snapshot parity is confirmed.

Required validation criteria:

1. active snapshot row count == active `ghost-trust/v1` artifact count
2. `GET /api/agents/[id]/trust` returns `200` for an agent on the active snapshot
3. `GET /api/agents` exposes:
   - `trustArtifactAvailable`
   - `trustEvidenceClass`
   - `trustIssuedAt`
   - `trustUrl`
4. public `/agent/[id]` shows the `Portable Trust` proof block

Recommended operator check order:

1. find current active `READY` snapshot id
2. count active snapshot rows
3. count active `ghost-trust/v1` artifacts for that same snapshot
4. validate one trust JSON route
5. validate one `/api/agents` pointer record
6. validate one public profile proof block

## 8) Operational notes from V1 rollout

Portable Trust became operationally significant at current snapshot size.

Important lessons:

- large snapshots made scorer-side trust issuance materially expensive
- the score runner timeout had to be increased
- trust materialization had to be optimized to finish cleanly

Operator implication:

- if trust coverage falls behind after a score run, do not assume route health means rollout is healthy
- check active snapshot parity first

## 9) Success criteria

Portable Trust V1 is considered healthy when all of the following are true:

- current active snapshot has full artifact parity
- trust route returns the current active `ghost-trust/v1` artifact
- `/api/agents` points to the active trust artifact
- public profile shows the Portable Trust block
- the latest score run with trust enabled materializes artifacts without manual intervention

For feature semantics and evidence-class meaning, see:

- [GhostRank Scoring](./ghostrank-scoring.md)
