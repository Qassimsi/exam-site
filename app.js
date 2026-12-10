/* صفحة الامتحان العملي — كل التصحيح الرسمي يتم على السيرفر، وهذه الصفحة تتحقق فقط لتقرر الانتقال. */
(() => {
  "use strict";
  const CFG = window.EXAM_CONFIG;
  const STORE = "pexam_state_v1";
  const $ = (id) => document.getElementById(id);

  let S = null;                // exam state (persisted to localStorage)
  let roster = null;
  let offsetMs = 0;            // server clock - local clock
  let timerId = null, saveId = null, submitting = false;
  const editors = {};

  // ------------------------------------------------------------ Python worker
  let worker = null, pyReady = null, runSeq = 0;
  const pending = new Map();

  function startWorker() {
    worker = new Worker("worker.js");
    pyReady = new Promise((resolve, reject) => {
      worker.onmessage = (e) => {
        const m = e.data;
        if (m.type === "ready") resolve();
        else if (m.type === "init_error") reject(new Error(m.err));
        else if (m.type === "result" && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
      };
    });
    worker.postMessage({ type: "init", base: CFG.PYODIDE_URL });
    pyReady.then(() => setPyStatus("بيئة Python جاهزة ✔", "ready"))
      .catch(() => setPyStatus("تعذر تحميل بيئة Python. تأكد من الإنترنت ثم حدّث الصفحة.", "fail"));
  }

  function setPyStatus(text, cls) {
    const el = $("py-status");
    el.textContent = text;
    el.className = "py-status " + (cls || "");
  }

  async function runPython(code, stdin) {
    await pyReady;
    const id = ++runSeq;
    return new Promise((resolve) => {
      const t = setTimeout(() => {           // infinite loop: kill and restart the worker
        pending.delete(id);
        worker.terminate();
        startWorker();
        resolve({ out: "", err: "انتهى وقت التشغيل (" + CFG.RUN_TIMEOUT_MS / 1000 + " ثوانٍ). هل توجد حلقة لا تنتهي؟", timeout: true });
      }, CFG.RUN_TIMEOUT_MS);
      pending.set(id, (m) => { clearTimeout(t); resolve(m); });
      worker.postMessage({ type: "run", id, code, stdin });
    });
  }

  // ------------------------------------------------------------ helpers
  function normalize(t) {
    const lines = String(t).replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").map((l) => l.replace(/\s+$/, ""));
    while (lines.length && lines[lines.length - 1] === "") lines.pop();
    return lines.join("\n");
  }

  async function sha256(text) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  async function api(action, body, tries = 4) {
    let lastErr;
    for (let i = 0; i < tries; i++) {
      try {
        const res = await fetch(CFG.API_URL, { method: "POST", body: JSON.stringify(Object.assign({ action }, body)) });
        const data = await res.json();
        if (!data.ok) { const e = new Error(data.error || "خطأ غير معروف"); e.server = true; throw e; }
        return data;
      } catch (e) {
        if (e.server) throw e;               // a real answer from the server: don't retry
        lastErr = e;
        await new Promise((r) => setTimeout(r, 1500 * Math.pow(2, i)));
      }
    }
    throw new Error("تعذر الاتصال بالسيرفر. تحقق من الإنترنت وحاول مرة أخرى.");
  }

  const persist = () => { if (S) localStorage.setItem(STORE, JSON.stringify(S)); };
  const show = (id) => ["screen-start", "screen-exam", "screen-done"].forEach((x) => $(x).classList.toggle("hidden", x !== id));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function confirmBox(text) {
    return new Promise((resolve) => {
      $("confirm-text").textContent = text;
      $("confirm").classList.remove("hidden");
      const done = (v) => { $("confirm").classList.add("hidden"); $("confirm-yes").onclick = $("confirm-no").onclick = null; resolve(v); };
      $("confirm-yes").onclick = () => done(true);
      $("confirm-no").onclick = () => done(false);
    });
  }

  // ------------------------------------------------------------ code editor
  function makeEditor(container, key, initial) {
    container.appendChild($("tpl-editor").content.cloneNode(true));
    const ta = container.querySelector("textarea.code");
    const gutter = container.querySelector(".gutter");
    const stdin = container.querySelector("textarea.stdin");
    const out = container.querySelector(".output");
    const runBtn = container.querySelector(".run");
    ta.value = initial || "";

    const refreshGutter = () => {
      const n = ta.value.split("\n").length;
      gutter.textContent = Array.from({ length: n }, (_, i) => i + 1).join("\n");
      gutter.scrollTop = ta.scrollTop;
    };
    const changed = () => { refreshGutter(); S[key] = ta.value; persist(); };
    ta.addEventListener("input", changed);
    ta.addEventListener("scroll", () => { gutter.scrollTop = ta.scrollTop; });

    ta.addEventListener("keydown", (e) => {
      const { selectionStart: s, selectionEnd: en, value: v } = ta;
      if (e.key === "Tab") {
        e.preventDefault();
        const lineStart = v.lastIndexOf("\n", s - 1) + 1;
        if (e.shiftKey) {
          const rm = v.slice(lineStart, lineStart + 4).match(/^ {1,4}/);
          if (rm) { ta.setRangeText("", lineStart, lineStart + rm[0].length, "end"); ta.selectionStart = ta.selectionEnd = Math.max(lineStart, s - rm[0].length); }
        } else {
          ta.setRangeText("    ", s, en, "end");
        }
        changed();
      }
      // Enter just adds a new line: students type the indentation exactly as shown in the
      // given code. (Auto-indent doubled the spaces they typed and left `else:` indented.)
    });

    // No pasting/dropping code into the editors (counted and reported to the teacher).
    const block = (e) => {
      e.preventDefault();
      S.client.paste_blocked = (S.client.paste_blocked || 0) + 1;
      persist();
      flashWarn("اللصق غير مسموح في الامتحان. اكتب الكود بنفسك.");
    };
    ta.addEventListener("paste", block);
    ta.addEventListener("drop", block);
    stdin.addEventListener("drop", (e) => e.preventDefault());

    runBtn.addEventListener("click", async () => {
      runBtn.disabled = true;
      out.textContent = "جاري التشغيل…";
      const stdinText = stdin.value ? stdin.value.replace(/\r/g, "") + (stdin.value.endsWith("\n") ? "" : "\n") : "";
      const r = await runPython(ta.value, stdinText);
      if (r.err && r.err.includes("EOFError")) {
        r.err = "⚠ الكود يطلب مدخلاً بـ input() لكن مربع «المدخلات» " + (stdinText ? "فيه أسطر أقل من المطلوب" : "فارغ") +
          ".\nاكتب المدخلات في المربع تحت المحرر، كل مدخل في سطر، ثم اضغط ▶ تشغيل مرة أخرى." +
          "\n(زر «تحقق» لا يحتاج هذا المربع، فهو يستخدم مدخلاته الخاصة.)";
        stdin.focus();
      }
      out.innerHTML = esc(r.out) + (r.err ? '<span class="err">' + (r.out ? "\n" : "") + esc(r.err) + "</span>" : "");
      if (!r.out && !r.err) out.textContent = "(لا يوجد ناتج)";
      runBtn.disabled = false;
    });

    refreshGutter();
    editors[key] = { ta, stdin, out };
  }

  // ------------------------------------------------------------ warnings (leaving the page)
  let warnTimer = null;
  function flashWarn(text) {
    const b = $("warn-banner");
    b.textContent = text;
    b.classList.remove("hidden");
    clearTimeout(warnTimer);
    warnTimer = setTimeout(() => b.classList.add("hidden"), 6000);
  }
  let lastBlur = 0;
  window.addEventListener("blur", () => {
    if (!S || S.stage === "done" || submitting) return;
    if (Date.now() - lastBlur < 1000) return;
    lastBlur = Date.now();
    S.client.tab_switches = (S.client.tab_switches || 0) + 1;
    persist();
    flashWarn("تم تسجيل خروجك من صفحة الامتحان (" + S.client.tab_switches + " مرة). يظهر ذلك للأستاذ.");
  });
  window.addEventListener("beforeunload", (e) => {
    if (S && S.stage !== "done") { e.preventDefault(); e.returnValue = ""; }
  });

  // ------------------------------------------------------------ start flow
  async function onSession() {
    $("start-error").textContent = "";
    const code = $("session").value.trim().toUpperCase();
    if (!code) { $("start-error").textContent = "اكتب كود الجلسة الظاهر على الشاشة"; return; }
    $("btn-session").disabled = true;
    try {
      roster = await api("roster", { session: code });
      roster.session = code;
      $("exam-title").textContent = roster.exam_title;
      const sec = $("section");
      sec.innerHTML = "";
      const sections = roster.free ? ["E", "F", "G", "H"] : Object.keys(roster.sections).sort();
      sec.appendChild(new Option("اختر الشعبة", ""));
      sections.forEach((s) => sec.appendChild(new Option(s, s)));
      $("name-select").classList.toggle("hidden", roster.free);
      $("name-text").classList.toggle("hidden", !roster.free);
      fillNames();
      $("step-session").classList.add("hidden");
      $("step-name").classList.remove("hidden");
    } catch (e) {
      $("start-error").textContent = e.message;
    } finally {
      $("btn-session").disabled = false;
    }
  }

  function fillNames() {
    if (!roster || roster.free) return;
    const ns = $("name-select");
    ns.innerHTML = "";
    ns.appendChild(new Option("اختر اسمك", ""));
    (roster.sections[$("section").value] || []).forEach((n) => ns.appendChild(new Option(n, n)));
  }

  async function onStart() {
    $("start-error").textContent = "";
    const section = $("section").value;
    const name = roster.free ? $("name-text").value.trim().replace(/\s+/g, " ") : $("name-select").value;
    if (!section) { $("start-error").textContent = "اختر الشعبة"; return; }
    if (!name) { $("start-error").textContent = roster.free ? "اكتب اسمك الرباعي" : "اختر اسمك من القائمة"; return; }
    if (roster.free && name.split(" ").length < 4) { $("start-error").textContent = "اكتب الاسم الرباعي كاملاً"; return; }
    if (!(await confirmBox("سيبدأ الامتحان باسم: " + name + " — الشعبة " + section + ". هل أنت متأكد؟"))) return;
    $("btn-start").disabled = true;
    try {
      const r = await api("start", { session: roster.session, section, name });
      beginExam(r, roster.session, null);
    } catch (e) {
      $("start-error").textContent = e.message;
    } finally {
      $("btn-start").disabled = false;
    }
  }

  async function onResume() {
    const saved = JSON.parse(localStorage.getItem(STORE));
    $("btn-resume").disabled = true;
    try {
      const r = await api("start", { session: saved.session, section: saved.section, name: saved.name, resume_token: saved.token });
      beginExam(r, saved.session, saved);
    } catch (e) {
      $("start-error").textContent = e.message;
      if (/تسليم|انتهى/.test(e.message)) { localStorage.removeItem(STORE); $("resume-box").classList.add("hidden"); }
    } finally {
      $("btn-resume").disabled = false;
    }
  }

  function beginExam(r, session, local) {
    offsetMs = r.server_now_ms - Date.now();
    const fresh = {
      token: r.token, session, section: r.section, name: r.name, salt: r.salt, skipAfter: r.skip_after || 3,
      variant: r.variant, deadline: r.deadline_ms, title: r.exam_title, stage: "exec",
      exec_code: "", mod_code: r.variant.modification.starter, answers: [], execFails: 0, modFails: 0,
      client: { exec_passed: false, mod_passed: false, exec_skipped: false, mod_skipped: false, tab_switches: 0, paste_blocked: 0, auto_submitted: false },
    };
    const d = r.draft;
    if (local && local.token === r.token) {
      S = Object.assign(fresh, local, { variant: r.variant, deadline: r.deadline_ms, salt: r.salt });
    } else if (d) {                         // resumed on another computer: use the server copy
      const stages = ["exec", "question", "mod"];
      S = Object.assign(fresh, { exec_code: d.exec_code || "", mod_code: d.mod_code || fresh.mod_code,
        answers: d.answers || [], stage: stages[Math.min(d.stage || 0, 2)], client: Object.assign(fresh.client, d.client || {}) });
    } else {
      S = fresh;
    }
    persist();
    renderExam();
  }

  // ------------------------------------------------------------ exam screens
  function renderExam() {
    show("screen-exam");
    $("exam-title").textContent = S.title;
    $("who").textContent = S.name + " — الشعبة " + S.section;
    const v = S.variant;
    $("exec-marks").textContent = "(" + v.execution.marks + " درجات)";
    $("exec-instructions").textContent = v.execution.instructions;
    $("exec-given").textContent = v.execution.code;
    $("q-marks").textContent = "(" + v.question.items.reduce((a, b) => a + b.marks, 0) + " درجات)";
    $("mod-marks").textContent = "(" + v.modification.marks + " درجات)";
    $("mod-instructions").textContent = v.modification.instructions;

    if (!editors.exec_code) makeEditor($("exec-editor"), "exec_code", S.exec_code);
    if (!editors.mod_code) makeEditor($("mod-editor"), "mod_code", S.mod_code);

    const box = $("q-items");
    box.innerHTML = "";
    v.question.items.forEach((it, i) => {
      const div = document.createElement("div");
      div.className = "q-item";
      div.innerHTML = "<p>" + esc(it.text) + "</p>" + it.options.map((o, j) =>
        '<label class="opt"><input type="radio" name="q' + i + '" value="' + j + '"' + (S.answers[i] === j ? " checked" : "") + "><span>" + esc(o) + "</span></label>").join("");
      div.addEventListener("change", (e) => { S.answers[i] = Number(e.target.value); $("q-error").textContent = ""; persist(); });
      box.appendChild(div);
    });

    ["exec-given"].forEach((id) => {
      const el = $(id);
      ["copy", "cut", "contextmenu", "dragstart"].forEach((ev) => el.addEventListener(ev, (e) => e.preventDefault()));
    });

    setStage(S.stage);
    startTimer();
    clearInterval(saveId);
    saveId = setInterval(saveToServer, CFG.SERVER_SAVE_EVERY_MS);
  }

  function setStage(stage) {
    S.stage = stage;
    persist();
    ["exec", "question", "mod"].forEach((s, i, all) => {
      $("stage-" + s).classList.toggle("hidden", s !== stage);
      const li = document.querySelector('[data-step="' + s + '"]');
      li.classList.toggle("active", s === stage);
      li.classList.toggle("done", all.indexOf(s) < all.indexOf(stage));
    });
    $("exec-skip").classList.toggle("hidden", S.execFails < S.skipAfter);
    $("mod-skip").classList.toggle("hidden", S.modFails < S.skipAfter);
    window.scrollTo(0, 0);
  }

  async function runChecks(code, checks) {
    let passed = 0;
    for (const c of checks) {
      const r = await runPython(code, c.input);
      if (!r.timeout && (await sha256(S.salt + "\n" + normalize(r.out))) === c.hash) passed++;
    }
    return passed;
  }

  async function onCheck(kind) {
    const isExec = kind === "exec";
    const btn = $(kind + "-check"), msg = $(kind + "-msg");
    const code = S[kind === "exec" ? "exec_code" : "mod_code"];
    const checks = (isExec ? S.variant.execution : S.variant.modification).checks;
    if (!code.trim()) { msg.className = "msg bad"; msg.textContent = "اكتب الكود أولاً"; return; }
    btn.disabled = true;
    msg.className = "msg"; msg.textContent = "جاري التحقق…";
    const passed = await runChecks(code, checks);
    btn.disabled = false;
    if (passed === checks.length) {
      msg.className = "msg ok"; msg.textContent = "صحيح ✔";
      if (isExec) {
        S.client.exec_passed = true;
        setStage("question");
        saveToServer();
      } else {
        S.client.mod_passed = true;
        persist();
        submitExam(false);
      }
      return;
    }
    if (isExec) S.execFails++; else S.modFails++;
    persist();
    msg.className = "msg bad";
    msg.textContent = "الناتج غير مطابق للمطلوب (" + (checks.length - passed) + " من " + checks.length + " حالات). راجع الكود وحاول مرة أخرى.";
    setStage(S.stage);
  }

  async function onSkip(kind) {
    const text = kind === "exec"
      ? "ستنتقل للسؤال الثاني ولن تستطيع الرجوع. سيُصحَّح الكود الذي كتبته كما هو. هل أنت متأكد؟"
      : "سيُسلَّم الامتحان الآن ويُصحَّح التعديل كما هو. هل أنت متأكد؟";
    if (!(await confirmBox(text))) return;
    if (kind === "exec") { S.client.exec_skipped = true; setStage("question"); saveToServer(); }
    else { S.client.mod_skipped = true; submitExam(false); }
  }

  function onQuestionNext() {
    const n = S.variant.question.items.length;
    for (let i = 0; i < n; i++) {
      if (typeof S.answers[i] !== "number") { $("q-error").textContent = "اختر إجابة لكل سؤال قبل الانتقال"; return; }
    }
    setStage("mod");
    saveToServer();
  }

  // ------------------------------------------------------------ saving / submitting
  function answerPayload() {
    const stages = { exec: 0, question: 1, mod: 2, done: 3 };
    return { exec_code: S.exec_code, mod_code: S.mod_code, answers: S.answers, stage: stages[S.stage] || 0, client: S.client };
  }

  async function saveToServer() {
    if (!S || S.stage === "done") return;
    try { await api("save", { token: S.token, draft: answerPayload() }, 1); } catch (e) { /* next save will retry */ }
  }

  async function submitExam(auto) {
    if (submitting) return;
    submitting = true;
    if (auto) S.client.auto_submitted = true;
    const final = answerPayload();
    $("sending").classList.remove("hidden");
    $("sending-text").textContent = auto ? "انتهى الوقت. جاري تسليم الامتحان تلقائياً…" : "جاري تسليم الامتحان…";
    for (let attempt = 1; ; attempt++) {
      try {
        await api("submit", { token: S.token, final });
        break;
      } catch (e) {
        if (e.server) break;                 // server already decided (e.g. submitted before)
        $("sending-text").textContent = "تعذر الإرسال. لا تغلق الصفحة، جاري إعادة المحاولة… (" + attempt + ")";
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
    clearInterval(timerId);
    clearInterval(saveId);
    S.stage = "done";
    localStorage.removeItem(STORE);
    $("sending").classList.add("hidden");
    $("timer").classList.add("hidden");
    $("done-text").textContent = S.name + "، تم استلام امتحانك وسيُصحَّح تلقائياً. يمكنك مغادرة القاعة بهدوء.";
    show("screen-done");
  }

  function startTimer() {
    const el = $("timer");
    el.classList.remove("hidden");
    clearInterval(timerId);
    const tick = () => {
      const left = S.deadline - (Date.now() + offsetMs);
      if (left <= 0) { el.textContent = "00:00"; clearInterval(timerId); submitExam(true); return; }
      const m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000);
      el.textContent = String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
      el.classList.toggle("low", left < 5 * 60000);
    };
    tick();
    timerId = setInterval(tick, 1000);
  }

  // ------------------------------------------------------------ boot
  function boot() {
    $("btn-session").addEventListener("click", onSession);
    $("session").addEventListener("keydown", (e) => { if (e.key === "Enter") onSession(); });
    $("section").addEventListener("change", fillNames);
    $("btn-start").addEventListener("click", onStart);
    $("btn-resume").addEventListener("click", onResume);
    $("exec-check").addEventListener("click", () => onCheck("exec"));
    $("mod-check").addEventListener("click", () => onCheck("mod"));
    $("exec-skip").addEventListener("click", () => onSkip("exec"));
    $("mod-skip").addEventListener("click", () => onSkip("mod"));
    $("q-next").addEventListener("click", onQuestionNext);
    try {
      const saved = JSON.parse(localStorage.getItem(STORE) || "null");
      if (saved && saved.token && saved.stage !== "done") $("resume-box").classList.remove("hidden");
    } catch (e) { localStorage.removeItem(STORE); }
    startWorker();
  }

  boot();
})();
