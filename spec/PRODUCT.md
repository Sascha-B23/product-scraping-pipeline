# Product specification: White Chocolate availability alert

## Summary

Create a small Node.js application that checks whether the White Chocolate variant of More Nutrition's Chunky Flavour is available and sends one email alert the first time it becomes available.

Product page: https://morenutrition.de/products/chunky-flavour?variant=51137534525712

The repository must be public. The checker runs headlessly on GitHub Actions' Ubuntu runner, once daily, with an option to run manually.

## Requirements

### Availability check

- Use Playwright in headless mode on GitHub Actions' Ubuntu runner.
- Keep the target variant ID and product name as editable constants. Defaults are ID `51137534525712` and name `White Chocolate`.
- Load the variant-specific product URL first. Determine availability from the selected option only: treat it as unavailable when it is marked sold out/Coming Soon or has disabled, grayed-out styling. Badges or disabled styling on other options must not affect the result.
- If the variant-specific URL is unavailable or does not select the configured variant, load `https://morenutrition.de/products/chunky-flavour` once and select the configured product name from the rendered variant controls (radio, select, or equivalent accessible option).
- Verify that the fallback selection updates the product variant control before deciding availability; finding the product name in the page alone is not sufficient.
- Make one daily check, with at most this single conditional fallback navigation. Do not add further retries, repeated polling, or anti-bot workarounds.
- Run the daily check at 06:00 Europe/Berlin time throughout both CET and CEST.
- Use a scheduled GitHub Actions workflow and support `workflow_dispatch` for manual runs.
- Document that GitHub Actions schedules use UTC and scheduled runs can be delayed.

### Email notification

- Send email through Gmail SMTP using Nodemailer.
- Read `GMAIL_USER`, `GMAIL_APP_PASSWORD`, and `ALERT_TO` from GitHub Actions secrets. Never hardcode credentials.
- The Gmail password must be an App Password created in Google Account security settings, not the normal account password.
- Send a single alert when the variant first becomes available. Do not send further alerts once notification state records that the email was sent.

### Notification state

- Persist a small notification-state file in the repository so the state survives workflow runs.
- Track successful notifications by the combined variant ID and product name, so one product's notification does not suppress another's.
- Update the state only after the email sends successfully. A failed email must leave the alert eligible for a later run.
- If the workflow commits the updated state file, authenticate with the built-in `GITHUB_TOKEN` and grant only the required `contents: write` permission.
- Document how to reset one variant's record or all notification state to allow another alert.

### Security and scope

- Use a public GitHub repository.
- Assume source code and workflow definitions are visible to everyone; never store credentials in files.
- Trigger the secret-using workflow only on its daily schedule and through `workflow_dispatch`. Do not run it for `pull_request` or `pull_request_target` events. Manual runs must be limited to trusted users with repository write access.
- Protect the default branch and review workflow and dependency changes, since workflow code can access configured secrets when it runs.
- Do not expose secrets to untrusted pull-request code or print secrets in logs.
- Give the workflow only the permissions it needs.
- Do not commit credentials, tokens, or other secrets.
- Keep the implementation and dependencies minimal; do not add unrelated scraping or notification features.

## Implementation contract

- Keep the tracked notification state in `notification-state.json` at the repository root, using a small JSON object with a `notifications` array (initial value: `[]`). Each record contains `variantId`, `productName`, and a `notified` boolean.
- Treat the state as notified only after the SMTP send operation resolves successfully.
- Check notification state using both the configured variant ID and product name.
- Have the workflow persist a state-file change using `GITHUB_TOKEN`; avoid granting unrelated repository permissions.
- Keep the availability and notification decision logic testable without making a real network request or sending email.

## README requirements

The root README must concisely explain:

- What is checked and how the one-time alert behaves.
- How to configure the required GitHub Actions secrets.
- How to create a Gmail App Password in Google Account security settings.
- How to run the workflow manually and that scheduled runs use UTC and may be delayed.
- How to reset a variant's notification record, or all records in `notification-state.json`, and commit the reset to receive another alert.

## Acceptance criteria

1. A headless Playwright check identifies availability for the specified variant, not merely the option label.
2. The GitHub Actions workflow runs daily and can also be started with `workflow_dispatch`.
3. One successful email results in persisted state and prevents repeat alerts.
4. An unsuccessful email does not mark the alert as sent.
5. Gmail credentials are only read from the named GitHub Actions secrets.
6. The workflow uses least-privilege permissions; if it commits state, it uses `GITHUB_TOKEN` with `contents: write`.
7. A focused automated test covers the availability/notification decision, and the test suite passes.
8. The README documents setup, secrets, manual testing, schedule timing, and state reset.
