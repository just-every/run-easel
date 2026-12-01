The budget is the plan your departments agree to. Finance asks for submissions, departments revise their own numbers, and approval keeps exactly what was approved.

## Request submissions

On the **Budget cycle** tab, finance chooses the departments and an optional due date and presses **Request submissions**. Each department appears in the table with its status: requested, submitted or returned, and the last change with who made it and when.

## Revise and submit

A contributor opens **Plan**, chooses the budget and changes only their own department's revenue, positions and expenses. They can leave a note under **Comments** for finance, then press **Submit Sales**, named for their department.

To see and edit positions, the contributor also needs the owner to press **Grant pay detail** beside their name under **Settings → People**. Without that grant, they can still plan permitted revenue and expenses and see aggregate payroll amounts. See [People and access](/docs/people-and-access).

## Require a department review

As finance, open **Budget cycle → Department approval chains** and expand
**Configure [department] approval chain** before contributors submit. Name the
first step and select an active finance person, contributor or eligible group.
Add more steps if the department needs reviews in a specific order. Reviewers
need access to the full department submission, including Pay detail if it
contains positions. If a reviewer is missing from the picker, make sure
their sign-in account is active and they have a planning role. In local dev,
open the persona's one-click link first to activate that account.

The contributor submits, each step's reviewer approves the exact submitted
content, and finance approves and freezes the whole budget. Changes to the
department's inputs restart its review. Departments without a chain go
straight to finance after submission.

## Planning calendar and reminders

Under **Planning calendar** on the **Budget cycle** tab, finance adds dated tasks (review headcount, confirm variance explanations or another planning task) with an owner: an active contributor for a department task, or finance for a company-wide one. Requested submissions with a due date appear there too. Owners see only their own tasks and mark them complete.

Turn on **Send reminders and escalations** to email each owner at 09:00 the day before a task is due, in the company's time zone, and to escalate an open task to finance at 09:00 on the first weekday after it was due. Every send is recorded with its scheduled and actual time. Slack and Microsoft Teams incoming webhooks (set `SLACK_WEBHOOK_URL` and `TEAMS_WEBHOOK_URL` when deploying) and one Nook channel (the owner connects it with a Nook integration token) can also get a generic "Easel planning task reminder" with a sign-in link; task details only go by email. Easel shows when a provider accepted a message, never claims it was read, and lets finance retry a refused send.

## Notifications

Mention someone with `@` and their email in a comment or variance explanation, and Easel notifies them, as long as they can read that department. Returned submissions notify the department's contributors, finance hears when every requested department has submitted, and a triggered metric task notifies its owner. Under **Notifications** each person chooses email for each notification, a daily digest at 08:00 company time, or chat only, which posts a generic notice and a sign-in link to a channel the owner connected. Every notification links to its record.

## Return or approve

Finance can **Return** a submission with a reason, and the department revises it again. When the numbers are right, finance presses **Approve and freeze revision n**. Easel keeps that exact revision, who approved it and when; the approved numbers are never recalculated, even if a rule changes later.

The forecast opens from the approved budget. From then on, [close each month](/docs/monthly-review) against it.
