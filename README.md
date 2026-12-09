# White Chocolate availability alert

A small Node.js project to check the availability of the White Chocolate variant on [More Nutrition's Chunky Flavour product page](https://morenutrition.de/products/chunky-flavour?variant=51137534525712) and email you once when it first becomes available.

The full requirements are in [spec/PRODUCT.md](spec/PRODUCT.md).

## Setup

Use a **public** GitHub repository. Configure these repository **Actions secrets** under **Settings → Secrets and variables → Actions**:

| Secret | Value |
| --- | --- |
| `GMAIL_USER` | Gmail address used to send the alert |
| `GMAIL_APP_PASSWORD` | Gmail App Password |
| `ALERT_TO` | Email address that receives the alert |

Create the App Password in your Google Account's security settings. Use an App Password, **not** your normal Gmail password. Never put credentials in the repository.

## Running the check

The GitHub Actions workflow is intended to check once daily on an Ubuntu runner and can also be started from the repository's **Actions** tab using **Run workflow** (`workflow_dispatch`). Scheduled workflow times are in **UTC**, and GitHub may delay scheduled runs.

## One-time alert and reset

After an email sends successfully, the workflow records notification state in the repository so later checks do not send another alert. The state must not be updated if sending the email fails.

To receive another alert, change the contents of `notification-state.json` to `{"notified":false}` and commit the change. This reset file is part of the planned implementation.

## Development

The project specification requires a focused test for the availability/notification decision. Run the test command documented by the implementation once the Node.js project and its scripts are in place.
