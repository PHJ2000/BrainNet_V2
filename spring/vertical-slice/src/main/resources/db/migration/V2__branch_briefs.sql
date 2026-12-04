CREATE TABLE branch_brief (
    id uuid PRIMARY KEY,
    project_id bigint NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    user_id bigint NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
    root_id bigint NOT NULL,
    source_hash text NOT NULL,
    markdown text NOT NULL,
    version integer NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX branch_brief_owner_idx ON branch_brief(project_id, user_id, updated_at DESC);
