'use strict';

const canonicalCallingScriptSchema= `
CREATE TABLE IF NOT EXISTS canonical_calling_script_versions(
  id text PRIMARY KEY, campaign_id text NOT NULL REFERENCES campaign_definitions(id),
  source text NOT NULL CHECK(char_length(source) BETWEEN 1 AND 200000),
  digest text NOT NULL, actor_id text NOT NULL REFERENCES agents(id),
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(campaign_id,id)
);
ALTER TABLE canonical_calling_script_versions ADD COLUMN IF NOT EXISTS execution_source text
  CHECK(execution_source IS NULL OR char_length(execution_source) BETWEEN 1 AND 200000);
CREATE TABLE IF NOT EXISTS canonical_calling_publications(
  campaign_id text PRIMARY KEY REFERENCES campaign_definitions(id), revision text NOT NULL,
  FOREIGN KEY(campaign_id,revision) REFERENCES canonical_calling_script_versions(campaign_id,id)
);
CREATE TABLE IF NOT EXISTS canonical_sip_script_drafts(
  campaign_id text PRIMARY KEY REFERENCES campaign_definitions(id),
  source text NOT NULL CHECK(char_length(source) BETWEEN 1 AND 200000),
  execution_source text CHECK(execution_source IS NULL OR char_length(execution_source) BETWEEN 1 AND 200000),
  revision text NOT NULL, actor_id text NOT NULL REFERENCES agents(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
`;

module.exports = { canonicalCallingScriptSchema };
