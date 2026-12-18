import { api, dashboardPath, friendlyErrorMessage } from "../services/local-api.js?v=sqlite-1";

const role = document.body.dataset.role;
const alertBox = document.querySelector("#alert");
const content = document.querySelector("#dashboardContent");
let currentUser;

// Build text-only elements so user content is never parsed as markup.
function element(tag, text = "", className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

// Show workflow feedback in the dashboard alert area.
function showMessage(message, type = "error") {
  alertBox.textContent = message;
  alertBox.className = message ? `alert alert-${type}` : "";
}

function showRetryMessage(message, retry) {
  alertBox.replaceChildren(document.createTextNode(message));
  const retryButton = element("button", "Retry", "button button-outline");
  retryButton.type = "button";
  retryButton.addEventListener("click", async () => {
    retryButton.disabled = true;
    await retry();
  });
  alertBox.append(document.createTextNode(" "), retryButton);
  alertBox.className = "alert alert-error";
}

async function persistSchedule(action, successMessage, onSuccess) {
  try {
    await action();
  } catch (error) {
    showRetryMessage(friendlyErrorMessage(error), () => persistSchedule(action, successMessage, onSuccess));
    return;
  }
  showMessage(successMessage, "success");
  await onSuccess();
}

function attachScheduleDraft(form, scheduleId = "new") {
  const draftKey = `basura-schedule-draft:${currentUser.id}:${scheduleId}`;
  try {
    const savedDraft = JSON.parse(localStorage.getItem(draftKey) || "null");
    if (savedDraft && typeof savedDraft === "object") {
      for (const [name, value] of Object.entries(savedDraft)) {
        if (form.elements[name] && typeof value === "string") form.elements[name].value = value;
      }
      form.dataset.dirty = "true";
    }
  } catch {
    try { localStorage.removeItem(draftKey); } catch { /* Draft storage is optional. */ }
  }
  const saveDraft = () => {
    form.dataset.dirty = "true";
    try { localStorage.setItem(draftKey, JSON.stringify(Object.fromEntries(new FormData(form)))); }
    catch { /* Draft storage is optional; the database save remains authoritative. */ }
  };
  form.addEventListener("input", saveDraft);
  form.addEventListener("change", saveDraft);
  return () => {
    form.dataset.dirty = "false";
    try { localStorage.removeItem(draftKey); } catch { /* The submitted schedule is already saved. */ }
  };
}

window.addEventListener("beforeunload", event => {
  if ([...document.querySelectorAll(".schedule-form, #residentReportForm")].some(form => form.dataset.dirty === "true")) {
    event.preventDefault();
    event.returnValue = "";
  }
});

// Create a dashboard section with an optional heading.
function section(title) {
  const wrapper = element("section", "", "local-section");
  if (title) wrapper.append(element("h2", title));
  return wrapper;
}

// Pair an accessible label with a form control.
function field(labelText, control) {
  const wrapper = element("label", "", "field");
  wrapper.append(element("span", labelText), control);
  return wrapper;
}

// Create a required input used in workflow forms.
function input(name, type = "text", placeholder = "") {
  const control = document.createElement("input");
  control.name = name;
  control.type = type;
  control.placeholder = placeholder;
  const limits = {
    title: { min: 3, max: 80 },
    purok: { min: 2, max: 50 },
    remarks: { min: 0, max: 300 }
  };
  const limit = limits[name];
  control.required = name !== "remarks";
  if (limit) {
    control.minLength = limit.min;
    control.maxLength = limit.max;
  }
  return control;
}

// Create a select menu from label/value choices.
function select(name, choices) {
  const control = document.createElement("select");
  control.name = name;
  control.required = true;
  for (const [label, value] of choices) control.add(new Option(label, value));
  return control;
}

// Create an action button and attach its handler.
function button(text, onClick) {
  const control = element("button", text, "button button-secondary");
  control.type = "button";
  control.addEventListener("click", onClick);
  return control;
}

// Lock an action button until its asynchronous operation finishes.
async function runButton(buttonElement, busyText, action) {
  if (buttonElement.disabled) return;
  const originalText = buttonElement.textContent;
  buttonElement.disabled = true;
  buttonElement.textContent = busyText;
  try {
    await action();
  } finally {
    buttonElement.disabled = false;
    buttonElement.textContent = originalText;
  }
}

// Render records or an empty-state message into a section.
function renderList(container, rows, renderRow) {
  if (!rows.length) {
    container.append(element("p", "Nothing to show yet.", "empty-state"));
    return;
  }
  const list = element("div", "", "record-list");
  for (const row of rows) list.append(renderRow(row));
  container.append(list);
}

// Display one report, schedule, or history item.
function recordCard(title, detail, status) {
  const card = element("article", "", "record-card");
  const heading = element("div", "", "record-heading");
  heading.append(element("strong", title), element("span", status, `status ${recordStatusClass(status)}`));
  card.append(heading, element("p", detail));
  return card;
}

function buildScheduleForm(schedule = null, afterSave = refreshCitizenDashboard) {
  const form = document.createElement("form");
  form.className = "local-form schedule-form";
  form.append(element("h2", schedule ? "Edit collection schedule" : role === "citizen" ? "Request a collection schedule" : "Create a collection schedule"));

  const title = input("title");
  const date = input("date", "date");
  const time = input("time", "time");
  const category = select("category", ["Biodegradable", "Non-biodegradable", "Recyclable", "Residual Waste", "Special Waste"].map(value => [value, value]));
  title.value = schedule?.title || "";
  date.value = schedule?.date || "";
  time.value = schedule?.time || "08:00";
  category.value = schedule?.category || "Residual Waste";
  form.append(field("Title", title), field("Date", date), field("Time", time));

  if (role === "official") {
    const purok = input("purok", "text", "Purok 1");
    purok.value = schedule?.purok || "";
    const collector = select("assignedCollectorId", [["Taylor Cruz (collector)", "collector-1"]]);
    collector.value = schedule?.assignedCollectorId || "collector-1";
    form.append(field("Purok / sitio", purok), field("Waste category", category), field("Assigned collector", collector));
  } else {
    const purok = document.createElement("input");
    purok.type = "hidden";
    purok.name = "purok";
    purok.value = currentUser.purok;
    form.append(purok, field("Your purok", element("span", currentUser.purok)), field("Waste category", category));
  }

  const actions = element("div", "", "form-actions");
  const submit = element("button", schedule ? "Save changes" : role === "citizen" ? "Submit request" : "Create schedule", "button button-primary");
  submit.type = "submit";
  actions.append(submit);
  if (schedule) {
    const cancel = button("Cancel", () => form.remove());
    actions.append(cancel);
  }
  form.append(actions);
  const clearDraft = attachScheduleDraft(form, schedule?.id || "new");

  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const payload = Object.fromEntries(new FormData(form));
    const path = schedule ? `/schedules/${schedule.id}` : "/schedules";
    const method = schedule ? "PATCH" : "POST";
    submit.disabled = true;
    submit.textContent = "Saving...";
    const save = () => persistSchedule(
      () => api(path, { method, body: JSON.stringify(payload) }),
      schedule ? "Schedule changes saved." : "Schedule saved successfully.",
      async () => {
        clearDraft();
        await afterSave();
      }
    );
    save().finally(() => {
      submit.disabled = false;
      submit.textContent = schedule ? "Save changes" : role === "citizen" ? "Submit request" : "Create schedule";
    });
  });
  return form;
}

// Match dynamic schedule and report badges to their current status.
function recordStatusClass(status = "") {
  if (["Collected", "Resolved"].includes(status)) return "status-good";
  if (["In Progress", "Assigned", "Under Review"].includes(status)) return "status-progress";
  if (["Partially Collected", "Unable to Collect", "Unable to Resolve", "Rejected"].includes(status)) return "status-error";
  return "status-pending";
}

// Resident workflow: view schedules and submit or track reports.
async function loadCitizen() {
  document.querySelector("#residentGreeting").textContent = `Welcome back, ${currentUser.name.split(" ")[0]}`;
  document.querySelector("#residentLocation").textContent = `${currentUser.barangay} · ${currentUser.purok}`;
  document.querySelector("#barangayName").textContent = currentUser.barangay;
  document.querySelector("#profileAvatar")?.replaceChildren(document.createTextNode(currentUser.name.charAt(0)));

  const formPanel = document.querySelector("#reportFormPanel");
  const openReportForm = () => {
    formPanel.hidden = false;
    formPanel.scrollIntoView({ behavior: "smooth", block: "center" });
    formPanel.querySelector("select").focus();
  };
  document.querySelector("#openReportForm").addEventListener("click", openReportForm);
  document.querySelectorAll('a[href="#reportFormPanel"]').forEach(link => link.addEventListener("click", event => {
    event.preventDefault();
    openReportForm();
  }));
  document.querySelector("#closeReportForm").addEventListener("click", () => { formPanel.hidden = true; });

  const reportForm = document.querySelector("#residentReportForm");
  reportForm.addEventListener("input", () => { reportForm.dataset.dirty = "true"; });
  reportForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (reportForm.dataset.submitting === "true") return;
    reportForm.dataset.submitting = "true";
    const submitButton = reportForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    submitButton.textContent = "Submitting...";
    try {
      await api("/reports", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(reportForm))) });
      reportForm.reset();
      reportForm.dataset.dirty = "false";
      formPanel.hidden = true;
      showMessage("Report submitted for barangay review.", "success");
      await refreshCitizenDashboard();
    } catch (error) {
      showMessage(friendlyErrorMessage(error));
    } finally {
      reportForm.dataset.submitting = "false";
      submitButton.disabled = false;
      submitButton.textContent = "Submit report";
    }
  });

  const scheduleActions = document.querySelector("#residentScheduleActions");
  scheduleActions.replaceChildren(element("h3", "My schedule requests"), buildScheduleForm(null, refreshCitizenDashboard));
  await refreshCitizenDashboard();
}

// Refresh resident schedule and report panels after page load or submission.
async function refreshCitizenDashboard() {
  const [scheduleData, reportData] = await Promise.all([api("/schedules"), api("/reports")]);
  const schedules = scheduleData.schedules
    .filter(item => !item.purok || item.purok === currentUser.purok)
    .sort((first, second) => `${first.date} ${first.time}`.localeCompare(`${second.date} ${second.time}`));
  const nextPickup = schedules.find(item => item.status !== "Collected") || schedules[0];
  const nextTitle = document.querySelector("#nextPickupTitle");
  const nextMeta = document.querySelector("#nextPickupMeta");
  const nextStatus = document.querySelector("#nextPickupStatus");

  if (nextPickup) {
    const pickupDate = new Date(`${nextPickup.date}T${nextPickup.time || "00:00"}`);
    const dateText = Number.isNaN(pickupDate.getTime()) ? nextPickup.date : pickupDate.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
    const timeText = nextPickup.time || "Time to be confirmed";
    nextTitle.textContent = nextPickup.category;
    nextMeta.textContent = `${dateText} · ${timeText} · ${nextPickup.purok || currentUser.purok}`;
    const state = pickupStatus(nextPickup);
    nextStatus.className = `status-badge ${state.className}`;
    nextStatus.replaceChildren(element("span", "", "status-dot"), document.createTextNode(`${state.label} · Seasonal schedule`));
    document.querySelector("#pickupReminder").textContent = `${state.label}: ${dateText} at ${timeText}. Put your waste out before collection begins.`;
  } else {
    nextTitle.textContent = "No pickup scheduled";
    nextMeta.textContent = `No upcoming collection is listed for ${currentUser.purok}.`;
    nextStatus.className = "status-badge status-neutral";
    nextStatus.replaceChildren(document.createTextNode("No schedule"));
    document.querySelector("#pickupReminder").textContent = "Check back later for your next collection day.";
  }

  const timeline = document.querySelector("#scheduleTimeline");
  timeline.replaceChildren();
  if (!schedules.length) {
    timeline.append(element("p", "No collection dates are scheduled for your purok yet.", "empty-state"));
  } else {
    for (const schedule of schedules) {
      const state = pickupStatus(schedule);
      const row = element("article", "", "timeline-item");
      const marker = element("span", "", `waste-marker ${wasteMarkerClass(schedule.category)}`);
      const copy = element("div", "", "timeline-copy");
      const title = element("h3", schedule.category);
      const detail = element("p", `${schedule.date} · ${schedule.time || "Time to be confirmed"} · ${schedule.purok || currentUser.purok}`);
      const badge = element("span", state.label, `status-badge ${state.className}`);
      copy.append(title, detail);
      if (role === "citizen" && schedule.createdBy === currentUser.id) {
        const controls = element("div", "", "record-controls");
        controls.append(button("Edit", () => row.after(buildScheduleForm(schedule, refreshCitizenDashboard))));
        controls.append(button("Delete", () => {
          if (!confirm("Delete this schedule request?")) return;
          persistSchedule(
            () => api(`/schedules/${schedule.id}`, { method: "DELETE" }),
            "Schedule request archived.",
            refreshCitizenDashboard
          );
        }));
        copy.append(controls);
      }
      row.append(marker, copy, badge);
      timeline.append(row);
    }
  }

  const reportList = document.querySelector("#reportStatusList");
  reportList.replaceChildren();
  if (!reportData.reports.length) {
    reportList.append(element("p", "You haven't submitted a report yet.", "empty-state"));
  } else {
    for (const report of reportData.reports.slice(0, 5)) {
      const item = element("article", "", "report-status-item");
      const heading = element("div", "", "report-status-heading");
      heading.append(element("strong", report.category), element("span", reportStatusLabel(report.status), `status-badge ${reportStatusClass(report.status)}`));
      item.append(heading, element("p", report.remarks || report.description));
      reportList.append(item);
    }
  }
}

// Map schedule state to plain-language resident-facing status.
function pickupStatus(schedule) {
  if (schedule.status === "Collected") return { label: "Collected", className: "status-collected" };
  if (schedule.status === "In Progress") return { label: "In Transit", className: "status-transit" };
  if (["Partially Collected", "Unable to Collect"].includes(schedule.status)) return { label: "Issue", className: "status-issue" };
  const isPast = schedule.date && new Date(`${schedule.date}T23:59:59`) < new Date();
  return isPast ? { label: "Delayed", className: "status-delayed" } : { label: "On Time", className: "status-on-time" };
}

// Return the marker color associated with a waste category.
function wasteMarkerClass(category = "") {
  const value = category.toLowerCase();
  if (value.includes("bio")) return "waste-bio";
  if (value.includes("recycl")) return "waste-recycle";
  if (value.includes("special")) return "waste-special";
  return "waste-residual";
}

// Use consistent badge colors for resident report progress.
function reportStatusClass(status = "") {
  if (status === "Resolved") return "status-collected";
  if (status === "Rejected" || status === "Unable to Resolve") return "status-issue";
  if (["In Progress", "Assigned", "Under Review"].includes(status)) return "status-transit";
  return "status-neutral";
}

// Shorten report status wording for compact status badges.
function reportStatusLabel(status = "") {
  return status === "Submitted" ? "Received" : status;
}

// Official workflow: create schedules and assign resident reports.
async function loadOfficial() {
  const [scheduleData, reportData] = await Promise.all([api("/schedules"), api("/reports")]);
  document.querySelector("#statSchedules").textContent = scheduleData.schedules.length;
  document.querySelector("#statReports").textContent = reportData.reports.length;
  const scheduleForm = buildScheduleForm(null, loadOfficial);

  const schedules = section("Collection schedules");
  renderList(schedules, scheduleData.schedules, item => {
    const card = recordCard(item.title, `${item.date} at ${item.time} · ${item.purok} · ${item.category}`, item.status);
    const controls = element("div", "", "record-controls");
    controls.append(button("Edit", () => card.append(buildScheduleForm(item, loadOfficial))));
    controls.append(button("Delete", () => {
      if (!confirm("Archive this collection schedule?")) return;
      persistSchedule(
        () => api(`/schedules/${item.id}`, { method: "DELETE" }),
        "Schedule archived.",
        loadOfficial
      );
    }));
    card.append(controls);
    return card;
  });
  const reports = section("Resident reports");
  renderList(reports, reportData.reports, item => {
    const card = recordCard(`${item.category} · ${item.citizenName}`, `${item.description} · ${item.location}`, item.status);
    const controls = element("div", "", "record-controls");
    const status = select("status", [["Under Review", "Under Review"], ["Assign to collector", "Assigned"], ["Reject", "Rejected"]]);
    const collector = select("assignedTo", [["Taylor Cruz (collector)", "collector-1"]]);
    const remarks = input("remarks", "text", "Official note (optional)");
    const saveButton = button("Save", () => runButton(saveButton, "Saving...", async () => {
      try {
        await api(`/reports/${item.id}`, { method: "PATCH", body: JSON.stringify({ status: status.value, assignedTo: collector.value, remarks: remarks.value }) });
        showMessage("Report updated.", "success");
        await loadOfficial();
      } catch (error) { showMessage(friendlyErrorMessage(error)); }
    }));
    controls.append(status, collector, remarks, saveButton);
    card.append(controls);
    return card;
  });
  content.replaceChildren(scheduleForm, schedules, reports);
}

// Collector workflow: update assigned collections and reports.
async function loadCollector() {
  const [scheduleData, reportData, historyData] = await Promise.all([api("/schedules"), api("/reports"), api("/history")]);
  document.querySelector("#statSchedules").textContent = scheduleData.schedules.length;
  document.querySelector("#statReports").textContent = reportData.reports.length;
  const schedules = section("Assigned collection work");
  renderList(schedules, scheduleData.schedules, item => {
    const card = recordCard(item.title, `${item.date} at ${item.time} · ${item.purok} · ${item.category}`, item.status);
    const controls = element("div", "", "record-controls");
    const status = select("status", [["In Progress", "In Progress"], ["Collected", "Collected"], ["Partially Collected", "Partially Collected"], ["Unable to Collect", "Unable to Collect"]]);
    const remarks = input("remarks", "text", "Reason required for incomplete collection");
    const updateButton = button("Update", () => runButton(updateButton, "Updating...", async () => {
      const payload = JSON.stringify({ status: status.value, remarks: remarks.value });
      await persistSchedule(
        () => api(`/schedules/${item.id}`, { method: "PATCH", body: payload }),
        "Collection status saved successfully.",
        loadCollector
      );
    }));
    controls.append(status, remarks, updateButton);
    card.append(controls);
    return card;
  });

  const reports = section("Reports assigned to me");
  renderList(reports, reportData.reports, item => {
    const card = recordCard(item.category, `${item.description} · ${item.location}`, item.status);
    const controls = element("div", "", "record-controls");
    const status = select("status", [["In Progress", "In Progress"], ["Resolved", "Resolved"], ["Unable to Resolve", "Unable to Resolve"]]);
    const remarks = input("remarks", "text", "Add an update or resolution note");
    const updateButton = button("Update report", () => runButton(updateButton, "Updating...", async () => {
      try {
        await api(`/reports/${item.id}`, { method: "PATCH", body: JSON.stringify({ status: status.value, remarks: remarks.value }) });
        showMessage("Assigned report updated.", "success");
        await loadCollector();
      } catch (error) { showMessage(friendlyErrorMessage(error)); }
    }));
    controls.append(status, remarks, updateButton);
    card.append(controls);
    return card;
  });

  const historySection = section("Collection history");
  renderList(historySection, historyData.history, item => recordCard(`${item.previousStatus} → ${item.status}`, `${item.remarks || "No note"} · ${new Date(item.at).toLocaleString()}`, item.actor));
  content.replaceChildren(schedules, reports, historySection);
}

// Verify the selected role and load its dashboard.
async function start() {
  try {
    const result = await api("/session");
    currentUser = result.user;
    if (currentUser.role !== role) {
      location.replace(dashboardPath(currentUser.role));
      return;
    }
    document.querySelector("#accountName").textContent = currentUser.name;
    document.querySelector("#roleName").textContent = `${currentUser.role} · ${currentUser.barangay}`;
    await ({ citizen: loadCitizen, official: loadOfficial, collector: loadCollector })[role]();
  } catch (error) {
    if (error.code === "AUTH_REQUIRED") location.replace("/login.html?v=holiday-ui-6");
    else showMessage(friendlyErrorMessage(error));
  }
}

// End the local session and return to sign-in.
document.querySelector("#logout").addEventListener("click", async () => {
  const logoutButton = document.querySelector("#logout");
  logoutButton.disabled = true;
  try {
    await api("/logout", { method: "POST" });
    content?.replaceChildren();
    for (const selector of ["#accountName", "#roleName", "#residentGreeting", "#residentLocation", "#profileAvatar", "#nextPickupTitle", "#nextPickupMeta", "#pickupReminder"]) {
      const node = document.querySelector(selector);
      if (node) node.textContent = "";
    }
    for (const selector of ["#scheduleTimeline", "#reportStatusList"]) {
      document.querySelector(selector)?.replaceChildren();
    }
    location.assign("/login.html?v=holiday-ui-6");
  } catch (error) {
    showMessage(friendlyErrorMessage(error));
    logoutButton.disabled = false;
  }
});

start();
