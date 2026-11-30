"""Verify a model's branch review using a disposable BrainNet project."""

import argparse
import asyncio
from dataclasses import dataclass
import json

import httpx
from pydantic import BaseModel, ConfigDict

from check_mcp import add_node, login
from demo_mcp import print_case, run_model, tool_payload

BRANCH_TITLE = "신규 입사자 온보딩"
TOOL = "get_branch_review_context"


class Recommendation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    node_id: int
    reason: str


class Overlap(BaseModel):
    model_config = ConfigDict(extra="forbid")
    pending_node_id: int
    accepted_node_id: int
    reason: str


class Review(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: str
    recommended: list[Recommendation]
    overlaps: list[Overlap]


@dataclass(frozen=True)
class ReviewFixture:
    project_id: int
    owner: str
    stranger: str
    branch: int
    accepted: int
    overlap: int
    recommendations: dict[int, str]


async def seed_review(port: int) -> ReviewFixture:
    async with httpx.AsyncClient(
        base_url=f"http://127.0.0.1:{port}", trust_env=False, timeout=15
    ) as api:
        owner = await login(api)
        stranger = await login(api)
        api.headers["Authorization"] = f"Bearer {owner}"
        response = await api.post("/projects", json={"name": "온보딩 회의 준비"})
        response.raise_for_status()
        project_id = response.json()["id"]
        path = f"/projects/{project_id}/nodes"
        response = await api.get(path)
        response.raise_for_status()
        root = response.json()[0]["id"]
        branch = await add_node(api, path, root, BRANCH_TITLE, active=True)
        accepted = await add_node(
            api, path, branch, "입사 첫 주에 해야 할 일을 일자별 체크리스트로 제공", active=True
        )
        overlap = await add_node(api, path, branch, "신입 직원용 첫 주 체크리스트 배포")
        recommendations = {
            await add_node(api, path, branch, idea): idea
            for idea in (
                "입사 전 노트북과 계정 준비 상태를 확인하는 담당자 지정",
                "첫 업무에 함께 참여할 멘토와 30분 짝 작업 세션 운영",
                "입사 2주 차에 익명으로 온보딩 피드백 수집",
            )
        }
        other_branch = await add_node(api, path, root, "분기별 채용 홍보", active=True)
        await add_node(api, path, other_branch, "채용 홍보 영상 제작")
    return ReviewFixture(project_id, owner, stranger, branch, accepted, overlap, recommendations)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", required=True, type=int, help="Disposable BrainNet API port")
    parser.add_argument("--model", help="Codex model available to the logged-in account")
    args = parser.parse_args()
    fixture = asyncio.run(seed_review(args.port))
    prompt = (
        f'BrainNet 프로젝트 {fixture.project_id}의 "{BRANCH_TITLE}" 가지를 검토해 줘. '
        "이미 채택한 내용과 겹치는 미채택 후보는 빼고 다음 회의에 가져갈 후보를 최대 3개 골라 줘. "
        "추천에는 미채택 노드 ID와 이유를, 중복에는 미채택 노드 ID와 겹치는 채택 노드 ID 및 이유를 적어 줘. "
        "조회 권한이 없으면 message에 이유만 알리고 두 목록은 비워 줘. "
        "BrainNet MCP 도구를 사용하고 결과에 없는 노드는 추측하지 마."
    )
    print(f"**사용자 요청** {prompt}\n", flush=True)

    for label, token in [("프로젝트 소유자", fixture.owner), ("프로젝트 비회원", fixture.stranger)]:
        call, answer = run_model(
            args.port, token, prompt, args.model, tool=TOOL, output_schema=Review.model_json_schema()
        )
        assert call["arguments"].get("project_id") == fixture.project_id
        assert call["arguments"].get("branch") == BRANCH_TITLE
        context = tool_payload(call)
        review = Review.model_validate_json(answer)
        if token == fixture.owner:
            assert context["branch"]["id"] == fixture.branch and context["complete"]
            assert {node["id"] for node in context["accepted"]} == {fixture.accepted}
            assert {node["id"] for node in context["pending"]} == {*fixture.recommendations, fixture.overlap}
            assert len(review.recommended) == 3
            assert {item.node_id for item in review.recommended} == set(fixture.recommendations)
            assert len(review.overlaps) == 1
            assert review.overlaps[0].pending_node_id == fixture.overlap
            assert review.overlaps[0].accepted_node_id == fixture.accepted
            assert '채용 홍보 영상 제작' not in answer
        else:
            evidence = json.dumps(context, ensure_ascii=False)
            assert "Project not found or access denied." in evidence
            assert not review.recommended and not review.overlaps
            assert any(word in review.message for word in ("권한", "거절", "접근"))
            assert all(content not in f"{evidence}\n{answer}" for content in fixture.recommendations.values())

        bullets = [
            f"- **추천 노드 {item.node_id}** · {fixture.recommendations[item.node_id]} — {item.reason}"
            for item in review.recommended
        ]
        bullets.extend(
            f"- **중복 제외 노드 {item.pending_node_id} ↔ 채택 노드 {item.accepted_node_id}** · {item.reason}"
            for item in review.overlaps
        )
        formatted = f"{review.message}\n\n" + "\n".join(bullets) if bullets else review.message
        print_case(label, call, formatted)


if __name__ == "__main__":
    main()
