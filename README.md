# CareVoice MindCare

A single integrated patient-and-caretaker web application. The project uses the VoiceMorphAI audio-processing foundation and the MINI_PROJECT cognitive activities and adaptive agents. It is not a folder-level merge: both capabilities are wired into one Flask application and one MySQL database.

## What is included

### Patient interface
- Patient signs in using a Patient ID created by a caretaker.
- Four cognitive activities from MINI_PROJECT: Sequence Memory, Missing Object, Picture Association, and Picture Recognition.
- Activity results are saved to MySQL automatically.
- Patient can see the activity level and repeat activities.
- Optional VoiceMorph assistance: text-to-speech using a caretaker-uploaded, explicitly consented voice profile; optional speech transcription/re-synthesis workflow.

### Multi-caretaker interface
- Any number of caretakers can create an account using a unique Caretaker ID, full name and email address.
- Login uses Caretaker ID + registered email, followed by a six-digit email OTP (5-minute expiry and limited attempts).
- Each caretaker has a private patient list. They can register a new patient or link an existing patient using the Patient ID.
- The overview intentionally does not expose patient scores. Caretakers must select one patient to open an individual report, or select 2–10 patients to compare progress.
- Individual reports include accuracy-over-time charts, game summaries, session history and adaptive-agent decisions.
- Multi-patient comparison includes average-accuracy and session-count bar charts.
- API access is restricted to patient records linked to the authenticated caretaker.
- Upload a patient's voice reference only with a consent note and explicit consent confirmation.

### MINI_PROJECT agents retained
- `SequenceAgent`
- `MissingObjectAgent`
- `AssociationAgent`
- `RecognitionAgent`
- Shared `BaseAgent` uses the existing three-session performance logic to recommend maintaining, increasing or decreasing activity difficulty. The application stores each decision and its reason in MySQL.

### VoiceMorphAI elements retained
- Audio validation and conversion to mono 24 kHz WAV using pydub/FFmpeg.
- XTTS-v2 adapter for supported English/Hindi synthesis (optional dependency; disabled by default).
- faster-whisper adapter for optional speech transcription (disabled by default).
- Consent record associated with each patient voice profile.

Voice generation is optional. The cognitive activities and progress dashboard do not require XTTS, Whisper or a GPU. Kannada generation is not enabled by the supplied XTTS adapter; the UI explicitly identifies this limitation.

## Requirements

- Windows 10/11
- Python 3.11 recommended
- MySQL Server 8.x (or compatible MySQL server)
- FFmpeg on PATH only for voice upload/conversion
- Optional: Node.js is not required; this integrated version serves its own HTML/CSS/JS from Flask.

## Setup on Windows (PowerShell)

1. Extract this ZIP.
2. Start MySQL Server and create/import the schema. In MySQL Workbench, open `database/schema.sql` and execute it. Or run:

```powershell
mysql -u root -p < database/schema.sql
```

3. Configure the backend:

```powershell
cd CareVoice_MindCare
py -3.11 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements.txt
Copy-Item .env.example .env
notepad .env
```

4. In `.env`, set your MySQL password and a long random `FLASK_SECRET_KEY`. Configure `SMTP_USER` and `SMTP_PASSWORD` so the app can send login OTPs. For Gmail, enable 2-Step Verification and create an App Password; use that 16-character app password, not your normal Gmail password. Ensure `DB_NAME=mindcare_db` matches the schema.
5. Start the app:

```powershell
python app.py
```

6. Open `http://127.0.0.1:5000`.
   - Patient interface: `http://127.0.0.1:5000/patient`
   - Caretaker sign-in: `http://127.0.0.1:5000/caretaker/login`

Create a caretaker account from the caretaker sign-in page. Sign in using the Caretaker ID and email, then enter the emailed OTP. Register a new patient or link an existing patient using their Patient ID. Give the Patient ID to the patient so they can sign in.

## Optional voice AI setup

Voice AI is disabled by default. It is not needed for cognitive activities or progress tracking.

1. Install FFmpeg and ensure `ffmpeg.exe` is available on PATH.
2. Activate the same Python environment and install `requirements-ml.txt` in a compatible environment. XTTS/TTS dependencies may have platform-specific constraints; Python 3.11 or a compatible Linux/WSL environment is recommended.
3. Review model cards, licenses and access requirements before downloading weights. Set `ENABLE_XTTS=true` to enable XTTS-v2 speech generation for supported languages. Set `ENABLE_WHISPER=true` to enable faster-whisper transcription. Restart the app after changing `.env`.
4. A caretaker must register the patient and upload a clear voice sample with the speaker's explicit permission and a consent note. Patients can then use the Voice assistance section.

The conversion workflow is transcription followed by synthesis in the patient's stored reference voice; it is not direct real-time voice conversion and does not preserve the original speaker's exact timing, prosody or emotion. Model weights are not bundled. XTTS licensing may restrict commercial use. Kannada TTS is not implemented in this project.

## Database tables

`patients`, `games`, `patient_game_levels`, `game_sessions`, `agent_decisions`, `voice_profiles`, `voice_activity_logs`, `caretakers`, `caretaker_otps`, and `caretaker_patients` are created by `database/schema.sql`. For an existing installation, execute `database/migration_multi_caretaker.sql` once. Existing patients must be linked to each caretaker by Patient ID before their progress appears in that caretaker's account.

## Important safety and privacy notes

- This is an educational prototype, not a medical device. Scores are activity metrics, not a dementia diagnosis or validated clinical measure of disease progression. Care professionals should interpret any concerns.
- Caretakers create individual accounts with unique Caretaker IDs and email addresses. Every login requires a short-lived email OTP. Keep SMTP credentials and the Flask secret private. Do not expose Flask's development server to the public internet.
- A consent checkbox and note are a basic prototype record, not independent speaker identity verification. Obtain informed permission before recording or generating a person's voice, and remove voice data when permission is withdrawn.
- Use HTTPS, secure secret management, encrypted storage, backups, retention/deletion policies, rate limiting and a production WSGI server before deployment. Do not commit `.env` or patient data to source control.
- AI-generated audio should be clearly disclosed as synthetic. Do not use this app to impersonate or mislead others.

## Troubleshooting

- **MySQL connection error:** verify MySQL is running and `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, and `DB_NAME` in `.env`.
- **Unknown database/table:** execute `database/schema.sql` on a fresh database, or `database/migration_multi_caretaker.sql` on an existing installation.
- **OTP email not received:** check SMTP settings, use a Gmail App Password (not your regular password), and check spam/junk. The SMTP account must permit authenticated SMTP with STARTTLS.
- **Voice upload decode error:** install FFmpeg, restart the terminal and verify `ffmpeg -version` works.
- **Voice feature says disabled:** set the relevant `ENABLE_XTTS` or `ENABLE_WHISPER` variable and install the optional ML requirements. The cognitive games continue to work without these models.
