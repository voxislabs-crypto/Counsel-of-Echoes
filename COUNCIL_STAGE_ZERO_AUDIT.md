# COUNCIL_STAGE_ZERO_AUDIT.md

**Date:** 2026-12-04
**Tree:** `X:\Counsel-of-Echoes` (portal-focused)
**Purpose:** Bounded Stage Zero audit of current architecture and readiness before further intelligence-layer work.

## 1. Architecture Boundary (Confirmed)

| Layer | Role | Status |
|-------|------|--------|
| **CoE** | Intelligence / conversational layer. Understands requests, reasons, deliberates, produces decisions. | Correctly held. Three-seat chamber + confirm-first conversation router. |
| **Voxis** | Broader orchestration / personality platform. Owns memory, identity, integrations. Supplies context. | Correctly held as localhost sidecar. Explicitly not a fourth seat. |
| **Forge** | Implementation and execution layer. Takes approved specifications, modifies files, runs tests, reports results. | Correctly held. Chamber verdict does not auto-start Forge. Bridge only on explicit request when armed. |

This separation is clean in both code and `NEXT_STEPS.md`. Do not allow it to blur.

## 2. Current Implementation State

### Present and solid
- Three-seat model in Ollama mode (`gpt` / `claude` / `grok`). Voxis excluded so the machine does not run four inferences.
- Conversation router (confirm-first): ordinary messages stay on one model; decision signals or explicit request can convene the chamber.
- Research adapters (Wikipedia, Reddit with OAuth path, Scholar with arXiv fallback), shared evidence bundle, critique-weighted synthesis with resolution traces.
- Eval harness + reliability benchmark suite (`reliability-v1`).
- Forge bridge (`investigate` / `plan` / `direct`) with clear non-authorization of promotion.
- Synthesis fallback path documented (schema failure handling, heuristic labeling).

### Not present in this tree
The following items from the December 2 summary are **absent**:
- `seatBindings.ts`
- `registry.ts` (provider/capability registry)
- Credential encryption / isolation layer
- Immutable per-run configuration snapshots
- Fully dynamic seat-to-provider/model assignment beyond env + mode switch

Provider configuration remains primarily environment-driven via `readRuntimeConfig()`.

## 3. Gap vs December 2 Checkpoint

The December 2 provider-hardening work (credential persistence, per-run snapshots, dynamic seat assignment, loopback binding details) is not in the current focused tree. Either it was never committed here, lives on another branch/machine, or was reconstructed from conversation rather than the filesystem.

**Recommendation:** Treat the current tree as the source of truth. Do not build the Dynamic Competence Controller or Vision integration on top of unverified provider behavior.

## 4. Immediate Next Sequence

1. **Verify and commit current state**
   Confirm branch, commit, and working-tree status on the machine that owns any December 2 changes. Push or reconcile so the portal tree and GitHub match.

2. **Finish provider reliability audit**
   Explicitly test and document:
   - Credential isolation and persistence
   - Seat routing under all three assignments
   - Snapshot immutability (if/when added)
   - Mock / Ollama / live behavior
   - Streaming, cancellation, interruption
   - Loopback-only binding

3. **Adapter / capability registry**
   Introduce a consistent contract for providers and their capabilities before expanding reasoning logic.

4. **Dynamic Competence Controller**
   Build on the existing conversation router. Classify intent clarity, complexity, ambiguity, evidence, and model suitability. Decide: direct answer, deliberation, or clarification. Do not break existing contracts.

5. **Vision integration**
   Vision as observation source. CoE interprets observations, handles grounding and uncertainty. Not a new seat.

## 5. Assessment

We are at the correct transition point: from “make CoE work” to “make CoE intelligently decide how to work.”

Do not jump into a major redesign. The foundational separation is sound. The next concrete deliverable is completion of the provider reliability audit against the actual tree, followed by a bounded implementation plan for the competence controller.

**Locked invariant:**
CoE remains the intelligence layer. Forge remains the executor. Voxis remains the larger platform.

---
*Drafted from portal tree `X:\Counsel-of-Echoes` on 2026-12-04.*
