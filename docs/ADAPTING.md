# Maintain an adapted Slate checkout

Keep a branch with the business's commits and an identifiable upstream release or
commit SHA. Use the [Saltmarsh example](../examples/saltmarsh-outdoor/README.md)
to try a customer help page, a warehouse database and a view-only guest on an
empty local installation.

Keep business fixtures and their checks in a separate directory. The workspace
name, published page content and media, database fields and views, workspace
policies, members and access grants are installation data. Commit a recipe for
recreating them and save a data archive to move their existing state. Put
source-level owner identity in `src/ext/config.ts` and client slots in
`src/ext/index.client.tsx` when those surfaces are what you need to change. The
anonymous page shell has its own Slate header and footer. A page title, uploaded
cover and body can carry the customer identity without a shell customization.

## Bring in the next seed release

1. Record the running adapted commit and the upstream revision it was based on.
   Read the new revision's change log and release notes. Pay particular attention
   to renamed runtime inputs and new files under `migrations/core`.
2. Stop writes and make a backup using [Backup and restore](BACKUP.md). Record the
   **adapted** commit that made it. Reopen a restored copy on that revision before
   trying the new code. For a hosted wiki, match the deployed source SHA to the
   receipt and follow [Install and deploy](INSTALL.md#update-your-existing-wiki).
3. Fetch from the seed and open a separate worktree. Substitute your own clean
   branch and selected seed tag. Add a remote called `upstream` once if the
   business checkout's `origin` is its own fork.

   ```sh
   git remote add upstream https://github.com/just-every/run-slate.git
   git fetch upstream tag <seed-release-tag>
   git worktree add --detach ../slate-update-candidate <adapted-branch>
   cd ../slate-update-candidate
   git merge --no-ff --no-commit <seed-release-tag>
   ```

4. Review the staged diff and `git status --short` even when the merge is clean.
   Standalone example files ordinarily merge independently. Review overlapping
   edits to `src/ext/`, the docs manifest, and the dependency manifest and
   lockfile together. Keep every applied migration with its original name and
   bytes. If an owner migration and upstream migration picked the same number,
   inspect both applied ledgers before deciding how to reconcile them. A rename
   of an applied migration is a data upgrade, so rehearse its recovery first.
5. Resolve source conflicts before regenerating metadata. If
   `sources.lock.json` conflicts, stage the incoming copy as a starting point
   with `git checkout --theirs -- sources.lock.json`, review pin changes against
   `edition.json`, then regenerate from the resolved tree. If the merge changes
   `CONTRACT.md`, run its documented regeneration and check before locking.
   Keep the new source, integration output and lock in the same commit.

   ```sh
   rer install
   rer run integration:sync
   git add <resolved-and-generated-paths>
   rer run source:lock > /dev/null
   git add sources.lock.json
   rer run source:check
   rer run test:release-source
   rer verify
   git commit
   git rev-parse HEAD
   ```

6. Rehearse the actual migration on a disposable copy of local state. Before
   making that copy, stop the source server. For local D1 and R2, copy
   `.wrangler/state` into the separate checkout at the recorded revision.
   Prepare its private settings with the same owner email and its own loopback
   port. First confirm the copied state works on the recorded revision. Stop
   dev, move that checkout to the merged candidate, then run `rer install` and
   `rer setup` against the existing copy to apply the new migrations. Use
   `rer dev` on that checkout and repeat your business checks. In a headless
   terminal use `rer dev --foreground` and stop it with Ctrl-C. If setup exits
   after claiming the owner, repeat setup with the same owner email and confirm
   it reports that the owner and database are ready. Keep the original
   state, the original revision and the original archive available for recovery.
   A restore into newer code is a separate compatibility check, and may refuse
   an older archive whose migration history does not match.

A normal restore intentionally disables public links and makes non-owner
identities inactive. Test those protections on the archive restore. Test that
existing guest and public access survive in the **in-place upgrade rehearsal**
using the copied local state. If rehearsal uses a different port, also check
the stored publication host and slug. Change the public host only on the
disposable copy if you need to exercise its anonymous route there.

## Give one person less access

Use a **member** for a teammate who needs workspace navigation and content
shared with the workspace. Use a **guest** for a seasonal worker or partner who
needs one page. Keep internal material in a private space and give only the
handoff page to the guest.

- On a hosted wiki, sign in as the owner. Open **Settings → People → Invite a
  guest** and choose the handoff page, or open that page's **Share → Invite by
  email** and choose **View**. The guest must accept the invitation. The
  workspace and the space both have guest-access switches, and the workspace
  can enforce expiry or allowed email domains.
- On local `rer dev`, email is suppressed. Open its private owner `RER_OPEN`
  link in a second browser profile that you control. In that profile, visit
  `/auth/dev/enter?as=guest` on the same loopback origin to create the local
  guest `guest@dev.localhost` with no grants. For a full member, use `as=editor`.
  In the original owner profile, open the handoff page's **Share** menu, choose
  **Dev guest** under **Invite someone**, choose **View**, and select
  **Share page**. Keep the owner entry private.
  The Saltmarsh drill uses the same native identities and grants.
  Slate's pinned local gate currently supports the owner link and the
  subsequent role switch. The scoped link from `rer dev --as guest` requires
  a newer gate and stalls during browser verification on this version.
- In the guest profile, open the handoff and search for a word in its title.
  Try opening an unshared page by its exact URL and search for words unique to
  it. Confirm the guest cannot edit or manage workspace backups. Check readable
  exports as that guest if you expect them to take any content away.
- After restoring a backup, re-invite the people who should come back. Review
  their retained grants before reactivating them. A fresh local dev session
  cannot reactivate an archived inactive guest. Exercise real email acceptance
  on a mail-enabled installation where that test is authorized.
