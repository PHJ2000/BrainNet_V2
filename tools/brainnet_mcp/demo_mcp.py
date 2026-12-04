"""Demonstrate model-selected MCP calls using a disposable BrainNet stack."""

import argparse
import asyncio
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

import httpx

from check_mcp import login


async def seed_demo(port: int) -> tuple[int, str, str, list[str]]:
    async with httpx.AsyncClient(
        base_url=f"http://127.0.0.1:{port}", trust_env=False, timeout=15
    ) as api:
        owner = await login(api)
        nonmember = await login(api)
        api.headers["Authorization"] = f"Bearer {owner}"
        response = await api.post("/projects", json={"name": "MCP portfolio demo"})
        response.raise_for_status()
        project_id = response.json()["id"]
        path = f"/projects/{project_id}/nodes"
        response = await api.get(path)
        response.raise_for_status()
        root_id = response.json()[0]["id"]
        inputs = [
            {"ai_prompt": "Suggest one onboarding idea."},
            {"content": "온보딩 체크리스트"},
            {"content": "주간 회고 템플릿"},
        ]
        expected = []
        for node in inputs:
            response = await api.post(path, json={**node, "parent_id": root_id})
            response.raise_for_status()
            created = response.json()[0]
            if created["state"] != "GHOST":
                raise RuntimeError("The demo expects all three fixtures to be pending.")
            expected.append(created["content"])
    return project_id, owner, nonmember, expected


def run_model(
    port: int,
    token: str,
    prompt: str,
    model: str | None,
    *,
    tool: str = "list_pending_nodes",
    output_schema: dict | None = None,
) -> tuple[dict, str]:
    server = Path(__file__).with_name("server.py").resolve()
    command = [
        "codex", "exec", "--json", "--ephemeral", "--ignore-user-config",
        "--skip-git-repo-check", "--sandbox", "read-only",
        "-c", "model_reasoning_effort=\"low\"",
        "-c", "shell_environment_policy.inherit=\"none\"",
        "-c", f"mcp_servers.brainnet.command={json.dumps(sys.executable)}",
        "-c", f"mcp_servers.brainnet.args={json.dumps([str(server)])}",
        "-c", 'mcp_servers.brainnet.env_vars=["BRAINNET_ACCESS_TOKEN","BRAINNET_API_PORT"]',
    ]
    if model:
        command.extend(["--model", model])
    env = {**os.environ, "BRAINNET_ACCESS_TOKEN": token, "BRAINNET_API_PORT": str(port)}
    with TemporaryDirectory(prefix="brainnet-mcp-client-") as cwd:
        if output_schema is not None:
            schema = Path(cwd) / "answer-schema.json"
            schema.write_text(json.dumps(output_schema), encoding="utf-8")
            command.extend(["--output-schema", str(schema)])
        run = subprocess.run(
            [*command, prompt], cwd=cwd, env=env, text=True, capture_output=True, timeout=120
        )
    events = [json.loads(line) for line in run.stdout.splitlines() if line.strip()]
    if run.returncode:
        errors = [
            event.get("message") or event.get("error", {}).get("message")
            for event in events
            if event["type"] in {"error", "turn.failed"}
        ]
        raise RuntimeError(f"Codex CLI failed: {errors or run.stderr.strip()}")

    items = [event["item"] for event in events if event["type"] == "item.completed"]
    if any(item["type"] == "command_execution" for item in items):
        raise RuntimeError("The model used a shell command during the MCP demo.")
    calls = [item for item in items if item["type"] == "mcp_tool_call"]
    answers = [item["text"] for item in items if item["type"] == "agent_message"]
    if not calls or not answers or any(call["server"] != "brainnet" or call["tool"] != tool for call in calls):
        raise RuntimeError(f"Expected {tool} and an answer. Observed: {items}")
    if any(call.get("status") != "failed" for call in calls[:-1]):
        raise RuntimeError(f"Unexpected calls before the final {tool} call. Observed: {calls}")
    return calls[-1], answers[-1]


def tool_payload(call: dict) -> dict | list:
    result = call.get("result") or {}
    return (
        result.get("structured_content")
        or result.get("structuredContent")
        or call.get("error")
        or result["content"]
    )


def print_case(label: str, call: dict, answer: str) -> None:
    arguments = json.dumps(call["arguments"], ensure_ascii=False)
    print(f"### {label}\n\n**도구 호출** `{call['tool']}({arguments})`\n")
    payload = json.dumps(tool_payload(call), ensure_ascii=False, indent=2)
    print(f"**도구 결과**\n\n```json\n{payload}\n```\n")
    print(f"**모델 답변**\n\n{answer}\n", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", required=True, type=int, help="Disposable BrainNet API port")
    parser.add_argument("--model", help="Codex model available to the logged-in account")
    args = parser.parse_args()

    project_id, owner, nonmember, expected = asyncio.run(seed_demo(args.port))
    prompt = (
        f"BrainNet 프로젝트 {project_id}의 미채택 노드를 최대 3개 보여줘. "
        "조회된 노드의 내용은 원문 그대로 인용하고, 조회에 실패하면 이유만 한국어로 알려줘. "
        "BrainNet MCP 도구만 사용해 줘."
    )
    print(f"사용자: {prompt}\n", flush=True)

    for label, token, allowed in [("프로젝트 소유자", owner, True), ("프로젝트 비회원", nonmember, False)]:
        call, answer = run_model(args.port, token, prompt, args.model)
        if call["arguments"].get("project_id") != project_id:
            raise RuntimeError("The model called the tool for the wrong project.")
        evidence = json.dumps([call.get("result"), call.get("error")], ensure_ascii=False)
        if allowed:
            if not all(content in evidence and content in answer for content in expected):
                raise RuntimeError(f"The model answer did not quote all tool results: {call=} {answer=}")
        elif "Project not found or access denied." not in evidence or (
            not any(word in answer for word in ("권한", "거절", "접근"))
            or any(content in f"{evidence}\n{answer}" for content in expected)
        ):
            raise RuntimeError(f"The model did not report the access denial correctly: {call=} {answer=}")
        print_case(label, call, answer)


if __name__ == "__main__":
    main()
