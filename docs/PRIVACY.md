# Location and access checks

Use the [protocol](RELAY.md) for the fields each player receives and the [operations guide](../readme.md) for storage and cleanup. Verify the [device scenarios](https://github.com/brian-greeson/hidrseekr-ios/blob/main/docs/TWO_PHONE_TEST_PLAN.md) separately. Use synthetic data for inspections.

## Current boundaries

- Agreement is scoped to one game. Inspect both lobby payloads and saved state after a reconnect. Before first Start expect no player fixes or real map geometry. Reject unauthorized starts and premature tracks. Sharing continues between rounds until closure.
- Inspect both roles through a swap and resume. The hider sees the seeker. The seeker can infer location from exclusions, answers and photos. Check for leaks of the hider’s marker, trail, private clock and old role’s map.
- Leave stops local location work. A disconnected phone cannot notify the relay immediately. Check the separate cancellation credential after relaunch, peer closure on delivery and rejection of stale inputs. A disconnected peer may retain the last view.
- Admin can inspect both positions. Live recovery can contain locations, answers, credentials and photo references. A completed game awaiting archival may still have a full snapshot. The [cache policy](../readme.md#game-cache-cleanup) and both-offline deadline do not guarantee prompt data deletion. PostgreSQL score history has no automatic expiry.

## Open release checks

| Area | Evidence to collect |
| --- | --- |
| Access | Review the shared admin password and live map. Decide whether to remove routine location access or require named, audited access with MFA. Verify invite throttling behind the proxy, code cancellation, role credentials, token replay and revocation after closure. Evaluate opaque links and storing verifiers. |
| Operations | Verify TLS through the hosting boundary, origin restrictions, storage and backup encryption, least privilege and restore cleanup. Test separation of staging and public games, including Dev and simulated inputs. Inspect logs and notification previews for sensitive data and rehearse stopping sharing. |
| Retention | Set limits for offline recording, acknowledged samples, full snapshots, compact retries, history, logs and backups. Test recovery after a database outage and deletion after restore. Evaluate separate encryption keys for precise records. |
| Photos | Check metadata removal, access after round changes, deletion retries, orphan cleanup and bucket lifecycle. Test interrupted uploads and both Found decisions. |
| Distribution | Compare actual collection and background use with permission prompts, policy, support and deletion channels, store disclosures and review instructions. Review audience, child safeguards, player reporting and blocking, physical safety and encryption declarations. Reassess deletion and tracking requirements if accounts or tracking are added. |

Record results per environment. These checks remain open until verified in the target environment.
