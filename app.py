from pathlib import Path
from uuid import uuid4
import os, re, shutil, logging, smtplib, secrets
from datetime import datetime, timedelta
import mysql.connector
from functools import wraps
from flask import Flask, request, jsonify, render_template, session, redirect, url_for
from werkzeug.security import check_password_hash, generate_password_hash
from config import Config
from models import conn, one, all, run, create_patient
from agents import AGENTS
from games import make
from audio import save_as_wav, validate_audio
from engines import generate_speech, transcribe_audio, engine_status, generate_multilingual_tts
from translations import SUPPORTED_LANGUAGES, TRANSLATIONS, VALID_LANGUAGE_CODES

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(name)s: %(message)s')
logger=logging.getLogger(__name__)

BASE=Path(__file__).resolve().parent
STORAGE=BASE/'storage'; VOICES=STORAGE/'voices'; OUTPUTS=STORAGE/'outputs'
for p in (STORAGE,VOICES,OUTPUTS): p.mkdir(parents=True,exist_ok=True)

def ensure_schema():
 """Create required MySQL tables on startup if deploying to a fresh database."""
 schema_path=BASE/'database'/'schema.sql'
 if not schema_path.exists(): return
 try:
  c=conn(); q=c.cursor()
  stmts=[s.strip() for s in schema_path.read_text(encoding='utf-8').split(';') if s.strip()]
  for stmt in stmts:
   upper=stmt.upper()
   if upper.startswith('CREATE DATABASE') or upper.startswith('USE '):
    continue
   q.execute(stmt)
  c.commit(); q.close(); c.close()
 except Exception:
  logger.exception('Schema auto-initialization skipped or failed')

ensure_schema()
app=Flask(__name__); app.config.from_object(Config)
app.config['SESSION_COOKIE_HTTPONLY']=True; app.config['SESSION_COOKIE_SAMESITE']='Lax'
NAMES={'sequence':'Sequence Memory','missing_object':'Missing Object','association':'Picture Association','recognition':'Picture Recognition'}

def caretaker_required(fn):
 @wraps(fn)
 def wrapped(*a,**kw):
  if session.get('role')!='caretaker':
   if request.path.startswith('/api/'): return jsonify(error='Caretaker login required'),401
   return redirect(url_for('caretaker_login'))
  return fn(*a,**kw)
 return wrapped

def patient_required(fn):
 @wraps(fn)
 def wrapped(*a,**kw):
  if session.get('role')!='patient' or not session.get('patient_id'):
   return jsonify(error='Please sign in using your Patient ID'),401
  return fn(*a,**kw)
 return wrapped

EMAIL_RE=re.compile(r'^[^@\s]+@[^@\s]+\.[^@\s]+$')

def send_caretaker_otp(email, otp, purpose='login'):
 if not Config.SMTP_HOST or not Config.SMTP_USER or not Config.SMTP_PASSWORD:
  raise RuntimeError('Email OTP is not configured. Set SMTP_HOST, SMTP_USER and SMTP_PASSWORD in .env.')
 from email.message import EmailMessage
 action='registration' if purpose=='register' else 'login'
 msg=EmailMessage(); msg['Subject']=f'Your CareVoice MindCare {action} code'; msg['From']=Config.SMTP_FROM or Config.SMTP_USER; msg['To']=email
 msg.set_content(f'Your CareVoice MindCare {action} verification code is {otp}. It expires in {Config.OTP_MINUTES} minutes. If you did not request this code, ignore this email.')
 with smtplib.SMTP(Config.SMTP_HOST,Config.SMTP_PORT,timeout=20) as server:
  server.starttls(); server.login(Config.SMTP_USER,Config.SMTP_PASSWORD); server.send_message(msg)

def issue_caretaker_otp(caretaker_id, email, purpose='login'):
 otp=f'{secrets.randbelow(1000000):06d}'; digest=generate_password_hash(otp)
 run('UPDATE caretaker_otps SET used=1 WHERE caretaker_id=%s AND used=0',(caretaker_id,))
 run('INSERT INTO caretaker_otps(caretaker_id,otp_hash,expires_at) VALUES(%s,%s,%s)',(caretaker_id,digest,datetime.now()+timedelta(minutes=Config.OTP_MINUTES)))
 try:
  send_caretaker_otp(email,otp,purpose)
 except Exception:
  try: run('DELETE FROM caretaker_otps WHERE caretaker_id=%s AND used=0',(caretaker_id,))
  except Exception: logger.exception('Could not clean up undelivered OTP')
  raise

def caretaker_owns_patient(patient_id):
 return bool(one('SELECT 1 FROM caretaker_patients WHERE caretaker_id=%s AND patient_id=%s',(session.get('caretaker_id'),patient_id)))

def init_patient_levels(pid):
 c=conn(); q=c.cursor()
 try:
  for k in NAMES: q.execute('INSERT IGNORE INTO patient_game_levels(patient_id,game_id) SELECT %s,id FROM games WHERE game_key=%s',(pid,k))
  c.commit()
 finally: q.close(); c.close()

@app.get('/')
def home(): return render_template('index.html')
@app.get('/patient')
def patient_window(): return render_template('patient.html')
@app.get('/caregiver')
def caregiver_window(): return redirect(url_for('caretaker_login'))
@app.get('/caretaker/login')
def caretaker_login(): return render_template('caretaker_login.html')
@app.get('/caretaker/register')
def caretaker_register_page(): return render_template('caretaker_register.html')
@app.get('/caretaker/verify-otp')
def caretaker_verify_otp_page():
 return render_template(
  'caretaker_verify_otp.html',
  pending_email=session.get('pending_caretaker_email',''),
  pending_code=session.get('pending_caretaker_code',''),
  purpose=session.get('pending_otp_purpose','login'),
  otp_minutes=Config.OTP_MINUTES,
 )

@app.post('/api/caretaker/register')
def caretaker_register():
 d=request.get_json(silent=True) or {}
 code=(d.get('caretaker_code') or '').strip().upper()
 name=(d.get('full_name') or '').strip()
 email=(d.get('email') or '').strip().lower()
 password=d.get('password') or ''
 confirm_password=d.get('confirm_password') or ''
 if not name or len(name)<2 or len(name)>120:
  return jsonify(error='Enter your full name (2–120 characters).'),400
 if not code or len(code)>30 or not re.match(r'^[A-Z0-9_-]+$',code):
  return jsonify(error='Enter a valid Caretaker ID (up to 30 letters, numbers, - or _).'),400
 if not email or len(email)>120 or not EMAIL_RE.match(email):
  return jsonify(error='Enter a valid email address.'),400
 if len(password)<6:
  return jsonify(error='Password must be at least 6 characters long.'),400
 if password!=confirm_password:
  return jsonify(error='Password and confirm password do not match.'),400
 if one('SELECT id FROM caretakers WHERE caretaker_code=%s',(code,)):
  return jsonify(error='That Caretaker ID is already registered. Choose another or sign in.'),409
 if one('SELECT id FROM caretakers WHERE email=%s',(email,)):
  return jsonify(error='That email address is already registered. Sign in instead.'),409
 password_hash=generate_password_hash(password)
 try:
  cid=run('INSERT INTO caretakers(caretaker_code,full_name,email,password_hash,is_verified) VALUES(%s,%s,%s,%s,0)',(code,name,email,password_hash))
 except mysql.connector.IntegrityError:
  return jsonify(error='That Caretaker ID or email is already registered. Sign in instead.'),409
 try:
  issue_caretaker_otp(cid,email,'register')
 except Exception as e:
  try: run('DELETE FROM caretakers WHERE id=%s AND is_verified=0',(cid,))
  except Exception: logger.exception('Could not clean up unverified caretaker after OTP failure')
  logger.exception('Unable to send registration OTP')
  return jsonify(error=f'Could not send verification OTP: {e}'),503
 session.clear()
 session['pending_caretaker_id']=cid
 session['pending_caretaker_email']=email
 session['pending_caretaker_code']=code
 session['pending_otp_purpose']='register'
 return jsonify(
  ok=True,
  otp_required=True,
  redirect=url_for('caretaker_verify_otp_page'),
  message=f'Account created! A 6-digit verification OTP has been sent to {email}.',
 ),201

@app.post('/api/caretaker/login')
def caretaker_auth():
 d=request.get_json(silent=True) or {}; code=(d.get('caretaker_code') or '').strip().upper(); email=(d.get('email') or '').strip().lower()
 c=one('SELECT id,caretaker_code,email,is_verified FROM caretakers WHERE caretaker_code=%s AND email=%s',(code,email)) if code and email else None
 if not c: return jsonify(error='Caretaker ID and email do not match a registered account.'),401
 if not c.get('is_verified'):
  return jsonify(error='This caretaker account is not verified yet. Complete email OTP verification first.'),403
 try: issue_caretaker_otp(c['id'],email,'login')
 except Exception as e:
  logger.exception('Unable to send caretaker OTP'); return jsonify(error=f'Could not send email OTP: {e}'),503
 session.clear()
 session['pending_caretaker_id']=c['id']
 session['pending_caretaker_email']=email
 session['pending_caretaker_code']=c['caretaker_code']
 session['pending_otp_purpose']='login'
 return jsonify(ok=True,otp_required=True,redirect=url_for('caretaker_verify_otp_page'),message='A one-time code has been sent to your email.')

@app.post('/api/caretaker/verify-otp')
def caretaker_verify_otp():
 d=request.get_json(silent=True) or {}; otp=(d.get('otp') or '').strip(); cid=session.get('pending_caretaker_id'); purpose=session.get('pending_otp_purpose','login')
 if not cid or len(otp)!=6 or not otp.isdigit(): return jsonify(error='Request a new verification code and enter the six-digit OTP.'),400
 record=one('SELECT * FROM caretaker_otps WHERE caretaker_id=%s AND used=0 ORDER BY id DESC LIMIT 1',(cid,))
 if not record or record.get('used') or record['expires_at'] < datetime.now(): return jsonify(error='OTP expired. Request a new code.'),401
 max_att=record.get('max_attempts') or 5
 if record['attempts']>=max_att: return jsonify(error='Too many incorrect attempts. Request a new code.'),429
 if not check_password_hash(record['otp_hash'],otp):
  run('UPDATE caretaker_otps SET attempts=attempts+1 WHERE id=%s',(record['id'],))
  remaining=max(0,max_att-1-record['attempts'])
  return jsonify(error=f'Incorrect OTP. {remaining} attempt(s) remaining.'),401
 run('UPDATE caretaker_otps SET used=1 WHERE id=%s',(record['id'],))
 run('UPDATE caretakers SET is_verified=1 WHERE id=%s',(cid,))
 if purpose=='register':
  session.clear()
  return jsonify(ok=True,verified=True,redirect=url_for('caretaker_login',verified='1'),message='Email verified! Your caretaker account is now active. Sign in to continue.')
 session.clear(); session['role']='caretaker'; session['caretaker_id']=cid
 return jsonify(ok=True,redirect=url_for('caretaker_home'),message='OTP verified. Opening caretaker dashboard...')

@app.post('/api/caretaker/resend-otp')
def caretaker_resend_otp():
 cid=session.get('pending_caretaker_id'); email=session.get('pending_caretaker_email'); purpose=session.get('pending_otp_purpose','login')
 if not cid or not email:
  return jsonify(error='No pending verification session found. Please register or sign in again.'),400
 try:
  issue_caretaker_otp(cid,email,purpose)
  return jsonify(ok=True,message=f'A new 6-digit OTP has been sent to {email}.')
 except Exception as e:
  logger.exception('Unable to resend caretaker OTP')
  return jsonify(error=f'Could not send email OTP: {e}'),503
@app.post('/api/caretaker/logout')
def caretaker_logout(): session.clear(); return jsonify(ok=True)
@app.get('/caretaker')
@caretaker_required
def caretaker_home(): return render_template('caregiver.html')
@app.get('/play/<key>')
@patient_required
def play(key):
 if key not in NAMES: return 'Not found',404
 return render_template('game.html',game_key=key)

@app.get('/api/patients')
@caretaker_required
def patients():
 # Only the signed-in caretaker's linked patients are returned; no scores on this overview.
 return jsonify(all('''SELECT p.id,p.patient_code,p.full_name,p.email,p.age,cp.linked_at FROM caretaker_patients cp JOIN patients p ON p.id=cp.patient_id WHERE cp.caretaker_id=%s ORDER BY p.full_name''',(session['caretaker_id'],)))

@app.post('/api/patients/link')
@caretaker_required
def link_patient():
 code=((request.get_json(silent=True) or {}).get('patient_code') or '').strip()
 patient=one('SELECT id FROM patients WHERE patient_code=%s',(code,)) if code else None
 if not patient: return jsonify(error='Patient ID not found. Ask the patient creator to confirm the ID.'),404
 try:
  run('INSERT INTO caretaker_patients(caretaker_id,patient_id) VALUES(%s,%s)',(session['caretaker_id'],patient['id']))
 except mysql.connector.IntegrityError: return jsonify(error='This patient is already linked to your account.'),409
 return jsonify(ok=True,message='Patient linked to your caretaker account.',patient_id=patient['id'])
@app.post('/api/patients')
@caretaker_required
def add_patient():
 d=request.get_json(silent=True) or {}; code=(d.get('patient_code') or '').strip(); email=(d.get('email') or '').strip(); name=(d.get('full_name') or '').strip() or code
 if not code or len(code)>30: return jsonify(error='Enter a Patient ID (up to 30 characters)'),400
 if email and ('@' not in email or '.' not in email): return jsonify(error='Enter a valid email address'),400
 try:
  age_value=d.get('age') or None
  if age_value is not None:
   age_value=int(age_value)
   if age_value < 1 or age_value > 120: return jsonify(error='Age must be between 1 and 120'),400
  pid=create_patient(code,name,email or None,age_value,d.get('caregiver_name') or None,NAMES.keys())
  run('INSERT INTO caretaker_patients(caretaker_id,patient_id) VALUES(%s,%s)',(session['caretaker_id'],pid))
  return jsonify(id=pid,patient_code=code,full_name=name),201
 except mysql.connector.IntegrityError as e:
  if getattr(e,'errno',None)==1062:
   return jsonify(error=f'Patient ID "{code}" is already registered. Use a different Patient ID.'),409
  logger.exception('MySQL integrity error while registering patient')
  return jsonify(error=f'MySQL integrity error ({getattr(e,"errno","unknown")}): {e.msg}'),500
 except mysql.connector.Error as e:
  logger.exception('MySQL error while registering patient')
  return jsonify(error=f'MySQL error ({getattr(e,"errno","unknown")}): {e.msg}'),500
 except Exception as e:
  logger.exception('Unexpected error while registering patient')
  return jsonify(error=f'Patient registration failed: {e}'),500
def get_patient_preferences(pid):
 row=one('SELECT patient_id,preferred_language,voice_enabled,auto_repeat_enabled,repetition_interval,speech_speed,speech_volume,updated_at FROM patient_preferences WHERE patient_id=%s',(pid,))
 if not row:
  run('INSERT IGNORE INTO patient_preferences(patient_id) VALUES(%s)',(pid,))
  row=one('SELECT patient_id,preferred_language,voice_enabled,auto_repeat_enabled,repetition_interval,speech_speed,speech_volume,updated_at FROM patient_preferences WHERE patient_id=%s',(pid,))
 return {
  'patient_id': row['patient_id'],
  'preferred_language': row['preferred_language'],
  'voice_enabled': bool(row['voice_enabled']),
  'auto_repeat_enabled': bool(row['auto_repeat_enabled']),
  'repetition_interval': int(row['repetition_interval'] or 30),
  'speech_speed': float(row['speech_speed'] or 1.0),
  'speech_volume': float(row['speech_volume'] or 1.0),
  'updated_at': row['updated_at'].isoformat() if row.get('updated_at') else None,
 }

@app.post('/api/patient/login')
def patient_login():
 code=((request.get_json(silent=True) or {}).get('patient_code') or '').strip()
 p=one('SELECT id,patient_code,full_name FROM patients WHERE patient_code=%s',(code,)) if code else None
 if not p: return jsonify(error='Patient ID not found. Please ask your caretaker to register you.'),404
 session.clear(); session['role']='patient'; session['patient_id']=p['id']
 prefs=get_patient_preferences(p['id'])
 return jsonify({**p,'preferences':prefs,'needs_language_selection':prefs['preferred_language'] is None})

@app.get('/api/patient/preferences')
@patient_required
def patient_preferences_get():
 return jsonify(
  preferences=get_patient_preferences(session['patient_id']),
  languages=SUPPORTED_LANGUAGES,
  translations=TRANSLATIONS,
 )

@app.route('/api/patient/preferences',methods=['PUT','POST'])
@patient_required
def patient_preferences_save():
 pid=session['patient_id']
 cur=get_patient_preferences(pid)
 d=request.get_json(silent=True) or {}
 lang=d.get('preferred_language',cur['preferred_language'])
 if lang is not None:
  lang=str(lang).strip().lower()
  if lang not in VALID_LANGUAGE_CODES:
   return jsonify(error='Unsupported language selected.'),400
 voice_enabled=bool(d['voice_enabled']) if 'voice_enabled' in d else cur['voice_enabled']
 auto_repeat_enabled=bool(d['auto_repeat_enabled']) if 'auto_repeat_enabled' in d else cur['auto_repeat_enabled']
 try:
  rep_interval=max(10,min(120,int(d.get('repetition_interval',cur['repetition_interval']))))
 except (TypeError,ValueError):
  return jsonify(error='Repetition interval must be between 10 and 120 seconds.'),400
 try:
  speech_speed=round(max(0.5,min(1.5,float(d.get('speech_speed',cur['speech_speed'])))),2)
  speech_volume=round(max(0.1,min(1.0,float(d.get('speech_volume',cur['speech_volume'])))),2)
 except (TypeError,ValueError):
  return jsonify(error='Invalid speech speed or volume.'),400
 run(
  'UPDATE patient_preferences SET preferred_language=%s,voice_enabled=%s,auto_repeat_enabled=%s,repetition_interval=%s,speech_speed=%s,speech_volume=%s WHERE patient_id=%s',
  (lang,int(voice_enabled),int(auto_repeat_enabled),rep_interval,speech_speed,speech_volume,pid),
 )
 return jsonify(ok=True,preferences=get_patient_preferences(pid))

@app.post('/api/patient/tts')
@patient_required
def patient_tts():
 d=request.get_json(silent=True) or {}
 text=(d.get('text') or '').strip()
 prefs=get_patient_preferences(session['patient_id'])
 lang=(d.get('language') or prefs.get('preferred_language') or 'en').strip().lower()
 if lang not in VALID_LANGUAGE_CODES:
  return jsonify(error='Unsupported language for voice guidance.'),400
 if not text or len(text)>1200:
  return jsonify(error='Text must contain 1–1200 characters.'),400
 try:
  out=generate_multilingual_tts(text,lang,OUTPUTS/'tts_cache')
  return jsonify(audio_url='/audio/tts_cache/'+out.name,language=lang)
 except Exception as e:
  logger.exception('Multilingual TTS generation failed')
  return jsonify(error=f'Voice generation unavailable: {e}'),503
@app.post('/api/patient/logout')
def patient_logout(): session.clear(); return jsonify(ok=True)
@app.get('/api/games')
@patient_required
def game_list():
 pid=session['patient_id']; return jsonify(all('SELECT g.game_key,g.game_name,p.current_level FROM games g JOIN patient_game_levels p ON p.game_id=g.id WHERE p.patient_id=%s ORDER BY g.id',(pid,)))
@app.post('/api/game/start')
@patient_required
def start():
 d=request.get_json(silent=True) or {}; key=d.get('game_key'); pid=session['patient_id']
 if key not in NAMES: return jsonify(error='Unknown activity'),400
 row=one('SELECT current_level FROM patient_game_levels p JOIN games g ON p.game_id=g.id WHERE p.patient_id=%s AND g.game_key=%s',(pid,key))
 if not row: return jsonify(error='Activity not available'),404
 result=make(key,AGENTS[key].parameters(row['current_level'])); result['level']=row['current_level']; return jsonify(result)
@app.post('/api/game/submit')
@patient_required
def submit():
 d=request.get_json(silent=True) or {}; pid=session['patient_id']; key=d.get('game_key')
 if key not in NAMES: return jsonify(error='Unknown activity'),400
 g=one('SELECT id FROM games WHERE game_key=%s',(key,)); level=one('SELECT current_level FROM patient_game_levels WHERE patient_id=%s AND game_id=%s',(pid,g['id']))
 total=max(1,min(100,int(d.get('total_questions',1)))); correct=max(0,min(total,int(d.get('correct_answers',0)))); acc=round(correct/total*100,2)
 sid=run('INSERT INTO game_sessions(patient_id,game_id,difficulty,total_questions,correct_answers,accuracy,reaction_time,attempts,hints_used,completed) VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)',(pid,g['id'],level['current_level'],total,correct,acc,max(0,float(d.get('reaction_time',0))),max(0,int(d.get('attempts',0))),max(0,int(d.get('hints_used',0))),bool(d.get('completed',True))))
 recent=all('SELECT accuracy,completed,hints_used FROM game_sessions WHERE patient_id=%s AND game_id=%s ORDER BY created_at DESC,id DESC LIMIT 3',(pid,g['id']))
 nxt,decision,reason=AGENTS[key].recommend(level['current_level'],recent)
 run('UPDATE patient_game_levels SET current_level=%s WHERE patient_id=%s AND game_id=%s',(nxt,pid,g['id']))
 run('INSERT INTO agent_decisions(patient_id,game_id,session_id,previous_level,recommended_level,decision,reason) VALUES(%s,%s,%s,%s,%s,%s,%s)',(pid,g['id'],sid,level['current_level'],nxt,decision,reason))
 return jsonify(accuracy=acc,previous_level=level['current_level'],next_level=nxt,decision=decision,reason=reason)
@app.get('/api/progress/<int:pid>')
@caretaker_required
def progress(pid):
 if not caretaker_owns_patient(pid): return jsonify(error='This patient is not linked to your caretaker account.'),403
 patient=one('SELECT * FROM patients WHERE id=%s',(pid,))
 if not patient: return jsonify(error='Patient not found'),404
 games=all('''SELECT g.game_key,g.game_name,p.current_level,COUNT(s.id) sessions,ROUND(AVG(s.accuracy),1) average_accuracy FROM games g JOIN patient_game_levels p ON p.game_id=g.id AND p.patient_id=%s LEFT JOIN game_sessions s ON s.game_id=g.id AND s.patient_id=%s GROUP BY g.id,g.game_key,g.game_name,p.current_level ORDER BY g.id''',(pid,pid))
 sessions=all('''SELECT g.game_name,s.difficulty,s.correct_answers,s.total_questions,s.accuracy,s.reaction_time,s.created_at FROM game_sessions s JOIN games g ON s.game_id=g.id WHERE s.patient_id=%s ORDER BY s.created_at DESC,s.id DESC LIMIT 50''',(pid,))
 decisions=all('''SELECT g.game_name,d.previous_level,d.recommended_level,d.decision,d.reason,d.created_at FROM agent_decisions d JOIN games g ON d.game_id=g.id WHERE d.patient_id=%s ORDER BY d.created_at DESC LIMIT 20''',(pid,))
 return jsonify(patient=patient,games=games,sessions=sessions,decisions=decisions)

@app.post('/api/progress/compare')
@caretaker_required
def compare_progress():
 ids=(request.get_json(silent=True) or {}).get('patient_ids') or []
 try: ids=list(dict.fromkeys(int(x) for x in ids))
 except (TypeError,ValueError): return jsonify(error='Invalid patient selection.'),400
 if not 2 <= len(ids) <= 10: return jsonify(error='Select between 2 and 10 patients to compare.'),400
 placeholders=','.join(['%s']*len(ids))
 owned=all(f'SELECT patient_id FROM caretaker_patients WHERE caretaker_id=%s AND patient_id IN ({placeholders})',[session['caretaker_id'],*ids])
 if len(owned)!=len(ids): return jsonify(error='One or more selected patients are not linked to your account.'),403
 return jsonify(all(f'''SELECT p.id,p.patient_code,p.full_name,COUNT(s.id) sessions,ROUND(AVG(s.accuracy),1) average_accuracy,MAX(s.created_at) last_activity FROM patients p LEFT JOIN game_sessions s ON s.patient_id=p.id WHERE p.id IN ({placeholders}) GROUP BY p.id,p.patient_code,p.full_name ORDER BY p.full_name''',ids))

# VoiceMorph AI integration: caretaker-managed, consent-recorded voice references.
@app.get('/api/voice/status')
def voice_status(): return jsonify(engines=engine_status())
@app.post('/api/voice/profile')
@caretaker_required
def upload_voice_profile():
 pid=request.form.get('patient_id',type=int); speaker=(request.form.get('speaker_name') or '').strip(); consent=(request.form.get('consent_text') or '').strip(); agreed=request.form.get('consent')=='true'; f=request.files.get('file')
 if not pid or not caretaker_owns_patient(pid): return jsonify(error='Select a patient linked to your caretaker account'),400
 if not agreed or len(consent)<10: return jsonify(error='Explicit speaker consent and a consent note are required'),403
 if not f: return jsonify(error='Choose a voice recording'),400
 raw=STORAGE/f'{uuid4()}_{Path(f.filename).name}'; wav=VOICES/f'{uuid4()}.wav'
 try:
  validate_audio(f); f.save(raw); save_as_wav(raw,wav); vid=str(uuid4())
  run('INSERT INTO voice_profiles(id,patient_id,speaker_name,audio_path,consent_text) VALUES(%s,%s,%s,%s,%s)',(vid,pid,speaker or 'Patient voice',str(wav),consent))
  return jsonify(id=vid,message='Consent-recorded voice profile saved')
 except Exception as e: wav.unlink(missing_ok=True); return jsonify(error=str(e)),400
 finally: raw.unlink(missing_ok=True)
@app.get('/api/voice/profile')
@caretaker_required
def voice_profiles(): return jsonify(all('SELECT v.id,v.patient_id,v.speaker_name,v.consented_at FROM voice_profiles v JOIN caretaker_patients cp ON cp.patient_id=v.patient_id WHERE cp.caretaker_id=%s ORDER BY v.consented_at DESC',(session['caretaker_id'],)))
@app.post('/api/voice/speak')
@patient_required
def voice_speak():
 d=request.get_json(silent=True) or {}; text=(d.get('text') or '').strip(); lang=d.get('language','en'); pid=session['patient_id']
 if lang not in {'en','hi','kn'}: return jsonify(error='Choose English, Hindi or Kannada'),400
 profile=one('SELECT * FROM voice_profiles WHERE patient_id=%s ORDER BY consented_at DESC LIMIT 1',(pid,))
 if not profile: return jsonify(error='No consented voice profile has been added by your caretaker.'),404
 if not text or len(text)>1200: return jsonify(error='Text must contain 1–1200 characters'),400
 out=OUTPUTS/f'{uuid4()}.wav'
 try:
  generate_speech(text,profile['audio_path'],lang,out); run('INSERT INTO voice_activity_logs(patient_id,activity_type,transcript,output_file) VALUES(%s,%s,%s,%s)',(pid,'text_to_speech',text,str(out)))
  return jsonify(audio_url='/audio/'+out.name)
 except NotImplementedError as e: return jsonify(error=str(e)),501
 except Exception as e: return jsonify(error=f'Voice generation failed: {e}'),500
@app.get('/api/voice/patient-status')
@patient_required
def patient_voice_status():
    profile = one('SELECT id,speaker_name FROM voice_profiles WHERE patient_id=%s ORDER BY consented_at DESC LIMIT 1', (session['patient_id'],))
    return jsonify(available=bool(profile), speaker_name=(profile or {}).get('speaker_name'))

@app.post('/api/voice/convert')
@patient_required
def voice_convert():
    """Transcribe a patient's recording and re-synthesise it using their consented voice profile."""
    f = request.files.get('file'); lang = request.form.get('language', 'en'); pid = session['patient_id']
    if lang not in {'en','hi','kn'}: return jsonify(error='Choose English, Hindi or Kannada'),400
    profile = one('SELECT * FROM voice_profiles WHERE patient_id=%s ORDER BY consented_at DESC LIMIT 1',(pid,))
    if not profile: return jsonify(error='No consented voice profile is available. Ask your caretaker.'),404
    if not f: return jsonify(error='Choose an audio recording'),400
    raw = STORAGE/f'{uuid4()}_{Path(f.filename).name}'; wav = STORAGE/f'{uuid4()}_source.wav'; out = OUTPUTS/f'{uuid4()}.wav'
    try:
        validate_audio(f); f.save(raw); save_as_wav(raw,wav)
        transcript = transcribe_audio(wav,lang)
        if not transcript.strip(): return jsonify(error='No speech could be recognised in this recording'),422
        generate_speech(transcript,profile['audio_path'],lang,out)
        run('INSERT INTO voice_activity_logs(patient_id,activity_type,transcript,output_file) VALUES(%s,%s,%s,%s)',(pid,'speech_conversion',transcript,str(out)))
        return jsonify(transcript=transcript,audio_url='/audio/'+out.name)
    except NotImplementedError as e: return jsonify(error=str(e)),501
    except Exception as e: return jsonify(error=f'Conversion failed: {e}'),500
    finally:
        raw.unlink(missing_ok=True); wav.unlink(missing_ok=True)

@app.get('/audio/<path:name>')
def audio_file(name):
 from flask import send_from_directory
 return send_from_directory(OUTPUTS,name,as_attachment=False)

if __name__=='__main__': app.run(host='0.0.0.0',port=int(os.getenv('PORT','5000')),debug=os.getenv('FLASK_DEBUG','false').lower()=='true')
