const STORAGE_KEY = "coe.lastProjectGraph";

export function mountProjectGraphs() {
  const form = document.querySelector("#project-graph-form");
  const objectiveInput = document.querySelector("#project-objective");
  const plannerSeatInput = document.querySelector("#project-planner-seat");
  const createButton = document.querySelector("#project-create");
  const statusLine = document.querySelector("#project-graph-status");
  const clarifications = document.querySelector("#project-clarifications");
  const resultPanel = document.querySelector("#project-graph-result");
  const title = document.querySelector("#project-title");
  const proposalStatus = document.querySelector("#project-proposal-status");
  const meta = document.querySelector("#project-graph-meta");
  const overview = document.querySelector("#project-graph-overview");
  const phasesRoot = document.querySelector("#project-phases");
  const approveButton = document.querySelector("#project-approve");
  const refreshButton = document.querySelector("#refresh-project-graph");

  let currentProject = null;
  let busy = false;

  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const objective = String(objectiveInput?.value ?? "").trim();
    if (objective.length < 10) {
      setStatus("Enter an objective with at least 10 characters.", true);
      return;
    }
    setBusy(true);
    setStatus("The three Council seats are planning. Compiling and persisting the proposal...");
    clearClarifications();
    try {
      const response = await fetch("/api/orchestration/project-graphs", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-COE-CSRF": "1" },
        body: JSON.stringify({
          objective,
          plannerSeatId: plannerSeatInput?.value ?? "claude"
        })
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "Project planning failed.");
      if (body.status === "needs_clarification") {
        currentProject = null;
        clearSavedProject();
        resultPanel.hidden = true;
        renderClarifications(body.blockingClarifications ?? [], body.openQuestions ?? []);
        setStatus("The Council found blocking questions. No project graph was persisted or approved.", true);
        return;
      }
      if (!body.project?.graph || !body.project?.proposalProvenance?.draftHash) {
        throw new Error("The server returned an incomplete proposal.");
      }
      currentProject = body.project;
      saveProjectRef(currentProject);
      renderProject(currentProject);
      setStatus("Proposal persisted in RunStore. Review the tasks and evidence requirements before approving.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Project planning failed.", true);
    } finally {
      setBusy(false);
    }
  });

  approveButton?.addEventListener("click", async () => {
    if (!currentProject || currentProject.status !== "proposed") return;
    const draftHash = currentProject.proposalProvenance?.draftHash;
    if (!draftHash) {
      setStatus("This proposal has no persisted draft hash and cannot be approved.", true);
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(
        `/api/project-graphs/${encodeURIComponent(currentProject.runId)}/${encodeURIComponent(currentProject.projectId)}/approve`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-COE-CSRF": "1" },
          body: JSON.stringify({ expectedDraftHash: draftHash })
        }
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "The proposal could not be approved.");
      currentProject = body.project;
      renderProject(currentProject);
      setStatus("Exact-hash approval recorded. The graph is approved; no tasks have started.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "The proposal could not be approved.", true);
    } finally {
      setBusy(false);
    }
  });

  refreshButton?.addEventListener("click", () => void refresh());

  async function refresh() {
    const reference = readSavedProject();
    if (!reference) {
      if (!currentProject) {
        setStatus("No saved proposal is selected. Create a project plan to begin.");
        return;
      }
      return loadProject(currentProject.runId, currentProject.projectId);
    }
    await loadProject(reference.runId, reference.projectId);
  }

  async function loadProject(runId, projectId) {
    setBusy(true);
    setStatus("Loading the event-replayed project proposal...");
    try {
      const response = await fetch(
        `/api/project-graphs/${encodeURIComponent(runId)}/${encodeURIComponent(projectId)}`
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "Saved proposal could not be loaded.");
      currentProject = body.project;
      renderProject(currentProject);
      setStatus("Loaded from RunStore event history.");
    } catch (error) {
      currentProject = null;
      clearSavedProject();
      resultPanel.hidden = true;
      setStatus(error instanceof Error ? error.message : "Saved proposal could not be loaded.", true);
    } finally {
      setBusy(false);
    }
  }

  function renderProject(project) {
    const graph = project.graph;
    resultPanel.hidden = false;
    clearClarifications();
    title.textContent = graph.objective;
    proposalStatus.textContent = `Status: ${project.status} · ${graph.phases.length} phases · ${graph.tasks.length} tasks`;
    meta.replaceChildren(
      metaItem("Project", project.projectId),
      metaItem("Source run", project.runId),
      metaItem("Planner", project.proposalProvenance?.planner?.seatId ?? "Unknown"),
      metaItem("Draft hash", project.proposalProvenance?.draftHash ?? "Unavailable")
    );
    overview.replaceChildren();
    appendTextBlock(overview, "Constraints", graph.constraints);
    appendTextBlock(overview, "Assumptions", graph.assumptions);
    appendTextBlock(overview, "Open questions", graph.openQuestions);
    phasesRoot.replaceChildren();

    const taskById = new Map(graph.tasks.map((task) => [task.taskId, task]));
    for (const [index, phase] of graph.phases.entries()) {
      const card = document.createElement("article");
      card.className = "project-phase";
      const heading = document.createElement("div");
      heading.className = "project-phase-head";
      const name = document.createElement("h4");
      name.textContent = `${index + 1}. ${phase.title}`;
      const dependencies = document.createElement("span");
      dependencies.className = "pill";
      dependencies.textContent = phase.dependsOnPhaseIds.length
        ? `Depends on ${phase.dependsOnPhaseIds.length} phase(s)`
        : "No phase dependencies";
      heading.append(name, dependencies);
      const description = document.createElement("p");
      description.textContent = phase.description;
      card.append(heading, description);

      for (const taskId of phase.taskIds) {
        const task = taskById.get(taskId);
        if (!task) continue;
        const taskCard = document.createElement("div");
        taskCard.className = "project-task";
        const taskName = document.createElement("strong");
        taskName.textContent = task.title;
        const taskDescription = document.createElement("p");
        taskDescription.textContent = task.description;
        const taskDetails = document.createElement("p");
        taskDetails.className = "project-task-meta";
        taskDetails.textContent = [
          `Target: ${task.executionTarget}`,
          `Priority: ${task.priority}`,
          `Capabilities: ${task.requiredCapabilities.join(", ") || "none"}`,
          `Dependencies: ${task.dependsOnTaskIds.length}`
        ].join(" · ");
        taskCard.append(taskName, taskDescription, taskDetails);
        const outputs = listText("Outputs", task.outputContracts.map((item) => item.description));
        const criteria = graph.acceptanceCriteria
          .filter((criterion) => criterion.ownerKind === "task" && criterion.ownerId === task.taskId)
          .map((criterion) => `${criterion.description} [${criterion.verificationMethod}]`);
        const checks = listText("Acceptance criteria", criteria);
        taskCard.append(outputs, checks);
        card.append(taskCard);
      }
      phasesRoot.append(card);
    }

    const canApprove = project.status === "proposed" && Boolean(project.proposalProvenance?.draftHash);
    approveButton.disabled = !canApprove || busy;
    approveButton.textContent = project.status === "approved" ? "Plan approved" : "Approve this exact plan";
  }

  function appendTextBlock(parent, heading, items) {
    if (!Array.isArray(items) || items.length === 0) return;
    const block = document.createElement("section");
    block.className = "project-overview-block";
    const label = document.createElement("h4");
    label.textContent = heading;
    block.append(label, listText(heading, items));
    parent.append(block);
  }

  function listText(label, items) {
    const list = document.createElement("ul");
    list.className = "project-list";
    list.setAttribute("aria-label", label);
    for (const item of items ?? []) {
      const li = document.createElement("li");
      li.textContent = String(item);
      list.append(li);
    }
    return list;
  }

  function metaItem(label, value) {
    const item = document.createElement("div");
    item.className = "project-meta-item";
    const key = document.createElement("span");
    key.textContent = label;
    const content = document.createElement("code");
    content.textContent = String(value);
    item.append(key, content);
    return item;
  }

  function renderClarifications(blocking, questions) {
    clarifications.hidden = false;
    clarifications.replaceChildren();
    appendTextBlock(clarifications, "Blocking clarifications", blocking);
    appendTextBlock(clarifications, "Open questions", questions);
  }

  function clearClarifications() {
    clarifications.hidden = true;
    clarifications.replaceChildren();
  }

  function setStatus(message, error = false) {
    if (!statusLine) return;
    statusLine.textContent = message;
    statusLine.classList.toggle("status-error", error);
  }

  function setBusy(value) {
    busy = value;
    createButton.disabled = value;
    if (approveButton) approveButton.disabled = value || !currentProject || currentProject.status !== "proposed";
    if (refreshButton) refreshButton.disabled = value;
  }

  function saveProjectRef(project) {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
        runId: project.runId,
        projectId: project.projectId
      }));
    } catch {
      // The current in-memory proposal remains usable when browser storage is unavailable.
    }
  }

  function readSavedProject() {
    try {
      const value = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null");
      return value && typeof value.runId === "string" && typeof value.projectId === "string"
        ? value
        : null;
    } catch {
      return null;
    }
  }

  function clearSavedProject() {
    try { sessionStorage.removeItem(STORAGE_KEY); } catch { /* optional browser persistence */ }
  }

  return { refresh };
}
