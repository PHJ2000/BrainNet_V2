package com.brainnet.spring;

import static com.brainnet.spring.WorkspaceInput.fail;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
class BranchBriefService {
    private static final int MAX_SOURCE_NODES = 100;
    private static final int MAX_SOURCE_CHARS = 40_000;
    private static final int MAX_MARKDOWN_CHARS = 100_000;
    private static final String COLUMNS = "id,root_id,source_hash,markdown,version,updated_at";
    private final ProjectAccessService access;
    private final WorkspaceRepository repo;
    private final WorkspaceProposalService proposals;

    BranchBriefService(ProjectAccessService access, WorkspaceRepository repo, WorkspaceProposalService proposals) {
        this.access = access;
        this.repo = repo;
        this.proposals = proposals;
    }

    record Entry(UUID id, long root_id, OffsetDateTime updated_at) {}

    record AiSource(long id, String content) {}

    record Brief(UUID id, long root_id, String markdown, int version, boolean source_changed,
                 List<AiSource> ai_sources) {}

    private record Saved(UUID id, long rootId, String sourceHash, String markdown, int version) {}

    private record Source(long id, Long parentId, String state, String content) {}

    @Transactional
    List<Entry> list(long projectId, long userId) {
        access.member(projectId, userId);
        return repo.db.query("""
                SELECT id,root_id,updated_at FROM branch_brief WHERE project_id=? AND user_id=?
                ORDER BY updated_at DESC,id
                """, (row, index) -> new Entry(row.getObject("id", UUID.class),
                    row.getLong("root_id"), row.getObject("updated_at", OffsetDateTime.class)),
                projectId, userId);
    }

    @Transactional
    Brief get(long projectId, long userId, UUID id) {
        access.member(projectId, userId);
        return view(projectId, requireSaved(projectId, userId, id));
    }

    @Transactional
    Brief create(long projectId, long userId, UUID id, long rootId) {
        if (id == null || rootId < 1) throw fail(422, "INVALID_BRIEF", "Select a branch");
        access.editor(projectId, userId);
        var previous = find(projectId, userId, id);
        if (previous.isPresent()) return replay(projectId, rootId, previous.get());
        var sources = sources(projectId, rootId);
        if (sources.isEmpty()) throw fail(404, "NODE_NOT_FOUND", "Branch not found");
        if (sources.size() > MAX_SOURCE_NODES
                || sources.stream().mapToLong(node -> node.content().length()).sum() > MAX_SOURCE_CHARS)
            throw fail(422, "BRIEF_SCOPE_TOO_LARGE", "Select a smaller branch");
        String markdown = draft(sources);
        if (markdown.length() > MAX_MARKDOWN_CHARS)
            throw fail(422, "BRIEF_SCOPE_TOO_LARGE", "Select a smaller branch");
        var created = repo.db.query("""
                INSERT INTO branch_brief (id,project_id,user_id,root_id,source_hash,markdown)
                VALUES (?,?,?,?,?,?) ON CONFLICT (id) DO NOTHING RETURNING
                """ + COLUMNS, BranchBriefService::saved, id, projectId, userId, rootId,
                repo.hash(sources), markdown);
        if (created.isEmpty()) return replay(projectId, rootId, requireSaved(projectId, userId, id));
        var row = created.getFirst();
        return new Brief(row.id(), row.rootId(), row.markdown(), row.version(), false, aiSources(sources));
    }

    @Transactional
    Brief save(long projectId, long userId, UUID id, int version, String markdown) {
        if (markdown == null || markdown.length() > MAX_MARKDOWN_CHARS || markdown.indexOf(0) >= 0 || version < 0)
            throw fail(422, "INVALID_BRIEF", "Invalid Markdown or version");
        access.editor(projectId, userId);
        var updated = repo.db.query("""
                UPDATE branch_brief SET markdown=?,version=version+1,updated_at=now()
                WHERE id=? AND project_id=? AND user_id=? AND version=? RETURNING
                """ + COLUMNS, BranchBriefService::saved, markdown, id, projectId, userId, version);
        if (!updated.isEmpty()) return view(projectId, updated.getFirst());
        var current = requireSaved(projectId, userId, id);
        if (current.version() == (long) version + 1 && current.markdown().equals(markdown))
            return view(projectId, current);
        throw fail(409, "BRIEF_VERSION_CONFLICT", "Brief changed in another session");
    }

    private Brief replay(long projectId, long rootId, Saved saved) {
        if (saved.rootId() != rootId) throw fail(409, "BRIEF_ID_CONFLICT", "Brief has another source");
        return view(projectId, saved);
    }

    private Saved requireSaved(long projectId, long userId, UUID id) {
        return find(projectId, userId, id)
                .orElseThrow(() -> fail(404, "BRIEF_NOT_FOUND", "Brief not found"));
    }

    private Optional<Saved> find(long projectId, long userId, UUID id) {
        return repo.db.query("SELECT " + COLUMNS
                        + " FROM branch_brief WHERE id=? AND project_id=? AND user_id=?",
                BranchBriefService::saved, id, projectId, userId).stream().findFirst();
    }

    private static Saved saved(ResultSet row, int index) throws SQLException {
        return new Saved(row.getObject("id", UUID.class), row.getLong("root_id"),
                row.getString("source_hash"), row.getString("markdown"), row.getInt("version"));
    }

    private Brief view(long projectId, Saved row) {
        var current = sources(projectId, row.rootId());
        boolean changed = !row.sourceHash().equals(repo.hash(current));
        return new Brief(row.id(), row.rootId(), row.markdown(), row.version(),
                changed, changed ? List.of() : aiSources(current));
    }

    WorkspaceViews.Proposal suggest(long projectId, long userId, UUID briefId, UUID requestId, List<Long> ids) {
        if (requestId == null || ids == null || ids.isEmpty() || ids.size() > 8
                || ids.stream().anyMatch(item -> item == null || item < 1)) {
            throw fail(422, "INVALID_BRIEF", "Select valid source nodes");
        }
        access.editor(projectId, userId);
        var saved = requireSaved(projectId, userId, briefId);
        var command = new WorkspaceCommands.ProposalCreate(requestId.toString(), "SUMMARY",
                "기획서의 목표, 기능 후보, 확인할 할 일을 제안하세요. 사실은 주어진 노드만 인용하고, 대상 사용자·일정·예산을 알 수 없으면 미정으로 남기세요.",
                List.copyOf(ids));
        return proposals.request(projectId, userId, command, false, () -> {
            var current = sources(projectId, saved.rootId());
            if (!saved.sourceHash().equals(repo.hash(current)))
                throw fail(409, "BRIEF_SOURCE_CHANGED", "The branch changed");
            if (!aiSources(current).stream().map(AiSource::id).toList().equals(ids))
                throw fail(422, "INVALID_BRIEF", "Source nodes do not match the saved branch");
        });
    }

    private static List<AiSource> aiSources(List<Source> nodes) {
        return nodes.stream().filter(BranchBriefService::hasContent).limit(8)
                .map(node -> new AiSource(node.id(), node.content())).toList();
    }

    private List<Source> sources(long projectId, long rootId) {
        return repo.db.query("""
                WITH RECURSIVE branch(id) AS (
                    SELECT id FROM node WHERE project_id=? AND id=?
                    UNION
                    SELECT n.id FROM node n JOIN branch b ON n.parent_id=b.id WHERE n.project_id=?
                )
                SELECT n.id,n.parent_id,n.state::text AS state,left(n.content,?) AS content FROM
                branch b JOIN node n ON n.id=b.id
                WHERE n.id=? OR n.state='ACTIVE'
                ORDER BY (n.id=?) DESC,n.depth,n.parent_id,n.order_index,n.id LIMIT ?
                """, (row, index) -> new Source(row.getLong("id"),
                    row.getObject("parent_id", Long.class), row.getString("state"), row.getString("content")),
                projectId, rootId, projectId, MAX_SOURCE_CHARS + 1, rootId, rootId, MAX_SOURCE_NODES + 1);
    }

    private static String draft(List<Source> sources) {
        var root = sources.getFirst();
        String goal = hasContent(root) ? literal(root) : "- 미정";
        String candidates = sources.stream().skip(1).filter(BranchBriefService::hasContent)
                .map(BranchBriefService::literal).collect(Collectors.joining("\n\n"));
        return "# 기획서 초안\n\n## 목표\n\n" + goal
                + "\n\n## 대상 사용자\n\n- 미정\n\n## 기능 후보\n\n"
                + (candidates.isEmpty() ? "- 미정" : candidates)
                + "\n\n## 할 일\n\n- 미정\n\n## 미정 사항\n\n- 일정, 예산 및 검증 기준\n";
    }

    private static boolean hasContent(Source node) {
        return node.state().equals("ACTIVE") && !node.content().isBlank()
                && !node.content().strip().equals("?")
                && !node.content().strip().equals("주제를 입력하세요");
    }

    private static String literal(Source node) {
        return "출처 · 노드 #" + node.id() + "\n\n"
                + node.content().replace("\r\n", "\n").replace('\r', '\n')
                    .lines().map(line -> "    " + line).collect(Collectors.joining("\n"));
    }
}
