# White Chocolate availability alert

This project checks the configured More Nutrition Chunky Flavour variant and sends one email when it first becomes available. Availability is based on the selected option's sold-out/Coming Soon status or disabled, grayed-out styling; badges on other flavors do not affect the result. If the configured variant URL is unreachable or does not select the expected product, the checker loads the product page and selects the exact matching radio, select, or option by name. After a successful alert, the tracked state prevents duplicate emails for that variant ID and product name.

## GitHub setup

This is intended for a **public repository**. Repository files and workflow code are public, but Actions secret values are not. The workflow runs only on its daily schedule or via `workflow_dispatch`, and only on `main`; it does not run for pull requests. Manual dispatch is available to repository users with write access.

Add these **repository Actions secrets** under **Settings → Secrets and variables → Actions**:

| Secret               | Value                                        |
| -------------------- | -------------------------------------------- |
| `GMAIL_USER`         | Gmail address that sends the alert           |
| `GMAIL_APP_PASSWORD` | Gmail App Password, not your normal password |
| `ALERT_TO`           | Address that receives the alert              |

Create the App Password in your [Google Account security settings](https://myaccount.google.com/apppasswords); Google requires 2-Step Verification. Never put credentials in the repository or print them in logs. Review workflow and dependency changes, and protect `main`. If branch rules require pull requests for every change, allow the GitHub Actions bot to bypass that rule for its notification-state commit.

The workflow uses GitHub's standard `ubuntu-latest` runner and checks daily at **06:00 German time (Europe/Berlin)**. GitHub schedules use UTC, so the workflow has 04:00 and 05:00 UTC entries and runs only the one matching Germany's daylight-saving offset. GitHub may delay scheduled runs. To run it manually, open **Actions → Daily availability check → Run workflow** and select `main`. Leave **Product name** empty to run the normal configured check. To check another flavor, enter its name; this checks availability by name and sends the usual alert email only if it is available. This manual name-based check does not read or change notification state, so repeating it can send another email.

The workflow uses only `contents: write` permission so the built-in `GITHUB_TOKEN` can persist notification state. No additional token secret is needed.

## Notification state

[`notification-state.json`](notification-state.json) starts as `{"notifications":[]}`. Each successful email adds a record keyed by both `variantId` and `productName`, so notifying one variant does not suppress alerts for another. The workflow commits the change only after Gmail accepts the email; if sending fails, that variant remains eligible for a later alert.

To receive another alert for one variant, remove its matching `variantId`/`productName` record and commit the change. To reset all alerts, set the file back to `{"notifications":[]}`.

## Local development

Edit `VARIANT_ID` and `PRODUCT_NAME` in [`src/product-config.js`](src/product-config.js) to change which variant is checked. The configured ID is used for the first URL; the product name is used by the fallback selector.

Install dependencies and the local Chromium browser, then run tests:

```sh
npm ci
npm test
```

`npm ci` installs Playwright's browser locally through the install hook. To test locally in PowerShell, set the environment values in the same terminal session:

```powershell
$env:GMAIL_USER = Read-Host "Gmail sender address"
$secureAppPassword = Read-Host "Gmail App Password" -AsSecureString
$env:GMAIL_APP_PASSWORD = [System.Net.NetworkCredential]::new("", $secureAppPassword).Password
$env:ALERT_TO = Read-Host "Alert recipient"
npm run check:availability:headed
```

Use the Gmail App Password, not your normal account password. These environment values apply only to the current PowerShell session; closing the terminal clears them. Don’t use `setx` or put them in a tracked file. The command performs a live product check and sends a real email if the product is available and notification state is still false. It prints the availability result before attempting email delivery. To remove the values sooner, run `Remove-Item Env:GMAIL_USER, Env:GMAIL_APP_PASSWORD, Env:ALERT_TO`.

You can use `npm run check:availability:headless` instead of the headed command. If notification state already contains the configured variant ID and product name, the script skips the live check; remove that record from `notification-state.json` before testing again.

For a one-off lookup by product name, bypassing the variant-ID URL, run:

```powershell
npm run check:availability:by-name -- --product-name "Milky Cream Cake" --headed
```

This opens the base product page, selects the exact matching option, and prints its availability. If the option is not visible, it rejects optional cookies when prompted, opens the collapsed flavor selector, and retries. By default, it does not read or change notification state or send email. Use `--headless` instead of `--headed` for a headless run; omit `--product-name NAME` to check the configured `PRODUCT_NAME`. Add `--send-email` to send the usual alert email if the selected product is available; configure the three Gmail environment variables above first. This also leaves notification state unchanged.
