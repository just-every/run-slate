# Adapt Slate for your business

Follow the [local setup instructions](../README.md#run-it-on-your-computer) and finish first-run setup before entering real data. Keep your business's page copy, images and setup recipe on a business branch. A [worked example](../examples/harbour-and-vine/README.md) shows a customer page, a staff database and a recurring workflow. None of its data is installed with Slate.

## Change what customers see

Set the workspace name during first-run setup, or in **Settings → Workspace → Edit workspace & policies**. On a customer page, set its title and body. In **More → Add cover**, choose **Upload** as the **Cover source**, select your image and click **Save appearance**. Gallery covers and linked covers are available on workspace pages. The public page uses an uploaded cover and Slate's standard layout and branding.

With **Public pages** set to **Published site** in workspace settings, allow **Public links** and **Anonymous access** for the workspace and customer space. If the page is a draft, publish its workspace revision first. Then use **More → Public access → Set up public page** to set its address and optional social preview. Click **Save public page** and check the result in a signed-out browser. Keep private records in a separate space and publish customer pages individually.

## Enter, find and export a custom value

Create a database in the relevant space. In **Fields → Add field**, choose **Text** for a value such as a lot code. Expose it in **View → View settings → Visible fields**. **New record** accepts optional editable text fields visible in the current view. Open the record or edit its table cell to change the value later.

**Find in this view** matches the record name or a visible text field by case-insensitive substring, within the saved view's filters. Global search is separate. Other types can use the saved view's filters where supported.

**Export view CSV** re-reads the current records under your access, applies that view and the current Find text, and writes the record name and visible fields. Text resembling a spreadsheet formula gets a leading apostrophe. Check the header and row count before sharing the CSV. Use the [archive instructions](BACKUP.md) to recover field definitions, saved views, schedules, history and attachments.

## Set who owns a recurring workflow

Open **Settings → Preferences**, set **Timezone** to the site’s IANA name and save it. In the database open **Templates → New template**. Set the record name, add instructions in **Body** and choose a repeat pattern and local time. Save it and check the displayed next occurrence and last saver. Use **Use template** for an immediate test record.

Slate runs a schedule as the member who last saved it, in the time zone captured at save time. Changing a personal time zone does not change an existing schedule. Save it again after changing the zone or handing off to a new editor. Loss of membership or database edit access pauses the schedule when next due. A normal running schedule catches up on missed occurrences when the runner returns. A restored schedule is paused. Have an authorized editor choose **Edit and resume**, review the settings, then click **Save and resume** to start from the next future occurrence.

## Back up and rehearse an upgrade

Keep the archive, exact adapted source revision and private environment settings in your own custody. A CSV is a report. Use a local installation archive or a native workspace ZIP for recovery, following [Backup and restore](BACKUP.md). Record your adapted commit with `git rev-parse HEAD`, and keep that commit and any business assets in Git. Save the archive and its revision together outside the working checkout in private storage. Keep credentials and deployment receipts separately in private custody.

Integrate upstream changes on a candidate branch. Use a fast-forward when possible or merge the chosen upstream revision into the adaptation and resolve conflicts there. Keep existing applied migrations intact. If you extend the schema, use a new forward migration and make sure its tables are covered by the archive inventory. After source changes, run `pnpm integration:sync`, stage intended changes, run `pnpm source:lock` and `pnpm source:check`, then run the affected tests and `rer verify`.

For a local rehearsal, restore into a fresh Git worktree at the recorded adapted revision. The following steps assume the archive has one active owner. For multiple owners, follow the owner-selection instructions in the [README](../README.md#back-up-restore-and-reset).

1. Stop the source dev or preview and confirm that your recovery revision is committed. Run `rer export --output exports/before-update.rer` before switching revisions. The command applies any pending local migrations from its checkout and reports archive progress. Wait for it to succeed before using the archive.
2. Run `git worktree add --detach ../slate-upgrade-rehearsal <backup-source-revision>` from the existing checkout. In the new worktree, run `rer install` and `mkdir -p exports`. Copy the archive to `exports/before-update.rer` with mode 0600. Run `rer import --input exports/before-update.rer --yes`, then run `rer setup --owner-email you@example.test` with the archived address. Start dev and sign in.
3. Check the restored data first. Record the database's visible field values and a Find-filtered CSV, open the customer page and its uploaded cover as the owner, and confirm that the old public exposure and recurring schedule are inactive. Re-publish and resume only if you intend that separate installation to run them.
4. Stop the rehearsal server. In the same worktree, run `git switch --detach <candidate-revision>`, `rer install` and `rer dev` to start the candidate over those restored rows. Dev applies pending local migrations. Check the records, export, media and workflow again, including signed-out access. A schema or archive refusal is a stop condition. Keep the archive and its recorded source revision for recovery.
5. For a hosted update, also use the [deployment checklist](INSTALL.md#update-your-existing-wiki) with your account and environment. An in-place upgrade keeps current public exposures and schedules. A recovery restore requires review before renewing their authority.
