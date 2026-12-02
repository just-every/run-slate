# Move Confluence Cloud with a company agent

Download the [Confluence Cloud space CSV ZIP](https://support.atlassian.com/confluence-cloud/docs/export-content-to-word-pdf-html-and-xml/) and the [Atlassian Administration user CSV](https://support.atlassian.com/organization-administration/docs/export-users-from-a-site). In the user export, select all statuses, enable **App access**, and leave **Group membership** disabled. Supply the exact `Role - Confluence - <workspace name>` column and original site hostname. Use both downloads from the same site.

The owner signs in to Slate with fresh proof and gives their operator process a private file containing the session cookie header value. For a local dev session the file includes the loopback gate cookie. Run the preview first and take a [restore point](BACKUP.md):

```sh
node scripts/move-from-confluence.mjs \
  --origin http://127.0.0.1:8787 --session-file path/to/private-session \
  --space path/to/space.zip --users path/to/users.csv \
  --site company.atlassian.net --role-column 'Role - Confluence - company'
```

The preview retains the ZIP as an import job and creates no pages or memberships. Review the roster rows, proposed access mappings, and space receipt. Repeat the command with `--apply --review DIGEST`, using the fingerprint from the `move review` output. A changed input or plan requires a new review. Apply admits active Confluence Users as ordinary Slate Members. Existing active matching memberships keep their roles. Suspended and deactivated people, Guests, unresolved Admin roles, duplicate identities, and users with no selected Confluence app access are listed by row with reasons. The roster creates no invitations, sessions, provider bindings or mail. People can sign in using Slate's configured authentication when they need to.

The agent joins the roster’s User ID to a unique `aaid` in the space’s user mapping. It can map attribution alone. A page view grant also needs direct, active source space access. Group-only space access and elevated page or draft authority require owner review. The proposed access output names withheld identities. Workspace admission alone does not open a private space. The importer retains unsupported space grants and subscriptions in the archive and lists them in the loss report.

The agent calls `POST /api/imports/confluence-roster/preview` with the CSV bytes and the `X-Confluence-Site` and `X-Confluence-Role-Column` headers. Its Apply call sends the same bytes and headers plus the preview's `X-Import-Fingerprint`. For the space job, the agent uses `/api/imports/stream` and the archive job's `/preview`, `/apply`, and `/resume` routes. Read `GET /api/imports/{id}` for input table totals and native counts, then `GET /api/imports/{id}/report/unmapped?page=0` for paged loss details. The complete report links records to source IDs where available. Rerun the same files under the same owner to recover from an interruption or confirm the move. Renaming the same ZIP keeps the original job. If the roster committed before the space, preview again and use the new digest. A completed job with different mappings requires owner review. Undo on the space job reverses space content. The independently admitted workspace memberships can be managed in **People** or recovered from the pre-move installation backup.
