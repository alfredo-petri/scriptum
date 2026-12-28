-- Scriptum 0.8.0: the attempt in which each external call was allowed (spec 004, E8).
-- Additive: no row is rewritten or filled in. Workers from 0.5 to 0.7 may continue online.

-- Every worker locks its run before a call or a budget. Without this, one could stop half way, holding the budget of its
-- organization, until PostgreSQL finds the cycle after `deadlock_timeout` and reorders the queue of the calls.
LOCK TABLE scriptum_runs IN EXCLUSIVE MODE;

-- No CHECK: it would read the whole table under this lock. The guard below keeps the rule.
ALTER TABLE scriptum_run_tool_calls ADD COLUMN allowed_attempt integer;

-- Same rules as in 0004, and a release only moves to a later attempt until the result is recorded.
CREATE OR REPLACE FUNCTION scriptum_guard_run_tool_calls() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF NEW.allowed_attempt IS DISTINCT FROM OLD.allowed_attempt
     AND (OLD.status IS NOT NULL OR NEW.allowed_attempt IS NULL OR NEW.allowed_attempt <= coalesce(OLD.allowed_attempt, 0)) THEN
    RAISE EXCEPTION 'scriptum call release only moves to a later attempt';
  END IF;
  RETURN NEW;
END $$;
