# Harbour & Vine

Harbour & Vine is a fictional Melbourne wine bar and bottle shop with 18 staff across Carlton and Collingwood. A duty manager at each venue logs stock receipts and transfers. The stock lead reconciles both venues before the Friday evening trade.

Start an empty local Slate workspace. Use the first-run workspace name **Harbour & Vine**, with **Customer information** as the first space and **Harbour & Vine | Wine bar & bottle shop** as its first page. Create a separate closed space named **Stock operations** for staff. Forbid public links in that space and give duty managers edit access there.

## Customer page

Add this paragraph to the customer page:

> Drop in for a glass or take a bottle home. Our Carlton wine bar opens Tuesday to Sunday from 4 pm. Our Collingwood bottle shop opens Wednesday to Sunday from noon. Ask the team about Victorian producers and this week's by-the-glass list.

Upload the burgundy cover to use Harbour & Vine's **#70283E** colour on the page. [Cover image](cover.png)

Set the public address to `visit` and use **Visit Harbour & Vine in Carlton and Collingwood** for the social preview title and **Melbourne wine bar and bottle shop. Check hours for both venues.** for its description. Publish only this page. In a signed-out browser open `/p/visit` at your dev origin and check the name, hours, preview and cover. Slate's standard publishing chrome remains. [Publishing instructions](../../docs/ADAPTING.md#change-what-customers-see)

## Staff stock register

In **Stock operations**, create a database called **Stock movements**. Add a text field called **Bottling lot** and make sure it is visible in the table view. Use **New record** to enter the following rows.

| Name | Bottling lot |
| --- | --- |
| Carlton · Yarra Valley Pinot Noir · supplier receipt | YV26-041 |
| Collingwood · Heathcote Shiraz · transfer in | HC26-019 |

Enter `yv26-041` in **Find in this view**. Carlton should be the only match. **Export view CSV** should include the **Bottling lot** column and the Carlton row. The stock lead can use a lot code from a supplier notice to find affected stock without putting it into the record name.

## Friday stocktake

As the stock lead, save **Australia/Melbourne** in **Settings → Preferences → Timezone**. In **Stock movements → Templates**, create **Friday stocktake** with the new record name **Friday stocktake — Carlton and Collingwood**. Put the following in its body:

> Count each venue's shelf stock and back stock. Match inter-site transfers and supplier receipts against their bottling lots. Record any discrepancy and agree who will resolve it before 4 pm.

Leave **Bottling lot** blank on the template. Set it to **Weekly**, select **Fri**, and enter **15:00**. Confirm the next record displays at 3 pm and runs as the stock lead. Use the template once to check the record and its instructions. If the stock lead changes, have their replacement set their time zone and save the schedule again.

Follow the [recovery and upgrade rehearsal](../../docs/ADAPTING.md#back-up-and-rehearse-an-upgrade) to verify the register, customer copy and cover, and paused Friday schedule in a separate checkout. The Harbour & Vine changes use workspace settings, an uploaded page asset, a database field and a scheduled record template. Generic create, Find, CSV and restore fixes live in the seed.
