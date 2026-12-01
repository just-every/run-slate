# Personal API access

Open **Settings → Developer access** to create a personal token. Choose a name, one or more spaces, and read or read-and-write access for each space. Confirm through your email if Slate asks. Guests cannot create tokens.

Copy the secret when it appears and store it securely. It is available only once. Slate stores its hash. A token expires after 90 days unless you choose an earlier or later expiry, up to one year.

The token acts as you and follows your current page access. A write scope cannot grant editing rights you do not have. Removing a member, changing their role or revoking a token ends its access. Restored deployments retain token metadata, but members must create fresh tokens.

Owners see every personal token. Members see their own. Each entry shows its member, spaces, creation time, expiry, last use and state. Choose **Refresh token activity** after making an API call. Last use is recorded to the minute. Revoke a token with the confirmation control; its next request is refused.

## Calling the API

The versioned path is `/api/v1`. Send the token only in the `Authorization: Bearer` header. A browser cookie alone cannot call it. The public specification is at `/api/v1/openapi.json` on your deployment.

Pages, page blocks and page tasks support reads and changes. The specification lists each available operation and its request and response shape. Other resource families and application authorization are not available yet. Token administration, exports, publication and erasure use signed-in settings.

Supply an `operationKey` on every write. Retrying the same request with the same key returns its first result for 24 hours. Reusing a key for a different request is refused. Task updates send the task’s content and current block revision, just as block updates do.

Lists accept `limit` up to 100 and return an opaque `nextCursor`. Send that cursor with the same query to continue. Each token permits 120 requests per minute. A rate refusal returns HTTP 429 and a `Retry-After` header in seconds.

Errors have the same shape throughout the versioned API: `error` contains `code`, `message` and `requestId`. Keep the request identifier when reporting a problem. Token grants, use summaries, expiry refusals and revocations appear in Activity.

## Webhooks

Workspace owners can add a webhook in Developer access. Choose a space, event kinds and a public HTTPS destination on port 443. Save the signing secret once, just as you save a personal token. It is stored encrypted and is never included in an archive.

The outbound flow sends your destination the stable event identifier, event kind, action and time, plus record identifiers and titles only while the acting owner can read the record. It sends no page bodies or comment text. The DNS service receives the destination hostname to check public addresses before registration and before each delivery. URL credentials, fragments, local or reserved names and private addresses are refused. Redirects are refused, and each exchange has a ten-second bound. Resolved addresses are checked without address pinning.

The `Slate-Signature` header is `t=<unix-seconds>,v1=<hex-signature>`. Verify the HMAC-SHA256 signature over the timestamp, a dot and the exact request body using your saved secret. Check the timestamp against your receiver’s clock. `Slate-Event-Id` identifies the event, `Slate-Delivery-Id` identifies its delivery and `Slate-Attempt` identifies the attempt. Use the stable event identifier to deduplicate retries.

Failures retry at one minute, five minutes, thirty minutes, two hours, six hours, twelve hours and twenty-four hours from the first attempt. Exhausting the retry window disables the destination and creates an owner inbox reminder. View deliveries to inspect status, duration and up to 512 bytes of each response. Completed delivery logs are retained for 30 days and excluded from archives. Failed audit deliveries remain available until replayed or removed. The panel shows the failure reason. Re-enable the destination and replay a delivery after fixing the receiver; a replay uses a fresh timestamp and signature with the same event identifier.

Removing the acting owner disables their destinations. Erasing them removes their subscriptions and logs. Restored subscriptions stay disabled without credentials; create a fresh destination after restoring.

### Request review from a signed webhook

Open **Automations** in a database toolbar and choose **New automation → Signed webhook**. Select a record page and reviewer, and set the due interval and review note. If your workspace uses space or workspace automation scope, you can configure an in-scope page from **Settings → Automations**. Save the rule, then choose **Show webhook connection** to get its URL and signing secret. A hosted installation may ask you to confirm by email. Saving changes to the rule rotates its signing secret, so update the sender after an edit.

For GitHub, add a repository webhook with content type `application/json` and subscribe to pull request events. Use the event name `pull-request-merged` in Slate. For a custom sender, set the rule’s event name to match the JSON body’s top-level `event` field. Give each distinct event its own ID in the signed body. Send the exact JSON bytes (up to 1 MiB) by POST with `X-Hub-Signature-256: sha256=<hex>`, where the hex value is the HMAC-SHA256 of those bytes using the rule’s signing secret.

Slate accepts matching deliveries for processing with HTTP 202. A valid nonmatching event returns HTTP 200 and is ignored. Reusing a matching signed body returns HTTP 409, even if its delivery header changes. Missing or invalid signatures return HTTP 401. The rule actor can see processing results and the latest rejection counts in the rule’s **Run log**. Rejection counts are grouped by hour, kept for seven days, and excluded from workspace archives. Restored rules keep their configuration and run history. Re-enable the rule and give the sender its new signing secret after restoring. The webhook body never supplies the page or reviewer, and Slate checks the rule actor’s current access before creating the request.

## Audit history

Owners can download audit history from Developer access as CSV or JSON. Filter by member, action, target and UTC dates. Each export covers at most 31 days and 10,000 entries; narrow the filters if the range is too large. Rows contain the stable entry ID, member, UTC time, action and target identifiers. Page bodies, comment text and credentials are excluded. CSV formula prefixes are neutralized. The export itself appears in Activity.

Audit retention defaults to 365 days and cannot be set below one year. Waiting deliveries keep their history until delivery finishes.

Add an audit stream to send new entries through a signed webhook using the destination checks and signature format above. The stream resumes with the oldest waiting entry after an outage. It delivers at least once; discard duplicates using the stable event identifier. A failed entry blocks later entries until you re-enable and replay it. Only actions visible to the acting owner are sent. Stream destinations and their delivery controls appear with your other webhooks. These are generic signed JSON deliveries; no receiver-specific format is provided.

## Directory provisioning

Owners can create a directory credential in Developer access and connect a SCIM client to `/scim/v2`. Save the secret when it appears; Slate stores only its hash. The credential works only for directory provisioning. Rotate it to replace the secret immediately, or revoke it to stop the next request. Its current owner must remain an active workspace owner. Restored credentials are revoked.

The endpoint supports discovery, users, groups, pagination and user-name equality filters. Creation sends a native Member invitation. New and reactivated people remain inactive until they accept it. Updates can change name, email and group membership. Deactivation or deletion removes the Member’s access and immediately revokes sessions and personal tokens.

Only the Member role is provisioned. Owners and guests are protected. Role, title, manager and enterprise attributes do not change authority or profile fields; responses report ignored attributes. Group membership requires accepted, active Members. Existing guest domain rules and the deployment’s configured member capacity estimate apply to directory admission. Directory actions identify their credential in Activity.

This endpoint provides the standard HTTP protocol. External directory-provider compatibility has not been validated.
