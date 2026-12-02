/**
 * Central Multilingual Voice Guidance & Repetition Service for Patient Interface.
 * Handles audio queueing, cached TTS playback, browser SpeechSynthesis fallback
 * (language-matched only), 30s auto-repetition, idle detection, and MySQL persistence.
 */
(function () {
  const BCP47 = {
    en: "en-IN",
    kn: "kn-IN",
    hi: "hi-IN",
    ml: "ml-IN",
    ta: "ta-IN",
    te: "te-IN",
  };

  const VoiceGuide = {
    prefs: {
      preferred_language: "en",
      voice_enabled: true,
      auto_repeat_enabled: true,
      repetition_interval: 30,
      speech_speed: 1.0,
      speech_volume: 1.0,
    },
    languages: [],
    translations: {},
    audio: new Audio(),
    ttsCache: new Map(),
    queue: [],
    isPlaying: false,
    paused: false,
    completed: false,
    instructionText: "",
    repeatTimer: null,
    lastAnswerActivityAt: 0,
    onLanguageChange: null,
    _initialized: false,

    t() {
      const lang = this.prefs.preferred_language || "en";
      return this.translations[lang] || this.translations.en || {};
    },

    lang() {
      return this.prefs.preferred_language || "en";
    },

    async init() {
      if (this._initialized) return this;
      this._initialized = true;

      this.audio.addEventListener("ended", () => {
        this.isPlaying = false;
        this._drainQueue();
      });
      this.audio.addEventListener("error", () => {
        this.isPlaying = false;
        this._drainQueue();
      });

      window.addEventListener("pagehide", () => this.stopAll());
      window.addEventListener("beforeunload", () => this.stopAll());
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) this.pause();
      });

      try {
        const res = await fetch("/api/patient/preferences");
        if (res.ok) {
          const data = await res.json();
          if (data.preferences) this.prefs = { ...this.prefs, ...data.preferences };
          if (data.languages) this.languages = data.languages;
          if (data.translations) this.translations = data.translations;
        }
      } catch (e) {
        console.warn("Could not load patient preferences:", e);
      }
      return this;
    },

    async reloadPreferences() {
      const res = await fetch("/api/patient/preferences");
      if (!res.ok) throw new Error("Failed to load preferences");
      const data = await res.json();
      if (data.preferences) this.prefs = { ...this.prefs, ...data.preferences };
      if (data.languages) this.languages = data.languages;
      if (data.translations) this.translations = data.translations;
      return this.prefs;
    },

    async savePreferences(patch) {
      this.prefs = { ...this.prefs, ...patch };
      this.audio.volume = this.prefs.speech_volume;
      this.audio.playbackRate = this.prefs.speech_speed;
      if ("repetition_interval" in patch || "auto_repeat_enabled" in patch || "voice_enabled" in patch) {
        this._restartRepeatTimer();
      }
      try {
        const res = await fetch("/api/patient/preferences", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        });
        if (res.ok) {
          const data = await res.json();
          if (data.preferences) this.prefs = { ...this.prefs, ...data.preferences };
        }
      } catch (e) {
        console.warn("Could not persist patient preferences:", e);
      }
      return this.prefs;
    },

    markAnswering() {
      this.lastAnswerActivityAt = Date.now();
    },

    setCompleted(done) {
      this.completed = !!done;
      if (this.completed) {
        this._clearRepeatTimer();
      }
    },

    setPageInstruction(text, speakNow = true) {
      this.instructionText = text || "";
      this.completed = false;
      this._restartRepeatTimer();
      if (speakNow && this.instructionText && this.prefs.voice_enabled) {
        this.speak(this.instructionText, { interrupt: true });
      }
    },

    repeatNow() {
      if (!this.instructionText) return;
      this.paused = false;
      this.speak(this.instructionText, { interrupt: true });
    },

    speak(text, { interrupt = false } = {}) {
      if (!text || !this.prefs.voice_enabled) return;
      if (interrupt) {
        this._stopAudioOnly();
        this.queue = [];
        this.paused = false;
      }
      // Avoid speaking over an active voice message unless interrupted
      if (this.isPlaying || this.paused) {
        if (!this.queue.includes(text)) this.queue.push(text);
        return;
      }
      this._playText(text);
    },

    async _playText(text) {
      if (!this.prefs.voice_enabled || this.paused) return;
      this.isPlaying = true;
      const lang = this.lang();
      const cacheKey = `${lang}::${text}`;

      try {
        let url = this.ttsCache.get(cacheKey);
        if (!url) {
          const r = await fetch("/api/patient/tts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text, language: lang }),
          });
          if (!r.ok) throw new Error("TTS endpoint unavailable");
          const d = await r.json();
          url = d.audio_url;
          this.ttsCache.set(cacheKey, url);
        }
        if (this.paused || !this.prefs.voice_enabled) {
          this.isPlaying = false;
          return;
        }
        this.audio.src = url;
        this.audio.volume = this.prefs.speech_volume;
        this.audio.playbackRate = this.prefs.speech_speed;
        await this.audio.play();
      } catch (err) {
        // Fallback to browser SpeechSynthesis ONLY if a matching language voice exists
        const spoke = this._speakWithBrowserFallback(text, lang);
        if (!spoke) {
          this.isPlaying = false;
          this._drainQueue();
        }
      }
    },

    _speakWithBrowserFallback(text, lang) {
      if (!("speechSynthesis" in window)) return false;
      const voices = window.speechSynthesis.getVoices() || [];
      const match = voices.find(v => (v.lang || "").toLowerCase().startsWith(lang));
      // Do not silently speak English when another language was selected
      if (!match) return false;
      try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.voice = match;
        u.lang = BCP47[lang] || match.lang;
        u.rate = this.prefs.speech_speed;
        u.volume = this.prefs.speech_volume;
        u.onend = () => {
          this.isPlaying = false;
          this._drainQueue();
        };
        u.onerror = () => {
          this.isPlaying = false;
          this._drainQueue();
        };
        window.speechSynthesis.speak(u);
        return true;
      } catch {
        return false;
      }
    },

    _drainQueue() {
      if (this.paused || !this.prefs.voice_enabled || this.isPlaying) return;
      if (this.queue.length > 0) {
        const next = this.queue.shift();
        this._playText(next);
      }
    },

    pause() {
      this.paused = true;
      try {
        if (!this.audio.paused) this.audio.pause();
        if ("speechSynthesis" in window) window.speechSynthesis.pause();
      } catch {}
    },

    resume() {
      this.paused = false;
      try {
        if (this.audio.src && this.audio.paused && this.audio.currentTime > 0 && !this.audio.ended) {
          this.audio.play().catch(() => {});
          return;
        }
        if ("speechSynthesis" in window && window.speechSynthesis.paused) {
          window.speechSynthesis.resume();
          return;
        }
      } catch {}
      this._drainQueue();
    },

    _stopAudioOnly() {
      try {
        this.audio.pause();
        this.audio.currentTime = 0;
      } catch {}
      try {
        if ("speechSynthesis" in window) window.speechSynthesis.cancel();
      } catch {}
      this.isPlaying = false;
    },

    stopAll() {
      this._clearRepeatTimer();
      this.queue = [];
      this._stopAudioOnly();
    },

    _clearRepeatTimer() {
      if (this.repeatTimer) {
        clearInterval(this.repeatTimer);
        this.repeatTimer = null;
      }
    },

    _restartRepeatTimer() {
      this._clearRepeatTimer();
      if (!this.instructionText || !this.prefs.voice_enabled || !this.prefs.auto_repeat_enabled || this.completed) {
        return;
      }
      const ms = Math.max(10, this.prefs.repetition_interval || 30) * 1000;
      this.repeatTimer = setInterval(() => {
        if (document.hidden || this.completed || this.paused || this.isPlaying) return;
        if (!this.prefs.voice_enabled || !this.prefs.auto_repeat_enabled) return;
        // Never interrupt while the patient is actively answering (10s grace window)
        if (Date.now() - this.lastAnswerActivityAt < 10000) return;
        this.speak(this.instructionText);
      }, ms);
    },

    renderControls(container, { showChangeLanguage = true, onLanguageClick = null } = {}) {
      if (!container) return;
      const tr = this.t();
      const p = this.prefs;

      container.innerHTML = `
        <div class="vg-panel" aria-label="${tr.settings_title || 'Voice Controls'}">
          <div class="vg-header">
            <span class="vg-title">🔊 ${tr.settings_title || "Voice & Language Settings"}</span>
            <div class="vg-actions">
              <button type="button" id="vgToggleVoice" class="vg-btn ${p.voice_enabled ? "vg-on" : "vg-off"}">
                ${p.voice_enabled ? "🔊 " + (tr.voice_on || "Voice On") : "🔇 " + (tr.voice_off || "Voice Off")}
              </button>
              <button type="button" id="vgRepeat" class="vg-btn vg-primary">🔁 ${tr.repeat_btn || "Repeat Instructions"}</button>
              <button type="button" id="vgPause" class="vg-btn">⏸️ ${tr.pause_btn || "Pause Voice"}</button>
              <button type="button" id="vgResume" class="vg-btn">▶️ ${tr.resume_btn || "Resume Voice"}</button>
              <button type="button" id="vgAutoRepeat" class="vg-btn ${p.auto_repeat_enabled ? "vg-on" : "vg-off"}">
                🔄 ${p.auto_repeat_enabled ? (tr.auto_repeat_on || "Auto-Repeat: On") : (tr.auto_repeat_off || "Auto-Repeat: Off")}
              </button>
              ${showChangeLanguage ? `<button type="button" id="vgChangeLang" class="vg-btn">🌐 ${tr.change_lang_btn || "Change Language"}</button>` : ""}
            </div>
          </div>
          <div class="vg-sliders">
            <label class="vg-slider-item">
              <span>🔉 ${tr.volume_label || "Volume"}: <b id="vgVolVal">${Math.round(p.speech_volume * 100)}%</b></span>
              <input id="vgVolume" type="range" min="0.2" max="1" step="0.1" value="${p.speech_volume}">
            </label>
            <label class="vg-slider-item">
              <span>⏩ ${tr.speed_label || "Speech Speed"}: <b id="vgSpdVal">${p.speech_speed}x</b></span>
              <input id="vgSpeed" type="range" min="0.6" max="1.4" step="0.1" value="${p.speech_speed}">
            </label>
            <label class="vg-slider-item">
              <span>⏱️ ${tr.interval_label || "Repeat Every"}:</span>
              <select id="vgInterval">
                ${[15, 30, 45, 60].map(sec => `<option value="${sec}" ${p.repetition_interval === sec ? "selected" : ""}>${sec} ${tr.seconds || "seconds"}</option>`).join("")}
              </select>
            </label>
          </div>
        </div>`;

      container.querySelector("#vgToggleVoice").onclick = async () => {
        const next = !this.prefs.voice_enabled;
        if (!next) this._stopAudioOnly();
        await this.savePreferences({ voice_enabled: next });
        this.renderControls(container, { showChangeLanguage, onLanguageClick });
        if (next && this.instructionText) this.repeatNow();
      };

      container.querySelector("#vgRepeat").onclick = () => this.repeatNow();
      container.querySelector("#vgPause").onclick = () => this.pause();
      container.querySelector("#vgResume").onclick = () => this.resume();

      container.querySelector("#vgAutoRepeat").onclick = async () => {
        await this.savePreferences({ auto_repeat_enabled: !this.prefs.auto_repeat_enabled });
        this.renderControls(container, { showChangeLanguage, onLanguageClick });
      };

      container.querySelector("#vgVolume").oninput = e => {
        const v = parseFloat(e.target.value);
        container.querySelector("#vgVolVal").textContent = Math.round(v * 100) + "%";
        this.audio.volume = v;
      };
      container.querySelector("#vgVolume").onchange = e => {
        this.savePreferences({ speech_volume: parseFloat(e.target.value) });
      };

      container.querySelector("#vgSpeed").oninput = e => {
        const s = parseFloat(e.target.value);
        container.querySelector("#vgSpdVal").textContent = s + "x";
        this.audio.playbackRate = s;
      };
      container.querySelector("#vgSpeed").onchange = e => {
        this.savePreferences({ speech_speed: parseFloat(e.target.value) });
      };

      container.querySelector("#vgInterval").onchange = e => {
        this.savePreferences({ repetition_interval: parseInt(e.target.value, 10) });
      };

      const chBtn = container.querySelector("#vgChangeLang");
      if (chBtn && onLanguageClick) {
        chBtn.onclick = onLanguageClick;
      }
    },
  };

  window.VoiceGuide = VoiceGuide;
})();
