ALTER TABLE ai_proposal ALTER COLUMN instruction TYPE text;

CREATE TABLE interpretation_poll (
    id varchar(36) PRIMARY KEY REFERENCES ai_proposal(id) ON DELETE CASCADE,
    published_at timestamptz,
    revealed_at timestamptz,
    result_a integer,
    result_b integer,
    chosen_option smallint CHECK (chosen_option IN (1, 2)),
    acceptance_condition text,
    decided_at timestamptz
);

CREATE TABLE interpretation_vote (
    poll_id varchar(36) NOT NULL REFERENCES interpretation_poll(id) ON DELETE CASCADE,
    user_id bigint NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
    choice smallint NOT NULL CHECK (choice IN (1, 2)),
    PRIMARY KEY (poll_id, user_id)
);

CREATE TABLE idea_hold (
    id varchar(36) PRIMARY KEY,
    project_id bigint NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    node_id bigint NOT NULL,
    source jsonb NOT NULL,
    reason text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    reopened_at timestamptz,
    reopening_check_id varchar(36) REFERENCES ai_proposal(id) ON DELETE SET NULL
);

CREATE INDEX idea_hold_project_history ON idea_hold(project_id, created_at DESC, id DESC);
CREATE UNIQUE INDEX idea_hold_one_open_per_node ON idea_hold(project_id, node_id)
    WHERE reopened_at IS NULL;

ALTER TABLE ai_proposal ADD COLUMN automatic_revisit boolean NOT NULL DEFAULT false;

CREATE TABLE idea_watch (
    project_id bigint PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
    owner_id bigint NOT NULL REFERENCES app_user(id) ON DELETE CASCADE
);

CREATE TABLE idea_evidence_pending (
    project_id bigint NOT NULL REFERENCES idea_watch(project_id) ON DELETE CASCADE,
    node_id bigint NOT NULL REFERENCES node(id) ON DELETE CASCADE,
    available_at timestamptz NOT NULL,
    PRIMARY KEY (project_id, node_id)
);
CREATE INDEX idea_evidence_due ON idea_evidence_pending(available_at);

CREATE FUNCTION queue_idea_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.state <> 'ACTIVE' THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.state = NEW.state AND OLD.content IS NOT DISTINCT FROM NEW.content THEN
        RETURN NEW;
    END IF;
    IF EXISTS (
        SELECT 1 FROM idea_watch w JOIN project p ON p.id=w.project_id AND p.owner_id=w.owner_id
        WHERE w.project_id=NEW.project_id AND NOT p.is_deleted
    ) AND EXISTS (
        SELECT 1 FROM idea_hold h WHERE h.project_id=NEW.project_id
        AND h.reopened_at IS NULL AND h.node_id<>NEW.id
    ) THEN
        INSERT INTO idea_evidence_pending(project_id,node_id,available_at)
            VALUES(NEW.project_id,NEW.id,clock_timestamp()+interval '5 seconds')
            ON CONFLICT(project_id,node_id) DO UPDATE SET available_at=EXCLUDED.available_at;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER queue_idea_evidence_after_content_change
    AFTER INSERT OR UPDATE OF content,state ON node FOR EACH ROW EXECUTE FUNCTION queue_idea_evidence();
