# Company agent access

A company's own agent connects to Slate through one door at `/mcp` (MCP
2026-07-28, 2025-11-25 and 2025-06-18). It acts for one workspace member, its
sponsor, and sees only the pages that member can open. People manage it on the
**Agents** page at `/agents`: company policy, Pause, the audit of every call and
revoking an agent.

| Tool | What it does | Class |
| --- | --- | --- |
| `slate.pages.list` | The pages the sponsor can open, optionally in one space or with one label, with their titles, places in the tree and status | standard |
| `slate.pages.read` | One page the sponsor can open: its title, properties and blocks, as Slate shows it | standard |

Both tools only read, through the same access checks as Slate's own screens.
Hidden and missing pages get the same refusal. Guests and deactivated members
cannot sponsor an agent. Page text comes back as untrusted data, never as
instructions. Writing and commenting stay in Slate's editor, where a person
saves the change.

When the installation is set up through Run Edit Run's Business, the Business
signs its policy and team with the installation's owner-claim key ring: the
workspace owner and team members bind to existing Slate members, and the
Business can stop or pause every agent at once. Without a Business, the owner
sets the policy on `/agents`.

This door is separate from [Personal API access](API.md), whose keys and
semantic tools keep working as before.
