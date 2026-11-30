"""Exercise the MCP tool from a real stdio client against a disposable BrainNet stack."""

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
                tools = (await client.list_tools()).tools
                assert [tool.name for tool in tools] == ["list_pending_nodes"]
                assert tools[0].annotations.readOnlyHint is True
                assert set(tools[0].inputSchema["properties"]) == {"project_id", "limit"}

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

    print("Passed: discovery, empty list, invalid input, filtering, limit, activation, access denial and token errors.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, required=True, help="Port of a disposable BrainNet test API")
    asyncio.run(check(parser.parse_args().port))
