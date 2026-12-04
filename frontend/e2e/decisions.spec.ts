import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";

async function account(request: APIRequestContext) {
  const email = `decision-${randomUUID()}@example.com`;
  const password = "DecisionFlowValidation!42";
  expect(
    (
      await request.post("/auth/register", {
        data: { email, password, name: "협업 검증" },
      })
    ).status(),
  ).toBe(201);
  const response = await request.post("/auth/login", {
    form: { username: email, password },
  });
  expect(response.ok()).toBeTruthy();
  return { email, token: (await response.json()).access_token as string };
}

test("invite an editor, vote on a snapshot, restore a node, and transfer ownership", async ({
  browser,
  request,
}) => {
  const owner = await account(request);
  const editor = await account(request);
  const headers = { Authorization: `Bearer ${owner.token}` };
  const project = await (
    await request.post("/projects", {
      headers,
      data: { name: "의사결정 프로젝트" },
    })
  ).json();
  const path = `/projects/${project.id}`;
  const workspace = `/dashboard/projects/${project.id}`;
  const root = (
    await (await request.get(path + "/nodes", { headers })).json()
  )[0];
  const node = path + `/nodes/${root.id}`;
  for (const [version, content] of [
    "초기 아이디어",
    "발췌할 현재 아이디어",
  ].entries()) {
    expect(
      (
        await request.patch(node, {
          headers,
          data: { expected_version: version, content, pos_x: 400, pos_y: 300 },
        })
      ).ok(),
    ).toBeTruthy();
  }
  const tag = await (
    await request.post(path + "/tags", {
      headers,
      data: { name: "검토 후보", color: "#4f46e5" },
    })
  ).json();
  expect(
    (
      await request.post(path + `/tags/${tag.id}/nodes/${root.id}`, { headers })
    ).ok(),
  ).toBeTruthy();
  const ownerContext = await browser.newContext();
  const editorContext = await browser.newContext();
  try {
    await ownerContext.addInitScript(
      (token) => localStorage.setItem("token", token),
      owner.token,
    );
    await editorContext.addInitScript(
      (token) => localStorage.setItem("token", token),
      editor.token,
    );
    const first = await ownerContext.newPage();
    const second = await editorContext.newPage();
    await first.goto(workspace);
    await first.getByRole("button", { name: "프로젝트 설정" }).click();
    const settings = first.getByRole("dialog", { name: "프로젝트 설정" });
    await settings
      .getByRole("textbox", { name: "초대할 이메일" })
      .fill(editor.email);
    await settings.getByRole("button", { name: "초대 코드 발급" }).click();
    const code = await settings
      .getByRole("textbox", { name: "초대 코드", exact: true })
      .inputValue();
    expect(code.length).toBeGreaterThan(15);
    await settings.getByRole("button", { name: "닫기", exact: true }).click();

    await second.goto("/dashboard");
    await second.getByRole("button", { name: "초대 코드로 참여" }).click();
    const join = second.getByRole("dialog", { name: "초대 코드로 참여" });
    await join.getByRole("textbox", { name: "초대 코드" }).fill(code);
    await join.getByRole("button", { name: "프로젝트 참여" }).click();
    await expect(second).toHaveURL(new RegExp(workspace + "$"));

    await Promise.all(
      [first, second].map((page) =>
        page.getByRole("button", { name: "의사결정", exact: true }).click(),
      ),
    );
    await expect(second.getByText("발췌 요약이 없습니다.")).toBeVisible();
    await first.getByRole("button", { name: "발췌 요약 만들기" }).click();
    await expect(second.getByText(/발췌할 현재 아이디어/)).toBeVisible();
    const staleVote = await request.post(
      path + `/tags/${tag.id}/vote?summary_id=999999`,
      { headers },
    );
    expect(staleVote.status()).toBe(409);
    await second.getByRole("button", { name: "이 요약에 투표" }).click();
    await expect(first.getByText(/요약 #\d+ · 1표/)).toBeVisible();
    await expect(
      first.getByRole("button", { name: "발췌 요약 만들기" }),
    ).toBeDisabled();
    await first.getByRole("button", { name: "투표 결과 확정" }).click();
    await first.getByRole("button", { name: "결과 확정 확인" }).click();
    const history = second.getByRole("region", { name: "확정 기록" });
    await history.getByText(/검토 후보 ·/).click();
    await expect(history.getByText(/발췌할 현재 아이디어/)).toBeVisible();

    await first.getByRole("button", { name: "아이디어 맵" }).click();
    await expect(
      first.getByRole("list", { name: "그래프 노드" }),
    ).toContainText("발췌할 현재 아이디어");
    await first
      .getByTestId("idea-graph")
      .click({ button: "right", position: { x: 400, y: 300 } });
    await first.getByText("이력과 가지 지표 보기", { exact: true }).click();
    const versions = first.getByRole("dialog", { name: /이력과 지표/ });
    await expect(versions.getByText(/하위 노드 1개/)).toBeVisible();
    await versions.getByRole("button", { name: /^버전 1 ·/ }).click();
    await expect(
      versions.getByRole("region", { name: "버전 비교" }),
    ).toContainText("초기 아이디어");
    await versions
      .getByRole("button", { name: "이 내용을 새 버전으로 복원" })
      .click();
    await expect(
      first.getByRole("list", { name: "그래프 노드" }),
    ).toContainText("초기 아이디어");
    await versions.getByRole("button", { name: "닫기", exact: true }).click();

    await first.getByRole("button", { name: "멤버 관리" }).click();
    const members = first.getByRole("dialog", { name: "프로젝트 멤버" });
    await members
      .getByRole("button", { name: "소유권 이전", exact: true })
      .click();
    await members.getByRole("button", { name: "소유권 이전 확인" }).click();
    await expect(
      first.getByRole("button", { name: "프로젝트 설정" }),
    ).toHaveCount(0);
    await expect(
      second.getByRole("button", { name: "프로젝트 설정" }),
    ).toBeVisible();
    await first.getByRole("button", { name: "멤버 관리" }).click();
    await members
      .getByRole("button", { name: "프로젝트 나가기", exact: true })
      .click();
    await members.getByRole("button", { name: "프로젝트 나가기 확인" }).click();
    await expect(first).toHaveURL(/\/dashboard$/);
    expect((await request.get(path + "/voting", { headers })).status()).toBe(
      403,
    );
  } finally {
    await Promise.all([ownerContext.close(), editorContext.close()]);
  }
});
