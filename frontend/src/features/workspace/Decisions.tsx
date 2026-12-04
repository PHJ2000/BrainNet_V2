"use client";

import { useState } from "react";
import axios from "axios";
import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/apiClient";
import { button, primary, workspaceError } from "./api";

interface Candidate {
  tag_id: number;
  tag_name: string;
  summary_id: number | null;
  summary_text: string | null;
  summarized_at: string | null;
  vote_count: number;
  voted: boolean;
}

interface Ballot {
  candidates: Candidate[];
  decisions: {
    id: number;
    tag_name: string | null;
    summary_text: string | null;
    decided_at: string;
  }[];
}

export default function Decisions({
  projectId,
  owner,
  readOnly,
}: {
  projectId: number;
  owner: boolean;
  readOnly: boolean;
}) {
  const path = `/projects/${projectId}`;
  const ballot = useQuery({
    queryKey: ["workspace", projectId, "ballot"],
    queryFn: async ({ signal }) =>
      (await apiClient.get<Ballot>(`${path}/voting`, { signal })).data,
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const active = ballot.data?.candidates.some(
    (candidate) => candidate.vote_count > 0,
  );
  const change = async (endpoint: string, params?: Record<string, number>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await apiClient.post(path + endpoint, undefined, { params });
      setConfirm(false);
    } catch (e) {
      if (
        axios.isAxiosError(e) &&
        e.response?.data?.code === "NO_SUMMARIZABLE_NODES"
      ) {
        setError(
          "태그에 연결된 활성 아이디어가 없습니다. 맵에서 아이디어에 태그를 달아 주세요.",
        );
      } else if (axios.isAxiosError(e) && e.response?.status === 409) {
        setError(
          "진행 중인 투표나 요약이 바뀌었습니다. 최신 상태를 확인하세요.",
        );
      } else {
        setError(workspaceError(e));
      }
    } finally {
      await ballot.refetch();
      setBusy(false);
    }
  };

  return (
    <section className="max-w-3xl space-y-5" aria-label="의사결정">
      <header className="space-y-2">
        <h2 className="text-xl font-semibold">의사결정</h2>
        <p className="text-sm text-slate-600">
          태그에 모은 활성 아이디어를 발췌해서 비교하고 투표합니다.
        </p>
      </header>
      {ballot.isLoading && <p role="status">투표를 불러오는 중…</p>}
      {ballot.isError && (
        <button
          className={button}
          type="button"
          onClick={() => void ballot.refetch()}
        >
          투표 다시 불러오기
        </button>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      {ballot.data && (
        <>
          <p role="status" className="text-sm">
            {active
              ? "투표 진행 중 · 결과 확정 전에는 요약이 고정됩니다."
              : "아직 집계할 투표가 없습니다."}
          </p>
          {!ballot.data.candidates.length && (
            <p className="text-sm">아이디어 맵에서 태그를 추가하세요.</p>
          )}
          <ul className="space-y-3">
            {ballot.data.candidates.map((candidate) => (
              <li key={candidate.tag_id} className="rounded-lg border p-4">
                <h3 className="font-semibold">{candidate.tag_name}</h3>
                {candidate.summary_id === null ? (
                  <p className="mt-2 text-sm">발췌 요약이 없습니다.</p>
                ) : (
                  <>
                    <p className="mt-1 text-xs text-slate-500">
                      요약 #{candidate.summary_id} · {candidate.vote_count}표
                    </p>
                    <p className="my-3 whitespace-pre-wrap break-words text-sm">
                      {candidate.summary_text}
                    </p>
                  </>
                )}
                <div className="mt-2 flex flex-wrap gap-2">
                  {owner && (
                    <button
                      type="button"
                      className={button}
                      disabled={busy || active}
                      onClick={() =>
                        void change(`/tags/${candidate.tag_id}/summary`)
                      }
                    >
                      발췌 요약 만들기
                    </button>
                  )}
                  {!readOnly && candidate.summary_id !== null && (
                    <button
                      type="button"
                      className={button}
                      disabled={busy || candidate.voted}
                      onClick={() =>
                        void change(`/tags/${candidate.tag_id}/vote`, {
                          summary_id: candidate.summary_id!,
                        })
                      }
                    >
                      {candidate.voted ? "투표 완료" : "이 요약에 투표"}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {owner && active && (
            <div className="space-x-2">
              {confirm ? (
                <>
                  <p className="mb-2 text-sm">
                    현재 집계에서 가장 많은 표를 받은 요약을 기록하고 투표를
                    종료합니다.
                  </p>
                  <button
                    type="button"
                    className={primary}
                    disabled={busy}
                    onClick={() => void change("/votes/confirm")}
                  >
                    결과 확정 확인
                  </button>
                  <button
                    type="button"
                    className={button}
                    disabled={busy}
                    onClick={() => setConfirm(false)}
                  >
                    취소
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className={primary}
                  disabled={busy}
                  onClick={() => setConfirm(true)}
                >
                  투표 결과 확정
                </button>
              )}
            </div>
          )}
          <section aria-label="확정 기록" className="space-y-2 border-t pt-4">
            <h3 className="font-semibold">확정 기록</h3>
            {!ballot.data.decisions.length && (
              <p className="text-sm">아직 확정된 내용이 없습니다.</p>
            )}
            {ballot.data.decisions.map((decision) => (
              <details key={decision.id} className="rounded border p-3 text-sm">
                <summary className="cursor-pointer">
                  {decision.tag_name ?? "이전 결정"} ·{" "}
                  {new Date(decision.decided_at).toLocaleString("ko-KR")}
                </summary>
                <p className="mt-2 whitespace-pre-wrap break-words">
                  {decision.summary_text ?? "보존된 요약이 없습니다."}
                </p>
              </details>
            ))}
          </section>
        </>
      )}
    </section>
  );
}
