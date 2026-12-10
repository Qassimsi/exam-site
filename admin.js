/* لوحة إدارة الامتحان. كل نص قادم من الطلاب يُعرض كنص فقط (textContent) وليس HTML. */
(() => {
  "use strict";
  const CFG = window.EXAM_CONFIG;
  const XLSX_URL = CFG.XLSX_URL || "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js";
  const AUTH_KEY = "pexam_admin_auth";
  const $ = (id) => document.getElementById(id);
  const ST = { RUNNING: "جارٍ الامتحان", PENDING: "بانتظار التصحيح", GRADED: "مُصحّح", ERROR: "خطأ في التصحيح", SEND_FAIL: "فشل الإرسال للتصحيح", NONE: "لم يُسلّم" };

  let auth = sessionStorage.getItem(AUTH_KEY);
  let S = null;            // last admin_state
  let offset = 0;          // server clock - local clock
  let refreshTimer = null, tickTimer = null, busy = false;

  // ------------------------------------------------------------ helpers
  async function api(action, body = {}) {
    const res = await fetch(CFG.API_URL, { method: "POST", body: JSON.stringify(Object.assign({ action, auth }, body)) });
    const data = await res.json();
    if (!data.ok) {
      if (data.auth) logout("انتهت الجلسة، سجّل الدخول مرة أخرى.");
      throw new Error(data.error || "خطأ");
    }
    return data;
  }

  function el(tag, props = {}, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") e.className = v;
      else if (k === "text") e.textContent = v;
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v);
    }
    children.forEach((c) => c != null && e.append(c));
    return e;
  }

  function toast(text, ms = 3000) {
    const t = $("toast");
    t.textContent = text;
    t.classList.remove("hidden");
    clearTimeout(toast.t);
    toast.t = setTimeout(() => t.classList.add("hidden"), ms);
  }

  const time = (ms) => (ms ? new Date(ms).toLocaleTimeString("ar-IQ", { hour: "2-digit", minute: "2-digit" }) : "");
  const nowS = () => Date.now() + offset;
  const fmtLeft = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0"); };
  const num = (v) => (v === "" || v == null ? "" : String(v));

  // ------------------------------------------------------------ modal
  function modal(title, body, okText, onOk) {
    $("modal-title").textContent = title;
    const b = $("modal-body");
    b.replaceChildren(body);
    $("modal-error").textContent = "";
    $("modal-ok").textContent = okText || "حفظ";
    $("modal-ok").classList.toggle("hidden", !onOk);
    $("modal").classList.remove("hidden");
    $("modal-ok").onclick = async () => {
      $("modal-ok").disabled = true;
      try { await onOk(); closeModal(); } catch (e) { $("modal-error").textContent = e.message; } finally { $("modal-ok").disabled = false; }
    };
  }
  const closeModal = () => $("modal").classList.add("hidden");
  $("modal-cancel").addEventListener("click", closeModal);

  const confirmModal = (title, text, okText, fn) => modal(title, el("p", { text }), okText, fn);

  // ------------------------------------------------------------ login
  async function login() {
    $("login-error").textContent = "";
    const pw = $("password").value;
    if (!pw) { $("login-error").textContent = "اكتب كلمة المرور"; return; }
    $("btn-login").disabled = true;
    try {
      const r = await api("admin_login", { password: pw });
      auth = r.auth;
      sessionStorage.setItem(AUTH_KEY, auth);
      $("password").value = "";
      await enter();
    } catch (e) {
      $("login-error").textContent = e.message;
    } finally {
      $("btn-login").disabled = false;
    }
  }

  function logout(msg) {
    auth = null;
    sessionStorage.removeItem(AUTH_KEY);
    clearInterval(refreshTimer);
    clearInterval(tickTimer);
    $("screen-dash").classList.add("hidden");
    $("screen-login").classList.remove("hidden");
    $("btn-logout").classList.add("hidden");
    $("live").classList.add("hidden");
    $("projector").classList.add("hidden");
    if (msg) $("login-error").textContent = msg;
  }

  async function enter() {
    await refresh();
    $("screen-login").classList.add("hidden");
    $("screen-dash").classList.remove("hidden");
    $("btn-logout").classList.remove("hidden");
    $("live").classList.remove("hidden");
    loadRoster();
    clearInterval(refreshTimer);
    refreshTimer = setInterval(() => { if (!document.hidden && $("modal").classList.contains("hidden")) refresh().catch(() => {}); }, 10000);
    clearInterval(tickTimer);
    tickTimer = setInterval(tick, 1000);
  }

  // ------------------------------------------------------------ state + render
  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      S = await api("admin_state");
      offset = S.now - Date.now();
      render();
    } finally {
      busy = false;
    }
  }

  function render() {
    $("exam-name").textContent = S.exam ? S.exam.title + " — " + S.exam.id : "";
    const alerts = $("alerts");
    alerts.replaceChildren();
    const alert = (cls, text) => alerts.append(el("div", { class: "alert " + cls, text }));
    if (!S.exam) alert("bad", "لم يُنشر الامتحان بعد. في GitHub: exam-grader ← Actions ← publish-exam ← Run workflow.");
    if (!S.settings.github) alert("bad", "GitHub غير مربوط: الدرجات لن تُصحَّح. من الـ Sheet: نظام الامتحان ← ٢) ربط GitHub.");
    if (S.failed_logins > 0) alert("warn", "محاولات دخول فاشلة على هذه اللوحة: " + S.failed_logins + ". إذا لم تكن أنت، فهذا يعني أن أحداً يحاول التخمين.");
    const failed = S.rows.filter((r) => r.status === ST.SEND_FAIL || r.status === ST.ERROR).length;
    if (failed) alert("bad", failed + " تسليم فشل تصحيحه. اضغط «إعادة إرسال غير المصحّحة».");

    // session card
    const open = S.open;
    $("session-open").classList.toggle("hidden", !open);
    $("session-none").classList.toggle("hidden", !!open);
    if (open) {
      $("code").textContent = open.code;
      $("proj-code").textContent = open.code;
      $("session-info").textContent = "بدأت " + time(open.opened) + " — " + open.duration + " دقيقة لكل طالب";
    } else if (document.activeElement !== $("duration")) {
      $("duration").value = S.settings.duration;
    }
    $("proj-url").textContent = new URL("./", location.href).href;

    // marks headers
    if (S.marks) {
      $("h-exec").textContent = "التنفيذ /" + S.marks.exec;
      $("h-q").textContent = "السؤال /" + S.marks.q;
      $("h-mod").textContent = "التعديل /" + S.marks.mod;
    }

    // filters
    fillSelect($("f-session"), [["", "كل الجلسات"]].concat(S.sessions.slice().reverse().map((s) => [s.code, s.code + (s.status === "مفتوحة" ? " (مفتوحة)" : "")])));
    const sections = [...new Set(S.rows.map((r) => r.section))].sort();
    fillSelect($("f-section"), [["", "كل الشعب"]].concat(sections.map((s) => [s, "الشعبة " + s])));

    renderStats();
    renderTable();
  }

  function fillSelect(sel, options) {
    const cur = sel.value;
    const sig = JSON.stringify(options);
    if (sel.dataset.sig === sig) return;
    sel.dataset.sig = sig;
    sel.replaceChildren(...options.map(([v, t]) => new Option(t, v)));
    if (options.some(([v]) => v === cur)) sel.value = cur;
  }

  function filtered() {
    const fs = $("f-session").value, fsec = $("f-section").value, q = $("f-search").value.trim();
    return S.rows.filter((r) => (!fs || r.session === fs) && (!fsec || r.section === fsec) && (!q || String(r.name).includes(q)))
      .sort((a, b) => String(a.section).localeCompare(String(b.section)) || String(a.name).localeCompare(String(b.name), "ar"));
  }

  function renderStats() {
    const rows = $("f-session").value ? S.rows.filter((r) => r.session === $("f-session").value) : S.rows;
    const count = (st) => rows.filter((r) => r.status === st).length;
    const graded = rows.filter((r) => r.status === ST.GRADED && r.total !== "");
    const avg = graded.length ? (graded.reduce((a, r) => a + Number(r.total), 0) / graded.length).toFixed(1) : "—";
    const items = [["دخلوا", rows.length], ["يمتحنون الآن", count(ST.RUNNING)], ["بانتظار التصحيح", count(ST.PENDING)],
      ["مُصحّح", count(ST.GRADED)], ["فشل / لم يسلّم", count(ST.SEND_FAIL) + count(ST.ERROR) + count(ST.NONE)], ["المعدل /10", avg]];
    $("stats").replaceChildren(...items.map(([t, v]) => el("div", { class: "stat" }, el("b", { text: String(v) }), el("span", { text: t }))));
    $("proj-info").textContent = "دخل " + rows.length + " — يمتحن الآن " + count(ST.RUNNING) + " — سلّم " + (rows.length - count(ST.RUNNING));
  }

  function pill(status) {
    const cls = status === ST.RUNNING ? "running" : status === ST.PENDING ? "pending" : status === ST.GRADED ? "graded"
      : status === ST.NONE ? "none" : "bad";
    return el("span", { class: "pill " + cls, text: status });
  }

  function renderTable() {
    const rows = filtered();
    const tb = document.querySelector("#results tbody");
    $("empty").classList.toggle("hidden", rows.length > 0);
    tb.replaceChildren(...rows.map((r, i) => {
      const running = r.status === ST.RUNNING;
      const flagged = /⚠/.test(r.notes || "");
      const acts = el("td", { class: "acts" });
      acts.append(el("button", { class: "btn tiny", text: "الكود", onclick: () => viewCode(r) }));
      acts.append(el("button", { class: "btn tiny", text: "تعديل", onclick: () => editScore(r) }));
      if (running) {
        acts.append(el("button", { class: "btn tiny", text: "استئناف", title: "السماح بالدخول من جهاز آخر", onclick: () => allowResume(r) }));
        acts.append(el("button", { class: "btn tiny", text: "+وقت", onclick: () => extend(r) }));
      } else {
        acts.append(el("button", { class: "btn tiny", text: "إعادة تصحيح", onclick: () => regrade(r) }));
      }
      acts.append(el("button", { class: "btn tiny danger", text: "حذف", onclick: () => del(r) }));
      return el("tr", { "data-id": r.id },
        el("td", { class: "n", text: String(i + 1) }),
        el("td", { text: r.name }),
        el("td", { class: "n", text: r.section }),
        el("td", { class: "n", text: r.variant }),
        el("td", {}, pill(r.status), r.resume === "نعم" ? el("div", { class: "muted", text: "مسموح بالاستئناف" }) : null),
        el("td", { class: "n", text: time(r.start) }),
        el("td", { class: "n left", "data-deadline": running ? String(r.deadline) : "", text: running ? fmtLeft(r.deadline - nowS()) : time(r.submitted) }),
        el("td", { class: "n", text: num(r.exec) }),
        el("td", { class: "n", text: num(r.q) }),
        el("td", { class: "n", text: num(r.mod) }),
        el("td", { class: "n total", text: num(r.total) }),
        el("td", { class: "notes" + (flagged ? " flag" : ""), text: r.notes || "" }),
        acts);
    }));
  }

  function tick() {
    document.querySelectorAll("td[data-deadline]").forEach((td) => {
      if (td.dataset.deadline) td.textContent = fmtLeft(Number(td.dataset.deadline) - nowS());
    });
  }

  // ------------------------------------------------------------ actions
  async function act(fn, okMsg) {
    try { await fn(); if (okMsg) toast(okMsg); await refresh(); } catch (e) { toast("⚠ " + e.message, 5000); }
  }

  function openSession() {
    const d = Number($("duration").value);
    if (!(d >= 1 && d <= 300)) { toast("⚠ اكتب مدة بين 1 و 300 دقيقة"); return; }
    confirmModal("بدء امتحان جديد", "سيُفتح امتحان جديد بمدة " + d + " دقيقة لكل طالب، وأي جلسة مفتوحة ستُغلق. هل تريد البدء؟", "ابدأ",
      async () => { const r = await api("admin_open", { duration: d }); toast("بدأ الامتحان. الكود: " + r.session.code); await refresh(); showProjector(); });
  }

  function closeSession() {
    confirmModal("إنهاء الامتحان", "لن يستطيع أي طالب جديد الدخول. من بدأ يكمل وقته، ثم يُصحَّح تلقائياً. هل تريد الإنهاء؟", "إنهاء",
      async () => { await api("admin_close"); toast("انتهى الامتحان"); $("projector").classList.add("hidden"); await refresh(); });
  }

  function showProjector() {
    if (!S || !S.open) return;
    $("projector").classList.remove("hidden");
    if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
  }
  function hideProjector() {
    $("projector").classList.add("hidden");
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }

  function viewCode(r) {
    const body = el("div", {}, el("p", { class: "muted", text: "جاري التحميل…" }));
    modal("كود الطالب: " + r.name, body);
    api("admin_submission", { id: r.id }).then((d) => {
      body.replaceChildren(
        el("p", { class: "muted", text: (d.final ? "النسخة المسلّمة" : "آخر نسخة محفوظة (لم يسلّم بعد)") + " — رقم الكود " + d.variant + " — إجابة السؤال: " + (d.answers.length ? d.answers.map((a) => (a == null ? "—" : "الخيار " + (a + 1))).join("، ") : "—") }),
        el("h3", { text: "التنفيذ" }), el("pre", { dir: "ltr", text: d.exec_code || "(فارغ)" }),
        el("h3", { text: "التعديل" }), el("pre", { dir: "ltr", text: d.mod_code || "(فارغ)" }));
    }).catch((e) => body.replaceChildren(el("p", { class: "error", text: e.message })));
  }

  function editScore(r) {
    const m = S.marks || { exec: 4, q: 3, mod: 3 };
    const field = (label, key, max) => {
      const input = el("input", { type: "number", min: "0", max: String(max), step: "0.25", dir: "ltr", value: r[key] === "" ? "0" : String(r[key]) });
      input.dataset.key = key;
      return el("label", {}, label + " (من " + max + ")", input);
    };
    const note = el("input", { placeholder: "سبب التعديل (اختياري)", maxlength: "200" });
    const body = el("div", {}, el("p", { class: "muted", text: r.name + " — الشعبة " + r.section }),
      el("div", { class: "score-row" }, field("التنفيذ", "exec", m.exec), field("السؤال", "q", m.q), field("التعديل", "mod", m.mod)),
      el("label", {}, "ملاحظة", note));
    modal("تعديل الدرجة", body, "حفظ الدرجة", async () => {
      const v = {};
      body.querySelectorAll("input[data-key]").forEach((i) => { v[i.dataset.key] = Number(i.value); });
      const res = await api("admin_update", Object.assign({ id: r.id, note: note.value }, v));
      toast("حُفظت الدرجة: " + res.total + " من 10");
      await refresh();
    });
  }

  const allowResume = (r) => confirmModal("السماح بالاستئناف", "سيستطيع «" + r.name + "» الدخول من جهاز آخر مرة واحدة ويكمل من آخر نسخة محفوظة. وقته مستمر.", "سماح",
    async () => { await api("admin_resume", { id: r.id }); toast("مسموح. يدخل الطالب بنفس الاسم من أي جهاز."); await refresh(); });

  function extend(r) {
    const input = el("input", { type: "number", min: "1", max: "120", value: "5", dir: "ltr", class: "num" });
    modal("تمديد الوقت", el("label", {}, "عدد الدقائق الإضافية لـ «" + r.name + "»", input), "تمديد",
      async () => { await api("admin_extend", { id: r.id, minutes: Number(input.value) }); toast("مُدّد الوقت. يظهر عند الطالب بعد تحديث صفحته."); await refresh(); });
  }

  const regrade = (r) => act(() => api("admin_regrade", { id: r.id }), "أُرسل للتصحيح من جديد");

  const del = (r) => confirmModal("حذف", "سيُحذف «" + r.name + "» ودرجته نهائياً، ويستطيع الدخول للامتحان من جديد. لا يمكن التراجع.", "حذف نهائي",
    async () => { await api("admin_delete", { id: r.id }); toast("حُذف"); await refresh(); });

  function regradeAll() {
    const targets = filtered().filter((r) => r.status !== ST.RUNNING && !/عدّلها الأستاذ/.test(r.notes || ""));
    const skipped = filtered().filter((r) => /عدّلها الأستاذ/.test(r.notes || "")).length;
    if (!targets.length) { toast("لا يوجد تسليمات لإعادة تصحيحها في العرض الحالي"); return; }
    confirmModal("إعادة تصحيح الكل",
      "سيُعاد تصحيح " + targets.length + " تسليم (حسب الفلاتر الحالية) بأحدث نسخة من المصحح، وتُستبدل درجاتهم الحالية." +
      (skipped ? " الطلاب الذين عدّلت درجاتهم يدوياً (" + skipped + ") لن يتغيروا." : "") +
      " تظهر الدرجات الجديدة خلال دقائق.", "إعادة التصحيح",
      async () => {
        let sent = 0, failed = 0;
        for (const r of targets) {
          try { await api("admin_regrade", { id: r.id }); sent++; } catch (e) { failed++; }
          toast("جاري الإرسال… " + (sent + failed) + " من " + targets.length, 60000);
        }
        toast("أُرسل " + sent + " تسليم للتصحيح" + (failed ? "، وتعذّر " + failed + " (بدون تسليم محفوظ)" : ""), 6000);
        await refresh();
      });
  }

  // ------------------------------------------------------------ roster
  async function loadRoster() {
    try {
      const r = await api("admin_roster_get");
      $("roster").value = r.text;
      $("roster-count").textContent = r.count ? "(" + r.count + " طالب)" : "(فارغة: الطالب يكتب اسمه)";
    } catch (e) { /* shown elsewhere */ }
  }
  async function saveRoster() {
    $("roster-msg").className = "msg";
    $("roster-msg").textContent = "جاري الحفظ…";
    try {
      const r = await api("admin_roster_set", { text: $("roster").value });
      $("roster-msg").className = "msg ok";
      $("roster-msg").textContent = "حُفظت: " + r.total + " طالب (" + Object.entries(r.sections).map(([k, v]) => k + ": " + v).join("، ") + ")";
      loadRoster();
    } catch (e) {
      $("roster-msg").className = "msg bad";
      $("roster-msg").textContent = e.message;
    }
  }

  // ------------------------------------------------------------ Excel (built in the browser)
  function loadXlsx() {
    if (window.XLSX) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = XLSX_URL;
      s.onload = resolve;
      s.onerror = () => reject(new Error("تعذر تحميل مكتبة Excel. تحقق من الإنترنت."));
      document.head.append(s);
    });
  }

  async function downloadExcel() {
    try {
      await refresh();
      await loadXlsx();
      const m = S.marks || { exec: 4, q: 3, mod: 3 };
      const head = ["ت", "الاسم", "الشعبة", "رقم الكود", "التنفيذ /" + m.exec, "السؤال /" + m.q, "التعديل /" + m.mod, "المجموع /10", "الحالة", "الجلسة", "وقت البدء", "وقت التسليم", "ملاحظات"];
      const toRow = (r, i) => [i + 1, String(r.name), String(r.section), Number(r.variant) || r.variant,
        r.exec === "" ? "" : Number(r.exec), r.q === "" ? "" : Number(r.q), r.mod === "" ? "" : Number(r.mod),
        r.total === "" ? "" : Number(r.total), r.status, String(r.session), time(r.start), time(r.submitted), String(r.notes || "")];
      const rows = filtered();
      const wb = XLSX.utils.book_new();
      wb.Workbook = { Views: [{ RTL: true }] };
      const addSheet = (name, list) => {
        const ws = XLSX.utils.aoa_to_sheet([head].concat(list.map(toRow)));
        ws["!cols"] = [{ wch: 4 }, { wch: 30 }, { wch: 7 }, { wch: 9 }, { wch: 9 }, { wch: 9 }, { wch: 9 }, { wch: 11 }, { wch: 16 }, { wch: 10 }, { wch: 10 }, { wch: 11 }, { wch: 50 }];
        XLSX.utils.book_append_sheet(wb, ws, name);
      };
      addSheet("كل الشعب", rows);
      [...new Set(rows.map((r) => r.section))].sort().forEach((sec) => addSheet("الشعبة " + sec, rows.filter((r) => r.section === sec)));
      const d = new Date(nowS());
      XLSX.writeFile(wb, "نتائج-الامتحان-العملي-" + d.toISOString().slice(0, 10) + ".xlsx");
      toast("تم تنزيل ملف Excel (" + rows.length + " طالب)");
    } catch (e) {
      toast("⚠ " + e.message, 5000);
    }
  }

  // ------------------------------------------------------------ boot
  $("btn-login").addEventListener("click", login);
  $("password").addEventListener("keydown", (e) => { if (e.key === "Enter") login(); });
  $("btn-logout").addEventListener("click", () => logout());
  $("btn-open").addEventListener("click", openSession);
  $("btn-close").addEventListener("click", closeSession);
  $("btn-projector").addEventListener("click", showProjector);
  $("proj-close").addEventListener("click", hideProjector);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { hideProjector(); closeModal(); } });
  $("btn-excel").addEventListener("click", downloadExcel);
  $("btn-drive").addEventListener("click", () => act(async () => { const r = await api("admin_export_drive"); window.open(r.url, "_blank", "noopener"); }, "حُفظت نسخة في Drive"));
  $("btn-retry").addEventListener("click", () => act(async () => { const r = await api("admin_retry_all"); toast("أُعيد إرسال " + r.sent + " تسليم"); }));
  $("btn-roster").addEventListener("click", saveRoster);
  $("btn-regrade-all").addEventListener("click", regradeAll);
  ["f-session", "f-section"].forEach((id) => $(id).addEventListener("change", () => { renderStats(); renderTable(); }));
  $("f-search").addEventListener("input", renderTable);

  if (auth) enter().catch(() => logout());
})();
