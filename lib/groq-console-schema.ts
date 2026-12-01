export const groqConsoleSchema = `
CREATE TABLE IF NOT EXISTS agent_groq_backup_keys (
 agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
 credential_id TEXT NOT NULL REFERENCES ai_credentials(id) ON DELETE CASCADE,
 position INTEGER NOT NULL,
 PRIMARY KEY(agent_id,credential_id),
 UNIQUE(agent_id,position)
);
ALTER TABLE agents ADD COLUMN IF NOT EXISTS lauren_speed DOUBLE PRECISION NOT NULL DEFAULT 1;
CREATE TABLE IF NOT EXISTS groq_console_tests (
 id UUID PRIMARY KEY,
 agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
 started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 ended_at TIMESTAMPTZ,
 status TEXT NOT NULL DEFAULT 'RUNNING',
 transcript JSONB NOT NULL DEFAULT '[]'::jsonb,
 timings JSONB NOT NULL DEFAULT '[]'::jsonb,
 recording BYTEA
);
CREATE INDEX IF NOT EXISTS groq_console_tests_history_idx ON groq_console_tests (agent_id,started_at DESC,id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS groq_console_tests_one_running_idx ON groq_console_tests (agent_id) WHERE status='RUNNING';
CREATE TABLE IF NOT EXISTS groq_call_usage (
 call_id TEXT NOT NULL REFERENCES agent_calls(id) ON DELETE CASCADE,
 event_id TEXT NOT NULL,
 ordinal INTEGER NOT NULL,
 recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 http_status INTEGER,
 prompt_tokens BIGINT,
 completion_tokens BIGINT,
 total_tokens BIGINT,
 remaining_tokens BIGINT,
 remaining_requests BIGINT,
 reset_tokens TEXT,
 reset_requests TEXT,
 PRIMARY KEY(call_id,event_id,ordinal)
);
ALTER TABLE groq_call_usage ADD COLUMN IF NOT EXISTS credential_id TEXT, ADD COLUMN IF NOT EXISTS cached_tokens BIGINT,
 ADD COLUMN IF NOT EXISTS token_limit BIGINT, ADD COLUMN IF NOT EXISTS request_limit BIGINT;
CREATE INDEX IF NOT EXISTS groq_call_usage_credential_idx ON groq_call_usage(credential_id,recorded_at DESC);
CREATE INDEX IF NOT EXISTS groq_call_usage_time_idx ON groq_call_usage(recorded_at DESC);
CREATE TABLE IF NOT EXISTS groq_test_usage (
 test_id UUID NOT NULL REFERENCES groq_console_tests(id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL,
 recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 credential_id TEXT,
 http_status INTEGER,
 prompt_tokens BIGINT,
 completion_tokens BIGINT,
 total_tokens BIGINT,
 cached_tokens BIGINT,
 remaining_tokens BIGINT,
 remaining_requests BIGINT,
 reset_tokens TEXT,
 reset_requests TEXT,
 token_limit BIGINT,
 request_limit BIGINT,
 PRIMARY KEY(test_id,ordinal)
);
CREATE OR REPLACE VIEW groq_console_usage_events AS
 SELECT 'campaign'::text kind,c.agent_id,u.call_id session_id,u.ordinal,u.recorded_at,COALESCE(u.credential_id,NULLIF(c.script_snapshot->>'groqCredentialId','')) credential_id,u.http_status,
 u.prompt_tokens,u.completion_tokens,u.total_tokens,u.cached_tokens,u.remaining_tokens,u.remaining_requests,u.reset_tokens,u.reset_requests,u.token_limit,u.request_limit
 FROM groq_call_usage u JOIN agent_calls c ON c.id=u.call_id
 WHERE c.telephony_provider IN ('VICIDIAL','AUDIOSOCKET')
 UNION ALL
 SELECT 'test'::text,t.agent_id,u.test_id::text,u.ordinal,u.recorded_at,u.credential_id,u.http_status,
 u.prompt_tokens,u.completion_tokens,u.total_tokens,u.cached_tokens,u.remaining_tokens,u.remaining_requests,u.reset_tokens,u.reset_requests,u.token_limit,u.request_limit
 FROM groq_test_usage u JOIN groq_console_tests t ON t.id=u.test_id;
`;
