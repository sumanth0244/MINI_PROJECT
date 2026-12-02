const $ = id => document.getElementById(id);
let pid = null;
const icons = { sequence: "🎨", missing_object: "🔎", association: "🧩", recognition: "🖼️" };
const desc = {
  sequence: "Remember and repeat colors in order.",
  missing_object: "Find the object that disappeared.",
  association: "Match related pictures.",
  recognition: "Remember pictures and recognize them.",
};

async function api(url, opt = {}) {
  const r = await fetch(url, { headers: { "Content-Type": "application/json" }, ...opt });
  const d = await r.json();
  if (!r.ok) throw Error(d.error || "Request failed");
  return d;
}

async function showGames(patient) {
  pid = patient.id;
  sessionStorage.setItem("mindcarePatient", String(pid));
  sessionStorage.setItem("mindcarePatientCode", patient.patient_code);
  $("dash").hidden = false;
  $("welcome").textContent = "Hello " + (patient.full_name || patient.patient_code) + ". Choose a game.";
  await setupVoice();
  const g = await api("/api/games?patient_id=" + pid);
  $("games").innerHTML = g.map(x => `
    <article class="card">
      <div class="emoji">${icons[x.game_key]}</div>
      <h3>${x.game_name}</h3>
      <p>${desc[x.game_key]}</p>
      <p>Current level: <b>${x.current_level}</b></p>
      <a href="/play/${x.game_key}"><button>Play game</button></a>
    </article>`).join("");
}

$("login").onsubmit = async e => {
  e.preventDefault();
  $("msg").textContent = "";
  try {
    const patient = await api("/api/patient/login", {
      method: "POST",
      body: JSON.stringify({ patient_code: $("patient_code").value.trim() }),
    });
    await showGames(patient);
  } catch (err) {
    $("msg").textContent = err.message;
    $("dash").hidden = true;
  }
};

const saved = sessionStorage.getItem("mindcarePatientCode");
if (saved) {
  $("patient_code").value = saved;
  api("/api/patient/login", { method: "POST", body: JSON.stringify({ patient_code: saved }) })
    .then(showGames)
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
  await fetch("/api/patient/logout", { method: "POST" });
  sessionStorage.removeItem("mindcarePatient"); sessionStorage.removeItem("mindcarePatientCode");
  location.href = "/patient";
};
