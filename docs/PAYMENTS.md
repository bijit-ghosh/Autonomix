# Payments (v1.2)

Autonomix never holds card data and never charges a customer itself. A payment provider takes the payment; Autonomix books it when the provider confirms it. Until confirmation, nothing is funded.

## Implemented

- **Signed webhook** `POST /api/webhooks/payments`, enabled by setting `AUTONOMIX_PAYMENT_WEBHOOK_SECRET`.
- **Sandbox payments.** With no secret set, the customer link offers "Pay (simulated)". It goes through the same booking code as a confirmed provider payment; no money moves.
- **Booking.** A confirmed payment for the quoted amount funds the job: `asset:customer-funds:<job>` against `liability:customer-deposits:<job>`. It is not revenue until the customer accepts.
- **Safety:** the signature must match and be at most 5 minutes old; the amount must equal the quote; the currency must be USD; a retried event books nothing (`duplicate: true`). A payment for a job that is no longer awaiting payment is refused (409) so that it is refunded at the provider, never silently kept. A provider identity can only confirm payments: it cannot run, approve or settle jobs.

## Webhook contract

Header:

```
Autonomix-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw request body>" with the shared secret>
```

Body:

```json
{
  "id": "evt_123",
  "type": "payment.succeeded",
  "data": { "reference": "<organization id>.<job id>", "paymentId": "pay_123", "amount": 4900, "currency": "USD" }
}
```

`amount` is integer cents. Other `type` values are acknowledged and ignored. Responses: 200 `{received: true, duplicate}`, 400 malformed, 401 bad or stale signature, 404 not configured or unknown organization/job, 409 amount mismatch or job not awaiting payment.

## Connecting a real provider (proposed, deployment work)

1. Create a payment link or checkout per job in the provider, carrying `reference = <organization id>.<job id>` as metadata.
2. Run a small translator (a serverless function, or a route added to this server) that verifies the provider's own signature, maps its "payment completed" event to the contract above, signs it with the shared secret and posts it here.
3. Settle refunds (disputes, failures, cancellations) at the provider; Autonomix already books them.

Do not connect live funds until the custody, legal and security decisions in [launch readiness](LAUNCH_READINESS.md) are made.
