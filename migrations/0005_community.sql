-- Scriptum 0.7.0: contributors, credits, comments and moderation (spec 005).
-- Additive: no existing table changes. Writers from 0.5 and 0.6 may continue online. Locks follow the canonical order.

LOCK TABLE scriptum_posts IN EXCLUSIVE MODE;
LOCK TABLE scriptum_publications IN SHARE MODE;
LOCK TABLE scriptum_revisions IN SHARE MODE;
LOCK TABLE scriptum_proposals IN SHARE MODE;
LOCK TABLE scriptum_media IN SHARE MODE;

CREATE TABLE scriptum_contributors (
  organization_id text NOT NULL,
  id uuid NOT NULL,
  name text,
  slug text,
  actor_id text,
  avatar_media_key text,
  state text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id),
  CONSTRAINT scriptum_contributors_state_check CHECK (state IN ('active', 'archived', 'erased')),
  CONSTRAINT scriptum_contributors_version_check CHECK (version > 0),
  CONSTRAINT scriptum_contributors_personal_check CHECK (
    (state <> 'erased' AND name IS NOT NULL AND slug IS NOT NULL)
    OR (state = 'erased' AND name IS NULL AND slug IS NULL AND actor_id IS NULL AND avatar_media_key IS NULL AND created_by IS NULL)
  ),
  CONSTRAINT scriptum_contributors_avatar_fkey FOREIGN KEY (organization_id, avatar_media_key) REFERENCES scriptum_media (organization_id, key)
);
CREATE UNIQUE INDEX scriptum_contributors_slug ON scriptum_contributors (organization_id, slug) WHERE slug IS NOT NULL;
CREATE UNIQUE INDEX scriptum_contributors_actor ON scriptum_contributors (organization_id, actor_id) WHERE actor_id IS NOT NULL;
CREATE INDEX scriptum_contributors_creator ON scriptum_contributors (organization_id, created_by) WHERE created_by IS NOT NULL;
CREATE INDEX scriptum_contributors_avatar ON scriptum_contributors (organization_id, avatar_media_key) WHERE avatar_media_key IS NOT NULL;
CREATE INDEX scriptum_contributors_listing ON scriptum_contributors (organization_id, created_at, id);

CREATE TABLE scriptum_contributor_bios (
  organization_id text NOT NULL,
  contributor_id uuid NOT NULL,
  language text NOT NULL,
  bio text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, contributor_id, language),
  CONSTRAINT scriptum_contributor_bios_bio_check CHECK (char_length(bio) BETWEEN 1 AND 20000),
  CONSTRAINT scriptum_contributor_bios_contributor_fkey FOREIGN KEY (organization_id, contributor_id) REFERENCES scriptum_contributors (organization_id, id)
);

CREATE TABLE scriptum_revision_credits (
  organization_id text NOT NULL,
  revision_id uuid NOT NULL,
  contributor_id uuid NOT NULL,
  role text NOT NULL,
  ordinal smallint NOT NULL,
  -- Copied from the revision, where they never change, so the public reads of a contributor cost only its own credits.
  post_id uuid NOT NULL,
  language text NOT NULL,
  PRIMARY KEY (organization_id, revision_id, contributor_id, role),
  CONSTRAINT scriptum_revision_credits_ordinal_check CHECK (ordinal >= 0),
  CONSTRAINT scriptum_revision_credits_revision_fkey FOREIGN KEY (organization_id, revision_id) REFERENCES scriptum_revisions (organization_id, id),
  CONSTRAINT scriptum_revision_credits_contributor_fkey FOREIGN KEY (organization_id, contributor_id) REFERENCES scriptum_contributors (organization_id, id)
);
CREATE INDEX scriptum_revision_credits_by_contributor ON scriptum_revision_credits (organization_id, contributor_id, language, post_id, revision_id);
CREATE INDEX scriptum_revision_credits_order ON scriptum_revision_credits (organization_id, revision_id, ordinal);
CREATE FUNCTION scriptum_check_revision_credit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM scriptum_revisions r WHERE r.organization_id = NEW.organization_id AND r.id = NEW.revision_id AND r.post_id = NEW.post_id AND r.language = NEW.language) THEN
    RAISE EXCEPTION 'scriptum credit must name the post and the language of its revision';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER scriptum_revision_credits_source BEFORE INSERT ON scriptum_revision_credits
  FOR EACH ROW EXECUTE FUNCTION scriptum_check_revision_credit();
CREATE TRIGGER scriptum_revision_credits_immutable BEFORE UPDATE OR DELETE ON scriptum_revision_credits
  FOR EACH ROW EXECUTE FUNCTION scriptum_freeze_immutable_row();

CREATE TABLE scriptum_comment_threads (
  organization_id text NOT NULL,
  post_id uuid NOT NULL,
  language text NOT NULL,
  status text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, post_id, language),
  CONSTRAINT scriptum_comment_threads_status_check CHECK (status IN ('open', 'closed')),
  CONSTRAINT scriptum_comment_threads_post_fkey FOREIGN KEY (organization_id, post_id) REFERENCES scriptum_posts (organization_id, id)
);
CREATE INDEX scriptum_comment_threads_status ON scriptum_comment_threads (organization_id, language, status);

CREATE TABLE scriptum_comments (
  organization_id text NOT NULL,
  id uuid NOT NULL,
  post_id uuid NOT NULL,
  language text NOT NULL,
  parent_id uuid,
  author_id text,
  author_erased_at timestamptz,
  request_id text,
  request_hash text,
  display_name text,
  body text,
  state text NOT NULL,
  on_revision_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  first_approved_at timestamptz,
  removal text,
  removed_at timestamptz,
  PRIMARY KEY (organization_id, id),
  CONSTRAINT scriptum_comments_thread_key UNIQUE (organization_id, post_id, language, id),
  CONSTRAINT scriptum_comments_request_key UNIQUE (organization_id, author_id, request_id),
  CONSTRAINT scriptum_comments_state_check CHECK (state IN ('pending', 'approved', 'rejected')),
  CONSTRAINT scriptum_comments_approved_check CHECK (state <> 'approved' OR first_approved_at IS NOT NULL),
  CONSTRAINT scriptum_comments_removal_check CHECK (removal IS NULL OR removal IN ('withdrawn', 'redacted', 'erased')),
  CONSTRAINT scriptum_comments_removed_at_check CHECK ((removal IS NULL) = (removed_at IS NULL)),
  CONSTRAINT scriptum_comments_content_check CHECK (
    (removal IS NULL AND body IS NOT NULL AND display_name IS NOT NULL AND request_hash IS NOT NULL)
    OR (removal IS NOT NULL AND body IS NULL AND display_name IS NULL AND request_hash IS NULL)
  ),
  CONSTRAINT scriptum_comments_author_check CHECK (
    (author_id IS NOT NULL AND request_id IS NOT NULL AND author_erased_at IS NULL)
    OR (author_id IS NULL AND request_id IS NULL AND author_erased_at IS NOT NULL AND removal IS NOT NULL)
  ),
  CONSTRAINT scriptum_comments_post_fkey FOREIGN KEY (organization_id, post_id) REFERENCES scriptum_posts (organization_id, id),
  CONSTRAINT scriptum_comments_revision_fkey FOREIGN KEY (organization_id, on_revision_id) REFERENCES scriptum_revisions (organization_id, id),
  -- The parent belongs to the same discussion.
  CONSTRAINT scriptum_comments_parent_fkey FOREIGN KEY (organization_id, post_id, language, parent_id)
    REFERENCES scriptum_comments (organization_id, post_id, language, id)
);
-- Covers visible comments and the markers of removed ones, which keep their place while a reply is visible.
CREATE INDEX scriptum_comments_public ON scriptum_comments (organization_id, post_id, language, first_approved_at, id) WHERE state = 'approved';
CREATE INDEX scriptum_comments_queue ON scriptum_comments (organization_id, language, state, created_at, id) WHERE removal IS NULL;
CREATE INDEX scriptum_comments_post_queue ON scriptum_comments (organization_id, post_id, language, state, created_at, id) WHERE removal IS NULL;
CREATE INDEX scriptum_comments_by_author ON scriptum_comments (organization_id, author_id, created_at, id);
CREATE INDEX scriptum_comments_author_pending ON scriptum_comments (organization_id, author_id) WHERE state = 'pending' AND removal IS NULL;
CREATE INDEX scriptum_comments_by_parent ON scriptum_comments (organization_id, parent_id);

CREATE TABLE scriptum_comment_decisions (
  organization_id text NOT NULL,
  id uuid NOT NULL,
  comment_id uuid NOT NULL,
  origin text NOT NULL,
  actor_id text,
  decision text NOT NULL,
  from_state text,
  to_state text NOT NULL,
  reason text,
  note text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id),
  CONSTRAINT scriptum_comment_decisions_origin_check CHECK (origin IN ('human', 'policy')),
  CONSTRAINT scriptum_comment_decisions_decision_check CHECK (decision IN ('approve', 'reject', 'redact')),
  CONSTRAINT scriptum_comment_decisions_from_check CHECK (from_state IS NULL OR from_state IN ('pending', 'approved', 'rejected')),
  CONSTRAINT scriptum_comment_decisions_to_check CHECK (to_state IN ('pending', 'approved', 'rejected')),
  CONSTRAINT scriptum_comment_decisions_reason_check CHECK (reason IS NULL OR reason IN ('spam', 'abuse', 'off_topic', 'personal_data', 'legal', 'other')),
  CONSTRAINT scriptum_comment_decisions_actor_check CHECK ((origin = 'human') = (actor_id IS NOT NULL)),
  CONSTRAINT scriptum_comment_decisions_policy_check CHECK (
    (origin = 'policy') = (decision = 'approve' AND actor_id IS NULL AND from_state IS NULL AND to_state = 'approved')
  ),
  CONSTRAINT scriptum_comment_decisions_motive_check CHECK (decision = 'approve' OR reason IS NOT NULL),
  CONSTRAINT scriptum_comment_decisions_comment_fkey FOREIGN KEY (organization_id, comment_id) REFERENCES scriptum_comments (organization_id, id)
);
CREATE INDEX scriptum_comment_decisions_history ON scriptum_comment_decisions (organization_id, comment_id, created_at, id);

CREATE TABLE scriptum_comment_reports (
  organization_id text NOT NULL,
  id uuid NOT NULL,
  comment_id uuid NOT NULL,
  reporter_id text,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id),
  CONSTRAINT scriptum_comment_reports_reason_check CHECK (reason IN ('spam', 'abuse', 'off_topic', 'personal_data', 'legal', 'other')),
  CONSTRAINT scriptum_comment_reports_comment_fkey FOREIGN KEY (organization_id, comment_id) REFERENCES scriptum_comments (organization_id, id)
);
CREATE UNIQUE INDEX scriptum_comment_reports_once ON scriptum_comment_reports (organization_id, comment_id, reporter_id) WHERE reporter_id IS NOT NULL;
CREATE INDEX scriptum_comment_reports_by_comment ON scriptum_comment_reports (organization_id, comment_id);
CREATE INDEX scriptum_comment_reports_by_reporter ON scriptum_comment_reports (organization_id, reporter_id, comment_id);

-- Comments: identity never changes, content only disappears, a removal and the erasure of the author happen once and whole.
CREATE FUNCTION scriptum_guard_comments() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.organization_id, NEW.id, NEW.post_id, NEW.language, NEW.parent_id, NEW.on_revision_id, NEW.created_at)
     IS DISTINCT FROM
     (OLD.organization_id, OLD.id, OLD.post_id, OLD.language, OLD.parent_id, OLD.on_revision_id, OLD.created_at) THEN
    RAISE EXCEPTION 'scriptum comment identity is immutable';
  END IF;
  IF NEW.first_approved_at IS DISTINCT FROM OLD.first_approved_at AND (OLD.first_approved_at IS NOT NULL OR NEW.state <> 'approved') THEN
    RAISE EXCEPTION 'scriptum comment first approval is written once';
  END IF;
  IF NEW.removal IS NOT NULL AND (NEW.state, NEW.first_approved_at) IS DISTINCT FROM (OLD.state, OLD.first_approved_at) THEN
    RAISE EXCEPTION 'scriptum removed comment keeps its moderation state';
  END IF;
  IF OLD.removal IS NOT NULL AND (NEW.removal, NEW.removed_at) IS DISTINCT FROM (OLD.removal, OLD.removed_at) THEN
    RAISE EXCEPTION 'scriptum comment removal is final';
  END IF;
  -- With a removal, the check constraint already requires the content to be gone.
  IF NEW.removal IS NULL AND (NEW.body, NEW.display_name, NEW.request_hash) IS DISTINCT FROM (OLD.body, OLD.display_name, OLD.request_hash) THEN
    RAISE EXCEPTION 'scriptum comment content is immutable';
  END IF;
  IF (NEW.author_id, NEW.request_id, NEW.author_erased_at) IS DISTINCT FROM (OLD.author_id, OLD.request_id, OLD.author_erased_at)
     AND (OLD.author_id IS NULL OR NEW.author_id IS NOT NULL OR (OLD.removal IS NULL AND NEW.removal <> 'erased')) THEN
    RAISE EXCEPTION 'scriptum comment author can only be erased, once';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER scriptum_comments_guard BEFORE UPDATE ON scriptum_comments
  FOR EACH ROW EXECUTE FUNCTION scriptum_guard_comments();

-- Decisions: append-only; only the private note may disappear.
CREATE FUNCTION scriptum_guard_comment_decisions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.organization_id, NEW.id, NEW.comment_id, NEW.origin, NEW.actor_id, NEW.decision, NEW.from_state, NEW.to_state, NEW.reason, NEW.created_at)
     IS DISTINCT FROM
     (OLD.organization_id, OLD.id, OLD.comment_id, OLD.origin, OLD.actor_id, OLD.decision, OLD.from_state, OLD.to_state, OLD.reason, OLD.created_at)
     OR (NEW.note IS NOT NULL AND NEW.note IS DISTINCT FROM OLD.note) THEN
    RAISE EXCEPTION 'scriptum comment decision is immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER scriptum_comment_decisions_guard BEFORE UPDATE ON scriptum_comment_decisions
  FOR EACH ROW EXECUTE FUNCTION scriptum_guard_comment_decisions();

-- Reports: append-only; only the reporter may disappear.
CREATE FUNCTION scriptum_guard_comment_reports() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.organization_id, NEW.id, NEW.comment_id, NEW.reason, NEW.created_at)
     IS DISTINCT FROM (OLD.organization_id, OLD.id, OLD.comment_id, OLD.reason, OLD.created_at)
     OR (NEW.reporter_id IS NOT NULL AND NEW.reporter_id IS DISTINCT FROM OLD.reporter_id) THEN
    RAISE EXCEPTION 'scriptum comment report is immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER scriptum_comment_reports_guard BEFORE UPDATE ON scriptum_comment_reports
  FOR EACH ROW EXECUTE FUNCTION scriptum_guard_comment_reports();

-- Rows stay after an erasure, anonymous (D-055): replies keep their context and moderation its history.
CREATE FUNCTION scriptum_refuse_comment_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'scriptum comments, decisions and reports cannot be deleted';
END $$;
CREATE TRIGGER scriptum_comments_deletion BEFORE DELETE ON scriptum_comments
  FOR EACH ROW EXECUTE FUNCTION scriptum_refuse_comment_deletion();
CREATE TRIGGER scriptum_comment_decisions_deletion BEFORE DELETE ON scriptum_comment_decisions
  FOR EACH ROW EXECUTE FUNCTION scriptum_refuse_comment_deletion();
CREATE TRIGGER scriptum_comment_reports_deletion BEFORE DELETE ON scriptum_comment_reports
  FOR EACH ROW EXECUTE FUNCTION scriptum_refuse_comment_deletion();

-- Content published before comments existed stays closed until somebody opens it.
INSERT INTO scriptum_comment_threads (organization_id, post_id, language, status)
SELECT organization_id, post_id, language, 'closed' FROM scriptum_publications;
