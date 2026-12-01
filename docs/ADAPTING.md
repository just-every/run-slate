# Adapting Slate

Start with the [local setup](../README.md#run-it-on-your-computer). Use a local workspace for the trial. [Saltmarsh Outdoor Co.](../examples/saltmarsh-outdoor/README.md) has a short example that uses the default core-wiki profile.

## Set the identity your readers see

| Surface | Where to change it |
| --- | --- |
| Workspace name | Set it on first run or with **Edit workspace & policies** in Settings. |
| Source landing and sign-in wordmark | Edit [`src/ext/config.ts`](../src/ext/config.ts). The landing's one-line description and credit switch are there too. |
| Customer-facing pages at `/p/…` | Edit [`src/ext/public-reader-brand.json`](../src/ext/public-reader-brand.json). This controls the wordmark, browser title suffix, accent and footer. It also controls the staff sign-in label on unavailable links. |

The public-reader file applies to the checkout's build. It takes plain text for `name`, `footer` and `signInLabel`. Set `homePath` to `/` or the path of an anonymously readable page in the same workspace and on the same host, such as `/p/returns`. The wordmark links to `/` when that page is unavailable, including on the unavailable-link screen. Set `accent` to `null` for the standard palette or provide both `light` and `dark` as six-digit hex colors. Choose a dark accent with enough contrast on light paper and a light accent with enough contrast on dark paper. The public reader uses Slate's mark and favicon. Restart dev after editing the file, or rebuild if testing with preview. Open the public address in a signed-out browser to check the actual customer view. A dev server can append `Dev` to the browser tab title.

Publishing a workspace revision and exposing it to the web are separate actions. On the page, open **More → Public access**. Use **Set up public page** to choose the public address. A workspace using **Individual public links** shows a **Public link** switch and assigns the address itself. If the panel asks you to publish a workspace revision first, do that before enabling public access. Both the workspace and the page's space must allow public links and anonymous access for a signed-out customer. The workspace controls are in **Edit workspace & policies**, and the space controls are in its **Settings** tab.

## Add a business field

From the sidebar, choose **Create → Database**, select an editable space, and choose **Fields → Add field** in the new database. Slate stores the field definition and each record's value in that database. Pick the field type first. **Text** works for free-form terms and **Select** works for a fixed vocabulary.

**New record** takes a name. Edit custom values in the table or open the record to edit its fields. If a saved view hides your new field, make it visible in that view.

Use workspace **Search** to find a record by its field value. The database's **Find in this view** box matches record names. For a CSV restricted to a field value, add a filter in **View settings**, save the view, then choose **Export view CSV**. The export reads the current saved view and includes its visible columns, saved filters and any name filter in the Find box. Clear the Find box and any filters for a full export of the visible columns. Use **Settings → Import & export** to back up the workspace, including the field definitions, values and templates. Keep the branding file in your source checkout. Restored public links require a fresh publication.

## Change how new work starts

Open **Templates → New template** inside the database. Set the new record's name, the starting values of its fields and the instructions in **Body**. The form offers defaults for text, number, checkbox, URL, email and phone fields. In the template list, **Use template** creates a record with those values. **New record** still creates a blank record for one-off work. For staff-driven intake, leave **Repeat** on **Does not repeat**. A recurring template uses the time zone of the member who last saved it and their current access.

## Verify the adaptation

In a signed-out browser, check the published page. In the workspace, create a record using the template, read its field in the table, find it through workspace Search using a value absent from the name, and open the exported CSV. When changing source, follow [AGENTS.md](../AGENTS.md) for the integration sync and source lock, then run the affected tests and `rer verify`.
