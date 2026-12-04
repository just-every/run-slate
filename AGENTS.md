# Slate: agent instructions

Slate is a Run Edit Run seed at just-every/run-slate with the run site run-slate.com.
Run commands from the seed root. Use the exact `@runeditrun/rer` version in
`package.json` for package-mode seeds. For example, run
`npx -y --cache .rer-home/npm @runeditrun/rer@PIN dev` with the recorded pin.

## Launch for review

Run `rer dev` for a local look. It sets up a fresh checkout on its own.
Share the ready address and keep `RER_OPEN`, a sign-in credential, private to
the owner. Stop with `rer dev --stop` before building or verifying.

## Set up for a company

Run `rer install`, then `rer setup --answers PATH --non-interactive` with
a private mode-0600 JSON file keyed by `rer-setup.json`. Use the company's
approved details and owner mailbox. Keep answers, credentials and sign-in
links out of Git and logs. Use `rer dev` to check setup and sign-in locally.
Follow [bring-it-up](https://github.com/runeditrun/agent-harness/blob/main/skills/bring-it-up/SKILL.md)
for handover and owner approvals.

## Change, deploy and prove

Read `CONTRACT.md` and the seed notes below. Change the UI, rules, schema or
infrastructure to meet the company’s requirements. Run typecheck, the affected
journeys and `rer build`. Use the owner-approved account and settings for
`rer deploy`. After an authorized deployment, run `rer smoke` against that
environment and check the declared job and its cleanup. Use synthetic records
and local mail sinks during development. The owner handles provider sign-in
and payments.

## Take an update

Follow [take-update](https://github.com/runeditrun/agent-harness/blob/main/skills/take-update/SKILL.md)
to merge the release tag and rehearse schema changes on restored data.
For a rer pin move, run `node /path/to/base/foundation/pin-move.mjs --to VERSION`
from the seed root. Review the reported migrations and run the door tests.
Regenerate the edition source lock after the last source or documentation change.

## Agent door and data

Keep the shared [agent door](https://github.com/runeditrun/base/blob/main/modules/agent-door/ADOPTING.md)
and its declared conformance journey current with the rer pin. Enforce live
authority, scoped grants and consent at the server. Require native human
approval when the door declares it. Preserve audit and erasure guarantees.

Keep applied migrations byte-for-byte and put schema changes in new numbered
files. Back up before destructive work and rehearse restore in an empty
destination. Use the product’s signed-in move-in flow to review and reconcile
incoming records. Keep exports private and follow
[backup-and-restore](https://github.com/runeditrun/agent-harness/blob/main/skills/backup-and-restore/SKILL.md).
List new Markdown in `docs/site.json` as a page or GitHub-only file.

<!-- The sections above are Base's, regenerated from Base's foundation/template/AGENTS.md. Everything below is this seed's own and is kept as it is. -->

## Working on Slate

- Use `rer setup --answers FILE` with an owner-only answer file. Supply
  `SETUP_OWNER_EMAIL`, `company.name`, and any company overview, offers, staff
  roles or hours. The defaults-only flow uses Slate's native first-run wizard.
- Keep the Welcome page under native workspace grants. Only a verified owner
  setup can seed it. Keep existing workspaces, archives and applied migrations
  intact, and keep private answers and credentials out of commits and browser
  bundles.
- Preserve WORK-008, WORK-009, WORK-010 and WORK-015. Slate owns its native
  accounts, roles and sessions. Use its proof adapters and require a fresh
  native step-up for sensitive operations. Dev identity lives in
  `src/dev/server.ts`.
- Read `CONTRACT.md` and `OPERATIONS.md` before changing product behavior or
  deployment. The default profile is core-wiki. Use `agent-surface.json` for
  the company agent's tools and regenerate `docs/agents.md` with
  `node scripts/agent-docs.mjs --write`.
- Keep MAIL-002 delivery handling. Select hosted mail through the unprefixed
  `MAIL_PROVIDER`, `MAIL_FROM`, `MAIL_RELAY_URL` and `MAIL_API_KEY` settings.
- Check affected suites and update their requirement specifications for
  behavior changes. Run `pnpm integration:sync`, stage the edits, then run
  `pnpm source:lock` and `pnpm source:check`. Register new Markdown in
  `docs/site.json`.

Lander-Regenerate: node src/base/runtime/contract-docs.mjs write
