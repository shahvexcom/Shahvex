BEGIN;
ALTER TABLE IF EXISTS calling_profiles
  DROP CONSTRAINT IF EXISTS calling_profiles_integration_check;
ALTER TABLE IF EXISTS calling_profiles ADD CONSTRAINT calling_profiles_integration_check
  CHECK (integration IN ('audiosocket-ollama','audiosocket-groq','sip-groq','sip-cerebras'));
COMMIT;
