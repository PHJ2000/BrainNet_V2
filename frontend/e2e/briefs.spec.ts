import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { expect, test, type APIRequestContext } from "@playwright/test";

async function register(request: APIRequestContext) {
  const email = `brief-${randomUUID()}@example.com`;
  const password = "BranchBriefValidation!42";
  expect(
    (
      await request.post("/auth/register", {
        data: { email, password, name: "기획서 검증" },
      })
    ).status(),
  ).toBe(201);
  const response = await request.post("/auth/login", {
    form: { username: email, password },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).access_token as string;
}

test("draft cites only the selected branch and survives lost responses, concurrent edits, and reload", async ({
  page,
  request,
}, info) => {
  const token = await register(request);
  const headers = { Authorization: `Bearer ${token}` };
  const nodes = [
    ["empty", null, "", "ACTIVE"],
    ["goal", "empty", "동네 도서관 탐방", "ACTIVE"],
    ["candidate", "goal", "좋아하는 책\n<script>untrusted</script>", "ACTIVE"],
    ["pending", "goal", "채택 안 한 예산 10만원", "GHOST"],
    ["nested", "pending", "장소 지도 만들기 😀", "ACTIVE"],
    ["other", "empty", "선택 밖 내용", "ACTIVE"],
  ].map(([ref, parent_ref, content, state], index) => ({
    ref,
    parent_ref,
    content,
    state,
    depth: [0, 1, 2, 2, 3, 1][index],
    order_index: index,
    pos_x: index * 100,
    pos_y: index * 100,
  }));
  const imported = await request.post("/projects/import", {
    headers: { ...headers, "Idempotency-Key": randomUUID() },
    data: {
      schema_version: 1,
      exported_at: "2026-01-01T00:00:00Z",
      project: { name: "도서관 프로젝트", description: "" },
      nodes,
      tags: [],
      node_tags: [],
    },
  });
  expect(imported.status()).toBe(201);
  const pid = (await imported.json()).project_id;
  const path = `/projects/${pid}/briefs`;
  const savedNodes = await (
    await request.get(`/projects/${pid}/nodes`, { headers })
  ).json();
  const findNode = (content: string) =>
    savedNodes.find((node: { content: string }) => node.content === content);
  const root = findNode("동네 도서관 탐방").id;

  await page.addInitScript(
    (value) => localStorage.setItem("token", value),
    token,
  );
  await page.goto(`/dashboard/projects/${pid}`);
  await page.getByRole("button", { name: "파일", exact: true }).click();
  await page.getByLabel("Markdown 범위").selectOption(String(root));
  await page.getByText("가지 기획서", { exact: true }).click();

  let id = "";
  let dropped = false;
  await page.route(`**${path}`, async (route) => {
    if (route.request().method() !== "POST" || dropped) return route.continue();
    const response = await route.fetch();
    expect(response.ok()).toBeTruthy();
    id = (await response.json()).id;
    dropped = true;
    await route.abort("failed");
  });
  await page
    .getByRole("button", { name: "선택한 가지에서 새 초안 만들기" })
    .click();
  await page.getByRole("button", { name: "생성 다시 시도" }).click();
  const editor = page.getByRole("textbox", {
    name: "기획서 Markdown",
    exact: true,
  });
  await expect(editor).toHaveValue(/동네 도서관 탐방/);
  const generated = await editor.inputValue();
  expect(generated).toContain(`출처 · 노드 #${root}`);
  expect(generated).toContain(
    `출처 · 노드 #${findNode("장소 지도 만들기 😀").id}`,
  );
  expect(generated).toContain("    <script>untrusted</script>");
  expect(generated).toContain("## 대상 사용자\n\n- 미정");
  expect(generated).not.toMatch(/채택 안 한 예산|선택 밖 내용/);

  const kept = generated + "\n사용자가 적은 할 일\n";
  await editor.fill(kept);
  await page.getByText("AI 기획서 제안", { exact: true }).click();
  await expect(
    page.getByText(`#${root} 동네 도서관 탐방`, { exact: true }),
  ).toBeVisible();
  const misplaced = await request.post(`${path}/${id}/suggest`, {
    headers,
    data: { id: randomUUID(), node_ids: [findNode("선택 밖 내용").id] },
  });
  expect(misplaced.status()).toBe(422);
  let canceledResponse = false;
  await page.route(`**${path}/${id}/suggest`, async (route) => {
    if (canceledResponse) return route.continue();
    canceledResponse = true;
    await route.abort("connectionreset");
  });
  await page
    .getByRole("button", { name: "표시된 원문으로 AI 제안 요청" })
    .click();
  await expect(
    page.getByRole("alert").filter({ hasText: "기획서를 처리하지 못했습니다" }),
  ).toBeVisible();
  await expect(editor).toHaveValue(kept);
  await page.getByRole("button", { name: "AI 결과 다시 확인" }).click();
  await page.getByRole("button", { name: "제안을 편집본에 붙이기" }).click();
  const edited = await editor.inputValue();
  expect(edited).toContain(kept);
  expect(edited).toContain("## AI 제안 (검토 필요)");

  const save = page.getByRole("button", { name: "기획서 저장", exact: true });
  await save.click();
  await expect(save).toBeDisabled();
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "기획서 Markdown 다운로드" }).click();
  const file = info.outputPath("brief.md");
  await (await downloaded).saveAs(file);
  expect(await fs.readFile(file, "utf8")).toBe(edited);

  await editor.fill("이 화면의 입력");
  expect(
    (
      await request.put(`${path}/${id}`, {
        headers,
        data: { expected_version: 1, markdown: edited + "다른 화면\n" },
      })
    ).ok(),
  ).toBeTruthy();
  await save.click();
  await expect(
    page.getByRole("alert").filter({ hasText: "다른 화면에서 먼저 저장" }),
  ).toBeVisible();
  await expect(editor).toHaveValue("이 화면의 입력");

  const patch = await request.patch(`/projects/${pid}/nodes/${root}`, {
    headers,
    data: {
      expected_version: findNode("동네 도서관 탐방").version,
      content: "바뀐 원본",
    },
  });
  expect(patch.ok()).toBeTruthy();
  const staleSources = await request.post(`${path}/${id}/suggest`, {
    headers,
    data: { id: randomUUID(), node_ids: [root] },
  });
  expect(staleSources.status()).toBe(409);
  await page.reload();
  await page.getByRole("button", { name: "파일", exact: true }).click();
  await page.getByText("가지 기획서", { exact: true }).click();
  await page.getByLabel("저장된 기획서").selectOption(id);
  await expect(editor).toHaveValue(edited + "다른 화면\n");
  await expect(
    page.getByText("초안 생성 이후에 원본 가지가 변경되었습니다."),
  ).toBeVisible();

  const guest = await register(request);
  expect(
    (
      await request.get(`${path}/${id}`, {
        headers: { Authorization: `Bearer ${guest}` },
      })
    ).status(),
  ).toBe(403);
  const owned = await (
    await request.post("/projects", {
      headers,
      data: { name: "다른 프로젝트" },
    })
  ).json();
  expect(
    (
      await request.post(`/projects/${owned.id}/briefs`, {
        headers,
        data: { root_id: root, id: randomUUID() },
      })
    ).status(),
  ).toBe(404);
  const second = (
    await (
      await request.post(path, {
        headers,
        data: { root_id: root, id: randomUUID() },
      })
    ).json()
  ).id;
  expect(second).not.toBe(id);
  expect((await (await request.get(path, { headers })).json()).length).toBe(2);
  const cases = [
    ["좋아하는 책\n<script>untrusted</script>", "좋아하는 책"],
    ["장소 지도 만들기 😀", "장소 지도 만들기 😀"],
    ["선택 밖 내용", "선택 밖 내용"],
    ["", "- 미정"],
    ["채택 안 한 예산 10만원", "- 미정"],
  ];
  for (const [source, goal] of cases) {
    const response = await request.post(path, {
      headers,
      data: { root_id: findNode(source).id, id: randomUUID() },
    });
    expect(response.ok()).toBeTruthy();
    const { markdown } = await response.json();
    expect(markdown.split("## 대상 사용자")[0]).toContain(goal);
    expect(markdown).not.toContain("채택 안 한 예산 10만원");
  }
});
