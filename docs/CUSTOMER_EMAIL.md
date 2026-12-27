# Customer emails (v1.3)

Status: **implemented**, simulated by default. Real email needs server settings and an owner's opt-in.

## What is sent

When an owner turns on *Email customers automatically* in the pilot policy, a customer who gave an email address gets one message when their job is:

| Event | Message |
| --- | --- |
| Quoted (including each retainer issue) | Price, the question, how payment is held, and the customer link |
| Delivered | The report passed its checks (and human review); accept or dispute for a full refund |
| Accepted | Receipt for the amount settled |
| Refunded | Refund amount |
| Failed | The report was not delivered; the payment was returned |
| Cancelled | Whether a payment was returned |

Messages are built from the job's own figures, never from model output. Before a message is queued, a truthfulness check refuses any amount that is not one of the job's figures, any guarantee or certainty claim, an unfilled placeholder, or the customer-link secret. A refused message is stored as *blocked* with the reason. A job gets at most eight messages.

## How a message is sent

Sending an email is an external effect, so it follows the same protocol as paid work (`server/runtime.js` `flushOutbox`):

1. **Authorise and mark sending** (one transaction): emails must still be on and the recipient must still match the job. Otherwise the message is *blocked*.
2. **Call the mailer** outside any transaction. The customer link is filled in here, from `AUTONOMIX_PUBLIC_URL`; the stored message only holds `{link}`.
3. **Save the result**, then **record it** (one transaction).

| Mailer answer | Result |
| --- | --- |
| Accepted (2xx) | *sent* |
| Refused (4xx other than 408 and 429) | back to the queue; *failed* after three refusals |
| No answer, timeout, 5xx, 408, 429, or the server stopped mid-send | *unknown*: **never resent automatically**, so the customer is not emailed twice. An operator checks the provider's log and chooses *sent*, *resend* or *drop*. |

Queued messages are sent right after the request that queued them, and by the scheduler every second.

## Settings for a real email service

All four must be set together, or none (the server refuses to start with a partial set):

| Variable | Example |
| --- | --- |
| `AUTONOMIX_EMAIL_API_URL` | `https://api.your-email-provider.example/emails` (HTTPS required) |
| `AUTONOMIX_EMAIL_API_KEY` | From your secret manager; never commit it |
| `AUTONOMIX_EMAIL_FROM` | `Reports <reports@yourdomain.example>` (a sender your provider has verified) |
| `AUTONOMIX_PUBLIC_URL` | `https://autonomix.yourdomain.example` |

These settings also turn on **password reset by email** for staff (the *Forgot your password?* link on the sign-in page). Without them, owners reset passwords from Settings → People.

The HTTP mailer sends `POST` with JSON `{ "from", "to": [address], "subject", "text" }`, `Authorization: Bearer <key>` and `Idempotency-Key: <message id>`. This is the request shape of common transactional email APIs (for example Resend's `/emails`). It is tested against a fake server only: send yourself a test job before using it with customers. For a provider with a different shape, add an adapter beside `adapters/notify/http-mailer.js`.

## Not done

- Delivery and bounce webhooks from the email provider.
- HTML email and per-workspace sender addresses.
- Customer email preferences (unsubscribe). Messages are transactional and only about the customer's own job.
