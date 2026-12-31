# Audit delivery review

Baseline [e933405](https://github.com/JasonL111/OpenFamilyOffice/commit/e9334052e66e4f542e2485141802160cbc09f01c). The comparison used synthetic events, an isolated PostgreSQL 16 database, the restricted audit role and an in-memory receiver. No events were sent off-host.

| Scenario | Result and change |
|---|---|
| Worker clock five minutes behind the database | Three batches of 20 retries kept selecting the same 20 events. Recording all rejection times with the database clock let the three batches reach all 60 events. Ties favor fewer attempts, then event ID. |
| Receiver rate-limits after ten acknowledgements per run | A backlog of 105 new events delayed all ten earlier rejections. Interleaving retries after the first new event allowed six retries and 24 new deliveries across three interrupted runs. Each run stopped at the first rate-limit response. |
| An unused response stream fails | Cleanup could interrupt delivery before the worker recorded a success or rejection. The worker now classifies the status independently of body cleanup. Service failures still halt the batch. |

The receiver eventually acknowledged all 181 events in both trials. The changes address delays and avoidable replays. Keep one worker active and use a durable receiver that deduplicates by event ID. An interruption between receiver persistence and receipt storage can still cause a replay. No existing rejection history is rewritten.

[Worker](../apps/api/src/audit-export.ts) · [Regression tests](../apps/api/tests/controls.test.ts) · [Monitoring](security.md#audit-delivery-monitoring)
