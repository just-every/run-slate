# Saltmarsh Outdoor Co.

Saltmarsh is a fictional online retailer of camping and paddling gear. Its small warehouse in Biddeford, Maine, receives mailed returns. Customers need a returns guide. Warehouse staff need to route incoming gear to an inspection bench before anyone considers it for resale.

## Customer returns guide

Use a trial checkout and apply the example's public-reader configuration from the repository root:

```sh
cp examples/saltmarsh-outdoor/public-reader-brand.json src/ext/public-reader-brand.json
rer dev --foreground
```

If dev is already running, stop it first with `rer dev --stop`. Sign in with the private link and name the workspace **Saltmarsh Outdoor Co.**, or use **Edit workspace & policies** in Settings. Create a **Customer support** space and a page titled **Returning gear to Saltmarsh**, with this text:

> Contact Saltmarsh support with your order number before sending gear back. Once you have a return reference, put it inside the parcel. Please send gear clean and dry so our Biddeford warehouse can inspect it promptly.

If the page is a draft, publish the workspace revision first. Open **More → Public access → Set up public page**, set **Public address** to `returns`, leave search engine indexing off, and choose **Save public page**. Open **Open public page** in a signed-out browser. The title and header should show **Saltmarsh Outdoor Co.**, the wordmark should be harbor blue, and the footer should read **Gear support from our Maine warehouse.**

## Warehouse returns intake

1. From the sidebar, choose **Create → Space** and create a private space named **Warehouse**. Then use **Create → Database** to create **Returns intake** in that space. Use the default **All records** table.
2. Choose **Fields → Add field**. Enter **Receiving lane**, select **Text**, then **Save field**. Use this field for the physical location of the parcel.
3. Choose **Templates → New template**. Set **Template name** to **Inspect incoming return**, **New record name** to **Incoming return**, and **Receiving lane** to **Quarantine bench**. In **Body**, enter “Match the parcel to its return reference. Check for moisture, damage and missing parts. Move gear to restock only after inspection.” Leave **Repeat** on **Does not repeat** and save.
4. Select **Use template**. Open **All records** and look for **Incoming return** with **Quarantine bench** in its Receiving lane cell. Open the record and check the inspection instructions. Rename the record to a synthetic reference such as **RET-1042 Dry bag** for the rest of the trial.
5. Use workspace **Search** for `Quarantine bench`. Check that it finds **RET-1042 Dry bag**, whose name does not contain those words. Back in **All records**, clear any name filter and choose **Export view CSV**. The file should include the **Receiving lane** column and the value **Quarantine bench** for the return.

Use fictional return references for the trial and share only the customer guide. The database, field and template live in the workspace and are included in a workspace backup. The branding file lives in source. See [Adapting Slate](../../docs/ADAPTING.md) for the shared extension points and checks.
