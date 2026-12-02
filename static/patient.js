const $ = id => document.getElementById(id);
let pid = null;
let currentPatient = null;
const icons = { sequence: "🎨", missing_object: "🔎", association: "🧩", recognition: "🖼️" };

async function api(url, opt = {}) {
  const r = await fetch(url, { headers: { "Content-Type": "application/json" }, ...opt });
  const d = await r.json();
  if (!r.ok) throw Error(d.error || "Request failed");
  return d;
}

function renderLanguagePicker(patient) {
  $("langSection").hidden = false;
  $("dash").hidden = true;
  $("voicePanel").hidden = true;
  const tr = VoiceGuide.t();
  $("langTitle").textContent = tr.choose_lang_title || "Choose Your Preferred Language";
  $("langSub").textContent = tr.choose_lang_sub || "Tap a language button below.";

  const curLang = VoiceGuide.lang();
  $("langGrid").innerHTML = VoiceGuide.languages.map(l => `
    <button type="button" class="lang-btn ${l.code === curLang ? "active" : ""}" data-lang="${l.code}">
      <span class="lang-icon">${l.icon}</span>
      <span class="lang-native">${l.native}</span>
      <span class="lang-en">${l.name}</span>
    </button>`).join("");

  $("langGrid").querySelectorAll("button[data-lang]").forEach(btn => {
    btn.onclick = async () => {
      const code = btn.dataset.lang;
      await VoiceGuide.savePreferences({ preferred_language: code });
      $("langSection").hidden = true;
      await showDashboard(patient, true);
    };
  });
}

async function showDashboard(patient, speakWelcome = true) {
  currentPatient = patient;
  pid = patient.id;
  sessionStorage.setItem("mindcarePatient", String(pid));
  sessionStorage.setItem("mindcarePatientCode", patient.patient_code);

  const tr = VoiceGuide.t();
  $("langSection").hidden = true;
  $("dash").hidden = false;
  $("patientLogout").textContent = tr.sign_out || "Sign Out";
  $("welcome").textContent = `${tr.hello_prefix || "Hello"} ${patient.full_name || patient.patient_code}. ${tr.dashboard_title || "Choose a Memory Activity"}`;

  VoiceGuide.renderControls($("voiceControls"), {
    showChangeLanguage: true,
    onLanguageClick: () => {
      VoiceGuide.stopAll();
      renderLanguagePicker(currentPatient);
    },
  });

  await setupVoice();
  const g = await api("/api/games?patient_id=" + pid);
  const gTr = tr.games || {};
  $("games").innerHTML = g.map(x => {
    const info = gTr[x.game_key] || {};
    return `
      <article class="card">
        <div class="emoji">${icons[x.game_key]}</div>
        <h3 style="font-size:21px">${info.name || x.game_name}</h3>
        <p style="font-size:16px">${info.desc || ""}</p>
        <p style="font-size:16px">${tr.current_level || "Current level"}: <b>${x.current_level}</b></p>
        <a href="/play/${x.game_key}"><button class="patient-big-btn">${tr.play_game || "Play Game"}</button></a>
      </article>`;
  }).join("");

  const dashVoice = (tr.voice && tr.voice.dashboard) || "";
  VoiceGuide.setPageInstruction(dashVoice, speakWelcome);
}

async function handleLoginSuccess(patient) {
  currentPatient = patient;
  pid = patient.id;
  sessionStorage.setItem("mindcarePatient", String(pid));
  sessionStorage.setItem("mindcarePatientCode", patient.patient_code);

  await VoiceGuide.init();
  await VoiceGuide.reloadPreferences();

  if (patient.needs_language_selection || !VoiceGuide.prefs.preferred_language) {
    renderLanguagePicker(patient);
  } else {
    await showDashboard(patient, true);
  }
}

$("login").onsubmit = async e => {
  e.preventDefault();
  $("msg").textContent = "";
  try {
    const patient = await api("/api/patient/login", {
      method: "POST",
      body: JSON.stringify({ patient_code: $("patient_code").value.trim() }),
    });
    await handleLoginSuccess(patient);
  } catch (err) {
    $("msg").textContent = err.message;
    $("dash").hidden = true;
    $("langSection").hidden = true;
  }
};

const saved = sessionStorage.getItem("mindcarePatientCode");
if (saved) {
  $("patient_code").value = saved;
  api("/api/patient/login", { method: "POST", body: JSON.stringify({ patient_code: saved }) })
    .then(handleLoginSuccess)
    .catch(() => {});
}

async function setupVoice() {
  const panel = $("voicePanel");
  panel.hidden = false;
  try {
    const v = await api("/api/voice/patient-status");
    $("voiceStatus").textContent = v.available
      ? `A consented voice profile is available (${v.speaker_name}).`
      : "No voice profile has been added yet. Ask your caretaker if you need this feature.";
    $("speak").disabled = !v.available;
    $("convert").disabled = !v.available;
  } catch (e) { $("voiceStatus").textContent = e.message; }
}

$("speak").onclick = async () => {
  const text = $("voiceText").value.trim();
  if (!text) { $("voiceMsg").textContent = "Enter a message first."; return; }
  $("voiceMsg").textContent = "Generating audio…";
  try {
    const result = await api("/api/voice/speak", { method: "POST", body: JSON.stringify({ text, language: $("voiceLanguage").value }) });
    $("voiceAudio").src = result.audio_url; $("voiceAudio").hidden = false; $("voiceAudio").play();
    $("voiceMsg").textContent = "AI-generated audio is ready.";
  } catch (e) { $("voiceMsg").textContent = e.message; }
};

$("convert").onclick = async () => {
  const file = $("convertFile").files[0];
  if (!file) { $("convertMsg").textContent = "Choose an audio file first."; return; }
  const fd = new FormData(); fd.append("file", file); fd.append("language", $("voiceLanguage").value);
  $("convertMsg").textContent = "Converting recording…";
  try {
    const r = await fetch("/api/voice/convert", { method: "POST", body: fd });
    const d = await r.json(); if (!r.ok) throw Error(d.error || "Conversion failed");
    $("convertMsg").textContent = "Transcript: " + d.transcript;
    $("convertAudio").src = d.audio_url; $("convertAudio").hidden = false;
  } catch (e) { $("convertMsg").textContent = e.message; }
};

$("patientLogout").onclick = async () => {
  VoiceGuide.stopAll();
  await fetch("/api/patient/logout", { method: "POST" });
  sessionStorage.removeItem("mindcarePatient");
  sessionStorage.removeItem("mindcarePatientCode");
  location.href = "/patient";
};
