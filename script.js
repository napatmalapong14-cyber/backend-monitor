/* ==========================================================================
 * 1. ส่วนตั้งค่า URL สำหรับดึงข้อมูลภายนอก (External Data Source Config)
 * ========================================================================== */
const EXTERNAL_SOURCE_CONFIG = {
  // เปิด/ปิด การดึงข้อมูลจากภายนอกอัตโนมัติ (ตั้งเป็น true เมื่อพร้อมดึงจริง)
  enabled: false,

  // เลือกรูปแบบข้อมูลที่ปลายทางส่งกลับมา: "json" หรือ "csv"
  // - "json": เหมาะกับ API / Google Apps Script Web App ที่คืนค่าเป็น Array ของ object หรือ { items: [...] }
  // - "csv" : เหมาะกับ Google Sheets ที่ Publish to web เป็น .csv
  format: "json",

  // ใส่ URL ของแหล่งข้อมูลภายนอก (เช่น Web App URL หรือ CSV URL)
  url: "",

  // ระยะเวลาดึงข้อมูลซ้ำ (มิลลิวินาที) เช่น 3000 = ทุก 3 วินาที
  pollIntervalMs: 3000,

  // ป้องกันการดึงซ้ำถ้าระบบเดิมยังดึงรอบก่อนหน้าไม่เสร็จ
  skipIfBusy: true,

  // ตัวเลือกเสริมสำหรับ fetch (เช่น mode หรือ headers หากจำเป็น)
  fetchOptions: {
    cache: "no-store",
  },
};

/* ==========================================================================
 * 2. ตัวแปลงข้อมูลภายนอก -> รูปแบบที่ Monitor ใช้ (Adapter)
 * ปรับชื่อคีย์ทางขวาให้ตรงกับโครงสร้างข้อมูลจริงในชีตหรือระบบของคุณ
 * ========================================================================== */
function normalizeExternalRecord(raw, index = 0) {
  return {
    jobId: raw.jobId || raw.job_id || raw.id || `EXT-${index + 1}`,
    tab: raw.tab || raw.targetTab || raw.sheet || "Scan Check",
    payloadKey:
      raw.payloadKey ||
      raw.payload_key ||
      raw.key ||
      raw.orderId ||
      `ITEM-${index + 1}`,
    stage: raw.stage || raw.step || "1. อ่านข้อมูล",
    status: raw.status || "กำลังรัน", // เช่น "กำลังรัน", "เสร็จแล้ว", "รอคิว", "ชนกัน"
    durationMs: Number(raw.durationMs || raw.duration_ms || raw.ms || 0),
    collision: Boolean(raw.collision || raw.isCollision || raw.conflict),
    message: raw.message || raw.note || raw.detail || "",
    timestamp: raw.timestamp || raw.time || new Date().toISOString(),
  };
}

function parseSimpleCsv(csvText) {
  const lines = csvText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];

  const splitCsvRow = (row) => {
    const result = [];
    let current = "";
    let inQuotes = false;
    for (let i = 0; i < row.length; i++) {
      const ch = row[i];
      if (ch === '"') {
        if (inQuotes && row[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === "," && !inQuotes) {
        result.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
    }
    result.push(current.trim());
    return result;
  };

  const headers = splitCsvRow(lines[0]).map((h) => h.replace(/^"|"$/g, ""));
  return lines.slice(1).map((line) => {
    const cols = splitCsvRow(line).map((c) => c.replace(/^"|"$/g, ""));
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = cols[idx] ?? "";
    });
    return obj;
  });
}

/* ==========================================================================
 * 3. ฟังก์ชันดึงข้อมูลจากภายนอก (External Poller)
 * ========================================================================== */
const ExternalDataPoller = {
  timerId: null,
  isFetching: false,

  async fetchOnce() {
    if (!EXTERNAL_SOURCE_CONFIG.enabled || !EXTERNAL_SOURCE_CONFIG.url) {
      return;
    }
    if (EXTERNAL_SOURCE_CONFIG.skipIfBusy && this.isFetching) {
      return;
    }

    this.isFetching = true;
    try {
      const response = await fetch(
        EXTERNAL_SOURCE_CONFIG.url,
        EXTERNAL_SOURCE_CONFIG.fetchOptions
      );
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`);
      }

      let rawItems = [];
      if (EXTERNAL_SOURCE_CONFIG.format === "csv") {
        const csvText = await response.text();
        rawItems = parseSimpleCsv(csvText);
      } else {
        const jsonData = await response.json();
        rawItems = Array.isArray(jsonData)
          ? jsonData
          : Array.isArray(jsonData.items)
          ? jsonData.items
          : Array.isArray(jsonData.data)
          ? jsonData.data
          : [];
      }

      const normalizedItems = rawItems.map((item, idx) =>
        normalizeExternalRecord(item, idx)
      );

      // เชื่อมต่อกับฟังก์ชันอัปเดตหน้าจอของ Monitor ที่มีอยู่ใน script.js
      if (typeof window.ingestExternalRecords === "function") {
        window.ingestExternalRecords(normalizedItems);
      } else if (typeof window.onExternalDataLoaded === "function") {
        window.onExternalDataLoaded(normalizedItems);
      } else {
        console.log("[ExternalDataPoller] โหลดข้อมูลแล้ว:", normalizedItems);
      }
    } catch (err) {
      console.error("[ExternalDataPoller] ดึงข้อมูลไม่สำเร็จ:", err);
      if (typeof window.appendTraceLog === "function") {
        window.appendTraceLog(`ดึงข้อมูลภายนอกไม่สำเร็จ: ${err.message}`);
      }
    } finally {
      this.isFetching = false;
    }
  },

  start() {
    this.stop();
    if (!EXTERNAL_SOURCE_CONFIG.enabled || !EXTERNAL_SOURCE_CONFIG.url) return;
    this.fetchOnce();
    this.timerId = setInterval(() => {
      this.fetchOnce();
    }, Math.max(1000, Number(EXTERNAL_SOURCE_CONFIG.pollIntervalMs) || 3000));
  },

  stop() {
    if (this.timerId) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
  },
};

window.addEventListener("DOMContentLoaded", () => {
  if (EXTERNAL_SOURCE_CONFIG.enabled && EXTERNAL_SOURCE_CONFIG.url) {
    ExternalDataPoller.start();
  }
});
const TABS = [
  { id: "scan",      name: "Scan Check", desc: "ตรวจบาร์โค้ด/ออเดอร์ & ตัดยอด" },
  { id: "data",      name: "Data",       desc: "ประวัติข้อมูล & ตารางหลัก" },
  { id: "reserved",  name: "Reserved",   desc: "เช็กสต็อกจอง/ค้างรับ" },
  { id: "dashboard", name: "Dashboard",  desc: "สรุปภาพรวม & กราฟ/ตัวเลข" }
];

const STAGES = [
  { id: "read",     name: "1. อ่านข้อมูล" },
  { id: "validate", name: "2. ตรวจเงื่อนไข" },
  { id: "process",  name: "3. ประมวลผล" },
  { id: "write",    name: "4. เขียน State" },
  { id: "sync",     name: "5. ซิงก์ผลลัพธ์" }
];

const SAMPLE_PAYLOADS = [
  { tab: "scan",      key: "ORD-1001 / SKU-A1", note: "สแกนรับเข้า" },
  { tab: "scan",      key: "ORD-1001 / SKU-A1", note: "ยิงซ้ำข้อมูลเดิม!" },
  { tab: "reserved",  key: "SKU-A1 (Reserved)", note: "เช็กยอดจอง" },
  { tab: "data",      key: "ROW-BATCH-01",      note: "อัปเดตประวัติ" },
  { tab: "dashboard", key: "SUMMARY-VIEW",      note: "คำนวณยอดรวม" }
];

const state = {
  selectedTab: "all",
  lockEnabled: true,
  lockedBy: null,
  queue: [],
  jobs: [], // เก็บทุก job ตามลำดับการเข้า (#1, #2, ...)
  collisions: [],
  seq: 0,
  sampleIdx: 0
};

const el = {
  tabBar: document.getElementById("tab-bar"),
  activeTabPill: document.getElementById("active-tab-pill"),
  sysStatus: document.getElementById("sys-status"),
  runningNow: document.getElementById("running-now"),
  queueInfo: document.getElementById("queue-info"),
  collisionCount: document.getElementById("collision-count"),
  tabCards: document.getElementById("tab-cards"),
  jobsTbody: document.getElementById("jobs-tbody"),
  pipelineBox: document.getElementById("pipeline-box"),
  collisionBox: document.getElementById("collision-box"),
  logBox: document.getElementById("log-box"),
  btnLock: document.getElementById("btn-toggle-lock")
};

function nowStr() {
  const d = new Date();
  return d.toTimeString().split(" ")[0] + "." + String(d.getMilliseconds()).padStart(3, "0");
}

function log(type, msg) {
  const row = document.createElement("div");
  row.className = `t-${type}`;
  row.textContent = `[${nowStr()}] ${msg}`;
  el.logBox.appendChild(row);
  el.logBox.scrollTop = el.logBox.scrollHeight;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getTabName(tabId) {
  return TABS.find((t) => t.id === tabId)?.name || tabId;
}

function addCollision(job, reason) {
  job.hasCollision = true;
  job.collisionText = reason;
  state.collisions.push({
    time: nowStr(),
    jobId: job.jobId,
    tab: getTabName(job.tab),
    reason
  });
  log("err", `ชนกัน! [${getTabName(job.tab)}] ${job.jobId} (${job.payloadKey}) -> ${reason}`);
}

function renderTabsSection() {
  el.tabCards.innerHTML = "";
  const visibleTabs = state.selectedTab === "all"
    ? TABS
    : TABS.filter((t) => t.id === state.selectedTab);

  visibleTabs.forEach((tab) => {
    const runningInTab = state.jobs.filter((j) => j.tab === tab.id && j.status === "running");
    const queuedInTab = state.jobs.filter((j) => j.tab === tab.id && j.status === "queued");
    const clashInTab = state.jobs.filter((j) => j.tab === tab.id && j.hasCollision);

    const card = document.createElement("div");
    card.className = "tab-card";
    if (clashInTab.length > 0 && runningInTab.length > 0) card.classList.add("collision");
    else if (runningInTab.length > 0) card.classList.add("running");

    const currentJobText = runningInTab.length > 0
      ? runningInTab.map((j) => `${j.jobId} (${j.payloadKey}) @ ${STAGES[j.stageIdx]?.name || "-"}`).join(", ")
      : "ว่าง (ไม่มีงานกำลังรัน)";

    card.innerHTML = `
      <div class="tab-card-title">แท็บ: ${tab.name}</div>
      <div class="muted-note">${tab.desc}</div>
      <div style="margin-top:6px;">กำลังรัน: <strong>${currentJobText}</strong></div>
      <div>รอคิวในแท็บนี้: <strong>${queuedInTab.length}</strong> | ชนสะสม: <strong class="${clashInTab.length ? "err" : "ok"}">${clashInTab.length}</strong></div>
    `;
    el.tabCards.appendChild(card);
  });
}

function renderJobsTable() {
  const rows = state.selectedTab === "all"
    ? state.jobs
    : state.jobs.filter((j) => j.tab === state.selectedTab);

  if (rows.length === 0) {
    el.jobsTbody.innerHTML = `<tr><td colspan="8" class="empty-row">ยังไม่มีข้อมูลในมุมมองนี้</td></tr>`;
    return;
  }

  const now = performance.now();
  el.jobsTbody.innerHTML = rows.map((j) => {
    const duration = j.status === "queued"
      ? 0
      : Math.round((j.endedAt || now) - (j.startedAt || now));

    const badgeClass =
      j.hasCollision && j.status === "running" ? "b-collision" :
      j.status === "running" ? "b-running" :
      j.status === "done" ? "b-done" : "b-queued";

    const statusLabel =
      j.status === "running" ? "กำลังรันอยู่" :
      j.status === "queued" ? "รอคิวอยู่" : "เสร็จแล้ว";

    const stageLabel = j.status === "queued"
      ? "-"
      : (STAGES[j.stageIdx]?.name || "เสร็จสิ้น");

    return `
      <tr>
        <td><strong>#${j.seq}</strong></td>
        <td>${j.jobId}</td>
        <td>${getTabName(j.tab)}</td>
        <td>${j.payloadKey} <span class="muted-note">(${j.note})</span></td>
        <td><span class="badge ${badgeClass}">${statusLabel}</span></td>
        <td>${stageLabel}</td>
        <td>${duration} ms</td>
        <td class="${j.hasCollision ? "err" : "ok"}">${j.hasCollision ? j.collisionText : "ไม่ชน"}</td>
      </tr>
    `;
  }).join("");
}

function renderPipelineAndCollisions() {
  const runningJobs = state.jobs.filter((j) => j.status === "running");

  el.pipelineBox.innerHTML = STAGES.map((st, idx) => {
    const atStage = runningJobs.filter((j) => j.stageIdx === idx);
    const cls = atStage.length > 1 ? "step-chip clash" : atStage.length === 1 ? "step-chip active" : "step-chip";
    const who = atStage.length > 0 ? ` [${atStage.map((x) => x.jobId).join(",")}]` : "";
    return `<div class="${cls}">${st.name}${who}</div>`;
  }).join("");

  if (state.collisions.length === 0) {
    el.collisionBox.innerHTML = `<div class="muted-note">ยังไม่พบการวิ่งชนกัน</div>`;
  } else {
    el.collisionBox.innerHTML = state.collisions.slice().reverse().map((c) => `
      <div class="clash-item">
        [${c.time}] <strong>${c.tab}</strong> • ${c.jobId}: ${c.reason}
      </div>
    `).join("");
  }
}

function renderAll() {
  const runningJobs = state.jobs.filter((j) => j.status === "running");
  const activeClashNow = runningJobs.some((j) => j.hasCollision);

  el.collisionCount.textContent = String(state.collisions.length);
  el.collisionCount.className = "val " + (state.collisions.length > 0 ? "err" : "ok");
  el.btnLock.textContent = `Lock Guard: ${state.lockEnabled ? "ON" : "OFF"}`;
  el.queueInfo.textContent = `${state.lockedBy ? "Lock: " + state.lockedBy : "Unlocked"} • รอคิว: ${state.queue.length}`;

  if (activeClashNow) {
    el.sysStatus.textContent = "COLLISION (กำลังวิ่งชนกัน!)";
    el.sysStatus.className = "val err";
  } else if (runningJobs.length > 0) {
    el.sysStatus.textContent = "RUNNING (กำลังทำงาน)";
    el.sysStatus.className = "val busy";
  } else {
    el.sysStatus.textContent = "IDLE (พร้อมรับงาน)";
    el.sysStatus.className = "val ok";
  }

  el.runningNow.textContent = runningJobs.length > 0
    ? runningJobs.map((j) => `#${j.seq} ${j.jobId} (${getTabName(j.tab)})`).join(", ")
    : "ไม่มี";

  el.activeTabPill.textContent = `มุมมอง: ${state.selectedTab === "all" ? "ทุกแท็บรวม" : "แท็บ " + getTabName(state.selectedTab)}`;

  renderTabsSection();
  renderJobsTable();
  renderPipelineAndCollisions();
}

async function runJob(job) {
  job.status = "running";
  job.startedAt = performance.now();
  log("info", `เริ่มรัน #${job.seq} ${job.jobId} -> แท็บ [${getTabName(job.tab)}] ข้อมูล: ${job.payloadKey}`);
  renderAll();

  for (let i = 0; i < STAGES.length; i++) {
    if (job.status !== "running") return;
    job.stageIdx = i;

    const sameStage = state.jobs.filter((x) => x.status === "running" && x.stageIdx === i && x.jobId !== job.jobId);
    const sameKeyRunning = state.jobs.filter((x) => x.status === "running" && x.payloadKey === job.payloadKey && x.jobId !== job.jobId);

    if (!state.lockEnabled && sameStage.length > 0) {
      addCollision(job, `วิ่งทับขั้น "${STAGES[i].name}" พร้อมกับ ${sameStage.map((x) => x.jobId).join(", ")}`);
    } else if (sameKeyRunning.length > 0) {
      addCollision(job, `ข้อมูล "${job.payloadKey}" กำลังถูกแก้ซ้อนโดย ${sameKeyRunning.map((x) => x.jobId).join(", ")}`);
    }

    renderAll();
    await sleep(280 + Math.floor(Math.random() * 240));
  }

  job.status = "done";
  job.endedAt = performance.now();
  log("ok", `เสร็จสิ้น #${job.seq} ${job.jobId} (${getTabName(job.tab)}) ใช้เวลา ${Math.round(job.endedAt - job.startedAt)} ms`);

  if (state.lockedBy === job.jobId) {
    state.lockedBy = null;
  }

  renderAll();
  pumpQueue();
}

function pumpQueue() {
  if (!state.lockEnabled) {
    while (state.queue.length > 0) {
      const nextJob = state.queue.shift();
      runJob(nextJob);
    }
    return;
  }

  if (!state.lockedBy && state.queue.length > 0) {
    const nextJob = state.queue.shift();
    state.lockedBy = nextJob.jobId;
    runJob(nextJob);
  }
}

function createJob() {
  state.seq += 1;
  const sample = SAMPLE_PAYLOADS[state.sampleIdx % SAMPLE_PAYLOADS.length];
  state.sampleIdx += 1;

  const job = {
    seq: state.seq,
    jobId: `JOB-${String(state.seq).padStart(2, "0")}`,
    tab: sample.tab,
    payloadKey: sample.key,
    note: sample.note,
    status: "queued",
    stageIdx: 0,
    startedAt: null,
    endedAt: null,
    hasCollision: false,
    collisionText: ""
  };

  state.jobs.push(job);
  log("info", `รับข้อมูลลำดับ #${job.seq} (${job.jobId}) สำหรับแท็บ [${getTabName(job.tab)}]: ${job.payloadKey}`);

  if (state.lockEnabled) {
    if (!state.lockedBy) {
      state.lockedBy = job.jobId;
      runJob(job);
    } else {
      state.queue.push(job);
      log("warn", `#${job.seq} ${job.jobId} ถูกจัดเข้าคิว รอ ${state.lockedBy}`);
      renderAll();
    }
  } else {
    const alreadyRunning = state.jobs.filter((x) => x.status === "running");
    if (alreadyRunning.length > 0) {
      addCollision(job, `ยิงเข้ามาแทรกขณะ ${alreadyRunning.map((x) => x.jobId).join(", ")} กำลังรัน (Lock Guard: OFF)`);
    }
    runJob(job);
  }
}

// อัปเดตเวลารันแบบเรียลไทม์เฉพาะตอนที่มีงานกำลังรัน
setInterval(() => {
  if (state.jobs.some((j) => j.status === "running")) {
    renderJobsTable();
  }
}, 100);

el.tabBar.addEventListener("click", (e) => {
  const btn = e.target.closest(".tab-btn");
  if (!btn) return;
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
  btn.classList.add("active");
  state.selectedTab = btn.dataset.tab;
  renderAll();
});

document.getElementById("btn-run-one").addEventListener("click", () => createJob());

document.getElementById("btn-run-burst").addEventListener("click", () => {
  log("warn", "ยิง 4 ข้อมูลติดกันเพื่อดูลำดับก่อน-หลัง และการชนกัน!");
  createJob();
  setTimeout(() => createJob(), 60);
  setTimeout(() => createJob(), 120);
  setTimeout(() => createJob(), 180);
});

document.getElementById("btn-toggle-lock").addEventListener("click", () => {
  state.lockEnabled = !state.lockEnabled;
  log("info", `สลับ Lock Guard เป็น ${state.lockEnabled ? "ON" : "OFF"}`);
  renderAll();
  pumpQueue();
});

document.getElementById("btn-clear").addEventListener("click", () => {
  state.jobs = [];
  state.queue = [];
  state.collisions = [];
  state.lockedBy = null;
  state.seq = 0;
  el.logBox.innerHTML = "";
  log("info", "ล้างข้อมูลและ Log ทั้งหมดแล้ว");
  renderAll();
});

log("info", "พร้อมใช้งาน — เลือกแท็บด้านบนหรือกดรันเพื่อดูสถานะแยกตามแท็บและข้อมูลด้านใน");
renderAll();
