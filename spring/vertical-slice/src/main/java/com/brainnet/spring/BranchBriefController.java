package com.brainnet.spring;

import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.UUID;

@RestController
@RequestMapping("/projects/{projectId}/briefs")
class BranchBriefController {
    private final BranchBriefService briefs;

    BranchBriefController(BranchBriefService briefs) {
        this.briefs = briefs;
    }

    @GetMapping
    List<BranchBriefService.Entry> list(
            @PathVariable long projectId, @RequestAttribute(JwtAuthFilter.USER_ID) long userId) {
        return briefs.list(projectId, userId);
    }

    @GetMapping("/{id}")
    BranchBriefService.Brief get(
            @PathVariable long projectId, @PathVariable UUID id,
            @RequestAttribute(JwtAuthFilter.USER_ID) long userId) {
        return briefs.get(projectId, userId, id);
    }

    record Create(UUID id, long root_id) {}

    @PostMapping
    BranchBriefService.Brief create(
            @PathVariable long projectId, @RequestAttribute(JwtAuthFilter.USER_ID) long userId,
            @RequestBody Create body) {
        return briefs.create(projectId, userId, body.id(), body.root_id());
    }

    record Suggest(UUID id, List<Long> node_ids) {}

    @PostMapping("/{id}/suggest")
    WorkspaceViews.Proposal suggest(
            @PathVariable long projectId, @PathVariable UUID id,
            @RequestAttribute(JwtAuthFilter.USER_ID) long userId, @RequestBody Suggest body) {
        return briefs.suggest(projectId, userId, id, body.id(), body.node_ids());
    }

    record Save(Integer expected_version, String markdown) {}

    @PutMapping("/{id}")
    BranchBriefService.Brief save(
            @PathVariable long projectId, @PathVariable UUID id,
            @RequestAttribute(JwtAuthFilter.USER_ID) long userId, @RequestBody Save body) {
        int version = body.expected_version() == null ? -1 : body.expected_version();
        return briefs.save(projectId, userId, id, version, body.markdown());
    }
}
