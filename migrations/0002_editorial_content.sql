-- Scriptum 0.3.0: editorial content (spec 003, S2a).
-- Document format and SEO per revision, media by key, stable public listing and a gap-free event cursor.

-- H10: publication history points to its post. Fails clearly if rows were inserted by hand without one.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM scriptum_publication_history h
    WHERE NOT EXISTS (SELECT 1 FROM scriptum_posts p WHERE p.organization_id = h.organization_id AND p.id = h.post_id)
  ) THEN
    RAISE EXCEPTION 'scriptum_publication_history has rows without a post; fix them before migrating';
  END IF;
END $$;

ALTER TABLE scriptum_publication_history
  ADD CONSTRAINT scriptum_publication_history_organization_id_post_id_fkey
  FOREIGN KEY (organization_id, post_id) REFERENCES scriptum_posts (organization_id, id);

-- Revisions written by 0.2 keep the host format and empty SEO; content is never rewritten.
ALTER TABLE scriptum_revisions
  ADD COLUMN document_format text NOT NULL DEFAULT 'host'
    CONSTRAINT scriptum_revisions_document_format_check CHECK (document_format IN ('host', 'tiptap@1')),
  ADD COLUMN seo jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN restored_from_revision_id uuid,
  ADD CONSTRAINT scriptum_revisions_organization_id_restored_from_revisio_fkey
    FOREIGN KEY (organization_id, restored_from_revision_id) REFERENCES scriptum_revisions (organization_id, id);

CREATE OR REPLACE FUNCTION scriptum_freeze_revision_content() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.organization_id, NEW.id, NEW.post_id, NEW.language, NEW.parent_revision_id, NEW.author_id,
      NEW.title, NEW.slug, NEW.excerpt, NEW.metadata, NEW.document,
      NEW.translated_from_language, NEW.translated_from_revision_id, NEW.proposal_id,
      NEW.document_format, NEW.seo, NEW.restored_from_revision_id)
     IS DISTINCT FROM
     (OLD.organization_id, OLD.id, OLD.post_id, OLD.language, OLD.parent_revision_id, OLD.author_id,
      OLD.title, OLD.slug, OLD.excerpt, OLD.metadata, OLD.document,
      OLD.translated_from_language, OLD.translated_from_revision_id, OLD.proposal_id,
      OLD.document_format, OLD.seo, OLD.restored_from_revision_id) THEN
    RAISE EXCEPTION 'scriptum revision content is immutable';
  END IF;
  RETURN NEW;
END $$;

-- Media assets registered by key; Scriptum never stores provider URLs.
CREATE TABLE scriptum_media (
  organization_id text NOT NULL,
  key text NOT NULL,
  mime_type text NOT NULL,
  bytes bigint NOT NULL CHECK (bytes >= 0),
  width integer CHECK (width > 0),
  height integer CHECK (height > 0),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, key)
);

CREATE TABLE scriptum_revision_media (
  organization_id text NOT NULL,
  revision_id uuid NOT NULL,
  media_key text NOT NULL,
  PRIMARY KEY (organization_id, revision_id, media_key),
  FOREIGN KEY (organization_id, revision_id) REFERENCES scriptum_revisions (organization_id, id),
  FOREIGN KEY (organization_id, media_key) REFERENCES scriptum_media (organization_id, key)
);

CREATE INDEX scriptum_revision_media_by_key ON scriptum_revision_media (organization_id, media_key);

-- The media referenced by a revision is part of its immutable content.
CREATE FUNCTION scriptum_freeze_revision_media() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'scriptum revision media is immutable';
END $$;

CREATE TRIGGER scriptum_revision_media_immutable
  BEFORE UPDATE OR DELETE ON scriptum_revision_media
  FOR EACH ROW EXECUTE FUNCTION scriptum_freeze_revision_media();

-- Stable public listing: the position of a publication does not move when it is republished.
ALTER TABLE scriptum_publications ADD COLUMN first_published_at timestamptz;
UPDATE scriptum_publications p SET first_published_at = coalesce(
  (SELECT min(h.published_at) FROM scriptum_publication_history h
   WHERE h.organization_id = p.organization_id AND h.post_id = p.post_id AND h.language = p.language),
  p.published_at);
ALTER TABLE scriptum_publications
  ALTER COLUMN first_published_at SET NOT NULL,
  ALTER COLUMN first_published_at SET DEFAULT clock_timestamp();
CREATE INDEX scriptum_publications_listing ON scriptum_publications (organization_id, language, first_published_at, post_id);

-- Gap-free delivery positions per organization (spec 003, Q18 option a). The counter row is locked by the first
-- event of a transaction until commit, so positions are contiguous and follow commit order.
CREATE TABLE scriptum_event_positions (
  organization_id text PRIMARY KEY,
  last_position bigint NOT NULL CHECK (last_position >= 0)
);

ALTER TABLE scriptum_events ADD COLUMN position bigint;
-- Events written by 0.2 are all committed when this runs: number them in sequence order.
UPDATE scriptum_events e SET position = numbered.position
FROM (SELECT organization_id, sequence, row_number() OVER (PARTITION BY organization_id ORDER BY sequence) AS position
      FROM scriptum_events) numbered
WHERE e.organization_id = numbered.organization_id AND e.sequence = numbered.sequence;
INSERT INTO scriptum_event_positions (organization_id, last_position)
SELECT organization_id, max(position) FROM scriptum_events GROUP BY organization_id;
ALTER TABLE scriptum_events
  ALTER COLUMN position SET NOT NULL,
  ADD CONSTRAINT scriptum_events_organization_id_position_key UNIQUE (organization_id, position);

-- Random identity of each event, carried by cursors: after restoring an older backup, new events reuse
-- positions but never identities, so a cursor saved before the restore is detected instead of skipping events.
ALTER TABLE scriptum_events ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid();
