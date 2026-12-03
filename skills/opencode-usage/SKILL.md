---
name: opencode-usage
description: Check OpenCode Go usage (5-hour, weekly, and monthly limits) before starting a long task on the opencode-go provider.
---

# Check OpenCode Go usage

OpenCode Go has three dollar-value allowances that all models share:

- a rolling **5-hour** window,
- a **weekly** window that resets Monday 00:00 UTC,
- the **monthly** allowance tied to the billing period.

Use the `opencode_go_usage` tool, or run:

```text
bb opencode-usage
```

Add `--json` for the raw meters and `--refresh` to bypass the 20-second cache.
The command reads the OpenCode CLI's local sign-in, so it needs no flags when
OpenCode is signed in on this machine.

## Reading the result

Each meter reports `percent` used and `resetsAt`. A `rate-limited` status means
that limit is exhausted; requests to `opencode-go` will be refused until it
resets. A value of 80% or more means plan for smaller requests, a cheaper
model, or a delay.

If the command reports that no credential was found or that OpenCode rejected
the credential, stop retrying. Ask the user to open OpenCode once (or run
`opencode auth list`) to refresh the sign-in, or to set an API key in
**Settings → Plugins → OpenCode usage**.
