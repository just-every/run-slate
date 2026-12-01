# Search Slate from any browser tab

Slate Search is an extension for Chrome and Microsoft Edge. It uses your current Slate sign-in and shows pages and database records you have permission to read.

## Install and connect

1. Sign in to Slate in the browser where you’ll use the extension. Open **Search** in Slate and select **Download Slate Search**.
2. Extract the ZIP. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge, turn on **Developer mode**, and choose **Load unpacked**. Select the extracted folder containing `manifest.json`.
3. Open **Slate Search** from the browser’s extensions menu. If prompted to sign in, use **Sign in to Slate**, then reopen the extension.
4. Open the extension from any tab, enter a search query, and select **Search**. Selecting a result opens it in Slate in a new tab.

Each download connects to the workspace that issued it. Download a separate copy from any other Slate workspace you use, then look for that workspace's address in the extensions menu.

## Enable suggestions

Workspace owners can go to **Settings → Workspace → Browser extension → Edit allowed sites**. Enter one exact HTTPS origin per line, such as `https://support.example.com`. Separate subdomains need separate entries. Slate asks the owner for recent sign-in confirmation when changing the list.

On an allowed site, opening Slate Search sends the browser tab’s title to your workspace to find relevant results. The extension reads the title only after you open it on that tab. An explicit search sends the text you enter. The extension sends neither the page body nor the tab’s URL.
