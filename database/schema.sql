CREATE DATABASE IF NOT EXISTS mindcare_db CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE mindcare_db;
CREATE TABLE IF NOT EXISTS patients (
 id INT AUTO_INCREMENT PRIMARY KEY, patient_code VARCHAR(30) UNIQUE NOT NULL,
 full_name VARCHAR(120) NOT NULL, email VARCHAR(120), age INT, caregiver_name VARCHAR(120),
 created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS games (
 id INT AUTO_INCREMENT PRIMARY KEY, game_key VARCHAR(40) UNIQUE NOT NULL, game_name VARCHAR(100) NOT NULL
);
INSERT IGNORE INTO games(game_key,game_name) VALUES ('sequence','Sequence Memory'),('missing_object','Missing Object'),('association','Picture Association'),('recognition','Picture Recognition');
CREATE TABLE IF NOT EXISTS patient_game_levels (
 id INT AUTO_INCREMENT PRIMARY KEY, patient_id INT NOT NULL, game_id INT NOT NULL,
 current_level ENUM('Easy','Medium','Hard') DEFAULT 'Easy', updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 UNIQUE KEY uq_pg(patient_id,game_id), FOREIGN KEY(patient_id) REFERENCES patients(id) ON DELETE CASCADE,
 FOREIGN KEY(game_id) REFERENCES games(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS game_sessions (
 id BIGINT AUTO_INCREMENT PRIMARY KEY, patient_id INT NOT NULL, game_id INT NOT NULL,
 difficulty ENUM('Easy','Medium','Hard') NOT NULL, total_questions INT NOT NULL, correct_answers INT NOT NULL,
 accuracy DECIMAL(5,2) NOT NULL, reaction_time DECIMAL(8,2) DEFAULT 0, attempts INT DEFAULT 0,
 hints_used INT DEFAULT 0, completed BOOLEAN DEFAULT TRUE, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_patient_game_date(patient_id,game_id,created_at),
 FOREIGN KEY(patient_id) REFERENCES patients(id) ON DELETE CASCADE, FOREIGN KEY(game_id) REFERENCES games(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS agent_decisions (
 id BIGINT AUTO_INCREMENT PRIMARY KEY, patient_id INT NOT NULL, game_id INT NOT NULL, session_id BIGINT,
 previous_level ENUM('Easy','Medium','Hard') NOT NULL, recommended_level ENUM('Easy','Medium','Hard') NOT NULL,
 decision VARCHAR(30), reason VARCHAR(500), created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(patient_id) REFERENCES patients(id) ON DELETE CASCADE, FOREIGN KEY(game_id) REFERENCES games(id) ON DELETE CASCADE,
 FOREIGN KEY(session_id) REFERENCES game_sessions(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS voice_profiles (
 id CHAR(36) PRIMARY KEY, patient_id INT NOT NULL, speaker_name VARCHAR(120) NOT NULL,
 audio_path VARCHAR(500) NOT NULL, consent_text TEXT NOT NULL, consented_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(patient_id) REFERENCES patients(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS voice_activity_logs (
 id BIGINT AUTO_INCREMENT PRIMARY KEY, patient_id INT NOT NULL, activity_type VARCHAR(40) NOT NULL,
 transcript TEXT, output_file VARCHAR(500), created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(patient_id) REFERENCES patients(id) ON DELETE CASCADE
);


-- Multi-caretaker accounts, email OTPs and per-caretaker patient access
CREATE TABLE IF NOT EXISTS caretakers (
 id INT AUTO_INCREMENT PRIMARY KEY, caretaker_code VARCHAR(40) NOT NULL UNIQUE, full_name VARCHAR(120) NOT NULL,
 email VARCHAR(190) NOT NULL UNIQUE, password_hash VARCHAR(255) NOT NULL DEFAULT '',
 is_verified BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS caretaker_otps (
 id BIGINT AUTO_INCREMENT PRIMARY KEY, caretaker_id INT NOT NULL, otp_hash VARCHAR(255) NOT NULL,
 expires_at DATETIME NOT NULL, attempts INT NOT NULL DEFAULT 0, max_attempts INT NOT NULL DEFAULT 5,
 used BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_caretaker_otp(caretaker_id,created_at), FOREIGN KEY(caretaker_id) REFERENCES caretakers(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS caretaker_patients (
 caretaker_id INT NOT NULL, patient_id INT NOT NULL, linked_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(caretaker_id,patient_id), FOREIGN KEY(caretaker_id) REFERENCES caretakers(id) ON DELETE CASCADE,
 FOREIGN KEY(patient_id) REFERENCES patients(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS patient_preferences (
 patient_id INT PRIMARY KEY,
 preferred_language VARCHAR(10) NULL,
 voice_enabled BOOLEAN NOT NULL DEFAULT TRUE,
 auto_repeat_enabled BOOLEAN NOT NULL DEFAULT TRUE,
 repetition_interval INT NOT NULL DEFAULT 30,
 speech_speed DECIMAL(3,2) NOT NULL DEFAULT 1.00,
 speech_volume DECIMAL(3,2) NOT NULL DEFAULT 1.00,
 updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 FOREIGN KEY(patient_id) REFERENCES patients(id) ON DELETE CASCADE
);
