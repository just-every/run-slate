# Saltmarsh Outdoor Co.

Saltmarsh is a fictional outdoor retailer that packs online orders in Freeport,
Maine. This example keeps its source recipe beside the seed and stores the
company's live configuration in Slate.

| Decision | Where it lives |
| --- | --- |
| Customer shipping and returns guide | A named published page with Saltmarsh's customer copy and a coastal cover in its pine green `#1d4c44`. The cover PNG is checked in here. |
| Inspection station | A text field in the private Returns intake database. The first record is a rain shell inspection assigned to Breakwater. |
| Individual public links | Workspace Settings → Edit workspace & policies → Public pages → Individual public links. Saltmarsh shares a single unindexed customer help URL. |
| Receiving partner | One view-only guest grant on Receiving shift handoff. Cost notes and the returns database stay in the private warehouse space. |

## Run the example

Start with a fresh, disposable checkout using the [repository setup
instructions](../../README.md#run-it-on-your-computer). Run
`rer setup --owner-email owner@saltmarsh.example` and start
`rer dev --foreground` on loopback. Wait for `RER_READY` and leave Slate's
first-run screen untouched. In a second terminal, install Chromium using
`node_modules/.bin/playwright install chromium`. From the checkout root, run:

```sh
node examples/saltmarsh-outdoor/drill.mjs seed
```

This completes setup and creates data using Slate's HTTP routes and the
checkout's private local dev admission. It uses two independent browser
sessions, and sends no real mail. Run `node examples/saltmarsh-outdoor/drill.mjs check`
to check an existing, populated Saltmarsh installation. Visit
`/p/saltmarsh-returns` on the printed loopback origin in a signed-out window to
see the customer page.

To set the customer URL in the app, use the **Published site** policy while you
choose the slug in the publishing controls. Allow public links and anonymous
access in workspace and space settings, publish the single customer page with
indexing off, then switch to **Individual public links**. The switch keeps the
stored slug and hides the site controls.

For regular warehouse work, add a record by name and enter **Inspection
station** in the table or record detail. **Find in this view** filters record
names. Use workspace **Search** for the station value `Breakwater`, or a view
filter when you want the selection reflected in CSV. **Export view CSV**
includes the visible station column. The drill checks record creation, table
display, workspace search, the actual CSV download, and Markdown workspace
export. The [backup guide](../../docs/BACKUP.md) explains what the readable
import carries into another workspace.

## Take it out and bring it back

With dev stopped, run `rer export --output exports/saltmarsh.rer`. Keep
the archive and its source SHA privately. Follow the [local installation
restore instructions](../../README.md#back-up-restore-and-reset) using a fresh
checkout of the **adapted source**, the same owner email and the copied archive.
Start dev there and run:

```sh
node examples/saltmarsh-outdoor/drill.mjs restored
```

The record, search, policy, readable archive and cover bytes must survive.
The previous publication and guest sign-in must be disabled. To exercise a
source update while retaining active access, follow the [adapted checkout
upgrade](../../docs/ADAPTING.md#bring-in-the-next-seed-release) on a disposable
state copy and run the `check` mode there.
