package com.brainnet.spring;

import static com.brainnet.spring.DecisionAi.*;
import static com.brainnet.spring.WorkspaceInput.*;

import java.util.*;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
class DecisionReviewService {
    private final WorkspaceRepository repo;
    private final ProjectAccessService access;
    private final WorkspaceProposalService proposals;

    DecisionReviewService(WorkspaceRepository repo, ProjectAccessService access, WorkspaceProposalService proposals) {
        this.repo = repo;
        this.access = access;
        this.proposals = proposals;
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    record Hold(String id, long node_id, WorkspaceViews.Source source, String reason,
                String created_at, String reopened_at, String reopening_check_id) {}
    record Job(String id, String status, String error_code, List<WorkspaceViews.Source> sources) {}
    record Watch(boolean enabled) {}
    private record RankedHold(Hold hold, int score) {}
    record Poll(Job job, Scenario question, boolean can_manage, String published_at, String revealed_at,
                Integer my_choice, List<Integer> results, Integer chosen_option, String acceptance_condition) {}
    record Revisit(Job job, List<Hold> candidates, Matches report, boolean automatic) {}

    @Transactional(readOnly = true)
    WorkspaceViews.Page<Poll, String> polls(long pid, long uid, String before) {
        access.member(pid, uid);
        boolean owner = repo.one("SELECT id FROM project WHERE id=? AND owner_id=?", pid, uid) != null;
        var page = repo.list("ai_proposal", pid, before, 15,
                """
                 AND mode=? AND (actor_id=? OR ? OR EXISTS (
                     SELECT 1 FROM interpretation_poll p WHERE p.id=ai_proposal.id AND p.published_at IS NOT NULL))
                """, List.of(INTERPRETATION, uid, owner), WorkspaceViews.Proposal.class, WorkspaceViews.Proposal::id);
        return new WorkspaceViews.Page<>(page.items().stream().map(row -> poll(row, uid, owner)).toList(), page.next_cursor());
    }

    @Transactional
    void createPoll(long pid, long uid, String id, List<Long> nodes) {
        proposals.request(pid, uid, new WorkspaceCommands.ProposalCreate(id, INTERPRETATION, "{}", nodes), true,
                () -> nodes.stream().sorted().forEach(node -> activeSource(pid, node)));
        repo.db.update("INSERT INTO interpretation_poll(id) VALUES(?) ON CONFLICT DO NOTHING", id);
    }

    @Transactional
    void changePoll(long pid, long uid, String id, String action, Integer choice, String condition,
                    Map<String, Object> edits) {
        var project = access.lock(pid, uid, true);
        var row = requireJob(pid, id, INTERPRETATION);
        var state = repo.one("SELECT * FROM interpretation_poll WHERE id=?", id);
        if (!"READY".equals(row.status()) || scenario(row).scenario() == null)
            throw fail(409, "DECISION_NOT_READY", "No validated scenario is ready");
        if (!"vote".equals(action) && project.ownerId() != uid && !Objects.equals(row.actor_id(), uid))
            throw fail(403, "AUTHOR_OR_OWNER_REQUIRED", "Only the author or owner can manage the poll");
        switch (action) {
            case "publish" -> {
                if (state.get("published_at") != null) return;
                row.sources().forEach(source -> requireCurrent(pid, source));
                if (!edits.isEmpty()) {
                    var edited = editedScenario(edits, scenario(row).quotes());
                    repo.db.update("UPDATE ai_proposal SET output=?,updated_at=now() WHERE id=?", repo.encode(edited), id);
                }
                repo.db.update("UPDATE interpretation_poll SET published_at=now() WHERE id=?", id);
            }
            case "vote" -> {
                if (state.get("published_at") == null || state.get("revealed_at") != null)
                    throw fail(409, "DECISION_VOTE_CLOSED", "Poll is not open");
                var saved = repo.one("SELECT choice FROM interpretation_vote WHERE poll_id=? AND user_id=?", id, uid);
                if (saved != null && number(saved.get("choice")) != choice)
                    throw fail(409, "DECISION_ALREADY_VOTED", "Vote has already been submitted");
                repo.db.update("""
                        INSERT INTO interpretation_vote(poll_id,user_id,choice) VALUES(?,?,?)
                        ON CONFLICT DO NOTHING
                        """, id, uid, choice);
            }
            case "reveal" -> {
                if (state.get("revealed_at") != null) return;
                var counts = repo.one("""
                        SELECT count(*) FILTER (WHERE v.choice=1) AS a, count(*) FILTER (WHERE v.choice=2) AS b
                        FROM interpretation_vote v JOIN project_user_role m ON m.user_id=v.user_id
                        WHERE v.poll_id=? AND m.project_id=? AND m.role IN ('OWNER','EDITOR')
                        """, id, pid);
                long a = number(counts.get("a")), b = number(counts.get("b"));
                if (a + b < 2) throw fail(409, "DECISION_NEEDS_TWO_VOTES", "Two votes are required");
                repo.db.update("""
                        UPDATE interpretation_poll SET revealed_at=now(),result_a=?,result_b=? WHERE id=?
                        """, a, b, id);
            }
            case "decide" -> {
                if (state.get("revealed_at") == null)
                    throw fail(409, "DECISION_NOT_REVEALED", "Reveal the results first");
                if (state.get("decided_at") != null) {
                    if (number(state.get("chosen_option")) == choice && condition.equals(state.get("acceptance_condition")))
                        return;
                    throw fail(409, "DECISION_ALREADY_FINAL", "The decision was already recorded");
                }
                repo.db.update("""
                        UPDATE interpretation_poll SET chosen_option=?,acceptance_condition=?,decided_at=now()
                        WHERE id=?
                        """, choice, condition, id);
            }
            default -> throw new IllegalArgumentException("Unexpected poll action");
        }
    }

    @Transactional(readOnly = true)
    WorkspaceViews.Page<Hold, String> holds(long pid, long uid, String before) {
        access.member(pid, uid);
        return repo.list("idea_hold", pid, before, 20, "", List.of(), Hold.class, Hold::id);
    }

    @Transactional
    void hold(long pid, long uid, String id, long node, String reason) {
        access.lock(pid, uid, true);
        var previous = repo.one("SELECT * FROM idea_hold WHERE id=?", id);
        if (previous != null) {
            if (number(previous.get("project_id")) != pid || number(previous.get("node_id")) != node
                    || !reason.equals(previous.get("reason")))
                throw fail(409, "REQUEST_ID_REUSED", "Hold ID belongs to another request");
            return;
        }
        var source = requireSource(pid, node, false);
        int inserted = repo.db.update("""
                INSERT INTO idea_hold(id,project_id,node_id,source,reason)
                VALUES(?,?,?,?::jsonb,?) ON CONFLICT DO NOTHING
                """, id, pid, node, repo.encode(source), reason);
        if (inserted == 0) throw fail(409, "IDEA_ALREADY_HELD", "Idea is already on hold");
    }

    @Transactional(readOnly = true)
    WorkspaceViews.Page<Revisit, String> revisits(long pid, long uid, String before) {
        access.member(pid, uid);
        var page = repo.list("ai_proposal", pid, before, 15, " AND mode=?", List.of(REVISIT),
                WorkspaceViews.Proposal.class, WorkspaceViews.Proposal::id);
        return new WorkspaceViews.Page<>(page.items().stream().map(row -> revisit(row, repo.one(
                "SELECT automatic_revisit FROM ai_proposal WHERE id=?", row.id()).get("automatic_revisit").equals(true))).toList(), page.next_cursor());
    }

    @Transactional
    void checkEvidence(long pid, long uid, String id, long node, String target) {
        access.lock(pid, uid, true);
        var previous = repo.one("SELECT * FROM ai_proposal WHERE id=?", id);
        if (previous != null) {
            var job = repo.view(previous, WorkspaceViews.Proposal.class);
            var request = checkRequest(job.instruction(), job.mode());
            if (job.project_id() != pid || !Objects.equals(job.actor_id(), uid) || request == null
                    || job.sources().getFirst().id() != node || !Objects.equals(target, request.get("target")))
                throw fail(409, "REQUEST_ID_REUSED", "Check ID belongs to another request");
            return;
        }
        enqueueEvidence(pid, uid, id, activeSource(pid, node), target, false);
    }

    private void enqueueEvidence(long pid, long uid, String id, WorkspaceViews.Source evidence,
                                 String target, boolean automatic) {
        long node = evidence.id();
        List<Hold> candidates;
        if (target == null) {
            var terms = terms(evidence.content());
            candidates = repo.rows("""
                    SELECT h.* FROM idea_hold h JOIN node n ON n.project_id=h.project_id AND n.id=h.node_id
                    WHERE h.project_id=? AND h.reopened_at IS NULL AND h.node_id<>?
                    ORDER BY h.created_at DESC,h.id DESC
                    """, pid, node).stream().map(row -> repo.view(row, Hold.class))
                    .map(hold -> new RankedHold(hold, overlap(hold, terms)))
                    .filter(candidate -> !automatic || candidate.score() >= 2)
                    .sorted(Comparator.comparingInt(RankedHold::score).reversed())
                    .limit(4).map(RankedHold::hold).toList();
        } else {
            var candidate = repo.view(repo.item("idea_hold", pid, target), Hold.class);
            if (candidate.reopened_at() != null || candidate.node_id() == node)
                throw fail(409, "IDEA_NOT_COMPARABLE", "Select an open hold and a different evidence node");
            requireSource(pid, candidate.node_id(), false);
            candidates = List.of(candidate);
        }
        if (candidates.isEmpty()) {
            if (automatic) return;
            throw fail(409, "IDEA_NO_CANDIDATES", "There are no eligible held ideas");
        }
        var context = new LinkedHashMap<String, Object>();
        context.put("target", target);
        // Count the same serialized input as the proposal queue so a large candidate can be
        // skipped while a smaller relevant candidate still fits the configured model budget.
        long limit = Math.min(proposals.inputLimit, proposals.policy(pid, uid).input_limit());
        var fitting = new ArrayList<Map<String, Object>>();
        context.put("candidates", fitting);
        for (var candidate : candidates) {
            fitting.add(Map.of("id", candidate.id(), "idea", candidate.source().content(), "reason", candidate.reason()));
            String input = repo.encode(context);
            if (input.codePointCount(0, input.length()) + evidence.content().codePointCount(0, evidence.content().length()) > limit)
                fitting.removeLast();
        }
        if (fitting.isEmpty()) {
            if (automatic) return;
            throw fail(422, "AI_SOURCE_TOO_LARGE", "Evidence and a held idea don't fit the input limit");
        }
        proposals.request(pid, uid, new WorkspaceCommands.ProposalCreate(id, REVISIT, repo.encode(context),
                List.of(node)), true);
        if (automatic) repo.db.update("UPDATE ai_proposal SET automatic_revisit=true WHERE id=?", id);
    }

    @Transactional
    void reopen(long pid, long uid, String id, String check) {
        access.lock(pid, uid, true);
        var candidate = repo.view(repo.item("idea_hold", pid, id), Hold.class);
        if (candidate.reopened_at() != null) {
            if (Objects.equals(candidate.reopening_check_id(), check)) return;
            throw fail(409, "IDEA_ALREADY_REOPENED", "Idea is already back in review");
        }
        if (check != null) {
            var row = requireJob(pid, check, REVISIT);
            var report = report(row);
            if (report == null || report.matches().stream().noneMatch(match -> id.equals(match.hold_id())))
                throw fail(409, "DECISION_NOT_READY", "This check did not find a change for that hold");
            requireCurrent(pid, row.sources().getFirst());
        }
        requireSource(pid, candidate.node_id(), false);
        repo.db.update("UPDATE idea_hold SET reopened_at=now(),reopening_check_id=? WHERE id=?", check, id);
    }

    @Transactional(readOnly = true)
    Watch watch(long pid, long uid) {
        access.member(pid, uid);
        return new Watch(repo.one("""
                SELECT w.project_id FROM idea_watch w JOIN project p ON p.id=w.project_id AND p.owner_id=w.owner_id
                WHERE w.project_id=?
                """, pid) != null);
    }

    @Transactional
    void watch(long pid, long uid, boolean enabled) {
        access.lock(pid, uid, true);
        access.owner(pid, uid);
        if (enabled) {
            if (!proposals.enabled || proposals.key.isBlank())
                throw fail(503, "AI_PROVIDER_NOT_CONFIGURED", "AI queue or provider is disabled");
            // Clear pending work from an earlier owner before renewing consent.
            repo.db.update("DELETE FROM idea_watch WHERE project_id=? AND owner_id<>?", pid, uid);
            repo.db.update("INSERT INTO idea_watch(project_id,owner_id) VALUES(?,?) ON CONFLICT DO NOTHING", pid, uid);
        } else {
            repo.db.update("DELETE FROM idea_watch WHERE project_id=?", pid);
            repo.db.update("""
                    UPDATE ai_proposal SET status='CANCELED',error_code='IDEA_WATCH_DISABLED',
                        lease_token=NULL,updated_at=now()
                    WHERE project_id=? AND automatic_revisit AND status IN ('QUEUED','RUNNING')
                    """, pid);
        }
    }

    @Scheduled(fixedDelay = 3000)
    void scanEvidence() {
        if (!proposals.enabled || proposals.key.isBlank()) return;
        var pending = repo.one("""
                SELECT j.project_id,j.node_id,w.owner_id FROM idea_evidence_pending j
                JOIN idea_watch w ON j.project_id=w.project_id
                JOIN project p ON p.id=w.project_id AND p.owner_id=w.owner_id AND NOT p.is_deleted
                WHERE j.available_at<=now() ORDER BY j.available_at,j.project_id,j.node_id LIMIT 1
                """);
        if (pending == null) return;
        long pid = number(pending.get("project_id")), node = number(pending.get("node_id"));
        long uid = number(pending.get("owner_id"));
        proposals.tx.executeWithoutResult(status -> {
            var project = repo.one("SELECT owner_id FROM project WHERE id=? AND NOT is_deleted FOR UPDATE", pid);
            if (project == null || number(project.get("owner_id")) != uid
                    || repo.one("SELECT project_id FROM idea_watch WHERE project_id=? AND owner_id=?", pid, uid) == null)
                return;
            // Read the current node after locking the project. Node edits lock the node before
            // updating the pending row, so use the same order here.
            var source = findSource(pid, node, true);
            if (repo.one("""
                    SELECT node_id FROM idea_evidence_pending WHERE project_id=? AND node_id=?
                    AND available_at<=now() FOR UPDATE
                    """, pid, node) == null) return;
            if (source != null) {
                var policy = proposals.policy(pid, uid);
                var queued = repo.db.queryForObject(
                        "SELECT count(*) FROM ai_proposal WHERE project_id=? AND status='QUEUED'", Long.class, pid);
                if (policy.used() >= policy.daily_limit() || queued >= 5) {
                    repo.db.update("""
                            UPDATE idea_evidence_pending SET available_at=now()+interval '1 minute'
                            WHERE project_id=? AND node_id=?
                            """, pid, node);
                    return;
                }
                enqueueEvidence(pid, uid, UUID.randomUUID().toString(), source, null, true);
            }
            repo.db.update("DELETE FROM idea_evidence_pending WHERE project_id=? AND node_id=?", pid, node);
        });
    }

    private Poll poll(WorkspaceViews.Proposal row, long uid, boolean owner) {
        String id = row.id();
        var state = repo.one("SELECT * FROM interpretation_poll WHERE id=?", id);
        var vote = repo.one("SELECT choice FROM interpretation_vote WHERE poll_id=? AND user_id=?", id, uid);
        return new Poll(job(row), scenario(row), owner || Objects.equals(row.actor_id(), uid),
                nullableText(state.get("published_at")), nullableText(state.get("revealed_at")),
                vote == null ? null : (int) number(vote.get("choice")),
                state.get("revealed_at") == null ? null :
                        List.of((int) number(state.get("result_a")), (int) number(state.get("result_b"))),
                state.get("chosen_option") == null ? null : (int) number(state.get("chosen_option")),
                nullableText(state.get("acceptance_condition")));
    }

    private Revisit revisit(WorkspaceViews.Proposal row, boolean automatic) {
        var request = checkRequest(row.instruction(), row.mode());
        var holds = objects(request.get("candidates"), 4).stream().map(candidate -> {
            var current = repo.item("idea_hold", row.project_id(), str(candidate.get("id")));
            return repo.view(current, Hold.class);
        }).toList();
        return new Revisit(job(row), holds, report(row), automatic);
    }

    private Matches report(WorkspaceViews.Proposal row) {
        return row.output() == null ? null : repo.json.readValue(row.output(), Matches.class);
    }

    private Map<String, Object> checkRequest(String instruction, String mode) {
        return REVISIT.equals(mode) ? map(repo.decode(instruction)) : null;
    }

    private Job job(WorkspaceViews.Proposal row) {
        return new Job(row.id(), row.status(), row.error_code(), row.sources());
    }

    private Scenario scenario(WorkspaceViews.Proposal row) {
        return row.output() == null ? null : repo.json.readValue(row.output(), Scenario.class);
    }

    private WorkspaceViews.Proposal requireJob(long pid, String id, String mode) {
        var row = repo.view(repo.item("ai_proposal", pid, id), WorkspaceViews.Proposal.class);
        if (!mode.equals(row.mode())) throw fail(404, "NOT_FOUND", "Review not found");
        return row;
    }

    private WorkspaceViews.Source activeSource(long pid, long id) {
        return requireSource(pid, id, true);
    }

    private WorkspaceViews.Source requireSource(long pid, long id, boolean active) {
        var source = findSource(pid, id, active);
        if (source == null)
            throw fail(422, "DECISION_INVALID_NODE", "Select a valid node with 1 to 4,000 characters");
        return source;
    }

    private WorkspaceViews.Source findSource(long pid, long id, boolean active) {
        var row = repo.one("""
                SELECT id,version,content FROM node
                WHERE project_id=? AND id=? AND (NOT ? OR state='ACTIVE') FOR SHARE
                """, pid, id, active);
        return row == null || !validText(str(row.get("content")), 1, 4000) || str(row.get("content")).isBlank()
                ? null : repo.view(row, WorkspaceViews.Source.class);
    }

    private void requireCurrent(long pid, WorkspaceViews.Source source) {
        var current = repo.one("SELECT content FROM node WHERE project_id=? AND id=? AND state='ACTIVE' FOR SHARE",
                pid, source.id());
        if (current == null || !source.content().equals(current.get("content")))
            throw fail(409, "AI_SOURCE_CHANGED", "The source changed; request a new review");
    }

    private static String nullableText(Object value) {
        return value == null ? null : value.toString();
    }

    // Character bigrams keep Korean postpositions from defeating literal matching.
    private static Set<String> terms(String content) {
        var result = new HashSet<String>();
        for (String word : content.toLowerCase(Locale.ROOT).split("[^\\p{L}\\p{N}]+")) {
            var points = word.codePoints().toArray();
            for (int i = 0; i + 1 < points.length; i++) result.add(new String(points, i, 2));
        }
        return result;
    }

    private static int overlap(Hold hold, Set<String> evidence) {
        return (int) terms(hold.reason() + " " + hold.source().content()).stream().filter(evidence::contains).count();
    }
}
