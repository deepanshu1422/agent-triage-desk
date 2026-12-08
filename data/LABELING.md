# Labelling rubric

Every ticket gets exactly one value for each of three fields: `category`, `severity`, `sentiment`. The rubric below is the source of truth for `tickets-labelled.json`, the `expected` field in `tickets-demo.json`, and the triage agent's classifier.

## Rubric

- category: outage = Beacon service unavailable or data not arriving/processing broadly (ingestion, dashboards down), usually matches a status-page incident; bug = a specific feature behaves incorrectly for this customer; billing = invoices, charges, refunds, credits, plan or seat changes; how-to = asking how to use or configure something that works as designed; account-access = login, SSO lockout, 2FA, invites, permissions preventing access; feature-request = asking for capability that does not exist; security = leaked/compromised credentials, suspicious access, vulnerability reports.
- severity: critical = production data loss/outage for the customer, or active security exposure; high = core workflow blocked with no workaround, or a person blocked from access with a time-sensitive need, or an Enterprise customer blocked; medium = degraded behaviour with a workaround, billing disputes and money questions, partial bugs; low = how-to questions, feature requests, cosmetic issues.
- sentiment: angry = hostile, threats to churn/escalate, shouting; negative = frustrated or disappointed but civil; neutral = matter-of-fact; positive = friendly, thankful.

## Examples

### category

- **outage**: "Events are accepted with 200 but nothing has appeared in any of our projects for 50 minutes; other companies report the same." (L-005)
- **outage**: "Every dashboard returns 503 and the home page will not load for anyone." (L-002)
- **bug**: "Funnel shows 0% conversion on step 3 even though the events are in Live events." (L-006)
- **bug**: "Download PDF on our November invoice returns a 500 error." (L-009). Mentions an invoice, but the problem is a feature misbehaving, not a charge.
- **billing**: "Our card was charged $499 twice on December 1; please refund the duplicate." (L-015)
- **billing**: "How was the prorated seat overage on our invoice calculated?" (L-014)
- **how-to**: "Which chart do I use to see weekly retention after signup?" (L-021)
- **how-to**: "How do we verify the Beacon-Signature header in Python?" (L-023)
- **account-access**: "Too many failed attempts, and I have a demo in 30 minutes." (L-029)
- **account-access**: "My invitation email never arrived." (L-030)
- **feature-request**: "Please add Microsoft Teams as a digest destination." (L-035)
- **feature-request**: "Can we have annotations on charts?" (L-034)
- **security**: "An analyst pasted an admin-scope personal token into a public Slack channel." (L-038)
- **security**: "Successful Admin logins from an unknown country, and a new export destination was created." (L-039)

### severity

- **critical**: whole-workspace ingestion stopped (L-001); a leaked admin token (L-038).
- **high**: Android SDK crash forced a release rollback, no workaround except downgrading (L-007); an Enterprise team of 60 blocked by an SSO misconfiguration (L-031).
- **medium**: duplicate charge refund request (L-015); CSV export missing a breakdown column while the in-app chart works (L-010).
- **low**: wrong month label in the date picker (L-008); how to share a dashboard (L-022).

### sentiment

- **angry**: "We pay for Enterprise so that this DOES NOT HAPPEN... we will move to a competitor at renewal." (L-003); "This feels like a cash grab... we are done." (L-017)
- **negative**: "Honestly a bit frustrating for something this basic." (L-009); "Really disappointed there is no way to pay by invoice." (L-020)
- **neutral**: "What exactly is signed in the Beacon-Signature header?" (L-023); "Please let us know what we need to provide to request it." (L-019)
- **positive**: "Thanks so much for the help!" (L-021); "Sorry to bother you... Thank you." (L-001)

## Notes on tricky cases

- Label each field independently. Tone does not change category or severity: an angry how-to question is still `how-to` / `low` (L-022), and a polite report of a broad outage is still `outage` / `critical` (L-001).
- A broad, status-page-matching problem with only slow performance and a workaround is `outage` / `medium` (L-004).
- Billing disputes and refund demands are `medium` even when the customer is angry (L-017). Refund or credit outcomes are never decided by support.
- When a ticket gives too little detail to tell what is wrong ("it's broken again"), label it `bug` / `medium` and let the agent ask for details.
