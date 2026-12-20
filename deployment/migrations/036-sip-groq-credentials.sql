BEGIN;
CREATE TABLE IF NOT EXISTS sip_groq_credentials (
  connection_id text NOT NULL REFERENCES voip_connections(id),
  runtime_agent_id text NOT NULL,
  credential_id text NOT NULL REFERENCES ai_credentials(id) ON DELETE RESTRICT,
  assigned_by text NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(connection_id,runtime_agent_id)
);
COMMIT;
