const state = {
  scenarios: [],
  activeScenario: null,
  donau_cm: 998,
  inn_cm: 700,
  ilz_cm: 335,
  hydrology: null,
  kritis: null,
  optimization: null,
  processMining: null,
  auditRuns: [],
  lastMarkdown: "",
};

const RISK_COLOR = {
  NOMINAL: "#22c55e",
  ELEVATED: "#eab308",
  HIGH: "#f97316",
  CRITICAL: "#ef4444",
};

function $(id) {
  return document.getElementById(id);
}

async function apiGet(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function apiPost(url, payload) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function setupTabs() {
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      $(`tab-${btn.dataset.tab}`).classList.add("active");
    });
  });
}

function updateSlidersUI() {
  $("donauSlider").value = state.donau_cm;
  $("innSlider").value = state.inn_cm;
  $("ilzSlider").value = state.ilz_cm;
  $("donauValLabel").textContent = `${state.donau_cm} cm`;
  $("innValLabel").textContent = `${state.inn_cm} cm`;
  $("ilzValLabel").textContent = `${state.ilz_cm} cm`;
}

async function init() {
  setupTabs();
  if (window.location.protocol === "file:") {
    $("globalAlertBadge").textContent = "Backend Required";
    $("hydroKpiRow").innerHTML = `
      <div class="kpi-card" style="grid-column: 1 / -1; border-color: #f97316;">
        <div class="kpi-title">Opened directly via file:// (No Backend Server Connected)</div>
        <div class="kpi-val" style="font-size:16px;">Start the Python server to activate the SQLite DB, KRITIS Cascade, Process Mining &amp; Optimizer</div>
        <div class="kpi-sub">Run <code>python3 scripts/run_server.py --port 8765</code> (or double-click <code>Launch_Passau_Cockpit.command</code>) and open <code>http://127.0.0.1:8765</code>.</div>
      </div>`;
    return;
  }
  const data = await apiGet("/api/overview?scenario=PFINGST_2024");
  state.scenarios = data.scenarios;
  state.activeScenario = data.active_scenario;
  state.donau_cm = data.active_scenario.donau_cm;
  state.inn_cm = data.active_scenario.inn_cm;
  state.ilz_cm = data.active_scenario.ilz_cm;
  state.hydrology = data.hydrology;
  state.kritis = data.kritis;
  state.optimization = data.optimization;
  state.processMining = data.process_mining;
  state.auditRuns = data.audit_runs;

  const sel = $("scenarioSelect");
  sel.innerHTML = state.scenarios
    .map((s) => `<option value="${s.scenario_id}">${s.name}</option>`)
    .join("");
  sel.value = state.activeScenario.scenario_id;

  sel.addEventListener("change", async () => {
    const chosen = state.scenarios.find((s) => s.scenario_id === sel.value);
    if (!chosen) return;
    state.activeScenario = chosen;
    state.donau_cm = chosen.donau_cm;
    state.inn_cm = chosen.inn_cm;
    state.ilz_cm = chosen.ilz_cm;
    updateSlidersUI();
    await runSimulationAndOptimize();
  });

  let debounceTimer = null;
  ["donauSlider", "innSlider", "ilzSlider"].forEach((id) => {
    $(id).addEventListener("input", () => {
      state.donau_cm = Number($("donauSlider").value);
      state.inn_cm = Number($("innSlider").value);
      state.ilz_cm = Number($("ilzSlider").value);
      updateSlidersUI();
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => runSimulationAndOptimize(false), 180);
    });
    $(id).addEventListener("change", () => runSimulationAndOptimize(true));
  });

  $("liveSyncBtn").addEventListener("click", async () => {
    const btn = $("liveSyncBtn");
    btn.textContent = "Querying WSV...";
    try {
      const live = await apiGet("/api/live-pegel");
      if (live.online) {
        state.donau_cm = live.donau_cm;
        // Only the Donau gauge is live. Use mean water for the others instead of leftover flood values.
        state.inn_cm = 335;
        state.ilz_cm = 145;
        updateSlidersUI();
        await runSimulationAndOptimize(true);
        btn.textContent = `Live Donau: ${live.donau_cm} cm (Inn/Ilz: mean water)`;
      } else {
        btn.textContent = "WSV Offline (Using Local DB)";
        setTimeout(() => { btn.textContent = "Sync Live PEGELONLINE"; }, 3000);
      }
    } catch {
      btn.textContent = "Sync Failed";
    }
  });

  ["optBarrier", "optPumps", "optSandbags", "optCrews"].forEach((id) => {
    $(id).addEventListener("input", () => {
      $("lblBarrier").textContent = $("optBarrier").value;
      $("lblPumps").textContent = $("optPumps").value;
      $("lblSandbags").textContent = $("optSandbags").value;
      $("lblCrews").textContent = $("optCrews").value;
    });
  });

  $("runOptBtn").addEventListener("click", runOptimizerOnly);
  $("pmMsFilter").addEventListener("change", async () => {
    const val = $("pmMsFilter").value;
    state.processMining = await apiGet(`/api/process-mining?min_meldestufe=${val}`);
    renderProcessMining();
  });

  $("refreshReportBtn").addEventListener("click", refreshReport);
  $("downloadReportBtn").addEventListener("click", () => {
    const blob = new Blob([state.lastMarkdown], { type: "text/markdown;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `passau_lagebericht_${state.donau_cm}cm.md`;
    a.click();
  });

  updateSlidersUI();
  renderAll();
  refreshReport();
}

async function runSimulationAndOptimize(saveAudit = true) {
  const sim = await apiPost("/api/simulate", {
    donau_cm: state.donau_cm,
    inn_cm: state.inn_cm,
    ilz_cm: state.ilz_cm,
    save_audit: saveAudit,
    notes: state.activeScenario ? state.activeScenario.scenario_id : "Slider",
  });
  state.hydrology = sim.hydrology;
  state.kritis = sim.kritis;
  state.auditRuns = sim.audit_runs;
  await runOptimizerOnly();
  renderAll();
  refreshReport();
}

async function runOptimizerOnly() {
  state.optimization = await apiPost("/api/optimize", {
    donau_cm: state.donau_cm,
    inn_cm: state.inn_cm,
    ilz_cm: state.ilz_cm,
    budget_barrier_m: Number($("optBarrier").value),
    budget_pumps: Number($("optPumps").value),
    budget_sandbag_pallets: Number($("optSandbags").value),
    budget_crews: Number($("optCrews").value),
  });
  renderOptimizer();
}

async function refreshReport() {
  const res = await fetch(
    `/api/report?donau_cm=${state.donau_cm}&inn_cm=${state.inn_cm}&ilz_cm=${state.ilz_cm}&format=markdown`
  );
  state.lastMarkdown = await res.text();
  $("reportPreview").textContent = state.lastMarkdown;
}

function renderAll() {
  renderHydroSummary();
  renderPassauMap();
  renderHydrograph();
  renderKritisTable();
  renderProcessMining();
  renderOptimizer();
  renderAuditRuns();
}

function renderHydroSummary() {
  const h = state.hydrology;
  const k = state.kritis;
  const conf = h.confluence;

  $("effectiveDonauLabel").textContent = `${conf.effective_donau_cm} cm in risk model`;
  $("backwaterDetail").textContent = `+${conf.total_backwater_boost_cm} cm assumed allowance (Inn +${conf.inn_backwater_boost_cm}, Ilz +${conf.ilz_backwater_boost_cm})`;

  const pill = $("globalAlertBadge");
  pill.className = `alert-pill ms-${h.overall_meldestufe}`;
  pill.textContent = h.katastrophenfall_advised
    ? `MS ${h.overall_meldestufe} · KATASTROPHENFALL`
    : `Meldestufe ${h.overall_meldestufe}`;

  $("hydroKpiRow").innerHTML = `
    <div class="kpi-card">
      <div class="kpi-title">Confluence Alert State</div>
      <div class="kpi-val">MS ${h.overall_meldestufe}</div>
      <div class="kpi-sub">${h.overall_status_label}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-title">Critical / High KRITIS</div>
      <div class="kpi-val">${k.summary.critical_assets} / ${k.summary.high_risk_assets}</div>
      <div class="kpi-sub">Mean network risk: ${(k.summary.mean_kritis_risk * 100).toFixed(1)}%</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-title">Exposure Points</div>
      <div class="kpi-val">${k.summary.weighted_population_affected.toLocaleString()}</div>
      <div class="kpi-sub">Overlapping catchments, not a head count</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-title">Danube Shipping (HSW 780)</div>
      <div class="kpi-val">${h.hsw_shipping_suspended ? "SUSPENDED" : "OPEN"}</div>
      <div class="kpi-sub">${h.next_threshold ? `Next mark: ${h.next_threshold.threshold_cm} cm` : "All HND marks exceeded"}</div>
    </div>
  `;

  $("bridgeStatusList").innerHTML = k.bridges
    .map(
      (b) => `
      <div class="bridge-item">
        <div><strong>${b.name}</strong><div class="muted-note">Risk ${(b.total_risk * 100).toFixed(0)}%</div></div>
        <span class="pill ${b.risk_band}">${b.status}</span>
      </div>`
    )
    .join("");

  $("marksList").innerHTML = h.triggered_marks.length
    ? h.triggered_marks
        .map((m) => `<li><strong>${m.threshold_cm} cm (${m.code}):</strong> ${m.label}</li>`)
        .join("")
    : `<li>No official HND/LfU flood marks triggered (&lt; 630 cm).</li>`;
}

function projectCoord(lat, lon) {
  const minLon = 13.402, maxLon = 13.485;
  const minLat = 48.550, maxLat = 48.584;
  const w = 680, h = 380, pad = 34;
  const x = pad + ((lon - minLon) / (maxLon - minLon)) * (w - 2 * pad);
  const y = h - pad - ((lat - minLat) / (maxLat - minLat)) * (h - 2 * pad);
  return { x, y };
}

function renderPassauMap() {
  const k = state.kritis;
  const nodeById = Object.fromEntries(k.nodes.map((n) => [n.asset_id, n]));

  // Schematic Passau 3-river polylines projected using real coordinates
  const donauPts = [
    [48.5800, 13.4030], [48.5792, 13.4072], [48.5775, 13.4380],
    [48.5764, 13.4555], [48.5756, 13.4715], [48.5746, 13.4805], [48.5735, 13.4850]
  ].map(([la, lo]) => projectCoord(la, lo));

  const innPts = [
    [48.5505, 13.4340], [48.5536, 13.4369], [48.5675, 13.4510],
    [48.5718, 13.4530], [48.5732, 13.4670], [48.5746, 13.4805]
  ].map(([la, lo]) => projectCoord(la, lo));

  const ilzPts = [
    [48.5840, 13.4745], [48.5785, 13.4750], [48.5756, 13.4728]
  ].map(([la, lo]) => projectCoord(la, lo));

  const toPath = (pts) => pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");

  const edgesSvg = k.edges
    .map((e) => {
      const s = projectCoord(nodeById[e.source].lat, nodeById[e.source].lon);
      const t = projectCoord(nodeById[e.target].lat, nodeById[e.target].lon);
      const active = e.active_stress >= 0.25;
      return `<line x1="${s.x}" y1="${s.y}" x2="${t.x}" y2="${t.y}"
        stroke="${active ? "#f97316" : "#334155"}"
        stroke-width="${active ? 2.2 : 1.2}"
        stroke-dasharray="${active ? "none" : "4 3"}"
        opacity="${active ? 0.85 : 0.45}" />`;
    })
    .join("");

  const nodesSvg = k.nodes
    .map((n) => {
      const p = projectCoord(n.lat, n.lon);
      const col = RISK_COLOR[n.risk_band];
      const r = n.kritis_tier === "Critical" ? 9 : 7;
      const shortName = n.asset_id.replace("_", " ").slice(0, 14);
      return `
        <g class="map-node" data-id="${n.asset_id}" style="cursor:pointer">
          <circle cx="${p.x}" cy="${p.y}" r="${r + 5}" fill="${col}" opacity="0.18" />
          <circle cx="${p.x}" cy="${p.y}" r="${r}" fill="${col}" stroke="#0b1220" stroke-width="2" />
          <text x="${p.x + 11}" y="${p.y + 4}" fill="#cbd5e1" font-size="10" font-family="monospace">${shortName}</text>
        </g>`;
    })
    .join("");

  $("passauMapContainer").innerHTML = `
    <svg viewBox="0 0 680 380" role="img" aria-label="Passau KRITIS Three Rivers Map">
      <defs>
        <pattern id="grid" width="34" height="34" patternUnits="userSpaceOnUse">
          <path d="M 34 0 L 0 0 0 34" fill="none" stroke="#142038" stroke-width="1"/>
        </pattern>
      </defs>
      <rect width="680" height="380" fill="url(#grid)" />
      <path d="${toPath(donauPts)}" fill="none" stroke="#0284c7" stroke-width="11" stroke-linecap="round" opacity="0.55"/>
      <path d="${toPath(innPts)}" fill="none" stroke="#14b8a6" stroke-width="10" stroke-linecap="round" opacity="0.55"/>
      <path d="${toPath(ilzPts)}" fill="none" stroke="#8b5cf6" stroke-width="6" stroke-linecap="round" opacity="0.6"/>
      <text x="52" y="62" fill="#38bdf8" font-size="12" font-weight="700">DONAU →</text>
      <text x="235" y="348" fill="#2dd4bf" font-size="12" font-weight="700">↗ INN</text>
      <text x="595" y="42" fill="#a78bfa" font-size="12" font-weight="700">↓ ILZ</text>
      <text x="562" y="135" fill="#e2e8f0" font-size="11" font-weight="700">Ortspitze</text>
      ${edgesSvg}
      ${nodesSvg}
    </svg>`;

  document.querySelectorAll(".map-node").forEach((el) => {
    el.addEventListener("click", () => {
      const n = nodeById[el.dataset.id];
      const drivers = n.cascade_drivers.length
        ? n.cascade_drivers.map((d) => `${d.source_name} (+${(d.cascade_contribution * 100).toFixed(0)}%)`).join(", ")
        : "None";
      $("selectedNodeInspector").innerHTML = `
        <strong>${n.name}</strong> (${n.sector} · ${n.kritis_tier}) —
        Direct: <strong>${(n.direct_risk * 100).toFixed(0)}%</strong>,
        Cascade Added: <strong>+${(n.cascade_risk_added * 100).toFixed(0)}%</strong>,
        Total: <span class="pill ${n.risk_band}">${(n.total_risk * 100).toFixed(0)}% ${n.risk_band}</span>
        | Drivers: ${drivers}`;
    });
  });
}

function renderHydrograph() {
  const s = state.activeScenario;
  if (!s) return;
  $("scenarioTypeBadge").textContent = s.is_historical_benchmark ? "Verified Peak Benchmark" : "Planning Scenario";
  const w = 520, h = 190, padL = 42, padR = 16, padT = 16, padB = 28;
  const maxY = Math.max(950, ...s.donau_series_cm) + 60;
  const minY = 100;
  const xs = s.timeline_hours;
  const mapX = (i) => padL + (i / (xs.length - 1)) * (w - padL - padR);
  const mapY = (v) => h - padB - ((v - minY) / (maxY - minY)) * (h - padT - padB);
  const line = (arr) => arr.map((v, i) => `${i === 0 ? "M" : "L"}${mapX(i).toFixed(1)},${mapY(v).toFixed(1)}`).join(" ");

  const ms4Y = mapY(850);
  const ms1Y = mapY(700);
  $("hydrographContainer").innerHTML = `
    <svg viewBox="0 0 ${w} ${h}">
      <line x1="${padL}" y1="${ms4Y}" x2="${w - padR}" y2="${ms4Y}" stroke="#ef4444" stroke-dasharray="4 3" stroke-width="1"/>
      <text x="${padL + 4}" y="${ms4Y - 4}" fill="#fca5a5" font-size="10">Donau MS4 (850 cm)</text>
      <line x1="${padL}" y1="${ms1Y}" x2="${w - padR}" y2="${ms1Y}" stroke="#eab308" stroke-dasharray="3 3" stroke-width="1"/>
      <text x="${padL + 4}" y="${ms1Y - 4}" fill="#fde047" font-size="10">Donau MS1 (700 cm)</text>
      <path d="${line(s.donau_series_cm)}" fill="none" stroke="#38bdf8" stroke-width="2.5"/>
      <path d="${line(s.inn_series_cm)}" fill="none" stroke="#2dd4bf" stroke-width="2"/>
      <path d="${line(s.ilz_series_cm)}" fill="none" stroke="#a78bfa" stroke-width="2"/>
      ${xs.map((hr, i) => `<text x="${mapX(i)}" y="${h - 8}" text-anchor="middle" fill="#94a3b8" font-size="10">${hr >= 0 ? `+${hr}h` : `${hr}h`}</text>`).join("")}
    </svg>`;
}

function renderKritisTable() {
  const tbody = $("kritisTable").querySelector("tbody");
  tbody.innerHTML = state.kritis.nodes
    .map((n) => {
      const drivers = n.cascade_drivers.length
        ? n.cascade_drivers.map((d) => `${d.source_id} (+${(d.cascade_contribution * 100).toFixed(0)}%)`).join("<br/>")
        : "<span class='muted-note'>—</span>";
      return `
        <tr>
          <td><strong>${n.name}</strong><div class="muted-note">${n.sector} · ${n.kritis_tier}</div></td>
          <td>${n.river_ref.replace("PASSAU_", "").replace("KALTENECK_", "")}</td>
          <td>${n.ref_level_cm} / ${n.thresholds.fail_cm} cm</td>
          <td>${(n.direct_risk * 100).toFixed(0)}%</td>
          <td>+${(n.cascade_risk_added * 100).toFixed(0)}%</td>
          <td><strong>${(n.total_risk * 100).toFixed(0)}%</strong></td>
          <td><span class="pill ${n.risk_band}">${n.risk_band}</span></td>
          <td>${drivers}</td>
        </tr>`;
    })
    .join("");
}

function renderProcessMining() {
  const pm = state.processMining;
  if (!pm) return;
  $("pmDisclaimer").textContent = `${pm.metadata.dataset_type} · ${pm.metadata.calibration_basis}`;

  const k = pm.kpis;
  $("pmKpiRow").innerHTML = `
    <div class="kpi-card"><div class="kpi-title">Cases &amp; Variants</div><div class="kpi-val">${k.total_cases} / ${k.variant_count}</div><div class="kpi-sub">Model: ${pm.model_id}</div></div>
    <div class="kpi-card"><div class="kpi-title">Structural Conformance</div><div class="kpi-val">${k.structural_conformance_pct}%</div><div class="kpi-sub">Precedence &amp; mandatory checks</div></div>
    <div class="kpi-card"><div class="kpi-title">Mean Fitness Score</div><div class="kpi-val">${k.mean_fitness_pct}%</div><div class="kpi-sub">${k.total_sla_breaches} total SLA breaches</div></div>
    <div class="kpi-card"><div class="kpi-title">Mean End-to-End Cycle</div><div class="kpi-val">${k.mean_end_to_end_min} min</div><div class="kpi-sub">Alert to Post-Event Audit</div></div>
  `;

  renderDfgSvg(pm.dfg);

  $("pmRecommendations").innerHTML = pm.recommendations
    .map(
      (r) => `
      <div class="rec-item">
        <strong>${r.title}</strong>
        <div class="muted-note">${r.evidence}</div>
        <div style="color:#38bdf8; margin-top:4px;">${r.expected_impact}</div>
      </div>`
    )
    .join("");

  $("variantsTable").querySelector("tbody").innerHTML = pm.variants
    .map(
      (v) => `
      <tr>
        <td><strong>${v.variant_id}</strong></td>
        <td>${v.case_count} (${v.share_pct}%)</td>
        <td>${v.avg_lead_min} m</td>
        <td>${v.avg_fitness_pct}%</td>
        <td>${v.structurally_conformant ? '<span class="pill NOMINAL">Yes</span>' : '<span class="pill HIGH">Deviated</span>'}</td>
      </tr>`
    )
    .join("");

  $("casesTable").querySelector("tbody").innerHTML = pm.cases
    .map((c) => {
      const issues = [
        ...c.precedence_violations,
        ...c.rework_activities.map((a) => `Rework: ${a}`),
        ...c.sla_breaches,
      ];
      return `
        <tr>
          <td><strong>${c.case_id}</strong></td>
          <td>${c.campaign}</td>
          <td>MS ${c.meldestufe}</td>
          <td>${c.total_lead_min} m</td>
          <td><strong>${c.fitness_pct}%</strong></td>
          <td>${issues.length ? issues.join(" · ") : '<span class="pill NOMINAL">Fully Conformant</span>'}</td>
        </tr>`;
    })
    .join("");
}

function renderDfgSvg(dfg) {
  // Structured 2-column serpentine layout for the 10 BPMN crisis activities
  const pos = {
    HND_Gauge_Alert: [110, 45],
    ILS_Triage_Assessment: [340, 45],
    SÄE_Crisis_Staff_Convene: [570, 45],
    Road_Closure_Promenade: [570, 145],
    Mobile_Barrier_Dispatch: [340, 145],
    Citizen_NINA_Warning: [110, 145],
    Sandbag_Logistics_Trigger: [110, 255],
    THW_Pump_Deployment: [340, 255],
    KRITIS_Grid_Isolation: [570, 255],
    Post_Event_Audit: [340, 345],
  };

  const topEdges = dfg.edges.slice(0, 16);
  const edgesSvg = topEdges
    .map((e) => {
      const p1 = pos[e.source];
      const p2 = pos[e.target];
      if (!p1 || !p2) return "";
      const isLoop = e.source === e.target;
      const hot = e.sla_breaches > 0;
      const stroke = hot ? "#ef4444" : "#38bdf8";
      const sw = Math.min(5, 1.2 + e.count * 0.25);
      if (isLoop) {
        return `<circle cx="${p1[0] - 75}" cy="${p1[1]}" r="18" fill="none" stroke="#f97316" stroke-width="2" />`;
      }
      const mx = (p1[0] + p2[0]) / 2;
      const my = (p1[1] + p2[1]) / 2 - 10;
      return `
        <line x1="${p1[0]}" y1="${p1[1]}" x2="${p2[0]}" y2="${p2[1]}"
          stroke="${stroke}" stroke-width="${sw}" opacity="0.65" marker-end="url(#arrow)" />
        <rect x="${mx - 24}" y="${my - 8}" width="48" height="16" rx="4" fill="#0b1220" stroke="${stroke}" stroke-width="0.8"/>
        <text x="${mx}" y="${my + 3}" text-anchor="middle" fill="#e2e8f0" font-size="9">${e.count}x · ${e.median_min}m</text>`;
    })
    .join("");

  const nodesSvg = dfg.nodes
    .map((n) => {
      const p = pos[n.id];
      if (!p) return "";
      const hasBreach = n.sla_breaches > 0;
      return `
        <g>
          <rect x="${p[0] - 88}" y="${p[1] - 24}" width="176" height="48" rx="9"
            fill="#16233b" stroke="${hasBreach ? "#ef4444" : "#38bdf8"}" stroke-width="${hasBreach ? 2 : 1.2}" />
          <text x="${p[0]}" y="${p[1] - 4}" text-anchor="middle" fill="#f8fafc" font-size="10.5" font-weight="700">${n.label}</text>
          <text x="${p[0]}" y="${p[1] + 13}" text-anchor="middle" fill="#94a3b8" font-size="9.5">n=${n.frequency} · med ${n.median_wait_min}m (SLA ${n.sla_minutes}m)</text>
        </g>`;
    })
    .join("");

  $("dfgContainer").innerHTML = `
    <svg viewBox="0 0 680 390">
      <defs>
        <marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#94a3b8" />
        </marker>
      </defs>
      ${edgesSvg}
      ${nodesSvg}
    </svg>`;
}

function renderOptimizer() {
  const opt = state.optimization;
  if (!opt) return;
  const c = opt.comparison;

  $("optKpiRow").innerHTML = `
    <div class="kpi-card"><div class="kpi-title">Unprotected Mean Risk</div><div class="kpi-val">${(c.unprotected_mean_risk * 100).toFixed(1)}%</div><div class="kpi-sub">${c.unprotected_population_impacted.toLocaleString()} exposure points</div></div>
    <div class="kpi-card"><div class="kpi-title">Alphabetical Dispatch</div><div class="kpi-val">${(c.naive_dispatch_mean_risk * 100).toFixed(1)}%</div><div class="kpi-sub">${c.naive_population_impacted.toLocaleString()} exposure points</div></div>
    <div class="kpi-card"><div class="kpi-title">Optimized Dispatch</div><div class="kpi-val" style="color:#22c55e">${(c.optimized_mean_risk * 100).toFixed(1)}%</div><div class="kpi-sub">-${c.risk_reduction_vs_unprotected_pct}% vs. unprotected</div></div>
    <div class="kpi-card"><div class="kpi-title">Weighted Risk Cut</div><div class="kpi-val" style="color:#38bdf8">${c.weighted_risk_cut_optimized_pct}%</div><div class="kpi-sub">Most important first ${c.weighted_risk_cut_importance_first_pct}%${c.importance_first_same_plan && c.weighted_risk_cut_optimized_pct ? " (same plan)" : ""} · alphabetical ${c.weighted_risk_cut_naive_pct}% · highest risk first ${c.weighted_risk_cut_worst_first_pct}%</div></div>
  `;

  $("dispatchTable").querySelector("tbody").innerHTML = opt.dispatch_sequence.length
    ? opt.dispatch_sequence
        .map(
          (d) => `
          <tr>
            <td><strong>#${d.priority_rank}</strong></td>
            <td><strong>${d.name}</strong><div class="muted-note">${d.sector} · Risk ${(d.total_risk * 100).toFixed(0)}%</div></td>
            <td>${d.barrier_m} m</td>
            <td>${d.pumps}</td>
            <td>${d.sandbag_pallets}</td>
            <td>${d.crews}</td>
            <td><strong>${d.utility}</strong></td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="7" class="muted-note">No protectable assets currently require barrier/pump dispatch.</td></tr>`;

  const utilEntries = [
    ["Mobile Barriers (m)", opt.utilization.barrier_m],
    ["THW Pumps", opt.utilization.pumps],
    ["Sandbag Pallets", opt.utilization.sandbag_pallets],
    ["Response Crews", opt.utilization.crews],
  ];
  $("utilizationBars").innerHTML = utilEntries
    .map(([label, u]) => {
      const pct = Math.min(100, Math.round((100 * u.used) / Math.max(1, u.budget)));
      return `
        <div class="util-row">
          <div class="util-top"><span>${label}</span><span>${u.used} / ${u.budget} (${pct}%)</span></div>
          <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
        </div>`;
    })
    .join("");

  $("deferredList").innerHTML = opt.deferred_sectors.length
    ? opt.deferred_sectors
        .map(
          (d) => `
          <div class="deferred-item">
            <strong>${d.name}</strong> (Risk ${(d.total_risk * 100).toFixed(0)}%) — Needs ${d.barrier_m}m barriers, ${d.pumps} pumps, ${d.crews} crews
          </div>`
        )
        .join("")
    : `<div class="muted-note">All threatened protectable sectors are covered within current inventory.</div>`;
}

function renderAuditRuns() {
  const tbody = $("auditTable").querySelector("tbody");
  tbody.innerHTML = state.auditRuns
    .map(
      (r) => `
      <tr>
        <td>#${r.run_id}</td>
        <td>${r.created_at}</td>
        <td>${r.mode}</td>
        <td>${r.donau_cm} / ${r.inn_cm} / ${r.ilz_cm}</td>
        <td>${r.effective_donau_cm} cm</td>
        <td>MS ${r.overall_alert_level}</td>
        <td>${(r.mean_kritis_risk * 100).toFixed(1)}%</td>
      </tr>`
    )
    .join("");
}

init().catch((err) => {
  console.error(err);
  $("globalAlertBadge").textContent = "Init Error";
});
