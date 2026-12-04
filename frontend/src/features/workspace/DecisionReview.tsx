"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import axios from "axios";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/apiClient";
import { fetchNodes, type NodeOut } from "@/features/nodes/nodeApi";
import { button, field, primary, workspaceError, type Page } from "./api";

type Source = { id: number; version: number; content: string };
type Job = { id: string; status: string; error_code: string | null; sources: Source[] };
type Poll = {
  job: Job;
  question: { scenario: string | null; options: string[]; quotes: { id: number; text: string }[] } | null;
  can_manage: boolean;
  published_at: string | null;
  revealed_at: string | null;
  my_choice: number | null;
  results: number[] | null;
  chosen_option: number | null;
  acceptance_condition: string | null;
};
type Hold = {
  id: string; node_id: number; source: Source; reason: string; reopened_at: string | null;
};
type Match = {
  hold_id: string; verdict: "PARTIAL" | "RESOLVED"; changed: string; remaining: string; evidence_quote: string;
};
type Revisit = { job: Job; candidates: Hold[]; report: { matches: Match[] } | null; automatic: boolean };

const errors: Record<string, string> = {
  AI_PROVIDER_NOT_CONFIGURED: "AI 연결 또는 검토 대기열을 사용할 수 없습니다.",
  AI_PROVIDER_TIMEOUT: "모델 응답 시간이 초과되었습니다. 다시 요청해 주세요.",
  AI_PROVIDER_UNAVAILABLE: "모델에 연결하지 못했습니다. AI 연결 설정을 확인해 주세요.",
  AI_DECISION_OUTPUT_INVALID: "모델 답변의 형식이나 인용문이 원문과 맞지 않았습니다. 다시 요청해 주세요.",
  AI_ACCESS_REVOKED: "요청자의 편집 권한이 바뀌어 검토를 취소했습니다.",
  AI_REQUEST_INTERRUPTED: "실행이 중단되었습니다. 다시 요청해 주세요.",
  DECISION_NEEDS_TWO_VOTES: "집계를 공개하려면 소유자·편집자 중 두 사람 이상이 답해야 합니다.",
  DECISION_VOTE_CLOSED: "현재 응답을 받을 수 없습니다. 최신 투표 상태를 확인해 주세요.",
  DECISION_ALREADY_VOTED: "이미 응답을 제출했습니다.",
  DECISION_ALREADY_FINAL: "다른 사람이 합의 조건을 먼저 기록했습니다.",
  DECISION_INVALID_QUESTION: "질문은 물음표로 끝내고 서로 다른 선택지 두 개를 입력해 주세요.",
  DECISION_INVALID_NODE: "1~4,000자의 내용이 있는 노드를 선택해 주세요. 해석 확인과 새 근거에는 활성 노드를 사용합니다.",
  DECISION_NOT_READY: "사용할 수 있는 검토 결과가 없습니다.",
  IDEA_ALREADY_HELD: "이 아이디어는 이미 보류 중입니다.",
  IDEA_NOT_COMPARABLE: "보류 중인 아이디어와 다른 노드를 근거로 골라 주세요.",
  IDEA_WATCH_DISABLED: "자동 확인이 꺼져 요청을 취소했습니다.",
  IDEA_NO_CANDIDATES: "비교할 보류 아이디어가 없습니다.",
  IDEA_ALREADY_REOPENED: "이미 다시 검토 중인 아이디어입니다.",
};
const panel = "space-y-4 rounded-xl border border-slate-200 bg-white p-4 sm:p-5";
const muted = "text-sm text-slate-600";

function useReviewList<T>(projectId: number, resource: string, live = false) {
  return useInfiniteQuery({
    queryKey: ["workspace", projectId, resource],
    initialPageParam: null as string | number | null,
    queryFn: async ({ signal, pageParam }) => (await apiClient.get<Page<T>>(
      `/projects/${projectId}/${resource}`, { signal, params: { before: pageParam } }
    )).data,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    refetchInterval: live ? 3000 : false,
    retry: false,
  });
}

function useAction(projectId: number) {
  const cache = useQueryClient(), running = useRef(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const lastRequest = useRef<{ fingerprint: string; id: string } | null>(null);
  async function post(path: string, body: Record<string, unknown> = {}, create = false, method = "POST") {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError("");
    if (create) {
      const fingerprint = JSON.stringify([path, body]);
      if (lastRequest.current?.fingerprint !== fingerprint)
        lastRequest.current = { fingerprint, id: crypto.randomUUID() };
      body = { ...body, id: lastRequest.current.id };
    }
    try {
      await apiClient.request({ method, url: `/projects/${projectId}/${path}`, data: body });
      if (create) lastRequest.current = null;
      return true;
    } catch (cause) {
      const code = axios.isAxiosError(cause) ? cause.response?.data?.code : undefined;
      setError(errors[code] ?? workspaceError(cause));
      return false;
    } finally {
      await cache.invalidateQueries({ queryKey: ["workspace", projectId] });
      running.current = false;
      setBusy(false);
    }
  }
  return { busy, error, post };
}

function JobStatus({ job }: { job: Job }) {
  if (job.status === "READY") return null;
  if (job.status === "QUEUED" || job.status === "RUNNING")
    return <p role="status" className={muted}>{job.status === "QUEUED" ? "검토 대기 중…" : "AI가 검토하는 중…"}</p>;
  return <p role="alert" className="text-sm text-red-700">{errors[job.error_code ?? ""] ?? "검토를 마치지 못했습니다. 다시 요청해 주세요."}</p>;
}

function LoadMore<T>({ query }: { query: ReturnType<typeof useReviewList<T>> }) {
  if (query.isLoading) return <p role="status" className={muted}>기록을 불러오는 중…</p>;
  if (query.isError) return <button className={button} onClick={() => void query.refetch()}>기록 다시 불러오기</button>;
  if (!query.hasNextPage) return null;
  return <button className={button} disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>이전 기록 더 보기</button>;
}

function NodeLink({ projectId, source, children }: { projectId: number; source: Source; children?: ReactNode }) {
  return (
    <p className="break-words text-sm text-slate-700">
      <Link className="mr-2 text-indigo-700 underline" href={`/dashboard/projects/${projectId}?view=graph&node=${source.id}`}>
        지도에서 노드 #{source.id} 보기
      </Link>
      <span className="whitespace-pre-wrap">{children ?? source.content}</span>
    </p>
  );
}

function NodePicker({ label, value, setValue, nodes }: {
  label: string; value: string; setValue: (value: string) => void; nodes: NodeOut[];
}) {
  const id = useId();
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const matches = nodes.filter((node) => node.id.toString().includes(query) || node.content.toLowerCase().includes(query));
  const current = nodes.find((node) => String(node.id) === value);
  const options = matches.slice(0, 80);
  if (current && !options.includes(current)) options.unshift(current);
  return (
    <div className="min-w-0 space-y-1">
      <input className={field} aria-label={`${label} 검색`} placeholder="노드 내용 또는 번호 검색" value={filter}
        onChange={(event) => setFilter(event.target.value)} />
      <label className="block text-sm" htmlFor={id}>{label}</label>
      <select id={id} className={field} value={value} onChange={(event) => setValue(event.target.value)} required>
        <option value="">노드 선택</option>
        {options.map((node) => <option key={node.id} value={node.id}>#{node.id} {node.content.slice(0, 130)}</option>)}
      </select>
      {matches.length > 80 && <p className="text-xs text-slate-500">검색으로 80개 이후의 노드를 찾을 수 있습니다.</p>}
    </div>
  );
}

function PollCard({ poll, projectId, readOnly }: { poll: Poll; projectId: number; readOnly: boolean }) {
  const action = useAction(projectId), [condition, setCondition] = useState(""), [choice, setChoice] = useState("");
  const [edited, setEdited] = useState<{ scenario: string; options: string[] } | null>(null);
  const path = `interpretation-polls/${poll.job.id}`;
  const question = poll.question;
  const manage = poll.can_manage && !readOnly;
  return (
    <article className={panel}>
      <JobStatus job={poll.job} />
      {question?.scenario && <h3 className="whitespace-pre-wrap break-words font-semibold">{question.scenario}</h3>}
      {question && !question.scenario && <p className={muted}>선택한 두 원문에서 행동이 달라지는 상황을 찾지 못했습니다.</p>}
      <div className="space-y-2 border-l-2 border-indigo-100 pl-3">
        {poll.job.sources.map((source) => (
          <NodeLink key={source.id} projectId={projectId} source={source}>
            {question?.quotes.find((quote) => quote.id === source.id)?.text ?? source.content}
          </NodeLink>
        ))}
      </div>
      {question?.scenario && <>
        <ol className="grid gap-2 sm:grid-cols-2">
          {question.options.map((option, index) => (
            <li key={index} className="min-w-0 space-y-2 rounded-lg border border-slate-200 p-3">
              <p className="break-words text-sm font-medium">{option}</p>
              {poll.results && <p className="text-sm text-indigo-700">{poll.results[index]}표</p>}
              {poll.my_choice === index + 1 && <p className={muted}>내 응답</p>}
              {poll.published_at && !poll.revealed_at && !poll.my_choice && !readOnly && (
                <button className={button} disabled={action.busy} onClick={() => void action.post(`${path}/vote`, { choice: index + 1 })}>
                  {index + 1}번으로 응답
                </button>
              )}
            </li>
          ))}
        </ol>
        {manage && !poll.published_at && (
          <form className="space-y-3" onSubmit={(event) => {
            event.preventDefault();
            void action.post(`${path}/publish`, edited ?? {});
          }}>
            <details className="space-y-2 rounded-lg border border-slate-200 p-3 text-sm">
              <summary className="cursor-pointer">질문과 선택지 다듬기</summary>
              <label className="block">상황과 질문
                <textarea className={field} aria-label="상황과 질문" rows={2} maxLength={280} required
                  value={edited?.scenario ?? question.scenario}
                  onChange={(event) => setEdited({ scenario: event.target.value, options: edited?.options ?? question.options })} />
              </label>
              {question.options.map((option, index) => (
                <label key={index} className="block">선택지 {index + 1}
                  <input className={field} required maxLength={240} value={edited?.options[index] ?? option}
                    onChange={(event) => {
                      const value = event.target.value;
                      const options = (edited?.options ?? question.options).map((current, position) => position === index ? value : current);
                      setEdited({ scenario: edited?.scenario ?? question.scenario ?? "", options });
                    }} />
                </label>
              ))}
            </details>
            <button className={primary} disabled={action.busy}>비공개 응답 받기</button>
          </form>
        )}
        {poll.published_at && !poll.revealed_at && (
          <div className="space-y-2">
            <p className={muted}>공개하기 전에는 각자 자신의 답만 볼 수 있습니다. 공개하면 응답이 마감됩니다.</p>
            {manage && <button className={button} disabled={action.busy} onClick={() => void action.post(`${path}/reveal`)}>응답 마감 및 집계 공개</button>}
          </div>
        )}
        {poll.results && <p className="text-sm font-medium text-indigo-700">
          {poll.results.every((count) => count > 0) ? "팀원의 해석이 갈렸습니다." : "참여자 모두 같은 선택을 했습니다."}
        </p>}
        {poll.acceptance_condition ? (
          <div className="space-y-1 rounded-lg bg-indigo-50 p-3 text-sm">
            <p className="font-semibold">합의한 행동 · {question.options[(poll.chosen_option ?? 1) - 1]}</p>
            <p className="whitespace-pre-wrap break-words">{poll.acceptance_condition}</p>
          </div>
        ) : manage && poll.revealed_at && (
          <form className="space-y-3" onSubmit={(event) => {
            event.preventDefault();
            void action.post(`${path}/decide`, { choice: Number(choice), acceptance_condition: condition });
          }}>
            <label className="block text-sm">합의한 행동
              <select aria-label="합의한 행동" className={field} required value={choice} onChange={(event) => setChoice(event.target.value)}>
                <option value="">행동 선택</option>
                {question.options.map((option, index) => <option key={index} value={index + 1}>{option}</option>)}
              </select>
            </label>
            <label className="block text-sm">인수 조건
              <textarea className={field} required maxLength={1000} rows={2} value={condition} onChange={(event) => setCondition(event.target.value)} />
            </label>
            <button className={primary} disabled={action.busy || !condition.trim()}>합의 기록</button>
          </form>
        )}
      </>}
      {action.error && <p className="text-sm text-red-700" role="alert">{action.error}</p>}
    </article>
  );
}

function Interpretations({ projectId, nodes, readOnly, enabled, initialNode }: SharedProps) {
  const query = useReviewList<Poll>(projectId, "interpretation-polls", true);
  const action = useAction(projectId);
  const [first, setFirst] = useState(initialNode), [second, setSecond] = useState("");
  const records = query.data?.pages.flatMap((page) => page.items) ?? [];
  const activeNodes = nodes.filter((node) => node.state === "ACTIVE");
  return (
    <section className="space-y-4" aria-label="해석 확인">
      {!readOnly && <form className={panel} onSubmit={(event) => {
        event.preventDefault();
        if (first && second && first !== second) void action.post("interpretation-polls",
          { first_node_id: Number(first), second_node_id: Number(second) }, true);
      }}>
        <h3 className="font-semibold">상황과 선택지 만들기</h3>
        <p className={muted}>원문 두 개로 팀원이 다르게 행동할 수 있는 상황을 찾습니다. 선택한 노드 내용은 AI 제공자에게 전송됩니다.</p>
        {!enabled && <p className={muted}>새 상황을 만들려면 AI 제공자를 연결하세요.</p>}
        <fieldset className="grid gap-3 sm:grid-cols-2" disabled={!enabled || action.busy}>
          <NodePicker label="첫 번째 원문" value={first} setValue={setFirst} nodes={activeNodes} />
          <NodePicker label="두 번째 원문" value={second} setValue={setSecond} nodes={activeNodes} />
        </fieldset>
        <button className={primary} disabled={!enabled || action.busy || !first || !second || first === second}>AI에 상황 요청</button>
        {action.error && <p className="text-sm text-red-700" role="alert">{action.error}</p>}
      </form>}
      {query.isSuccess && !records.length && <p className={muted}>아직 해석 확인 기록이 없습니다.</p>}
      {records.map((poll) => <PollCard key={poll.job.id} poll={poll} projectId={projectId} readOnly={readOnly} />)}
      <LoadMore query={query} />
    </section>
  );
}

function HeldIdeas({ projectId, nodes, readOnly, enabled, owner, initialNode, mode }: SharedProps & { mode: string | null }) {
  const holds = useReviewList<Hold>(projectId, "idea-holds", true);
  const checks = useReviewList<Revisit>(projectId, "idea-revisits", true);
  const watch = useQuery({
    queryKey: ["workspace", projectId, "idea-watch"],
    queryFn: async ({ signal }) => (await apiClient.get<{ enabled: boolean }>(
      `/projects/${projectId}/idea-watch`, { signal }
    )).data,
  });
  const action = useAction(projectId);
  const [heldNode, setHeldNode] = useState(mode === "hold" ? initialNode : ""), [reason, setReason] = useState("");
  const [evidence, setEvidence] = useState(mode === "evidence" ? initialNode : ""), [target, setTarget] = useState("");
  const held = holds.data?.pages.flatMap((page) => page.items) ?? [];
  const records = checks.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <section className="space-y-5" aria-label="보류 아이디어">
      <div className={panel}>
        <h3 className="font-semibold">새 근거 자동 확인</h3>
        <p className={muted}>켜면 새로 작성하거나 내용을 바꾼 활성 노드에서 보류 사유와 관련된 문장을 찾습니다. 관련 후보가 있으면 새 원문과 보류 사유를 현재 AI 제공자에게 보내고, 전제 변화가 발견되면 재검토 카드에 표시합니다.</p>
        {watch.data ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className={muted}>{watch.data.enabled ? "자동 확인 켜짐" : "자동 확인 꺼짐"}</span>
            {owner && <button className={button} disabled={action.busy || (!enabled && !watch.data.enabled)}
              onClick={() => void action.post("idea-watch", { enabled: !watch.data.enabled }, false, "PUT")}>
              {watch.data.enabled ? "자동 확인 끄기" : "자동 확인 켜기"}
            </button>}
          </div>
        ) : watch.isError ? <button className={button} onClick={() => void watch.refetch()}>자동 확인 상태 다시 불러오기</button>
          : <p role="status" className={muted}>자동 확인 설정을 불러오는 중…</p>}
      </div>
      {!readOnly && <div className="grid items-start gap-4 lg:grid-cols-2">
        <form className={panel} onSubmit={async (event) => {
          event.preventDefault();
          if (await action.post("idea-holds", { node_id: Number(heldNode), reason }, true)) {
            setHeldNode("");
            setReason("");
          }
        }}>
          <h3 className="font-semibold">아이디어 보류</h3>
          <NodePicker label="보류할 아이디어" value={heldNode} setValue={setHeldNode} nodes={nodes} />
          <label className="block text-sm">보류 사유
            <textarea className={field} required maxLength={1000} rows={3} placeholder="막힌 이유가 여러 개라면 한 줄씩 적어 주세요." value={reason} onChange={(event) => setReason(event.target.value)} />
          </label>
          <button className={primary} disabled={action.busy || !heldNode || !reason.trim()}>보류 사유 저장</button>
        </form>
        <form className={panel} onSubmit={(event) => {
          event.preventDefault();
          void action.post("idea-revisits", { evidence_node_id: Number(evidence), hold_id: target || null }, true);
        }}>
          <h3 className="font-semibold">새 근거 확인</h3>
          <p className={muted}>근거 노드와 보류 후보 최대 4개의 원문과 사유를 AI 제공자에게 전송합니다.</p>
          {!enabled && <p className={muted}>새 근거를 확인하려면 AI 제공자를 연결하세요.</p>}
          <fieldset className="space-y-3" disabled={!enabled || action.busy}>
            <NodePicker label="새 근거 노드" value={evidence} setValue={setEvidence} nodes={nodes.filter((node) => node.state === "ACTIVE")} />
            <label className="block text-sm">비교 대상
              <select aria-label="비교 대상" className={field} value={target} onChange={(event) => setTarget(event.target.value)}>
                <option value="">관련 보류 아이디어 자동 선택</option>
                {held.filter((entry) => !entry.reopened_at && String(entry.node_id) !== evidence).map((entry) =>
                  <option key={entry.id} value={entry.id}>#{entry.node_id} {entry.source.content.slice(0, 100)}</option>)}
              </select>
            </label>
          </fieldset>
          <button className={primary} disabled={!enabled || action.busy || !evidence}>AI로 전제 변화 확인</button>
        </form>
      </div>}
      {action.error && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">{action.error}</p>}
      <div className="space-y-3">
        <h3 className="font-semibold">재검토 카드</h3>
        {checks.isSuccess && !records.length && <p className={muted}>아직 확인한 근거가 없습니다.</p>}
        {records.map(({ job, candidates, report, automatic }) => (
          <article key={job.id} className={panel}>
            {automatic && <p className={muted}>자동 확인</p>}
            <JobStatus job={job} />
            <NodeLink projectId={projectId} source={job.sources[0]} />
            {report && !report.matches.length && <p className={muted}>이 근거로 해소된 보류 사유를 찾지 못했습니다.</p>}
            {report?.matches.map((match) => {
              const hold = candidates.find((candidate) => candidate.id === match.hold_id);
              if (!hold) return null;
              return (
                <div key={hold.id} className="space-y-2 rounded-lg border border-indigo-100 bg-indigo-50/60 p-4 text-sm">
                  <p className="font-semibold">{match.verdict === "PARTIAL" ? "일부 전제 해소" : "보류 사유 해소 제안"}</p>
                  <NodeLink projectId={projectId} source={hold.source} />
                  <p className="whitespace-pre-wrap break-words"><strong>당시 보류 사유</strong> · {hold.reason}</p>
                  <blockquote className="border-l-2 border-indigo-300 pl-3 whitespace-pre-wrap break-words">{match.evidence_quote}</blockquote>
                  <p className="whitespace-pre-wrap break-words"><strong>달라진 전제</strong> · {match.changed}</p>
                  {match.remaining && <p className="whitespace-pre-wrap break-words"><strong>남은 확인</strong> · {match.remaining}</p>}
                  {hold.reopened_at ? <p className={muted}>재검토로 전환됨</p> : !readOnly && (
                    <button className={button} disabled={action.busy} onClick={() => void action.post(`idea-holds/${hold.id}/reopen`, { check_id: job.id })}>다시 검토하기</button>
                  )}
                </div>
              );
            })}
            <details className={muted}>
              <summary className="cursor-pointer">비교 대상 {candidates.length}개</summary>
              {candidates.map((hold) => <NodeLink key={hold.id} projectId={projectId} source={hold.source} />)}
            </details>
          </article>
        ))}
        <LoadMore query={checks} />
      </div>
      <div className="space-y-3">
        <h3 className="font-semibold">보류 기록</h3>
        {holds.isSuccess && !held.length && <p className={muted}>아직 보류한 아이디어가 없습니다.</p>}
        {held.map((hold) => (
          <article key={hold.id} className={panel}>
            <NodeLink projectId={projectId} source={hold.source} />
            <p className="whitespace-pre-wrap break-words text-sm">{hold.reason}</p>
            {hold.reopened_at ? <p className={muted}>재검토로 전환됨</p> : !readOnly && (
              <button className={button} disabled={action.busy} onClick={() => void action.post(`idea-holds/${hold.id}/reopen`)}>수동으로 재검토</button>
            )}
          </article>
        ))}
        <LoadMore query={holds} />
      </div>
    </section>
  );
}

type SharedProps = { projectId: number; nodes: NodeOut[]; readOnly: boolean; enabled: boolean; owner: boolean; initialNode: string };

export default function DecisionReview({ projectId, readOnly, enabled, owner, mode, initialNode }: {
  projectId: number; readOnly: boolean; enabled: boolean; owner: boolean; mode: string | null; initialNode: string;
}) {
  const [view, setView] = useState(mode === "hold" || mode === "evidence" ? "holds" : "polls");
  const nodes = useQuery({
    queryKey: ["workspace", projectId, "decision-nodes"],
    queryFn: ({ signal }) => fetchNodes(projectId, undefined, signal),
    enabled: !readOnly,
  });
  const props = {
    projectId, readOnly, enabled, owner, initialNode,
    nodes: (nodes.data ?? []).filter((node) => node.content.trim()),
  };
  return (
    <section className="max-w-4xl space-y-4">
      <h2 className="text-xl font-semibold">결정 검토</h2>
      <div role="group" aria-label="결정 검토 보기" className="flex flex-wrap gap-2">
        <button className={view === "polls" ? primary : button} aria-pressed={view === "polls"} onClick={() => setView("polls")}>해석 확인</button>
        <button className={view === "holds" ? primary : button} aria-pressed={view === "holds"} onClick={() => setView("holds")}>보류 아이디어</button>
      </div>
      {nodes.isError && <button className={button} onClick={() => void nodes.refetch()}>지도 노드 다시 불러오기</button>}
      {view === "polls" ? <Interpretations {...props} /> : <HeldIdeas {...props} mode={mode} />}
    </section>
  );
}
