import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test("convert a node once, edit its execution state, and return to the source graph", async ({
  page,
  request,
}) => {
  const email = `task-${randomUUID()}@example.com`;
  const password = "NodeTaskValidation!42";
  expect(
    (
      await request.post("/auth/register", {
        data: { email, password, name: "실행 과제 검증" },
      })
    ).status(),
  ).toBe(201);
  const token = (
    await (
      await request.post("/auth/login", { form: { username: email, password } })
    ).json()
  ).access_token;
  const headers = { Authorization: `Bearer ${token}` };
  const project = await (
    await request.post("/projects", {
      headers,
      data: { name: "아이디어 실행" },
    })
  ).json();
  const path = `/projects/${project.id}`;
  const root = (
    await (await request.get(`${path}/nodes`, { headers })).json()
  )[0];
  const source = `${path}/nodes/${root.id}`;
  expect(
    (
      await request.patch(source, {
        headers,
        data: {
          expected_version: root.version,
          content: "한글 실행 아이디어",
          pos_x: 400,
          pos_y: 300,
        },
      })
    ).ok(),
  ).toBeTruthy();
  const conversions = await Promise.all(
    Array.from({ length: 8 }, () =>
      request.post(`${source}/task`, { headers }),
    ),
  );
  expect(conversions.every((response) => response.ok())).toBeTruthy();
  const tasks = await Promise.all(
    conversions.map((response) => response.json()),
  );
  const task = tasks[0];
  expect(
    tasks.every(
      (row) =>
        row.id === task.id && row.status === "TODO" && row.node_id === root.id,
    ),
  ).toBeTruthy();
  expect(
    (await (await request.get(`${path}/tasks`, { headers })).json()).items,
  ).toHaveLength(1);
  expect(task.body).toBe("");

  await page.addInitScript(
    (value) => localStorage.setItem("token", value),
    token,
  );
  await page.goto(`/dashboard/projects/${project.id}`);
  await expect(page.getByRole("list", { name: "그래프 노드" })).toContainText(
    "한글 실행 아이디어",
  );
  await page
    .getByTestId("idea-graph")
    .click({ button: "right", position: { x: 400, y: 300 } });
  await page.getByText("실행 항목으로 만들기", { exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`view=tasks&task=${task.id}$`));

  const dialog = page.getByRole("dialog", { name: "실행 과제", exact: true });
  await expect(dialog.getByRole("textbox", { name: "과제 제목" })).toHaveValue(
    "한글 실행 아이디어",
  );
  await dialog.getByLabel("과제 상태").selectOption("DOING");
  await dialog.getByLabel("마감일", { exact: true }).fill("2028-02-29");
  await dialog.getByRole("button", { name: "과제 저장", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  const updated = await (
    await request.get(`${path}/tasks/${task.id}`, { headers })
  ).json();
  expect(updated).toMatchObject({ status: "DOING", due_date: "2028-02-29" });
  const stale = await request.put(`${path}/tasks/${task.id}`, {
    headers,
    data: { expected_version: task.version, title: "오래된 수정" },
  });
  expect(stale.status()).toBe(409);
  const exportText = await (
    await request.get(`${path}/export/markdown?root_id=${root.id}`, { headers })
  ).text();
  expect(exportText).toContain("실행 과제 상태: DOING");
  const backup = await (
    await request.get(`${path}/export/workspace`, { headers })
  ).json();
  expect(backup.tasks).toEqual([
    expect.objectContaining({
      status: "DOING",
      due_date: "2028-02-29",
      node_ref: expect.any(String),
    }),
  ]);
  const restored = await request.post("/projects/import", {
    headers: { ...headers, "Idempotency-Key": randomUUID() },
    data: backup,
  });
  expect(restored.status()).toBe(201);
  const restoredId = (await restored.json()).project_id;
  const importedWorkspace = await (
    await request.get(`/projects/${restoredId}/export/workspace`, { headers })
  ).json();
  expect(importedWorkspace.tasks).toEqual(backup.tasks);
  const blocked = await request.delete(source, { headers });
  expect(blocked.status()).toBe(409);
  expect((await blocked.json()).code).toBe("NODE_HAS_TASKS");

  await page.reload();
  await expect(dialog.getByLabel("과제 상태")).toHaveValue("DOING");
  await expect(dialog.getByLabel("마감일", { exact: true })).toHaveValue(
    "2028-02-29",
  );
  await dialog
    .getByRole("link", { name: `원본 아이디어 #${root.id} 보기` })
    .click();
  await expect(page).toHaveURL(new RegExp(`view=graph&node=${root.id}$`));
  await expect(page.getByRole("list", { name: "그래프 노드" })).toContainText(
    "한글 실행 아이디어",
  );
});
