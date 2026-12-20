Implement the HidrSeekr Phase 1 two-phone WebSocket relay in /Users/brian/Source/hidrseekr/hidrseekr-api.

Read docs/PHASE_1_API_IMPLEMENTATION_PLAN.md first, then ../hidrseekr-ios/docs/TWO_PHONE_TEST_PLAN.md for context. Inspect the existing scaffold and preserve user changes. Keep edits inside hidrseekr-api.

Complete all five milestones in order. The hider's iPhone owns the game logic. The API pairs the phones, validates and forwards live messages, handles reconnects and expires sessions. Keep the hider's private data off the seeker's connection. Support quiet intervals when the outline is unchanged.

Build and test incrementally. Run the local checks and two-client smoke test in the plan. Fix failures, document the protocol with reusable JSON fixtures, and check off only verified work.

Report the changes, test results, smoke-test measurements and anything the iOS agent needs to know.
