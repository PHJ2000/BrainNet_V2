"""Exercise BrainNet's MCP tools over stdio against a disposable BrainNet stack."""

import argparse
import asyncio
from pathlib import Path
import secrets
import sys
from uuid import uuid4

import httpx
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


async def login(client: httpx.AsyncClient) -> str:
    email = f"mcp-check-{uuid4().hex}@example.com"
    password = secrets.token_urlsafe(24)
    response = await client.post(
        "/auth/register", json={"email": email, "name": "MCP check", "password": password}
    )
    response.raise_for_status()
    response = await client.post("/auth/login", data={"username": email, "password": password})
    response.raise_for_status()
    return response.json()["access_token"]


def server(port: int, token: str) -> StdioServerParameters:
    return StdioServerParameters(
        command=sys.executable,
        args=[str(Path(__file__).with_name("server.py"))],
        env={"BRAINNET_API_PORT": str(port), "BRAINNET_ACCESS_TOKEN": token},
    )


async def add_node(
    api: httpx.AsyncClient, path: str, parent_id: int, content: str, *, active: bool = False
) -> int:
    response = await api.post(path, json={"parent_id": parent_id, "content": content})
    response.raise_for_status()
    node_id = response.json()[0]["id"]
    if active:
        response = await api.post(f"{path}/{node_id}/activate")
        response.raise_for_status()
    return node_id


async def check_branch(api: httpx.AsyncClient, client: ClientSession, path: str, project_id: int, root_id: int) -> None:
    anchor = await add_node(api, path, root_id, "Onboarding\nBranch notes", active=True)
    other_branch = await add_node(api, path, root_id, "Unrelated branch", active=True)
    accepted = await add_node(api, path, anchor, "Existing checklist", active=True)
    draft = await add_node(api, path, anchor, "Draft template")
    nested = await add_node(api, path, accepted, "Nested draft")
    await add_node(api, path, other_branch, "Out of scope")

    tool = "get_branch_review_context"
    arguments = {"project_id": project_id, "branch": "  onboarding  "}
    result = await client.call_tool(tool, arguments)
    assert not result.isError, result.content
    assert result.structuredContent == {
        "branch": {"id": anchor, "parent_id": root_id, "content": "Onboarding\nBranch notes"},
        "accepted": [{"id": accepted, "parent_id": anchor, "content": "Existing checklist"}],
        "pending": [
            {"id": draft, "parent_id": anchor, "content": "Draft template"},
            {"id": nested, "parent_id": accepted, "content": "Nested draft"},
        ],
        "accepted_total": 1,
        "pending_total": 2,
        "complete": True,
    }
    oversized = await client.call_tool(tool, {**arguments, "per_state_limit": 51})
    assert oversized.isError
    limited = await client.call_tool(tool, {"project_id": project_id, "branch": anchor, "per_state_limit": 1})
    assert not limited.isError, limited.content
    partial = limited.structuredContent
    assert partial["complete"] is False and partial["pending_total"] == 2
    assert partial["pending"] == result.structuredContent["pending"][:1]

    empty = await client.call_tool(tool, {"project_id": project_id, "branch": nested})
    assert not empty.isError and empty.structuredContent["complete"]
    assert empty.structuredContent["accepted"] == empty.structuredContent["pending"] == []

    missing = await client.call_tool(tool, {**arguments, "branch": "No matching title"})
    assert missing.isError and "Branch title not found" in missing.content[0].text

    duplicate = await add_node(api, path, other_branch, "ONBOARDING")
    ambiguous = await client.call_tool(tool, arguments)
    assert ambiguous.isError and "Ambiguous branch title" in ambiguous.content[0].text
    assert f"{anchor}, {duplicate}." in ambiguous.content[0].text


async def check(port: int) -> None:
    async with httpx.AsyncClient(
        base_url=f"http://127.0.0.1:{port}", trust_env=False, timeout=15
    ) as api:
        owner_token = await login(api)
        other_token = await login(api)
        api.headers["Authorization"] = f"Bearer {owner_token}"
        response = await api.post("/projects", json={"name": "MCP check"})
        response.raise_for_status()
        project_id = response.json()["id"]
        path = f"/projects/{project_id}/nodes"

        async with stdio_client(server(port, owner_token)) as (read, write):
            async with ClientSession(read, write) as client:
                await client.initialize()
                tools = {tool.name: tool for tool in (await client.list_tools()).tools}
                assert set(tools) == {"list_pending_nodes", "get_branch_review_context"}
                assert all(tool.annotations.readOnlyHint is True for tool in tools.values())
                assert set(tools["list_pending_nodes"].inputSchema["properties"]) == {"project_id", "limit"}
                assert set(tools["get_branch_review_context"].inputSchema["properties"]) == {
                    "project_id", "branch", "per_state_limit"
                }

                arguments = {"project_id": project_id}
                empty = await client.call_tool("list_pending_nodes", arguments)
                assert not empty.isError, empty.content
                assert empty.structuredContent == {"total": 0, "nodes": []}
                invalid = await client.call_tool("list_pending_nodes", {"project_id": 0})
                assert invalid.isError

                response = await api.get(path)
                response.raise_for_status()
                root = response.json()[0]
                response = await api.post(path, json={"ai_prompt": "fixture", "parent_id": root["id"]})
                response.raise_for_status()
                suggestion = response.json()[0]
                assert suggestion["state"] == "GHOST"
                response = await api.post(path, json={"content": "Manual draft", "parent_id": root["id"]})
                response.raise_for_status()
                draft = response.json()[0]
                assert draft["state"] == "GHOST"

                limited = await client.call_tool("list_pending_nodes", {**arguments, "limit": 1})
                assert not limited.isError, limited.content
                assert limited.structuredContent == {
                    "total": 2,
                    "nodes": [
                        {"id": suggestion["id"], "parent_id": root["id"], "content": suggestion["content"]}
                    ],
                }
                response = await api.post(f"{path}/{suggestion['id']}/activate")
                response.raise_for_status()
                remaining = await client.call_tool("list_pending_nodes", arguments)
                assert not remaining.isError, remaining.content
                assert remaining.structuredContent == {
                    "total": 1,
                    "nodes": [{"id": draft["id"], "parent_id": root["id"], "content": draft["content"]}],
                }
                await check_branch(api, client, path, project_id, root["id"])

        for token, expected in [
            (other_token, "Project not found or access denied."),
            ("", "Set BRAINNET_ACCESS_TOKEN"),
            ("invalid", "BrainNet rejected the login token."),
        ]:
            async with stdio_client(server(port, token)) as (read, write):
                async with ClientSession(read, write) as client:
                    await client.initialize()
                    denied = await client.call_tool("list_pending_nodes", arguments)
                    assert denied.isError and denied.structuredContent is None
                    assert any(expected in getattr(part, "text", "") for part in denied.content)
                    review = await client.call_tool("get_branch_review_context", {**arguments, "branch": root["id"]})
                    assert review.isError and review.structuredContent is None
                    assert any(expected in getattr(part, "text", "") for part in review.content)

    print("Passed: pending list and branch review, including nested nodes, ambiguity, limits and access denial.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, required=True, help="Port of a disposable BrainNet test API")
    asyncio.run(check(parser.parse_args().port))
