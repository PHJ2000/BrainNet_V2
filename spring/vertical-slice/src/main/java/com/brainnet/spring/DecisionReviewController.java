package com.brainnet.spring;

import static com.brainnet.spring.WorkspaceInput.*;

import java.util.List;
import java.util.Map;

import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/projects/{pid}")
class DecisionReviewController {
    private final DecisionReviewService reviews;

    DecisionReviewController(DecisionReviewService reviews) {
        this.reviews = reviews;
    }

    @GetMapping("/interpretation-polls")
    WorkspaceViews.Page<DecisionReviewService.Poll, String> polls(
            @PathVariable long pid, @RequestAttribute(JwtAuthFilter.USER_ID) long uid,
            @RequestParam(required = false) String before) {
        return reviews.polls(pid, uid, before);
    }

    @PostMapping("/interpretation-polls")
    void poll(@PathVariable long pid, @RequestAttribute(JwtAuthFilter.USER_ID) long uid,
              @RequestBody Map<String, Object> body) {
        fields(body, "id", "first_node_id", "second_node_id");
        long first = node(body, "first_node_id"), second = node(body, "second_node_id");
        if (first == second) throw fail(422, "DECISION_DISTINCT_NODES", "Choose two distinct nodes");
        reviews.createPoll(pid, uid, uuid(body.get("id")), List.of(first, second).stream().sorted().toList());
    }

    @PostMapping("/interpretation-polls/{id}/{action}")
    void change(@PathVariable long pid, @RequestAttribute(JwtAuthFilter.USER_ID) long uid,
                @PathVariable String id, @PathVariable String action, @RequestBody Map<String, Object> body) {
        action = choice(action, "action", "publish", "vote", "reveal", "decide");
        if ("publish".equals(action)) fields(body, "scenario", "options");
        else fields(body, "choice", "acceptance_condition");
        Integer option = "vote".equals(action) || "decide".equals(action) ?
                (int) integer(body, "choice", 1, 2, 0) : null;
        String condition = "decide".equals(action) ? text(body, "acceptance_condition", 1, 1000, null) : null;
        reviews.changePoll(pid, uid, uuid(id), action, option, condition, "publish".equals(action) ? body : Map.of());
    }

    @GetMapping("/idea-holds")
    WorkspaceViews.Page<DecisionReviewService.Hold, String> holds(
            @PathVariable long pid, @RequestAttribute(JwtAuthFilter.USER_ID) long uid,
            @RequestParam(required = false) String before) {
        return reviews.holds(pid, uid, before);
    }

    @PostMapping("/idea-holds")
    void hold(@PathVariable long pid, @RequestAttribute(JwtAuthFilter.USER_ID) long uid,
              @RequestBody Map<String, Object> body) {
        fields(body, "id", "node_id", "reason");
        reviews.hold(pid, uid, uuid(body.get("id")), node(body, "node_id"), text(body, "reason", 1, 1000, null));
    }

    @GetMapping("/idea-revisits")
    WorkspaceViews.Page<DecisionReviewService.Revisit, String> revisits(
            @PathVariable long pid, @RequestAttribute(JwtAuthFilter.USER_ID) long uid,
            @RequestParam(required = false) String before) {
        return reviews.revisits(pid, uid, before);
    }

    @PostMapping("/idea-revisits")
    void evidence(@PathVariable long pid, @RequestAttribute(JwtAuthFilter.USER_ID) long uid,
                  @RequestBody Map<String, Object> body) {
        fields(body, "id", "evidence_node_id", "hold_id");
        reviews.checkEvidence(pid, uid, uuid(body.get("id")), node(body, "evidence_node_id"), optionalUuid(body, "hold_id"));
    }

    @PostMapping("/idea-holds/{id}/reopen")
    void reopen(@PathVariable long pid, @RequestAttribute(JwtAuthFilter.USER_ID) long uid,
                @PathVariable String id, @RequestBody Map<String, Object> body) {
        fields(body, "check_id");
        reviews.reopen(pid, uid, uuid(id), optionalUuid(body, "check_id"));
    }

    @GetMapping("/idea-watch")
    DecisionReviewService.Watch watch(
            @PathVariable long pid, @RequestAttribute(JwtAuthFilter.USER_ID) long uid) {
        return reviews.watch(pid, uid);
    }

    @PutMapping("/idea-watch")
    void watch(@PathVariable long pid, @RequestAttribute(JwtAuthFilter.USER_ID) long uid,
               @RequestBody Map<String, Object> body) {
        fields(body, "enabled");
        if (!(body.get("enabled") instanceof Boolean enabled))
            throw fail(422, "INVALID_INPUT", "enabled must be a boolean");
        reviews.watch(pid, uid, enabled);
    }

    private static long node(Map<String, Object> body, String key) {
        return integer(body, key, 1, Long.MAX_VALUE, 0);
    }

    private static String optionalUuid(Map<String, Object> body, String key) {
        return body.get(key) == null ? null : uuid(body.get(key));
    }
}
