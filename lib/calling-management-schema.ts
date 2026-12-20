export const callingManagementSchema = `
CREATE TABLE IF NOT EXISTS calling_profiles(
 id uuid PRIMARY KEY, owner_id text NOT NULL REFERENCES agents(id),
 connection_id text NOT NULL REFERENCES voip_connections(id), campaign_id text REFERENCES campaign_definitions(id),
 integration text NOT NULL CHECK(integration IN ('audiosocket-ollama','audiosocket-groq','sip-groq','sip-cerebras')),
 extension text NOT NULL, remote_agent text NOT NULL, config jsonb NOT NULL,
 revision uuid NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(connection_id,remote_agent));
CREATE UNIQUE INDEX IF NOT EXISTS calling_profiles_audio_extension ON calling_profiles(connection_id,extension)
 WHERE integration IN ('audiosocket-ollama','audiosocket-groq');
CREATE TABLE IF NOT EXISTS calling_management_audit(
 id uuid PRIMARY KEY, actor text NOT NULL REFERENCES agents(id), subject text NOT NULL,
 action text NOT NULL, before_state jsonb, after_state jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS calling_script_workspaces(
 campaign_id text PRIMARY KEY REFERENCES campaign_definitions(id), revision uuid NOT NULL,
 draft text NOT NULL, published_revision uuid);
CREATE TABLE IF NOT EXISTS calling_script_versions(
 id uuid PRIMARY KEY, campaign_id text NOT NULL REFERENCES campaign_definitions(id),
 source text NOT NULL, actor text NOT NULL REFERENCES agents(id), created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS calling_script_versions_campaign_idx ON calling_script_versions(campaign_id,created_at DESC);
`;
