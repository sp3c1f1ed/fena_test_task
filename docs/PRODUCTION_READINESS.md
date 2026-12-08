# Production readiness

The most important gaps before real customers use this module, in priority order.

1. **Authentication:** take the customer from a verified session, not an email in the request, and check order ownership on every route.
2. **Real payment provider:** payment intents, signed webhooks handled idempotently on the provider's event id, and refund webhooks.
3. **Deadline grace period:** capture or automatically refund a payment authorised just before expiry and confirmed just after.
4. **Real email provider** with an idempotency key, bounce handling, templates and localisation.
5. **Compiled build and container images** instead of running TypeScript through `tsx`; the web app served as static files.
6. **Migrations as a deploy step,** backward compatible with the previous release so rolling deploys are safe.
7. **Secrets from a secret store,** database over TLS, and least-privilege database roles for API and worker.
8. **Metrics, traces and alerts:** outbox lag, refunds stuck in `refund_pending`, failed emails, expiry sweep not running, error rate and latency.
9. **Worker health checks:** a heartbeat the orchestrator can use to restart a stuck worker.
10. **Rate limiting** per client and per customer, and a cap on open unpaid orders, so bots cannot hold stock.
11. **Backups and recovery:** managed Postgres with point-in-time recovery and tested restores.
12. **Data retention:** GDPR export and erasure, anonymisation of old orders, and short retention of sent email bodies.
13. **VAT rates as effective-dated data** rather than constants, so a rate change needs no deploy.
14. **Connection capacity:** pool sizes per instance against the database limit, or a transaction-mode pooler (the advisory lock on create is transaction-scoped, so it is compatible).
