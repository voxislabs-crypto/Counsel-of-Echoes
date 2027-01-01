const seatNames = { gpt: "Architect", claude: "Contrarian", grok: "Catalyst" };

export function mountProjectGraphs() {
  const view = document.querySelector("#project-graphs-view");
  const form = document.querySelector("#project-graph-form");
  const objective = document.querySelector("#project-graph-objective");
  const plannerSeat = document.querySelector("#project-graph-planner");
  const status = document.querySelector("#project-graph-status");
  const executionStatus = document.querySelector("#project-execution-status");
  const result = document.querySelector("#project-graph-result");
  const approveButton = document.querySelector("#project-graph-approve");
  const startButton = document.querySelector("#project-graph-start");
  const dispatchButton = document.querySelector("#project-graph-dispatch");
  let executionEnabled = false;
  const loadForm = document.querySelector("#project-graph-load-form");
  const runIdField = document.querySelector("#project-graph-run-id");
  const projectIdField = document.querySelector("#project-graph-project-id");
  const discovery = document.querySelector("#project-graph-discovery");
  let current = null;
  let busy = false;

  if (!view || !form || !objective || !plannerSeat || !status || !result || !approveButton) return { refresh: () => {} };

  void refreshExecutionStatus();

  async function refreshExecutionStatus() {
    if (!executionStatus) return;
    try {
      const response = await fetch("/api/project-execution/status", { cache: "no-store" });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "Execution policy status is unavailable.");
      executionEnabled = body.available === true && body.enabled === true;
      syncLifecycleControls();
      if (!body.available) {
        executionStatus.textContent = "Project execution runtime unavailable. Proposals can still be reviewed and stored.";
      } else if (!body.enabled) {
        executionStatus.textContent = `Execution disabled by host policy (${body.policyId} v${body.policyVersion}). Approved projects are not dispatched; no worker tasks will run.`;
      } else {
        executionStatus.textContent = `Execution policy ${body.policyId} v${body.policyVersion} is enabled. Dispatch still requires an approved running project and an authenticated request.`;
      }
    } catch (error) {
      executionStatus.textContent = error instanceof Error ? error.message : "Execution policy status is unavailable.";
    }
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    const text = objective.value.trim();
    if (text.length < 10 || text.length > 4000) {
      setStatus("Objective must be between 10 and 4000 characters.", true);
      return;
    }
    setBusy(true, "Asking Council to plan...");
    try {
      const response = await fetch("/api/orchestration/project-graphs", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-COE-CSRF": "1" },
        body: JSON.stringify({ objective: text, plannerSeatId: plannerSeat.value })
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "Project planning failed.");
      if (body.status === "needs_clarification") {
        current = null;
        renderClarifications(body);
        setStatus("Council needs clarification before a project graph can be proposed.", true);
        return;
      }
      current = body.project;
      remember(current);
      renderProject(current);
      setStatus("Proposal persisted in RunStore. Review it before approving.", false);
      void refreshDiscovery();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Project planning failed.", true);
    } finally {
      setBusy(false);
    }
  });

  loadForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const runId = runIdField?.value.trim();
    const projectId = projectIdField?.value.trim();
    if (!runId || !projectId) {
      setStatus("Enter both the source run ID and project ID.", true);
      return;
    }
    await loadProject(runId, projectId);
  });

  approveButton.addEventListener("click", async () => {
    if (busy || !current || current.status !== "proposed" || !current.proposalProvenance?.draftHash) return;
    if (!window.confirm("Approve this exact persisted project proposal? Approval does not start execution.")) return;
    setBusy(true, "Recording approval...");
    try {
      const sessionResponse = await fetch("/api/auth/session", { cache: "no-store" });
      const session = await sessionResponse.json().catch(() => ({}));
      if (!sessionResponse.ok || typeof session.csrfToken !== "string") {
        throw new Error(session.message ?? "A local approval session could not be established.");
      }
      const response = await fetch(
        `/api/project-graphs/${encodeURIComponent(current.runId)}/${encodeURIComponent(current.projectId)}/approve`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-COE-CSRF": session.csrfToken },
          body: JSON.stringify({ expectedDraftHash: current.proposalProvenance.draftHash })
        }
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "Approval failed.");
      current = body.project;
      remember(current);
      renderProject(current);
      setStatus("Exact-hash approval recorded. No tasks have been started.", false);
      void refreshDiscovery();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Approval failed.", true);
    } finally {
      setBusy(false);
    }
  });

  startButton?.addEventListener("click", async () => {
    if (busy || !executionEnabled || !current || current.status !== "approved") return;
    if (!window.confirm("Start this approved project? This enables its explicitly approved task graph for manual dispatch; no task is dispatched by this action.")) return;
    setBusy(true, "Starting approved project...");
    try {
      const sessionResponse = await fetch("/api/auth/session", { cache: "no-store" });
      const session = await sessionResponse.json().catch(() => ({}));
      if (!sessionResponse.ok || typeof session.csrfToken !== "string") throw new Error(session.message ?? "A local execution session could not be established.");
      const response = await fetch("/api/project-graphs/" + encodeURIComponent(current.runId) + "/" + encodeURIComponent(current.projectId) + "/start", {
        method: "POST", headers: { "Content-Type": "application/json", "X-COE-CSRF": session.csrfToken },
        body: JSON.stringify({ expectedGraphVersion: current.version })
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "Project start failed.");
      current = body.project;
      remember(current);
      renderProject(current);
      setStatus("Project started. No tasks were dispatched; use Dispatch ready tasks to initiate an explicit worker run.", false);
      void refreshDiscovery();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Project start failed.", true);
    } finally {
      setBusy(false);
    }
  });

  dispatchButton?.addEventListener("click", async () => {
    if (busy || !executionEnabled || !current || current.status !== "running") return;
    if (!window.confirm("Manually dispatch eligible tasks for this running project under the enabled host policy?")) return;
    setBusy(true, "Dispatching eligible project tasks...");
    try {
      const sessionResponse = await fetch("/api/auth/session", { cache: "no-store" });
      const session = await sessionResponse.json().catch(() => ({}));
      if (!sessionResponse.ok || typeof session.csrfToken !== "string") throw new Error(session.message ?? "A local execution session could not be established.");
      const response = await fetch("/api/project-graphs/" + encodeURIComponent(current.runId) + "/" + encodeURIComponent(current.projectId) + "/dispatch", {
        method: "POST", headers: { "Content-Type": "application/json", "X-COE-CSRF": session.csrfToken },
        body: JSON.stringify({ expectedGraphVersion: current.version, leaseDurationMs: 60_000 })
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "Project dispatch failed.");
      const refresh = await fetch("/api/project-graphs/" + encodeURIComponent(current.runId) + "/" + encodeURIComponent(current.projectId));
      const refreshed = await refresh.json().catch(() => ({}));
      if (!refresh.ok) throw new Error(refreshed.message ?? "Dispatch completed, but project state could not be refreshed.");
      current = refreshed.project;
      remember(current);
      renderProject(current);
      setStatus("Manual dispatch request completed. Review the refreshed task states and receipts.", false);
      void refreshDiscovery();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Project dispatch failed.", true);
    } finally {
      setBusy(false);
    }
  });

  async function loadProject(runId, projectId) {
    setBusy(true, "Loading persisted proposal...");
    try {
      const response = await fetch(`/api/project-graphs/${encodeURIComponent(runId)}/${encodeURIComponent(projectId)}`);
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "Project graph could not be loaded.");
      current = body.project;
      remember(current);
      renderProject(current);
      setStatus("Loaded the replayed project graph from RunStore.", false);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Project graph could not be loaded.", true);
    } finally {
      setBusy(false);
    }
  }

  async function refreshDiscovery() {
    if (!discovery) return;
    discovery.replaceChildren(make("p", "project-task-meta", "Loading saved project graphs..."));
    try {
      const response = await fetch("/api/project-graphs");
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "Saved project graphs could not be listed.");
      discovery.replaceChildren();
      const projects = Array.isArray(body.projects) ? body.projects : [];
      if (!projects.length) {
        discovery.append(make("p", "project-task-meta", "No saved project graphs yet."));
        return;
      }
      for (const project of projects) {
        const item = make("article", "project-discovery-item");
        const details = make("div", "");
        details.append(
          make("strong", "", project.objective),
          make("small", "project-task-meta", `${project.status} · v${project.version} · ${project.projectId}`)
        );
        const button = make("button", "ghost-button", "Open");
        button.type = "button";
        button.addEventListener("click", () => void loadProject(project.runId, project.projectId));
        item.append(details, button);
        discovery.append(item);
      }
    } catch (error) {
      discovery.replaceChildren(make("p", "project-task-meta", error instanceof Error ? error.message : "Saved project graphs could not be listed."));
    }
  }

  function remember(project) {
    if (!project) return;
    if (runIdField) runIdField.value = project.runId;
    if (projectIdField) projectIdField.value = project.projectId;
    try {
      localStorage.setItem("coe:last-project-graph", JSON.stringify({ runId: project.runId, projectId: project.projectId }));
    } catch {
      // Persistence in RunStore remains authoritative; local browser storage is only a convenience.
    }
  }

  async function reviewPhaseCriterion(phaseId, criterionId, result, note) {
    if (busy || !current) return;
    const trimmedNote = String(note ?? "").trim();
    if (trimmedNote.length < 8 || trimmedNote.length > 4000) {
      setStatus("Phase review notes must be between 8 and 4000 characters.", true);
      return;
    }
    if (!window.confirm("Record this authenticated human/manual phase verification as " + result + "?")) return;
    setBusy(true, "Recording trusted phase verification...");
    try {
      const sessionResponse = await fetch("/api/auth/session", { cache: "no-store" });
      const session = await sessionResponse.json().catch(() => ({}));
      if (!sessionResponse.ok || typeof session.csrfToken !== "string") {
        throw new Error(session.message ?? "A local phase-review session could not be established.");
      }
      const response = await fetch(
        "/api/project-graphs/" + encodeURIComponent(current.runId) + "/" + encodeURIComponent(current.projectId) +
        "/phases/" + encodeURIComponent(phaseId) + "/criteria/" + encodeURIComponent(criterionId) + "/review",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-COE-CSRF": session.csrfToken },
          body: JSON.stringify({ expectedGraphVersion: current.version, result, note: trimmedNote })
        }
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "Phase verification failed.");
      current = body.project;
      remember(current);
      renderProject(current);
      setStatus("Authenticated human/manual verification recorded: " + result + ".", false);
      void refreshDiscovery();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Phase verification failed.", true);
    } finally {
      setBusy(false);
    }
  }

  async function verifyAutomatedPhaseCriterion(phaseId, criterionId) {
    if (busy || !current) return;
    const phase = current.graph.phases.find((item) => item.phaseId === phaseId);
    if (!phase) {
      setStatus("Phase definition is unavailable; refresh the project.", true);
      return;
    }
    const phaseTaskDefinitions = current.graph.tasks.filter((task) => phase.taskIds.includes(task.taskId));
    const phaseTaskStates = phaseTaskDefinitions.map((task) => current.tasks.find((runtime) => runtime.taskId === task.taskId));
    if (phaseTaskStates.some((runtime) => runtime?.status !== "completed")) {
      setStatus("Complete all phase tasks before running phase-level verification.", true);
      return;
    }
    const selected = phaseTaskDefinitions.flatMap((task) => {
      const runtime = current.tasks.find((item) => item.taskId === task.taskId);
      return (runtime?.outputs ?? []).map((output) => ({ taskId: task.taskId, ...output }));
    })[0];
    if (!selected) {
      setStatus("No persisted task output is available for phase verification.", true);
      return;
    }
    if (!window.confirm("Run the host-configured verifier against the selected persisted phase output?")) return;
    setBusy(true, "Running trusted automated phase verification...");
    try {
      const sessionResponse = await fetch("/api/auth/session", { cache: "no-store" });
      const session = await sessionResponse.json().catch(() => ({}));
      if (!sessionResponse.ok || typeof session.csrfToken !== "string") {
        throw new Error(session.message ?? "A local verification session could not be established.");
      }
      const response = await fetch(
        "/api/project-graphs/" + encodeURIComponent(current.runId) + "/" + encodeURIComponent(current.projectId) +
        "/phases/" + encodeURIComponent(phaseId) + "/criteria/" + encodeURIComponent(criterionId) + "/verify",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-COE-CSRF": session.csrfToken },
          body: JSON.stringify({
            expectedGraphVersion: current.version,
            taskId: selected.taskId,
            contractId: selected.contractId,
            artifactRef: selected.artifactRef
          })
        }
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "Automated phase verification failed.");
      current = body.project;
      remember(current);
      renderProject(current);
      const record = (current.verifications ?? []).find((item) =>
        item.ownerKind === "phase" && item.ownerId === phaseId && item.criterionId === criterionId && item.attempt === 0
      );
      setStatus("Trusted automated phase verification: " + (record?.result ?? "recorded") + ".", record?.result !== "passed");
      void refreshDiscovery();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Automated phase verification failed.", true);
    } finally {
      setBusy(false);
    }
  }

  async function transitionPhase(phaseId, action) {
    if (busy || !current) return;
    const label = action === "start" ? "Start this dependent phase?" : "Submit this phase for milestone review?";
    if (!window.confirm(label)) return;
    setBusy(true, action === "start" ? "Starting dependent phase..." : "Completing phase...");
    try {
      const sessionResponse = await fetch("/api/auth/session", { cache: "no-store" });
      const session = await sessionResponse.json().catch(() => ({}));
      if (!sessionResponse.ok || typeof session.csrfToken !== "string") {
        throw new Error(session.message ?? "A local phase-transition session could not be established.");
      }
      const suffix = action === "start" ? "start" : "complete";
      const response = await fetch(
        "/api/project-graphs/" + encodeURIComponent(current.runId) + "/" + encodeURIComponent(current.projectId) +
        "/phases/" + encodeURIComponent(phaseId) + "/" + suffix,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-COE-CSRF": session.csrfToken },
          body: JSON.stringify({ expectedGraphVersion: current.version })
        }
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "Phase transition failed.");
      current = body.project;
      remember(current);
      renderProject(current);
      setStatus(action === "start" ? "Dependent phase started. No tasks were dispatched; dispatch remains a separate manual action." : "Phase completed and is ready for milestone review.", false);
      void refreshDiscovery();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Phase transition failed.", true);
    } finally {
      setBusy(false);
    }
  }

  async function submitMilestoneReview(phaseId, decision, comment) {
    if (busy || !current) return;
    const trimmedComment = String(comment ?? "").trim();
    if (decision !== "accept" && !trimmedComment) {
      setStatus("Add a comment explaining the rejection or requested changes.", true);
      return;
    }
    setBusy(true, "Recording milestone review...");
    try {
      const sessionResponse = await fetch("/api/auth/session", { cache: "no-store" });
      const session = await sessionResponse.json().catch(() => ({}));
      if (!sessionResponse.ok || typeof session.csrfToken !== "string") {
        throw new Error(session.message ?? "A local review session could not be established.");
      }
      const response = await fetch(
        `/api/project-graphs/${encodeURIComponent(current.runId)}/${encodeURIComponent(current.projectId)}/milestones/${encodeURIComponent(phaseId)}/reviews`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-COE-CSRF": session.csrfToken },
          body: JSON.stringify({ decision, comment: trimmedComment, expectedGraphVersion: current.version })
        }
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "Milestone review failed.");
      const refresh = await fetch(`/api/project-graphs/${encodeURIComponent(current.runId)}/${encodeURIComponent(current.projectId)}`);
      const refreshed = await refresh.json().catch(() => ({}));
      if (!refresh.ok) throw new Error(refreshed.message ?? "Review was recorded, but the project projection could not be refreshed.");
      current = refreshed.project;
      remember(current);
      renderProject(current);
      setStatus(`Milestone review recorded: ${decision.replaceAll("_", " ")}. This decision does not grant execution authority.`, false);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Milestone review failed.", true);
    } finally {
      setBusy(false);
    }
  }

  async function reopenMilestoneForRework(phaseId, reviewId) {
    if (busy || !current) return;
    if (!window.confirm("Reopen this phase for rework? Existing task attempts and review history will be retained; another attempt must fit the approved budgets.")) return;
    setBusy(true, "Reopening phase for controlled rework...");
    try {
      const sessionResponse = await fetch("/api/auth/session", { cache: "no-store" });
      const session = await sessionResponse.json().catch(() => ({}));
      if (!sessionResponse.ok || typeof session.csrfToken !== "string") throw new Error(session.message ?? "A local review session could not be established.");
      const response = await fetch(
        `/api/project-graphs/${encodeURIComponent(current.runId)}/${encodeURIComponent(current.projectId)}/milestones/${encodeURIComponent(phaseId)}/rework`,
        { method: "POST", headers: { "Content-Type": "application/json", "X-COE-CSRF": session.csrfToken },
          body: JSON.stringify({ reviewId, expectedGraphVersion: current.version }) }
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "Phase rework could not be started.");
      const refresh = await fetch(`/api/project-graphs/${encodeURIComponent(current.runId)}/${encodeURIComponent(current.projectId)}`);
      const refreshed = await refresh.json().catch(() => ({}));
      if (!refresh.ok) throw new Error(refreshed.message ?? "Phase reopened, but the project projection could not be refreshed.");
      current = refreshed.project;
      remember(current);
      renderProject(current);
      setStatus("Phase reopened for rework. Prior events remain in RunStore; task attempt budgets were preserved.", false);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Phase rework could not be started.", true);
    } finally {
      setBusy(false);
    }
  }

  function renderClarifications(data) {
    result.replaceChildren();
    const card = make("section", "project-clarifications");
    card.append(make("h3", "", "Blocking clarifications"));
    appendList(card, data.blockingClarifications ?? []);
    if (data.openQuestions?.length) {
      card.append(make("h3", "", "Other open questions"));
      appendList(card, data.openQuestions);
    }
    result.append(card);
    approveButton.disabled = true;
  }

  function renderProject(project) {
    result.replaceChildren();
    const graph = project.graph;
    const provenance = project.proposalProvenance;
    const summary = make("section", "project-summary");
    const heading = make("div", "project-summary-head");
    heading.append(make("div", "", [
      make("p", "kicker", "Project proposal"),
      make("h2", "", graph.objective)
    ]));
    const statePill = make("span", `project-state ${project.status}`, project.status);
    heading.append(statePill);
    summary.append(heading);
    const facts = make("div", "project-facts");
    facts.append(
      fact("Project", project.projectId),
      fact("Source run", project.runId),
      fact("Planner", provenance ? `${seatNames[provenance.planner.seatId] ?? provenance.planner.seatId} · ${provenance.planner.providerId}/${provenance.planner.modelId}` : "Unavailable"),
      fact("Version", String(project.version)),
      fact("Tasks", String(graph.tasks.length)),
      fact("Phases", String(graph.phases.length))
    );
    summary.append(facts);
    result.append(summary);

    for (const phase of graph.phases) {
      const phaseState = project.phases.find((item) => item.phaseId === phase.phaseId);
      const card = make("section", "project-phase");
      const phaseHead = make("div", "project-phase-head");
      phaseHead.append(make("div", "", [
        make("p", "kicker", "Phase"),
        make("h3", "", phase.title),
        make("p", "project-description", phase.description)
      ]));
      phaseHead.append(make("span", "project-state", phaseState?.status ?? "pending"));
      card.append(phaseHead);
      card.append(make("small", "project-task-meta", `${phase.required ? "Required phase" : "Optional phase"} · ${phase.dependsOnPhaseIds.length ? `Depends on: ${phase.dependsOnPhaseIds.join(", ")}` : "No phase dependencies"}`));
      const tasks = make("div", "project-tasks");
      for (const task of graph.tasks.filter((item) => item.phaseId === phase.phaseId)) {
        const taskState = project.tasks.find((item) => item.taskId === task.taskId);
        const row = make("article", "project-task");
        const rowHead = make("div", "project-task-head");
        rowHead.append(make("strong", "", task.title), make("span", "project-state", taskState?.status ?? "pending"));
        row.append(rowHead, make("p", "", task.description));
        const meta = [
          `Target: ${task.executionTarget}`,
          `Priority: ${task.priority}`,
          task.required ? "Required" : "Optional",
          task.dependsOnTaskIds.length ? `Depends on: ${task.dependsOnTaskIds.join(", ")}` : "No dependencies",
          task.requiredCapabilities.length ? `Capabilities: ${task.requiredCapabilities.join(", ")}` : "No declared capabilities"
        ];
        row.append(make("small", "project-task-meta", meta.join(" · ")));
        if (task.acceptanceCriterionIds.length) {
          const criteria = graph.acceptanceCriteria.filter((item) => task.acceptanceCriterionIds.includes(item.criterionId));
          const list = make("ul", "project-criteria");
          for (const criterion of criteria) list.append(make("li", "", criterion.description));
          row.append(make("small", "project-task-meta", "Acceptance criteria"), list);
        }
        if (task.outputContracts.length) {
          const outputs = task.outputContracts.map((item) => `${item.contractId}: ${item.description} (${item.required ? "required" : "optional"})`);
          row.append(make("small", "project-task-meta", "Expected outputs"), make("p", "project-task-meta", outputs.join(" · ")));
        }
        if (task.resources.length) {
          const resources = task.resources.map((item) => `${item.resourceId} × ${item.units} (${item.mode})`);
          row.append(make("small", "project-task-meta", "Resource requirements"), make("p", "project-task-meta", resources.join(" · ")));
        }
        tasks.append(row);
      }
      card.append(tasks);
      if (phase.acceptanceCriterionIds.length) {
        const criteria = graph.acceptanceCriteria.filter((item) => phase.acceptanceCriterionIds.includes(item.criterionId));
        card.append(make("h4", "", "Phase acceptance"));
        appendList(card, criteria.map((item) => item.description));
      }
      for (const criterion of graph.acceptanceCriteria.filter((item) =>
        item.ownerKind === "phase" && item.ownerId === phase.phaseId && item.required
      )) {
        const evidence = (project.verifications ?? []).find((item) =>
          item.ownerKind === "phase" && item.ownerId === phase.phaseId &&
          item.criterionId === criterion.criterionId && item.attempt === 0
        );
        card.append(make("h4", "", "Required phase criterion"));
        card.append(make("p", "project-description", criterion.description));
        if (evidence) {
          card.append(make("p", "project-task-meta", "Verification: " + evidence.result + " · " + evidence.verifier));
          card.append(make("p", "project-task-meta", evidence.note));
        } else if (phaseState?.status === "active" &&
          (criterion.verificationMethod === "human_review" || criterion.verificationMethod === "manual_check")) {
          const note = make("textarea", "project-review-comment");
          note.rows = 3;
          note.maxLength = 4000;
          note.placeholder = "Record the evidence and rationale for this human/manual check (8–4000 characters).";
          const actions = make("div", "project-review-actions");
          const reviewButton = make("button", "ghost-button", "Confirm criterion passed");
          reviewButton.type = "button";
          reviewButton.disabled = busy;
          reviewButton.addEventListener("click", () => void reviewPhaseCriterion(phase.phaseId, criterion.criterionId, "passed", note.value));
          actions.append(reviewButton);
          card.append(note, actions);
        } else if (phaseState?.status === "active" &&
          (criterion.verificationMethod === "automated_test" || criterion.verificationMethod === "runtime_smoke")) {
          const phaseTaskDefinitions = graph.tasks.filter((task) => task.phaseId === phase.phaseId);
          const allTasksComplete = phaseTaskDefinitions.every((task) =>
            project.tasks.find((runtime) => runtime.taskId === task.taskId)?.status === "completed"
          );
          const selectedOutput = phaseTaskDefinitions.flatMap((task) => {
            const runtime = project.tasks.find((item) => item.taskId === task.taskId);
            return (runtime?.outputs ?? []).map((output) => ({ taskId: task.taskId, ...output }));
          })[0];
          const verifyButton = make("button", "ghost-button", "Run automated verification");
          verifyButton.type = "button";
          verifyButton.disabled = busy || !allTasksComplete || !selectedOutput;
          verifyButton.addEventListener("click", () => void verifyAutomatedPhaseCriterion(phase.phaseId, criterion.criterionId));
          card.append(verifyButton);
          if (!allTasksComplete || !selectedOutput) {
            card.append(make("p", "project-task-meta", "Complete the phase tasks and persist an output before verification can run."));
          }
        } else if (phaseState?.status === "active") {
          card.append(make("p", "project-task-meta", "This criterion requires its configured trusted verifier; manual attestation is not permitted."));
        }
      }
      const reviews = (project.milestoneReviews ?? []).filter((item) => item.phaseId === phase.phaseId);
      const latestReview = reviews.at(-1);
      if (phaseState?.status === "active") {
        const phaseTasks = graph.tasks.filter((task) => task.phaseId === phase.phaseId);
        const phaseTaskStates = project.tasks.filter((task) => phaseTasks.some((definition) => definition.taskId === task.taskId));
        const requiredPhaseCriteria = graph.acceptanceCriteria.filter((criterion) =>
          criterion.ownerKind === "phase" && criterion.ownerId === phase.phaseId && criterion.required
        );
        const requiredTasksComplete = phaseTasks.filter((task) => task.required)
          .every((task) => phaseTaskStates.find((runtime) => runtime.taskId === task.taskId)?.status === "completed");
        const noActiveOrPendingTasks = phaseTaskStates.every((task) =>
          task.status !== "pending" && task.status !== "running" && task.status !== "verifying");
        const requiredCriteriaPassed = requiredPhaseCriteria.every((criterion) => {
          const evidence = (project.verifications ?? []).find((item) =>
            item.ownerKind === "phase" && item.ownerId === phase.phaseId &&
            item.criterionId === criterion.criterionId && item.attempt === 0
          );
          return evidence?.result === "passed" && evidence.trusted === true;
        });
        if (requiredTasksComplete && noActiveOrPendingTasks && requiredCriteriaPassed) {
          const complete = make("button", "ghost-button", "Submit phase for milestone review");
          complete.type = "button";
          complete.disabled = busy;
          complete.addEventListener("click", () => void transitionPhase(phase.phaseId, "complete"));
          card.append(complete);
        } else if (requiredPhaseCriteria.length > 0) {
          card.append(make("p", "project-task-meta", "Phase completion is waiting for trusted verification of its required phase-level criteria."));
        }
      }
      if (phaseState?.status === "pending" && project.status === "running" && executionEnabled && phase.dependsOnPhaseIds.length > 0) {
        const dependenciesAccepted = phase.dependsOnPhaseIds.every((dependencyId) => {
          const dependencyState = project.phases.find((item) => item.phaseId === dependencyId);
          const dependencyReview = (project.milestoneReviews ?? []).filter((item) => item.phaseId === dependencyId).at(-1);
          return dependencyState?.status === "completed" && dependencyReview?.decision === "accept";
        });
        if (dependenciesAccepted) {
          const start = make("button", "ghost-button", "Start next phase");
          start.type = "button";
          start.disabled = busy;
          start.addEventListener("click", () => void transitionPhase(phase.phaseId, "start"));
          card.append(start);
        }
      }
      if (latestReview) {
        card.append(make("h4", "", "Milestone review"));
        card.append(make("p", "project-task-meta", `${latestReview.decision.replaceAll("_", " ")} · ${latestReview.reviewerUserId} · ${latestReview.recordedAt}`));
        if (latestReview.comment) card.append(make("p", "project-description", latestReview.comment));
      }
      if (phaseState?.status === "completed" && latestReview?.decision !== "accept") {
        const reviewPanel = make("div", "project-milestone-review");
        reviewPanel.append(make("h4", "", latestReview?.decision === "accept" ? "Accepted milestone" : "Review completed phase"));
        const comment = make("textarea", "project-review-comment");
        comment.rows = 3;
        comment.maxLength = 4000;
        comment.placeholder = "Required for Reject or Request Changes. Explain what needs attention.";
        const actions = make("div", "project-review-actions");
        for (const [decision, label] of [["accept", "Accept"], ["reject", "Reject"], ["request_changes", "Request Changes"]]) {
          const button = make("button", "ghost-button", label);
          button.type = "button";
          button.addEventListener("click", () => void submitMilestoneReview(phase.phaseId, decision, comment.value));
          actions.append(button);
        }
        reviewPanel.append(comment, actions);
        if (latestReview && (latestReview.decision === "reject" || latestReview.decision === "request_changes")) {
          const rework = make("button", "ghost-button", "Reopen for rework");
          rework.type = "button";
          rework.addEventListener("click", () => void reopenMilestoneForRework(phase.phaseId, latestReview.reviewId));
          reviewPanel.append(rework);
        }
        card.append(reviewPanel);
      }
      result.append(card);
    }

    const details = make("section", "project-details");
    details.append(make("h3", "", "Constraints and assumptions"));
    details.append(make("h4", "", "Constraints"));
    appendList(details, graph.constraints);
    details.append(make("h4", "", "Assumptions"));
    appendList(details, graph.assumptions);
    details.append(make("h4", "", "Open questions"));
    appendList(details, graph.openQuestions);
    details.append(make("h4", "", "Resources"));
    appendList(details, graph.resources.map((item) => `${item.resourceId} · capacity ${item.capacity} · ${item.description}`));
    details.append(make("h3", "", "Provenance"));
    details.append(make("p", "project-hash", `Draft SHA-256: ${provenance?.draftHash ?? "unavailable"}`));
    if (provenance) {
      details.append(make("p", "project-task-meta", `Source head: ${provenance.sourceHeadSeq} · Source events: ${provenance.sourceEventCount} · Proposed: ${provenance.proposedAt}`));
    }
    result.append(details);
    approveButton.disabled = busy || project.status !== "proposed" || !provenance?.draftHash;
    syncLifecycleControls();
    approveButton.textContent = project.status === "approved" ? "Approved" : "Approve exact proposal";
  }

  function fact(label, value) {
    const item = make("div", "project-fact");
    item.append(make("small", "", label), make("strong", "", value));
    return item;
  }

  function appendList(parent, values) {
    const list = make("ul", "project-list");
    const items = Array.isArray(values) ? values : [];
    if (!items.length) list.append(make("li", "", "None recorded."));
    else for (const value of items) list.append(make("li", "", typeof value === "string" ? value : JSON.stringify(value)));
    parent.append(list);
  }

  function make(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (Array.isArray(content)) node.append(...content);
    else if (content !== undefined) node.textContent = String(content);
    return node;
  }

  function setStatus(message, isError) {
    status.textContent = message;
    status.dataset.state = isError ? "error" : "ok";
  }

  function syncLifecycleControls() {
    if (startButton) startButton.disabled = busy || !executionEnabled || !current || current.status !== "approved";
    if (dispatchButton) dispatchButton.disabled = busy || !executionEnabled || !current || current.status !== "running";
  }

  function setBusy(value, message) {
    busy = value;
    form.querySelector("button[type=submit]").disabled = value;
    if (loadForm) loadForm.querySelector("button[type=submit]").disabled = value;
    approveButton.disabled = value || !current || current.status !== "proposed" || !current.proposalProvenance?.draftHash;
    result.querySelectorAll("button").forEach((button) => { button.disabled = value; });
    syncLifecycleControls();
    if (message) setStatus(message, false);
  }

  let remembered;
  try {
    remembered = JSON.parse(localStorage.getItem("coe:last-project-graph") ?? "null");
  } catch {
    remembered = null;
  }
  if (remembered?.runId && remembered?.projectId) {
    runIdField.value = remembered.runId;
    projectIdField.value = remembered.projectId;
  }
  setStatus("Generate a Council proposal or load an existing project by its RunStore identifiers.", false);
  return { refresh: () => {
    void refreshDiscovery();
    if (remembered?.runId && remembered?.projectId) void loadProject(remembered.runId, remembered.projectId);
  } };
}
