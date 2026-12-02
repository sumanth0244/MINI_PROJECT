const key = GAME_KEY, $ = id => document.getElementById(id), pid = sessionStorage.getItem("mindcarePatient");
let data, selected = [], attempts = 0, correct = 0, total = 1, started = 0, answered = false;

async function post(url, obj) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj) });
  const d = await r.json();
  if (!r.ok) throw Error(d.error);
  return d;
}

function tile(x) {
  return `<button class="tile" data-id="${x.id}"><span class="emoji">${x.emoji}</span>${x.label}</button>`;
}

function listen(container, fn) {
  $(container).addEventListener("click", e => {
    const b = e.target.closest("button[data-id]");
    if (b) {
      VoiceGuide.markAnswering();
      fn(b);
    }
  });
}

function applyTranslationsAndVoice(speakNow = true) {
  const tr = VoiceGuide.t();
  const gInfo = (tr.games && tr.games[key]) || {};
  const vInfo = tr.voice || {};

  $("title").textContent = gInfo.name || key;
  $("instruction").textContent = vInfo[key] || gInfo.desc || "";
  $("backDashLink").textContent = "← " + (tr.back_dashboard || "Back to Activities");
  $("submit").textContent = tr.submit_activity || "Submit Answer";
  $("again").textContent = tr.play_again || "Play Another Round";

  VoiceGuide.renderControls($("voiceControls"), {
    showChangeLanguage: true,
    onLanguageClick: openLangModal,
  });
  VoiceGuide.setPageInstruction(vInfo[key] || "", speakNow);
}

function openLangModal() {
  const modal = $("langModal");
  modal.hidden = !modal.hidden;
  if (modal.hidden) return;
  const tr = VoiceGuide.t();
  $("langModalTitle").textContent = tr.choose_lang_title || "Choose Your Preferred Language";
  const cur = VoiceGuide.lang();
  $("langModalGrid").innerHTML = VoiceGuide.languages.map(l => `
    <button type="button" class="lang-btn ${l.code === cur ? "active" : ""}" data-lang="${l.code}">
      <span class="lang-icon">${l.icon}</span>
      <span class="lang-native">${l.native}</span>
      <span class="lang-en">${l.name}</span>
    </button>`).join("");
  $("langModalGrid").querySelectorAll("button[data-lang]").forEach(btn => {
    btn.onclick = async () => {
      await VoiceGuide.savePreferences({ preferred_language: btn.dataset.lang });
      modal.hidden = true;
      applyTranslationsAndVoice(true);
    };
  });
}

$("backDashLink").addEventListener("click", () => VoiceGuide.stopAll());

$("area").addEventListener("pointerdown", () => VoiceGuide.markAnswering());
$("area").addEventListener("keydown", () => VoiceGuide.markAnswering());
$("area").addEventListener("change", () => VoiceGuide.markAnswering());

async function start() {
  if (!pid) {
    $("area").textContent = "Please return to the patient window and enter your Patient ID.";
    return;
  }
  try {
    data = await post("/api/game/start", { patient_id: +pid, game_key: key });
    $("level").textContent = data.level + " level";
    $("result").innerHTML = "";
    $("feedback").textContent = "";
    $("again").hidden = true;
    $("submit").disabled = true;
    selected = [];
    attempts = 0;
    correct = 0;
    answered = false;
    started = Date.now();
    VoiceGuide.setCompleted(false);
    applyTranslationsAndVoice(true);
    render();
  } catch (e) {
    $("area").textContent = e.message;
  }
}

function render() {
  const v = (VoiceGuide.t().voice) || {};

  if (key === "sequence") {
    total = data.sequence.length;
    $("area").innerHTML = `<p>Memorize the sequence:</p><div id="show" style="font-size:42px;text-align:center">${data.display.map(x => x.emoji).join(" ")}</div><p id="prompt">Watch carefully...</p><div id="choices" class="tiles hidden">${data.choices.map(tile).join("")}</div>`;
    setTimeout(() => {
      $("show").textContent = "❔ ❔ ❔";
      $("prompt").textContent = "Repeat the sequence.";
      $("choices").classList.remove("hidden");
      $("submit").disabled = false;
    }, Math.max(2200, data.delay * data.sequence.length));
    listen("choices", b => {
      if (answered) return;
      attempts++;
      selected.push(b.dataset.id);
      b.classList.add("selected");
      if (selected.length === total) {
        answered = true;
        correct = selected.every((val, i) => val === data.sequence[i]) ? total : 0;
        const msg = correct ? (v.correct || "Well done!") : (v.incorrect || "Good try.");
        $("feedback").textContent = msg;
        VoiceGuide.speak(msg + " " + (v.submit_ready || ""), { interrupt: true });
      }
    });
  }

  if (key === "missing_object") {
    total = 1;
    $("area").innerHTML = `<p>Study these objects:</p><div class="tiles">${data.items.map(tile).join("")}</div><p>Which one is missing?</p><div id="choices" class="tiles">${data.choices.map(tile).join("")}</div>`;
    listen("choices", b => {
      if (answered) return;
      answered = true;
      attempts++;
      correct = b.dataset.id === data.answer ? 1 : 0;
      b.classList.add(correct ? "correct" : "wrong");
      const msg = correct ? (v.correct || "Correct!") : (v.incorrect || "Good try.");
      $("feedback").textContent = msg;
      $("submit").disabled = false;
      VoiceGuide.speak(msg + " " + (v.submit_ready || ""), { interrupt: true });
    });
  }

  if (key === "association") {
    total = data.left.length;
    $("area").innerHTML = data.left.map(x => `<div class="row" style="margin:10px 0;align-items:center"><b>${x.emoji} ${x.label}</b><select data-left="${x.id}"><option value="">Choose matching picture</option>${data.right.map(y => `<option value="${y.id}">${y.emoji} ${y.label}</option>`).join("")}</select></div>`).join("");
    $("area").onchange = () => {
      VoiceGuide.markAnswering();
      const ready = ![...$("area").querySelectorAll("select")].some(x => !x.value);
      $("submit").disabled = !ready;
      if (ready && v.submit_ready) {
        VoiceGuide.speak(v.submit_ready, { interrupt: true });
      }
    };
  }

  if (key === "recognition") {
    total = data.targets.length;
    $("area").innerHTML = `<p>Remember these pictures:</p><div id="targets" class="tiles">${data.targets.map(tile).join("")}</div><p id="prompt"></p><div id="choices" class="tiles hidden">${data.choices.map(tile).join("")}</div>`;
    setTimeout(() => {
      $("targets").classList.add("hidden");
      $("prompt").textContent = "Select the pictures you remember.";
      $("choices").classList.remove("hidden");
    }, 3500);
    listen("choices", b => {
      if (answered) return;
      b.classList.toggle("selected");
      selected.includes(b.dataset.id) ? selected = selected.filter(x => x !== b.dataset.id) : selected.push(b.dataset.id);
      $("submit").disabled = !selected.length;
    });
  }
}

$("submit").onclick = async () => {
  const v = (VoiceGuide.t().voice) || {};
  let score = correct, n = total;
  if (key === "association") {
    const s = [...$("area").querySelectorAll("select")];
    if (s.some(x => !x.value)) return alert("Complete all matches.");
    attempts = s.length;
    score = s.filter(x => data.answers[x.value] === x.dataset.left).length;
    n = s.length;
  }
  if (key === "recognition") {
    score = selected.filter(x => data.targets.some(t => t.id === x)).length - selected.filter(x => !data.targets.some(t => t.id === x)).length;
    score = Math.max(0, score);
    attempts = selected.length;
    answered = true;
  }
  if (key === "sequence" && !answered) return;
  if (key === "missing_object" && !answered) return;

  $("submit").disabled = true;
  try {
    const r = await post("/api/game/submit", {
      patient_id: +pid,
      game_key: key,
      total_questions: n,
      correct_answers: score,
      reaction_time: (Date.now() - started) / 1000,
      attempts,
      hints_used: 0,
      completed: true,
    });
    $("result").innerHTML = `<div class="result"><h3>Activity completed</h3><p>Accuracy: <b>${r.accuracy}%</b></p><p>Agent decision: <b>${r.decision}</b></p><p>Next session level: <b>${r.next_level}</b></p><p>${r.reason}</p></div>`;
    $("again").hidden = false;
    $("feedback").textContent = "Progress saved.";
    VoiceGuide.setCompleted(true);
    if (v.complete) {
      VoiceGuide.speak(v.complete, { interrupt: true });
    }
  } catch (e) {
    $("feedback").textContent = e.message;
    $("submit").disabled = false;
  }
};

$("again").onclick = start;

VoiceGuide.init().then(start);
