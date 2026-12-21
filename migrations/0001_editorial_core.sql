-- Scriptum 0.2.0: multilingual editorial core.
-- Every key starts with organization_id so tenants never share identifiers or unique values.

CREATE TABLE scriptum_policy_versions (
  organization_id text PRIMARY KEY,
  version bigint NOT NULL DEFAULT 0 CHECK (version >= 0)
);

CREATE TABLE scriptum_posts (
  organization_id text NOT NULL,
  id uuid NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id)
);

CREATE TABLE scriptum_revisions (
  organization_id text NOT NULL,
  id uuid NOT NULL,
  post_id uuid NOT NULL,
  language text NOT NULL,
  state text NOT NULL CHECK (state IN ('draft', 'review', 'approved', 'published')),
  parent_revision_id uuid,
  author_id text NOT NULL,
  title text NOT NULL,
  slug text NOT NULL,
  excerpt text NOT NULL,
  metadata jsonb NOT NULL,
  document jsonb NOT NULL,
  translated_from_language text,
  translated_from_revision_id uuid,
  proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, post_id) REFERENCES scriptum_posts (organization_id, id),
  FOREIGN KEY (organization_id, parent_revision_id) REFERENCES scriptum_revisions (organization_id, id),
  FOREIGN KEY (organization_id, translated_from_revision_id) REFERENCES scriptum_revisions (organization_id, id)
);

CREATE FUNCTION scriptum_freeze_revision_content() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.organization_id, NEW.id, NEW.post_id, NEW.language, NEW.parent_revision_id, NEW.author_id,
      NEW.title, NEW.slug, NEW.excerpt, NEW.metadata, NEW.document,
      NEW.translated_from_language, NEW.translated_from_revision_id, NEW.proposal_id)
     IS DISTINCT FROM
     (OLD.organization_id, OLD.id, OLD.post_id, OLD.language, OLD.parent_revision_id, OLD.author_id,
      OLD.title, OLD.slug, OLD.excerpt, OLD.metadata, OLD.document,
      OLD.translated_from_language, OLD.translated_from_revision_id, OLD.proposal_id) THEN
    RAISE EXCEPTION 'scriptum revision content is immutable';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER scriptum_revisions_immutable
  BEFORE UPDATE ON scriptum_revisions
  FOR EACH ROW EXECUTE FUNCTION scriptum_freeze_revision_content();

CREATE TABLE scriptum_variants (
  organization_id text NOT NULL,
  post_id uuid NOT NULL,
  language text NOT NULL,
  current_revision_id uuid NOT NULL,
  PRIMARY KEY (organization_id, post_id, language),
  FOREIGN KEY (organization_id, post_id) REFERENCES scriptum_posts (organization_id, id),
  FOREIGN KEY (organization_id, current_revision_id) REFERENCES scriptum_revisions (organization_id, id)
);

CREATE TABLE scriptum_transitions (
  organization_id text NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY,
  revision_id uuid NOT NULL,
  from_state text,
  to_state text NOT NULL,
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, revision_id) REFERENCES scriptum_revisions (organization_id, id)
);

CREATE TABLE scriptum_publications (
  organization_id text NOT NULL,
  post_id uuid NOT NULL,
  language text NOT NULL,
  revision_id uuid NOT NULL,
  slug text NOT NULL,
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, post_id, language),
  UNIQUE (organization_id, language, slug),
  FOREIGN KEY (organization_id, post_id) REFERENCES scriptum_posts (organization_id, id),
  FOREIGN KEY (organization_id, revision_id) REFERENCES scriptum_revisions (organization_id, id)
);

CREATE TABLE scriptum_publication_history (
  organization_id text NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY,
  post_id uuid NOT NULL,
  language text NOT NULL,
  revision_id uuid NOT NULL,
  previous_revision_id uuid,
  slug text NOT NULL,
  actor_id text NOT NULL,
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, revision_id) REFERENCES scriptum_revisions (organization_id, id)
);

CREATE TABLE scriptum_operations (
  organization_id text NOT NULL,
  id uuid NOT NULL,
  key_hash text NOT NULL,
  payload_hash text NOT NULL,
  delegator_id text NOT NULL,
  post_id uuid NOT NULL,
  source_language text NOT NULL,
  source_revision_id uuid NOT NULL,
  target_language text NOT NULL,
  target_base_revision_id uuid,
  agent jsonb NOT NULL,
  options jsonb NOT NULL,
  limits jsonb NOT NULL,
  generation text NOT NULL,
  regenerates_operation_id uuid,
  status text NOT NULL CHECK (status IN ('requested', 'completed')),
  proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, key_hash),
  FOREIGN KEY (organization_id, post_id) REFERENCES scriptum_posts (organization_id, id),
  FOREIGN KEY (organization_id, source_revision_id) REFERENCES scriptum_revisions (organization_id, id),
  FOREIGN KEY (organization_id, target_base_revision_id) REFERENCES scriptum_revisions (organization_id, id),
  FOREIGN KEY (organization_id, regenerates_operation_id) REFERENCES scriptum_operations (organization_id, id)
);

CREATE TABLE scriptum_proposals (
  organization_id text NOT NULL,
  id uuid NOT NULL,
  operation_id uuid NOT NULL,
  post_id uuid NOT NULL,
  source_language text NOT NULL,
  source_revision_id uuid NOT NULL,
  target_language text NOT NULL,
  target_base_revision_id uuid,
  agent_version text NOT NULL,
  executor_id text NOT NULL,
  state text NOT NULL CHECK (state IN ('pending', 'accepted', 'rejected', 'stale')),
  result jsonb NOT NULL,
  usage jsonb NOT NULL,
  decided_by text,
  decided_at timestamptz,
  accepted_revision_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, operation_id),
  FOREIGN KEY (organization_id, operation_id) REFERENCES scriptum_operations (organization_id, id),
  FOREIGN KEY (organization_id, accepted_revision_id) REFERENCES scriptum_revisions (organization_id, id)
);

CREATE INDEX scriptum_proposals_pending ON scriptum_proposals (organization_id, post_id) WHERE state = 'pending';

CREATE TABLE scriptum_events (
  organization_id text NOT NULL,
  sequence bigint GENERATED ALWAYS AS IDENTITY,
  type text NOT NULL,
  post_id uuid,
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, sequence)
);

CREATE UNIQUE INDEX scriptum_events_one_proposal_creation
  ON scriptum_events (organization_id, (data ->> 'proposalId'))
  WHERE type = 'proposal.created';
