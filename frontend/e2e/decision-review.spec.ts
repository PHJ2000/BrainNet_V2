import { test, expect, type APIRequestContext } from "@playwright/test";
import { randomUUID } from "node:crypto";

test.use({ actionTimeout: 10000 });

async function account(request: APIRequestContext, label: string) {
  const email = `${label}-${randomUUID()}@example.com`, password = "DecisionReviewVerification!42";
  expect((await request.post("/auth/register", { data: { email, password, name: label } })).status()).toBe(201);
  const response = await request.post("/auth/login", { form: { username: email, password } });
  expect(response.ok()).toBe(true);
  const token = (await response.json()).access_token as string;
  return { email, token, headers: { Authorization: `Bearer ${token}` } };
}

async function project(request: APIRequestContext, headers: Record<string, string>) {
  const created = await request.post("/projects", { headers, data: { name: "결정 검토 테스트" } });
  expect(created.status()).toBe(201);
  const id = (await created.json()).id;
  const base = `/projects/${id}`;
  const root = (await (await request.get(`${base}/nodes`, { headers })).json())[0].id;
  const createNode = async (content: string, activate = true) => {
    const response = await request.post(`${base}/nodes`, {
      headers: { ...headers, "Idempotency-Key": randomUUID() }, data: { content, parent_id: root },
    });
    expect(response.status(), await response.text()).toBe(201);
    const created = (await response.json())[0];
    if (!activate) return created;
    const active = await request.post(`${base}/nodes/${created.id}/activate`, { headers });
    expect(active.status(), await active.text()).toBe(200);
    return await active.json();
  };
  return { base, createNode, pagePath: `/dashboard/projects/${id}?view=decision-review` };
}

test("two teammates answer privately before the interpretation split and acceptance condition are saved", async ({ page, request, browser }) => {
  const owner = await account(request, "poll-owner");
  const editor = await account(request, "poll-editor");
  const { base, createNode, pagePath } = await project(request, owner.headers);
  const invite = await request.post(`${base}/invite`, { headers: owner.headers, params: { email: editor.email } });
  const token = (await invite.json()).invite_token;
  expect((await request.post("/projects/join", { headers: editor.headers, data: { token } })).status()).toBe(200);
  const first = await createNode("첫 방문자는 가입 없이 체험한다");
  const second = await createNode("작업 내용은 자동 저장한다");
  const bad = await createNode("[bad-quote] 실제 원문에 없는 인용 검증");
  const duplicate = await request.post(`${base}/interpretation-polls`, { headers: owner.headers,
    data: { id: randomUUID(), first_node_id: first.id, second_node_id: first.id } });
  expect(duplicate.status()).toBe(422);
  const invalidId = randomUUID();
  expect((await request.post(`${base}/interpretation-polls`, { headers: owner.headers,
    data: { id: invalidId, first_node_id: first.id, second_node_id: bad.id } })).status()).toBe(200);
  await expect.poll(async () => (await (await request.get(`${base}/interpretation-polls`, { headers: owner.headers }))
    .json()).items.find((row: { job: { id: string } }) => row.job.id === invalidId)?.job.error_code).toBe("AI_DECISION_OUTPUT_INVALID");

  await page.addInitScript(token => localStorage.setItem("token", token), owner.token);
  await page.goto(pagePath);
  await page.getByRole("combobox", { name: "첫 번째 원문", exact: true }).selectOption(String(first.id));
  await page.getByRole("combobox", { name: "두 번째 원문", exact: true }).selectOption(String(second.id));
  await page.getByRole("button", { name: "AI에 상황 요청" }).click();
  const question = page.locator("article").filter({ hasText: "탭을 닫고 다음 날" });
  await expect(question).toContainText("첫 방문자는 가입 없이 체험한다");
  await expect(question).toContainText("작업 내용은 자동 저장한다");

  const before = await (await request.get(`${base}/interpretation-polls`, { headers: editor.headers })).json();
  expect(before.items).toEqual([]);
  await question.getByText("질문과 선택지 다듬기").click();
  await question.getByLabel("선택지 2", { exact: true }).fill("노드를 복원하지 않고 빈 지도를 연다");
  await question.getByRole("button", { name: "비공개 응답 받기" }).click();
  await question.getByRole("button", { name: "1번으로 응답" }).click();
  await expect(question).toContainText("내 응답");
  await question.getByRole("button", { name: "응답 마감 및 집계 공개" }).click();
  await expect(question.getByRole("alert")).toContainText("두 사람 이상");
  const hidden = (await (await request.get(`${base}/interpretation-polls`, { headers: editor.headers })).json()).items[0];
  expect(hidden.results).toBeNull();
  expect(hidden.my_choice).toBeNull();

  const teammate = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await teammate.addInitScript(token => localStorage.setItem("token", token), editor.token);
    const editorPage = await teammate.newPage();
    await editorPage.goto(pagePath);
    await expect(editorPage.getByText("노드를 복원하지 않고 빈 지도를 연다", { exact: true })).toBeVisible();
    await editorPage.getByRole("button", { name: "2번으로 응답" }).click();
    await expect(editorPage.getByText("내 응답", { exact: true })).toBeVisible();
    expect(await editorPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await question.getByRole("button", { name: "응답 마감 및 집계 공개" }).click();
    await expect(question.getByText("1표", { exact: true })).toHaveCount(2);
    await expect(editorPage.getByText("팀원의 해석이 갈렸습니다.")).toBeVisible();
    await question.getByLabel("합의한 행동").selectOption("1");
    await question.getByLabel("인수 조건").fill("동일 브라우저에서 다음 날 노드 세 개가 복원된다.");
    await question.getByRole("button", { name: "합의 기록" }).click();
    await page.reload();
    await expect(page.getByText("동일 브라우저에서 다음 날 노드 세 개가 복원된다.")).toBeVisible();
  } finally {
    await teammate.close();
  }
});

test("opt-in watches new graph evidence without reviving an idea until an editor confirms", async ({ page, request }) => {
  const owner = await account(request, "hold-owner");
  const outsider = await account(request, "hold-outsider");
  const { base, createNode, pagePath } = await project(request, owner.headers);
  const idea = await createNode("회의 음성 녹취로 마인드맵 만들기", false);
  await page.addInitScript(token => localStorage.setItem("token", token), owner.token);
  await page.goto(`${pagePath}&review=hold&node=${idea.id}`);
  const ideaPick = page.getByRole("combobox", { name: "보류할 아이디어", exact: true });
  await expect(ideaPick).toHaveValue(String(idea.id));
  const reason = "회의 음성을 외부로 보낼 수 없음\n한국어 음성 인식률이 낮음";
  await page.getByLabel("보류 사유", { exact: true }).fill(reason);
  await page.getByRole("button", { name: "보류 사유 저장" }).click();
  await expect(page.getByRole("article").filter({ hasText: "외부로 보낼 수 없음" })).toBeVisible();

  const disabled = await (await request.get(`${base}/idea-watch`, { headers: owner.headers })).json();
  expect(disabled).toEqual({ enabled: false });
  const older = await createNode("팀이 사내 PC에서 회의 음성 인식 실행에 성공했다");
  const negative = await createNode("음성 기능 개선 일정을 다음 달에 논의한다");
  await page.getByRole("combobox", { name: "새 근거 노드", exact: true }).selectOption(String(negative.id));
  await page.getByRole("button", { name: "AI로 전제 변화 확인" }).click();
  await expect(page.getByText("이 근거로 해소된 보류 사유를 찾지 못했습니다.")).toBeVisible();
  expect((await request.get(`${base}/idea-revisits`, { headers: outsider.headers })).status()).toBe(403);
  const jobs = await (await request.get(`${base}/idea-revisits`, { headers: owner.headers })).json();
  expect(jobs.items).toHaveLength(1);
  expect(jobs.items[0].job.sources[0].id).not.toBe(older.id);

  await page.getByRole("button", { name: "자동 확인 켜기" }).click();
  await expect(page.getByText("자동 확인 켜짐", { exact: true })).toBeVisible();
  const evidence = await createNode("새 실험에서 사내 PC에서 한국어 회의 음성 인식 실행에 성공했다");
  const card = page.locator("article").filter({ hasText: "일부 전제 해소" });
  await expect(card).toContainText("자동 확인", { timeout: 20000 });
  await expect(card.getByText(/남은 확인.*한국어 음성 인식률이 낮음/)).toBeVisible();
  await expect(card).toContainText("음성을 외부로 보내지 않고 처리할 수 있습니다.");
  await expect(card.getByRole("link", { name: `지도에서 노드 #${evidence.id} 보기` })).toBeVisible();
  const before = await (await request.get(`${base}/idea-holds`, { headers: owner.headers })).json();
  expect(before.items[0].reopened_at).toBeNull();

  const changed = await request.patch(`${base}/nodes/${evidence.id}`, {
    headers: { ...owner.headers, "Idempotency-Key": randomUUID() },
    data: { content: "실험 결과 삭제 후 재확인 중", expected_version: evidence.version },
  });
  expect(changed.status(), await changed.text()).toBe(200);
  await card.getByRole("button", { name: "다시 검토하기", exact: true }).click();
  await expect(page.getByRole("region", { name: "보류 아이디어" }).getByRole("alert")).toContainText("원본 노드가 변경되거나 삭제");
  await page.getByRole("button", { name: "자동 확인 끄기" }).click();
  await expect(page.getByText("자동 확인 꺼짐", { exact: true })).toBeVisible();

  await page.getByRole("combobox", { name: "새 근거 노드", exact: true }).selectOption(String(older.id));
  await page.getByRole("button", { name: "AI로 전제 변화 확인" }).click();
  const verified = page.locator("article").filter({ hasText: "일부 전제 해소" })
    .filter({ has: page.getByRole("link", { name: `지도에서 노드 #${older.id} 보기` }) });
  await verified.getByRole("button", { name: "다시 검토하기", exact: true }).click();
  await expect(verified.getByText("재검토로 전환됨")).toBeVisible();
  await page.reload();
  await expect(verified.getByText("재검토로 전환됨")).toBeVisible();
  const after = await (await request.get(`${base}/idea-holds`, { headers: owner.headers })).json();
  expect(after.items[0].reopening_check_id).toBeTruthy();
});
