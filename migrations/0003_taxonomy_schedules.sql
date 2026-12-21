-- Scriptum 0.4.0: taxonomy, scheduling and unpublishing (spec 003, S2b).
-- Additive only: 0.3.0 instances keep writing while and after this runs.

-- Terms have a stable identity per organization and one localization per language.
CREATE TABLE scriptum_terms (
  organization_id text NOT NULL,
  id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('category', 'tag')),
  parent_id uuid,
  archived boolean NOT NULL DEFAULT false,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, parent_id) REFERENCES scriptum_terms (organization_id, id),
  CONSTRAINT scriptum_terms_parent_check CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE TABLE scriptum_term_localizations (
  organization_id text NOT NULL,
  term_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('category', 'tag')),
  language text NOT NULL,
  name text NOT NULL,
  slug text NOT NULL,
  description text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, term_id, language),
  CONSTRAINT scriptum_term_localizations_slug_key UNIQUE (organization_id, kind, language, slug),
  FOREIGN KEY (organization_id, term_id) REFERENCES scriptum_terms (organization_id, id)
);

-- Terms assigned to a revision are part of its immutable content, in the order they were given.
CREATE TABLE scriptum_revision_terms (
  organization_id text NOT NULL,
  revision_id uuid NOT NULL,
  term_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('category', 'tag')),
  ordinal smallint NOT NULL CHECK (ordinal >= 0),
  PRIMARY KEY (organization_id, revision_id, term_id),
  FOREIGN KEY (organization_id, revision_id) REFERENCES scriptum_revisions (organization_id, id),
  FOREIGN KEY (organization_id, term_id) REFERENCES scriptum_terms (organization_id, id)
);

CREATE INDEX scriptum_revision_terms_by_term ON scriptum_revision_terms (organization_id, term_id);

CREATE FUNCTION scriptum_freeze_revision_terms() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'scriptum revision terms are immutable';
END $$;

CREATE TRIGGER scriptum_revision_terms_immutable
  BEFORE UPDATE OR DELETE ON scriptum_revision_terms
  FOR EACH ROW EXECUTE FUNCTION scriptum_freeze_revision_terms();

CREATE TABLE scriptum_schedules (
  organization_id text NOT NULL,
  id uuid NOT NULL,
  post_id uuid NOT NULL,
  language text NOT NULL,
  revision_id uuid NOT NULL,
  expected_published_revision_id uuid,
  actor_id text NOT NULL,
  publish_at timestamptz NOT NULL,
  state text NOT NULL CHECK (state IN ('scheduled', 'executed', 'cancelled', 'failed')),
  failure_code text,
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, post_id) REFERENCES scriptum_posts (organization_id, id),
  FOREIGN KEY (organization_id, revision_id) REFERENCES scriptum_revisions (organization_id, id)
);
CREATE UNIQUE INDEX scriptum_schedules_active ON scriptum_schedules (organization_id, post_id, language) WHERE state = 'scheduled';
CREATE INDEX scriptum_schedules_due ON scriptum_schedules (publish_at, id) WHERE state = 'scheduled';

ALTER TABLE scriptum_publication_history ADD COLUMN action text NOT NULL DEFAULT 'publish'
  CHECK (action IN ('publish', 'unpublish'));

-- NULL identifies proposals completed before keys were captured.
ALTER TABLE scriptum_proposals ADD COLUMN media_keys jsonb;
