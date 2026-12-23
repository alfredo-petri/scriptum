-- Scriptum 0.5.0: automation catalog, budgets, runs, approvals, retention and agent schedules (spec 004).
-- Additive and transactional; writers from 0.4.x may continue online. Locks follow the canonical order.

LOCK TABLE scriptum_posts IN EXCLUSIVE MODE;
LOCK TABLE scriptum_publications IN SHARE MODE;
LOCK TABLE scriptum_revisions IN SHARE MODE;
LOCK TABLE scriptum_proposals IN SHARE MODE;
LOCK TABLE scriptum_media IN SHARE MODE;

CREATE TABLE scriptum_skills (
  organization_id text NOT NULL,
  id uuid NOT NULL,
  key text NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id),
  CONSTRAINT scriptum_skills_org_key UNIQUE (organization_id, key)
);

CREATE TABLE scriptum_skill_versions (
  organization_id text NOT NULL,
  id uuid NOT NULL,
  skill_id uuid NOT NULL,
  number integer NOT NULL,
  instructions text NOT NULL,
  required_tools jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id),
  CONSTRAINT scriptum_skill_versions_number_key UNIQUE (organization_id, skill_id, number),
  CONSTRAINT scriptum_skill_versions_number_check CHECK (number > 0),
  CONSTRAINT scriptum_skill_versions_instructions_check CHECK (octet_length(instructions) <= 65536),
  CONSTRAINT scriptum_skill_versions_skill_fkey FOREIGN KEY (organization_id, skill_id) REFERENCES scriptum_skills (organization_id, id)
);

CREATE TABLE scriptum_agents (
  organization_id text NOT NULL,
  id uuid NOT NULL,
  key text NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  state text NOT NULL DEFAULT 'active',
  current_version_id uuid,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id),
  CONSTRAINT scriptum_agents_org_key UNIQUE (organization_id, key),
  CONSTRAINT scriptum_agents_state_check CHECK (state IN ('active', 'archived'))
);

CREATE TABLE scriptum_agent_versions (
  organization_id text NOT NULL,
  id uuid NOT NULL,
  agent_id uuid NOT NULL,
  number integer NOT NULL,
  instructions text NOT NULL,
  model jsonb NOT NULL,
  tools jsonb NOT NULL DEFAULT '[]'::jsonb,
  autonomy text NOT NULL,
  outputs jsonb NOT NULL DEFAULT '[]'::jsonb,
  limits jsonb NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id),
  CONSTRAINT scriptum_agent_versions_number_key UNIQUE (organization_id, agent_id, number),
  CONSTRAINT scriptum_agent_versions_agent_id_id_key UNIQUE (organization_id, agent_id, id),
  CONSTRAINT scriptum_agent_versions_number_check CHECK (number > 0),
  CONSTRAINT scriptum_agent_versions_instructions_check CHECK (octet_length(instructions) <= 65536),
  CONSTRAINT scriptum_agent_versions_autonomy_check CHECK (autonomy IN ('supervised', 'propose')),
  CONSTRAINT scriptum_agent_versions_agent_fkey FOREIGN KEY (organization_id, agent_id) REFERENCES scriptum_agents (organization_id, id)
);

CREATE TABLE scriptum_agent_version_skills (
  organization_id text NOT NULL,
  agent_version_id uuid NOT NULL,
  skill_version_id uuid NOT NULL,
  ordinal smallint NOT NULL CHECK (ordinal >= 0),
  PRIMARY KEY (organization_id, agent_version_id, skill_version_id),
  CONSTRAINT scriptum_agent_version_skills_version_fkey FOREIGN KEY (organization_id, agent_version_id) REFERENCES scriptum_agent_versions (organization_id, id),
  CONSTRAINT scriptum_agent_version_skills_skill_fkey FOREIGN KEY (organization_id, skill_version_id) REFERENCES scriptum_skill_versions (organization_id, id)
);

CREATE TABLE scriptum_budgets (
  organization_id text NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY,
  agent_id uuid,
  limit_micros bigint,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id),
  CONSTRAINT scriptum_budgets_limit_check CHECK (limit_micros IS NULL OR limit_micros >= 0),
  CONSTRAINT scriptum_budgets_agent_fkey FOREIGN KEY (organization_id, agent_id) REFERENCES scriptum_agents (organization_id, id)
);
CREATE UNIQUE INDEX scriptum_budgets_org_scope ON scriptum_budgets (organization_id) WHERE agent_id IS NULL;
CREATE UNIQUE INDEX scriptum_budgets_agent_scope ON scriptum_budgets (organization_id, agent_id) WHERE agent_id IS NOT NULL;

CREATE TABLE scriptum_budget_periods (
  organization_id text NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY,
  agent_id uuid,
  period text NOT NULL,
  limit_micros bigint,
  settled_micros bigint NOT NULL DEFAULT 0,
  reserved_micros bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id),
  CONSTRAINT scriptum_budget_periods_period_check CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT scriptum_budget_periods_limit_check CHECK (limit_micros IS NULL OR limit_micros >= 0),
  CONSTRAINT scriptum_budget_periods_settled_check CHECK (settled_micros >= 0),
  CONSTRAINT scriptum_budget_periods_reserved_check CHECK (reserved_micros >= 0),
  CONSTRAINT scriptum_budget_periods_agent_fkey FOREIGN KEY (organization_id, agent_id) REFERENCES scriptum_agents (organization_id, id)
);
CREATE UNIQUE INDEX scriptum_budget_periods_org_scope ON scriptum_budget_periods (organization_id, period) WHERE agent_id IS NULL;
CREATE UNIQUE INDEX scriptum_budget_periods_agent_scope ON scriptum_budget_periods (organization_id, agent_id, period) WHERE agent_id IS NOT NULL;

CREATE TABLE scriptum_runs (
  organization_id text NOT NULL,
  id uuid NOT NULL,
  intent_id text NOT NULL,
  intent_payload_hash text NOT NULL,
  delegator_id text NOT NULL,
  delegation_id text,
  agent_id uuid NOT NULL,
  agent_version_id uuid NOT NULL,
  agent_version text NOT NULL,
  capability jsonb NOT NULL,
  limits jsonb NOT NULL,
  skills jsonb NOT NULL DEFAULT '[]'::jsonb,
  fixed_tools jsonb NOT NULL DEFAULT '[]'::jsonb,
  tool_descriptors jsonb NOT NULL DEFAULT '[]'::jsonb,
  state text NOT NULL,
  end_reason text,
  current_attempt integer NOT NULL DEFAULT 0,
  task_kind text NOT NULL,
  post_id uuid NOT NULL,
  source_language text,
  target_language text NOT NULL,
  read_languages text[] NOT NULL,
  task_input jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  started_at timestamptz,
  ended_at timestamptz,
  purged_at timestamptz,
  active_ms bigint NOT NULL DEFAULT 0,
  active_since timestamptz,
  lease_hash text,
  lease_expires_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id),
  CONSTRAINT scriptum_runs_intent_key UNIQUE (organization_id, delegator_id, intent_id),
  CONSTRAINT scriptum_runs_state_check CHECK (state IN ('queued', 'running', 'awaiting_approval', 'succeeded', 'failed', 'cancelled')),
  CONSTRAINT scriptum_runs_end_reason_check CHECK (end_reason IS NULL OR end_reason IN ('completed', 'worker_failed', 'cancelled', 'revoked', 'agent_archived', 'budget_exhausted', 'step_limit', 'tool_call_limit', 'deadline', 'max_age', 'attempts_exhausted', 'tool_changed')),
  CONSTRAINT scriptum_runs_attempt_check CHECK (current_attempt >= 0),
  CONSTRAINT scriptum_runs_task_kind_check CHECK (task_kind IN ('revision', 'translation')),
  CONSTRAINT scriptum_runs_scope_check CHECK (((task_kind = 'revision' AND source_language IS NULL) OR (task_kind = 'translation' AND source_language IS NOT NULL)) AND (task_kind <> 'translation' OR source_language <> target_language) AND target_language = ANY(read_languages) AND (task_kind <> 'translation' OR source_language = ANY(read_languages))),
  CONSTRAINT scriptum_runs_active_check CHECK (active_ms >= 0),
  CONSTRAINT scriptum_runs_post_fkey FOREIGN KEY (organization_id, post_id) REFERENCES scriptum_posts (organization_id, id),
  CONSTRAINT scriptum_runs_agent_fkey FOREIGN KEY (organization_id, agent_id) REFERENCES scriptum_agents (organization_id, id),
  CONSTRAINT scriptum_runs_agent_version_fkey FOREIGN KEY (organization_id, agent_id, agent_version_id) REFERENCES scriptum_agent_versions (organization_id, agent_id, id)
);
CREATE INDEX scriptum_runs_active ON scriptum_runs (organization_id, id) WHERE state IN ('queued', 'running', 'awaiting_approval');
CREATE INDEX scriptum_runs_created ON scriptum_runs (organization_id, created_at, id);
CREATE INDEX scriptum_runs_retention ON scriptum_runs (organization_id, ended_at, id) WHERE purged_at IS NULL AND ended_at IS NOT NULL;

CREATE TABLE scriptum_run_memory (
  organization_id text NOT NULL,
  run_id uuid NOT NULL,
  required boolean NOT NULL DEFAULT false,
  epoch bigint NOT NULL DEFAULT 0,
  sealed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, run_id),
  CONSTRAINT scriptum_run_memory_epoch_check CHECK (epoch >= 0),
  CONSTRAINT scriptum_run_memory_run_fkey FOREIGN KEY (organization_id, run_id) REFERENCES scriptum_runs (organization_id, id)
);

CREATE TABLE scriptum_run_attempts (
  organization_id text NOT NULL,
  run_id uuid NOT NULL,
  attempt integer NOT NULL,
  lease_hash text NOT NULL,
  executor_id text NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_ms integer NOT NULL,
  lease_expires_at timestamptz NOT NULL,
  ended_at timestamptz,
  end_reason text,
  PRIMARY KEY (organization_id, run_id, attempt),
  CONSTRAINT scriptum_run_attempts_attempt_check CHECK (attempt > 0),
  CONSTRAINT scriptum_run_attempts_lease_ms_check CHECK (lease_ms > 0),
  CONSTRAINT scriptum_run_attempts_end_reason_check CHECK (end_reason IS NULL OR end_reason IN ('completed', 'worker_failed', 'cancelled', 'revoked', 'agent_archived', 'budget_exhausted', 'step_limit', 'tool_call_limit', 'deadline', 'max_age', 'attempts_exhausted', 'tool_changed')),
  CONSTRAINT scriptum_run_attempts_run_fkey FOREIGN KEY (organization_id, run_id) REFERENCES scriptum_runs (organization_id, id)
);

CREATE TABLE scriptum_run_steps (
  organization_id text NOT NULL,
  run_id uuid NOT NULL,
  step_index integer NOT NULL,
  attempt integer NOT NULL,
  estimated_input_tokens bigint NOT NULL,
  granted_max_output_tokens bigint NOT NULL,
  reserved_micros bigint NOT NULL,
  cost_micros bigint,
  input_tokens bigint,
  output_tokens bigint,
  duration_ms bigint,
  finish_reason text,
  settled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, run_id, step_index),
  CONSTRAINT scriptum_run_steps_step_check CHECK (step_index >= 0),
  CONSTRAINT scriptum_run_steps_attempt_check CHECK (attempt > 0),
  CONSTRAINT scriptum_run_steps_estimated_check CHECK (estimated_input_tokens >= 0),
  CONSTRAINT scriptum_run_steps_granted_check CHECK (granted_max_output_tokens >= 0),
  CONSTRAINT scriptum_run_steps_reserved_check CHECK (reserved_micros >= 0),
  CONSTRAINT scriptum_run_steps_cost_check CHECK (cost_micros IS NULL OR cost_micros >= 0),
  CONSTRAINT scriptum_run_steps_input_check CHECK (input_tokens IS NULL OR input_tokens >= 0),
  CONSTRAINT scriptum_run_steps_output_check CHECK (output_tokens IS NULL OR output_tokens >= 0),
  CONSTRAINT scriptum_run_steps_duration_check CHECK (duration_ms IS NULL OR duration_ms >= 0),
  CONSTRAINT scriptum_run_steps_run_fkey FOREIGN KEY (organization_id, run_id) REFERENCES scriptum_runs (organization_id, id)
);
CREATE UNIQUE INDEX scriptum_run_steps_reservation_key ON scriptum_run_steps (organization_id, run_id, step_index, attempt);
CREATE INDEX scriptum_run_steps_open ON scriptum_run_steps (organization_id, run_id) WHERE settled_at IS NULL;

CREATE TABLE scriptum_run_tool_calls (
  organization_id text NOT NULL,
  run_id uuid NOT NULL,
  tool_call_id text NOT NULL,
  tool text NOT NULL,
  step_index integer NOT NULL,
  args_hash text NOT NULL,
  situation text NOT NULL,
  status text,
  bytes integer,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, run_id, tool_call_id),
  CONSTRAINT scriptum_run_tool_calls_step_check CHECK (step_index >= 0),
  CONSTRAINT scriptum_run_tool_calls_situation_check CHECK (situation IN ('pending', 'approved', 'allowed', 'executed', 'denied', 'expired', 'cancelled', 'invalid_input')),
  CONSTRAINT scriptum_run_tool_calls_status_check CHECK (status IS NULL OR status IN ('ok', 'error', 'timeout')),
  CONSTRAINT scriptum_run_tool_calls_bytes_check CHECK (bytes IS NULL OR bytes >= 0),
  CONSTRAINT scriptum_run_tool_calls_result_pair_check CHECK ((status IS NULL) = (bytes IS NULL)),
  CONSTRAINT scriptum_run_tool_calls_args_hash_check CHECK (args_hash = 'invalid-json' OR args_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT scriptum_run_tool_calls_run_fkey FOREIGN KEY (organization_id, run_id) REFERENCES scriptum_runs (organization_id, id)
);

CREATE TABLE scriptum_approvals (
  organization_id text NOT NULL,
  id uuid NOT NULL,
  run_id uuid NOT NULL,
  tool_call_id text NOT NULL,
  tool text NOT NULL,
  effect text NOT NULL,
  arguments jsonb,
  state text NOT NULL,
  decided_by text,
  decided_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id),
  CONSTRAINT scriptum_approvals_call_key UNIQUE (organization_id, run_id, tool_call_id),
  CONSTRAINT scriptum_approvals_effect_check CHECK (effect IN ('read', 'external', 'propose')),
  CONSTRAINT scriptum_approvals_state_check CHECK (state IN ('pending', 'approved', 'denied', 'expired', 'cancelled')),
  CONSTRAINT scriptum_approvals_run_fkey FOREIGN KEY (organization_id, run_id) REFERENCES scriptum_runs (organization_id, id),
  CONSTRAINT scriptum_approvals_tool_call_fkey FOREIGN KEY (organization_id, run_id, tool_call_id) REFERENCES scriptum_run_tool_calls (organization_id, run_id, tool_call_id)
);

CREATE TABLE scriptum_budget_ledger (
  organization_id text NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY,
  agent_id uuid,
  period text NOT NULL,
  run_id uuid,
  kind text NOT NULL,
  amount_micros bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id),
  CONSTRAINT scriptum_budget_ledger_period_check CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT scriptum_budget_ledger_kind_check CHECK (kind IN ('reserve', 'settle', 'release', 'debit')),
  CONSTRAINT scriptum_budget_ledger_agent_fkey FOREIGN KEY (organization_id, agent_id) REFERENCES scriptum_agents (organization_id, id),
  CONSTRAINT scriptum_budget_ledger_run_fkey FOREIGN KEY (organization_id, run_id) REFERENCES scriptum_runs (organization_id, id)
);

CREATE TABLE scriptum_agent_schedules (
  organization_id text NOT NULL,
  id uuid NOT NULL,
  agent_id uuid NOT NULL,
  agent_version_id uuid NOT NULL,
  owner_id text NOT NULL,
  task_input jsonb,
  task_kind text NOT NULL,
  post_id uuid NOT NULL,
  source_language text,
  target_language text NOT NULL,
  read_languages text[] NOT NULL,
  interval_minutes integer NOT NULL,
  anchor_at timestamptz NOT NULL,
  start_at timestamptz NOT NULL,
  next_run_at timestamptz,
  limits jsonb NOT NULL,
  state text NOT NULL,
  suspension_reason text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  cancelled_at timestamptz,
  PRIMARY KEY (organization_id, id),
  CONSTRAINT scriptum_agent_schedules_interval_check CHECK (interval_minutes >= 15 AND interval_minutes <= 10080),
  CONSTRAINT scriptum_agent_schedules_state_check CHECK (state IN ('active', 'suspended', 'cancelled')),
  CONSTRAINT scriptum_agent_schedules_task_kind_check CHECK (task_kind IN ('revision', 'translation')),
  CONSTRAINT scriptum_agent_schedules_scope_check CHECK (((task_kind = 'revision' AND source_language IS NULL) OR (task_kind = 'translation' AND source_language IS NOT NULL)) AND (task_kind <> 'translation' OR source_language <> target_language) AND target_language = ANY(read_languages) AND (task_kind <> 'translation' OR source_language = ANY(read_languages))),
  CONSTRAINT scriptum_agent_schedules_input_check CHECK ((state = 'cancelled' AND task_input IS NULL) OR (state IN ('active', 'suspended') AND task_input IS NOT NULL)),
  CONSTRAINT scriptum_agent_schedules_agent_fkey FOREIGN KEY (organization_id, agent_id) REFERENCES scriptum_agents (organization_id, id),
  CONSTRAINT scriptum_agent_schedules_version_fkey FOREIGN KEY (organization_id, agent_id, agent_version_id) REFERENCES scriptum_agent_versions (organization_id, agent_id, id),
  CONSTRAINT scriptum_agent_schedules_post_fkey FOREIGN KEY (organization_id, post_id) REFERENCES scriptum_posts (organization_id, id)
);
-- Rotation of the scheduler (0.6.0); cancelled schedules leave it.
CREATE INDEX scriptum_agent_schedules_open ON scriptum_agent_schedules (organization_id, id) WHERE state IN ('active', 'suspended');

CREATE TABLE scriptum_agent_schedule_triggers (
  organization_id text NOT NULL,
  schedule_id uuid NOT NULL,
  slot timestamptz NOT NULL,
  run_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, schedule_id, slot),
  CONSTRAINT scriptum_agent_schedule_triggers_schedule_fkey FOREIGN KEY (organization_id, schedule_id) REFERENCES scriptum_agent_schedules (organization_id, id),
  CONSTRAINT scriptum_agent_schedule_triggers_run_fkey FOREIGN KEY (organization_id, run_id) REFERENCES scriptum_runs (organization_id, id)
);

CREATE TABLE scriptum_retention_decisions (
  organization_id text NOT NULL,
  decision_id uuid NOT NULL,
  run_id uuid NOT NULL,
  trigger text NOT NULL,
  actor_id text,
  policy_version bigint,
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  remove_required boolean NOT NULL,
  fence_epoch bigint,
  remove_confirmed_at timestamptz,
  state text NOT NULL,
  completed_at timestamptz,
  PRIMARY KEY (organization_id, decision_id),
  CONSTRAINT scriptum_retention_decisions_run_key UNIQUE (organization_id, run_id),
  CONSTRAINT scriptum_retention_decisions_run_decision_key UNIQUE (organization_id, run_id, decision_id),
  CONSTRAINT scriptum_retention_decisions_trigger_check CHECK (trigger IN ('manual', 'automatic')),
  CONSTRAINT scriptum_retention_decisions_actor_check CHECK ((trigger = 'manual' AND actor_id IS NOT NULL) OR (trigger = 'automatic' AND actor_id IS NULL)),
  CONSTRAINT scriptum_retention_decisions_fence_check CHECK ((remove_required AND fence_epoch IS NOT NULL) OR (NOT remove_required AND fence_epoch IS NULL)),
  CONSTRAINT scriptum_retention_decisions_confirmed_check CHECK (remove_required OR remove_confirmed_at IS NULL),
  CONSTRAINT scriptum_retention_decisions_state_check CHECK (state IN ('authorized', 'completed')),
  CONSTRAINT scriptum_retention_decisions_completed_check CHECK ((state = 'completed') = (completed_at IS NOT NULL)),
  CONSTRAINT scriptum_retention_decisions_run_fkey FOREIGN KEY (organization_id, run_id) REFERENCES scriptum_runs (organization_id, id)
);

CREATE TABLE scriptum_retention_attempts (
  organization_id text NOT NULL,
  attempt_id uuid NOT NULL DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL,
  decision_id uuid NOT NULL,
  attempt integer NOT NULL,
  token_hash text NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempt_expires_at timestamptz NOT NULL,
  superseded_at timestamptz,
  done_at timestamptz,
  PRIMARY KEY (organization_id, attempt_id),
  CONSTRAINT scriptum_retention_attempts_number_key UNIQUE (organization_id, run_id, attempt),
  CONSTRAINT scriptum_retention_attempts_attempt_check CHECK (attempt > 0),
  CONSTRAINT scriptum_retention_attempts_done_check CHECK (NOT (superseded_at IS NOT NULL AND done_at IS NOT NULL)),
  CONSTRAINT scriptum_retention_attempts_run_fkey FOREIGN KEY (organization_id, run_id) REFERENCES scriptum_runs (organization_id, id),
  CONSTRAINT scriptum_retention_attempts_decision_fkey FOREIGN KEY (organization_id, run_id, decision_id) REFERENCES scriptum_retention_decisions (organization_id, run_id, decision_id)
);
CREATE UNIQUE INDEX scriptum_retention_attempts_current ON scriptum_retention_attempts (organization_id, run_id) WHERE superseded_at IS NULL AND done_at IS NULL;

CREATE TABLE scriptum_agent_schedule_resumptions (
  organization_id text NOT NULL,
  schedule_id uuid NOT NULL,
  resumed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  resumed_by text NOT NULL,
  PRIMARY KEY (organization_id, schedule_id, resumed_at),
  CONSTRAINT scriptum_agent_schedule_resumptions_schedule_fkey FOREIGN KEY (organization_id, schedule_id) REFERENCES scriptum_agent_schedules (organization_id, id)
);

-- Proposals evolve into the discriminated kind while preserving legacy translation rows untouched.
ALTER TABLE scriptum_proposals
  ADD COLUMN kind text NOT NULL DEFAULT 'translation',
  ADD COLUMN run_id uuid,
  ADD COLUMN tool_call_id text,
  ADD COLUMN agent_id uuid,
  ADD COLUMN agent_version_id uuid,
  ALTER COLUMN operation_id DROP NOT NULL,
  ALTER COLUMN source_language DROP NOT NULL,
  ALTER COLUMN source_revision_id DROP NOT NULL,
  ALTER COLUMN usage DROP NOT NULL;

ALTER TABLE scriptum_proposals
  ADD CONSTRAINT scriptum_proposals_kind_check CHECK (kind IN ('translation', 'revision')),
  ADD CONSTRAINT scriptum_proposals_origin_check CHECK (
    (kind = 'translation' AND ((run_id IS NULL AND tool_call_id IS NULL AND agent_id IS NULL AND agent_version_id IS NULL)
      OR (run_id IS NOT NULL AND tool_call_id IS NOT NULL AND agent_id IS NOT NULL AND agent_version_id IS NOT NULL)))
    OR (kind = 'revision' AND run_id IS NOT NULL AND tool_call_id IS NOT NULL AND agent_id IS NOT NULL AND agent_version_id IS NOT NULL)
  ),
  ADD CONSTRAINT scriptum_proposals_translation_fields_check CHECK (
    (kind = 'revision' AND operation_id IS NULL AND source_language IS NULL AND source_revision_id IS NULL)
    OR (kind = 'translation' AND operation_id IS NOT NULL AND source_language IS NOT NULL AND source_revision_id IS NOT NULL)
  ),
  ADD CONSTRAINT scriptum_proposals_usage_check CHECK (kind <> 'revision' OR usage IS NULL);

ALTER TABLE scriptum_proposals
  ADD CONSTRAINT scriptum_proposals_tool_call_fkey FOREIGN KEY (organization_id, run_id, tool_call_id) REFERENCES scriptum_run_tool_calls (organization_id, run_id, tool_call_id),
  ADD CONSTRAINT scriptum_proposals_agent_fkey FOREIGN KEY (organization_id, agent_id) REFERENCES scriptum_agents (organization_id, id),
  ADD CONSTRAINT scriptum_proposals_agent_version_fkey FOREIGN KEY (organization_id, agent_id, agent_version_id) REFERENCES scriptum_agent_versions (organization_id, agent_id, id);

CREATE UNIQUE INDEX scriptum_proposals_run_tool_call ON scriptum_proposals (organization_id, run_id, tool_call_id) WHERE run_id IS NOT NULL;

-- Catalog validation: the current version pointer must belong to the same agent and organization.
CREATE FUNCTION scriptum_validate_agent_current_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.current_version_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM scriptum_agent_versions v
    WHERE v.organization_id = NEW.organization_id AND v.id = NEW.current_version_id AND v.agent_id = NEW.id
  ) THEN
    RAISE EXCEPTION 'scriptum agent current version must belong to the agent';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER scriptum_agents_current_version_check
  BEFORE INSERT OR UPDATE OF current_version_id ON scriptum_agents
  FOR EACH ROW EXECUTE FUNCTION scriptum_validate_agent_current_version();

-- Immutable versions, links, ledger and resumption audit.
CREATE FUNCTION scriptum_freeze_immutable_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'scriptum row is immutable';
END $$;

CREATE TRIGGER scriptum_skill_versions_immutable BEFORE UPDATE OR DELETE ON scriptum_skill_versions
  FOR EACH ROW EXECUTE FUNCTION scriptum_freeze_immutable_row();
CREATE TRIGGER scriptum_agent_versions_immutable BEFORE UPDATE OR DELETE ON scriptum_agent_versions
  FOR EACH ROW EXECUTE FUNCTION scriptum_freeze_immutable_row();
CREATE TRIGGER scriptum_agent_version_skills_immutable BEFORE UPDATE OR DELETE ON scriptum_agent_version_skills
  FOR EACH ROW EXECUTE FUNCTION scriptum_freeze_immutable_row();
CREATE TRIGGER scriptum_budget_ledger_immutable BEFORE UPDATE OR DELETE ON scriptum_budget_ledger
  FOR EACH ROW EXECUTE FUNCTION scriptum_freeze_immutable_row();
CREATE TRIGGER scriptum_agent_schedule_resumptions_immutable BEFORE UPDATE OR DELETE ON scriptum_agent_schedule_resumptions
  FOR EACH ROW EXECUTE FUNCTION scriptum_freeze_immutable_row();

-- Run memory: required only grows false -> true, epoch never decreases, seal is write-once, no delete.
CREATE FUNCTION scriptum_guard_run_memory() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'scriptum run memory cannot be deleted'; END IF;
  IF (NEW.organization_id, NEW.run_id) IS DISTINCT FROM (OLD.organization_id, OLD.run_id) THEN
    RAISE EXCEPTION 'scriptum run memory identity is immutable';
  END IF;
  IF OLD.required AND NOT NEW.required THEN RAISE EXCEPTION 'scriptum run memory required cannot be cleared'; END IF;
  IF NEW.epoch < OLD.epoch THEN RAISE EXCEPTION 'scriptum run memory epoch cannot decrease'; END IF;
  IF OLD.sealed_at IS NOT NULL AND NEW.sealed_at IS DISTINCT FROM OLD.sealed_at THEN
    RAISE EXCEPTION 'scriptum run memory seal is immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER scriptum_run_memory_guard BEFORE UPDATE OR DELETE ON scriptum_run_memory
  FOR EACH ROW EXECUTE FUNCTION scriptum_guard_run_memory();

-- Runs: identity and language-scope columns are immutable; task_input only goes content -> NULL.
CREATE FUNCTION scriptum_guard_runs() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'scriptum runs cannot be deleted'; END IF;
  IF (NEW.organization_id, NEW.id, NEW.intent_id, NEW.intent_payload_hash, NEW.delegator_id,
      NEW.agent_id, NEW.agent_version_id, NEW.agent_version, NEW.capability, NEW.limits, NEW.skills,
      NEW.fixed_tools, NEW.tool_descriptors, NEW.task_kind, NEW.post_id, NEW.source_language,
      NEW.target_language, NEW.read_languages, NEW.created_at)
     IS DISTINCT FROM
     (OLD.organization_id, OLD.id, OLD.intent_id, OLD.intent_payload_hash, OLD.delegator_id,
      OLD.agent_id, OLD.agent_version_id, OLD.agent_version, OLD.capability, OLD.limits, OLD.skills,
      OLD.fixed_tools, OLD.tool_descriptors, OLD.task_kind, OLD.post_id, OLD.source_language,
      OLD.target_language, OLD.read_languages, OLD.created_at) THEN
    RAISE EXCEPTION 'scriptum run scope and identity are immutable';
  END IF;
  IF OLD.delegation_id IS NOT NULL AND NEW.delegation_id IS DISTINCT FROM OLD.delegation_id THEN
    RAISE EXCEPTION 'scriptum run delegation binding is immutable';
  END IF;
  IF (OLD.task_input IS NULL AND NEW.task_input IS NOT NULL)
     OR (OLD.task_input IS NOT NULL AND NEW.task_input IS NOT NULL AND NEW.task_input IS DISTINCT FROM OLD.task_input) THEN
    RAISE EXCEPTION 'scriptum run task input can only be cleared';
  END IF;
  IF OLD.purged_at IS NOT NULL AND NEW.purged_at IS DISTINCT FROM OLD.purged_at THEN
    RAISE EXCEPTION 'scriptum run purged_at is immutable';
  END IF;
  IF OLD.ended_at IS NOT NULL AND NEW.ended_at IS DISTINCT FROM OLD.ended_at THEN
    RAISE EXCEPTION 'scriptum run ended_at is immutable';
  END IF;
  IF OLD.state IN ('succeeded', 'failed', 'cancelled') AND (
      NEW.state IS DISTINCT FROM OLD.state OR NEW.end_reason IS DISTINCT FROM OLD.end_reason
      OR NEW.delegation_id IS DISTINCT FROM OLD.delegation_id OR NEW.current_attempt IS DISTINCT FROM OLD.current_attempt
      OR NEW.started_at IS DISTINCT FROM OLD.started_at OR NEW.ended_at IS DISTINCT FROM OLD.ended_at
      OR NEW.active_ms IS DISTINCT FROM OLD.active_ms OR NEW.active_since IS DISTINCT FROM OLD.active_since
      OR NEW.lease_hash IS DISTINCT FROM OLD.lease_hash OR NEW.lease_expires_at IS DISTINCT FROM OLD.lease_expires_at) THEN
    RAISE EXCEPTION 'scriptum final run is immutable except content purge';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER scriptum_runs_guard BEFORE UPDATE OR DELETE ON scriptum_runs
  FOR EACH ROW EXECUTE FUNCTION scriptum_guard_runs();

-- Steps: reservation keys immutable, settled rows immutable, no delete.
CREATE FUNCTION scriptum_guard_run_steps() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'scriptum run steps cannot be deleted'; END IF;
  IF OLD.settled_at IS NOT NULL THEN RAISE EXCEPTION 'scriptum settled step is immutable'; END IF;
  IF (NEW.organization_id, NEW.run_id, NEW.step_index, NEW.attempt, NEW.estimated_input_tokens,
      NEW.granted_max_output_tokens, NEW.reserved_micros, NEW.created_at)
     IS DISTINCT FROM
     (OLD.organization_id, OLD.run_id, OLD.step_index, OLD.attempt, OLD.estimated_input_tokens,
      OLD.granted_max_output_tokens, OLD.reserved_micros, OLD.created_at) THEN
    RAISE EXCEPTION 'scriptum step reservation is immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER scriptum_run_steps_guard BEFORE UPDATE OR DELETE ON scriptum_run_steps
  FOR EACH ROW EXECUTE FUNCTION scriptum_guard_run_steps();

-- Attempts: ended attempts are append-only; no delete.
CREATE FUNCTION scriptum_guard_run_attempts() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'scriptum run attempts cannot be deleted'; END IF;
  IF OLD.ended_at IS NOT NULL THEN RAISE EXCEPTION 'scriptum ended attempt is immutable'; END IF;
  IF (NEW.organization_id, NEW.run_id, NEW.attempt, NEW.lease_hash, NEW.lease_ms, NEW.executor_id, NEW.claimed_at)
     IS DISTINCT FROM (OLD.organization_id, OLD.run_id, OLD.attempt, OLD.lease_hash, OLD.lease_ms, OLD.executor_id, OLD.claimed_at) THEN
    RAISE EXCEPTION 'scriptum attempt identity is immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER scriptum_run_attempts_guard BEFORE UPDATE OR DELETE ON scriptum_run_attempts
  FOR EACH ROW EXECUTE FUNCTION scriptum_guard_run_attempts();

-- Tool calls: identity and arguments hash immutable, one recorded result, no delete.
CREATE FUNCTION scriptum_guard_run_tool_calls() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'scriptum run tool calls cannot be deleted'; END IF;
  IF (NEW.organization_id, NEW.run_id, NEW.tool_call_id, NEW.tool, NEW.step_index, NEW.args_hash, NEW.created_at)
     IS DISTINCT FROM
     (OLD.organization_id, OLD.run_id, OLD.tool_call_id, OLD.tool, OLD.step_index, OLD.args_hash, OLD.created_at) THEN
    RAISE EXCEPTION 'scriptum tool call identity is immutable';
  END IF;
  IF OLD.status IS NOT NULL AND (NEW.status, NEW.bytes, NEW.situation) IS DISTINCT FROM (OLD.status, OLD.bytes, OLD.situation) THEN
    RAISE EXCEPTION 'scriptum recorded tool result is immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER scriptum_run_tool_calls_guard BEFORE UPDATE OR DELETE ON scriptum_run_tool_calls
  FOR EACH ROW EXECUTE FUNCTION scriptum_guard_run_tool_calls();

-- Approvals: state transitions are one-way, request identity is immutable, arguments only clear to NULL.
CREATE FUNCTION scriptum_guard_approvals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'scriptum approvals cannot be deleted'; END IF;
  IF (NEW.organization_id, NEW.id, NEW.run_id, NEW.tool_call_id, NEW.tool, NEW.effect, NEW.created_at, NEW.expires_at)
     IS DISTINCT FROM
     (OLD.organization_id, OLD.id, OLD.run_id, OLD.tool_call_id, OLD.tool, OLD.effect, OLD.created_at, OLD.expires_at) THEN
    RAISE EXCEPTION 'scriptum approval request is immutable';
  END IF;
  IF (OLD.arguments IS NULL AND NEW.arguments IS NOT NULL)
     OR (OLD.arguments IS NOT NULL AND NEW.arguments IS NOT NULL AND NEW.arguments IS DISTINCT FROM OLD.arguments) THEN
    RAISE EXCEPTION 'scriptum approval arguments can only be cleared';
  END IF;
  IF OLD.state <> 'pending' THEN
    IF NEW.state IS DISTINCT FROM OLD.state OR NEW.decided_by IS DISTINCT FROM OLD.decided_by
       OR NEW.decided_at IS DISTINCT FROM OLD.decided_at THEN
      RAISE EXCEPTION 'scriptum final approval is immutable';
    END IF;
  ELSE
    IF NEW.state = 'pending' THEN
      IF NEW.decided_by IS DISTINCT FROM OLD.decided_by OR NEW.decided_at IS DISTINCT FROM OLD.decided_at THEN
        RAISE EXCEPTION 'scriptum pending approval decision fields must stay null';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER scriptum_approvals_guard BEFORE UPDATE OR DELETE ON scriptum_approvals
  FOR EACH ROW EXECUTE FUNCTION scriptum_guard_approvals();

-- Agent schedules: scope and owner immutable, inactive schedule clears task_input, no delete.
CREATE FUNCTION scriptum_guard_agent_schedules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'scriptum agent schedules cannot be deleted'; END IF;
  IF (NEW.organization_id, NEW.id, NEW.agent_id, NEW.agent_version_id, NEW.owner_id,
      NEW.task_kind, NEW.post_id, NEW.source_language, NEW.target_language, NEW.read_languages, NEW.created_at)
     IS DISTINCT FROM
     (OLD.organization_id, OLD.id, OLD.agent_id, OLD.agent_version_id, OLD.owner_id,
      OLD.task_kind, OLD.post_id, OLD.source_language, OLD.target_language, OLD.read_languages, OLD.created_at) THEN
    RAISE EXCEPTION 'scriptum agent schedule scope is immutable';
  END IF;
  IF (OLD.task_input IS NULL AND NEW.task_input IS NOT NULL)
     OR (OLD.task_input IS NOT NULL AND NEW.task_input IS NOT NULL AND NEW.task_input IS DISTINCT FROM OLD.task_input) THEN
    RAISE EXCEPTION 'scriptum agent schedule task input can only be cleared when cancelled';
  END IF;
  IF OLD.task_input IS NOT NULL AND NEW.task_input IS NULL AND NEW.state <> 'cancelled' THEN
    RAISE EXCEPTION 'scriptum agent schedule task input can only be cleared when cancelled';
  END IF;
  IF OLD.state = 'cancelled' AND NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION 'scriptum cancelled agent schedule cannot be reopened';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER scriptum_agent_schedules_guard BEFORE UPDATE OR DELETE ON scriptum_agent_schedules
  FOR EACH ROW EXECUTE FUNCTION scriptum_guard_agent_schedules();

-- Retention decisions: immutable authorization; confirmation once; authorized -> completed only when allowed.
CREATE FUNCTION scriptum_guard_retention_decisions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'scriptum retention decisions cannot be deleted'; END IF;
  IF (NEW.organization_id, NEW.decision_id, NEW.run_id, NEW.trigger, NEW.actor_id, NEW.policy_version,
      NEW.decided_at, NEW.remove_required, NEW.fence_epoch)
     IS DISTINCT FROM
     (OLD.organization_id, OLD.decision_id, OLD.run_id, OLD.trigger, OLD.actor_id, OLD.policy_version,
      OLD.decided_at, OLD.remove_required, OLD.fence_epoch) THEN
    RAISE EXCEPTION 'scriptum retention decision authorization is immutable';
  END IF;
  IF OLD.state = 'completed' THEN
    IF NEW.state IS DISTINCT FROM OLD.state OR NEW.completed_at IS DISTINCT FROM OLD.completed_at
       OR NEW.remove_confirmed_at IS DISTINCT FROM OLD.remove_confirmed_at THEN
      RAISE EXCEPTION 'scriptum completed retention decision is immutable';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.remove_confirmed_at IS NOT NULL AND NEW.remove_confirmed_at IS DISTINCT FROM OLD.remove_confirmed_at THEN
    RAISE EXCEPTION 'scriptum retention confirmation is write-once';
  END IF;
  IF OLD.remove_confirmed_at IS NULL AND NEW.remove_confirmed_at IS NOT NULL THEN
    IF OLD.state <> 'authorized' OR NOT OLD.remove_required THEN
      RAISE EXCEPTION 'scriptum retention confirmation requires authorized decision with remove_required';
    END IF;
  END IF;
  IF NEW.state = 'completed' THEN
    IF OLD.state <> 'authorized' THEN RAISE EXCEPTION 'scriptum retention decision cannot be reopened'; END IF;
    IF OLD.remove_required AND NEW.remove_confirmed_at IS NULL THEN
      RAISE EXCEPTION 'scriptum retention completion requires confirmed removal';
    END IF;
    IF NEW.completed_at IS NULL THEN RAISE EXCEPTION 'scriptum retention completion requires completed_at'; END IF;
  ELSIF NEW.state IS DISTINCT FROM 'authorized' THEN
    RAISE EXCEPTION 'scriptum retention decision state is invalid';
  ELSIF NEW.completed_at IS NOT NULL THEN
    RAISE EXCEPTION 'scriptum retention completion timestamp requires completed state';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER scriptum_retention_decisions_guard BEFORE UPDATE OR DELETE ON scriptum_retention_decisions
  FOR EACH ROW EXECUTE FUNCTION scriptum_guard_retention_decisions();

-- Retention attempts: append-only; each terminal mark once; superseded and done are mutually exclusive.
CREATE FUNCTION scriptum_guard_retention_attempts() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'scriptum retention attempts cannot be deleted'; END IF;
  IF (NEW.organization_id, NEW.attempt_id, NEW.run_id, NEW.decision_id, NEW.attempt, NEW.token_hash,
      NEW.claimed_at, NEW.attempt_expires_at)
     IS DISTINCT FROM
     (OLD.organization_id, OLD.attempt_id, OLD.run_id, OLD.decision_id, OLD.attempt, OLD.token_hash,
      OLD.claimed_at, OLD.attempt_expires_at) THEN
    RAISE EXCEPTION 'scriptum retention attempt identity is immutable';
  END IF;
  IF OLD.superseded_at IS NOT NULL AND NEW.superseded_at IS DISTINCT FROM OLD.superseded_at THEN
    RAISE EXCEPTION 'scriptum retention attempt superseded_at is write-once';
  END IF;
  IF OLD.done_at IS NOT NULL AND NEW.done_at IS DISTINCT FROM OLD.done_at THEN
    RAISE EXCEPTION 'scriptum retention attempt done_at is write-once';
  END IF;
  IF NEW.superseded_at IS DISTINCT FROM OLD.superseded_at AND OLD.done_at IS NOT NULL THEN
    RAISE EXCEPTION 'scriptum completed retention attempt cannot be superseded';
  END IF;
  IF NEW.done_at IS DISTINCT FROM OLD.done_at AND OLD.superseded_at IS NOT NULL THEN
    RAISE EXCEPTION 'scriptum superseded retention attempt cannot be completed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER scriptum_retention_attempts_guard BEFORE UPDATE OR DELETE ON scriptum_retention_attempts
  FOR EACH ROW EXECUTE FUNCTION scriptum_guard_retention_attempts();

-- Proposals: protect content, bases and origin; allow only the documented pending transitions.
CREATE FUNCTION scriptum_guard_proposals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'scriptum proposals cannot be deleted'; END IF;
  IF (NEW.organization_id, NEW.id, NEW.kind, NEW.operation_id, NEW.post_id, NEW.source_language,
      NEW.source_revision_id, NEW.target_language, NEW.target_base_revision_id, NEW.agent_version,
      NEW.executor_id, NEW.run_id, NEW.tool_call_id, NEW.agent_id, NEW.agent_version_id, NEW.media_keys,
      NEW.result, NEW.usage, NEW.created_at)
     IS DISTINCT FROM
     (OLD.organization_id, OLD.id, OLD.kind, OLD.operation_id, OLD.post_id, OLD.source_language,
      OLD.source_revision_id, OLD.target_language, OLD.target_base_revision_id, OLD.agent_version,
      OLD.executor_id, OLD.run_id, OLD.tool_call_id, OLD.agent_id, OLD.agent_version_id, OLD.media_keys,
      OLD.result, OLD.usage, OLD.created_at) THEN
    RAISE EXCEPTION 'scriptum proposal content and origin are immutable';
  END IF;
  IF OLD.state <> 'pending' THEN
    IF NEW.state IS DISTINCT FROM OLD.state OR NEW.decided_by IS DISTINCT FROM OLD.decided_by
       OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
       OR NEW.accepted_revision_id IS DISTINCT FROM OLD.accepted_revision_id THEN
      RAISE EXCEPTION 'scriptum final proposal is immutable';
    END IF;
  ELSE
    IF NEW.state = 'pending' THEN
      IF NEW.decided_by IS DISTINCT FROM OLD.decided_by OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
         OR NEW.accepted_revision_id IS DISTINCT FROM OLD.accepted_revision_id THEN
        RAISE EXCEPTION 'scriptum pending proposal decision fields are immutable';
      END IF;
    ELSIF NEW.state = 'accepted' THEN
      NULL;
    ELSIF NEW.state = 'rejected' THEN
      IF NEW.accepted_revision_id IS DISTINCT FROM OLD.accepted_revision_id THEN
        RAISE EXCEPTION 'scriptum rejected proposal cannot carry an accepted revision';
      END IF;
    ELSIF NEW.state = 'stale' THEN
      IF NEW.decided_by IS DISTINCT FROM OLD.decided_by OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
         OR NEW.accepted_revision_id IS DISTINCT FROM OLD.accepted_revision_id THEN
        RAISE EXCEPTION 'scriptum stale proposal cannot alter decision fields';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER scriptum_proposals_guard BEFORE UPDATE OR DELETE ON scriptum_proposals
  FOR EACH ROW EXECUTE FUNCTION scriptum_guard_proposals();
