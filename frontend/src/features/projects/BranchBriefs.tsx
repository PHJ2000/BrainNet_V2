"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import axios from "axios";
import { apiClient } from "@/lib/apiClient";

interface Entry {
  id: string;
  root_id: number;
  updated_at: string;
}

interface Brief {
  id: string;
  root_id: number;
  markdown: string;
  version: number;
  source_changed: boolean;
  ai_sources: { id: number; content: string }[];
}

const button = "rounded border px-2 py-1 text-sm disabled:opacity-50";

export default function BranchBriefs({
  projectId,
  root,
  readOnly,
  aiEnabled,
}: {
  projectId: number;
  root: string;
  readOnly: boolean;
  aiEnabled: boolean;
}) {
  const path = `/projects/${projectId}/briefs`;
  const [open, setOpen] = useState(false);
  const [brief, setBrief] = useState<Brief>();
  const [markdown, setMarkdown] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [replay, setReplay] = useState<{ root: string; id: string }>();
  const [conflict, setConflict] = useState(false);
  const [aiRequest, setAiRequest] = useState<string>();
  const [suggestion, setSuggestion] = useState("");
  const dirty = !!brief && markdown !== brief.markdown;
  const list = useQuery({
    queryKey: ["branch-briefs", projectId],
    queryFn: async () => (await apiClient.get<Entry[]>(path)).data,
    enabled: open,
  });

  const showBrief = (value: Brief) => {
    setBrief(value);
    setMarkdown(value.markdown);
    setConflict(false);
    setAiRequest(undefined);
    setSuggestion("");
  };

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      const response = axios.isAxiosError(e) ? e.response : undefined;
      if (response?.data?.code === "BRIEF_VERSION_CONFLICT") {
        setConflict(true);
        setError(
          "다른 화면에서 먼저 저장했습니다. 최신 본문을 확인한 뒤 다시 편집하세요.",
        );
      } else if (response?.data?.code === "BRIEF_SOURCE_CHANGED") {
        setError("원본 가지가 변경됐습니다. 새 초안에서 AI 제안을 요청하세요.");
      } else if (response?.status === 429) {
        setError(
          "프로젝트 AI 요청 한도에 도달했습니다. 기획서는 계속 편집할 수 있습니다.",
        );
      } else if (response?.data?.code === "BRIEF_SCOPE_TOO_LARGE") {
        setError("가지가 너무 큽니다. 더 작은 가지를 선택하세요.");
      } else {
        setError(
          "기획서를 처리하지 못했습니다. 연결과 접근 권한을 확인한 뒤 다시 시도하세요.",
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const create = () =>
    run(async () => {
      const id = replay?.root === root ? replay.id : crypto.randomUUID();
      setReplay({ root, id });
      const { data } = await apiClient.post<Brief>(path, {
        id,
        root_id: Number(root),
      });
      showBrief(data);
      setReplay(undefined);
      void list.refetch();
    });

  const suggest = () =>
    run(async () => {
      if (!brief) return;
      const id = aiRequest ?? crypto.randomUUID();
      setAiRequest(id);
      const { data } = await apiClient.post<{
        status: string;
        output: string | null;
      }>(
        `${path}/${brief.id}/suggest`,
        { id, node_ids: brief.ai_sources.map((source) => source.id) },
        { timeout: 60_000 },
      );
      if (data.status === "RUNNING") {
        setError(
          "아직 이전 요청을 처리하는 중입니다. 잠시 후 결과를 다시 확인하세요.",
        );
        return;
      }
      setAiRequest(undefined);
      if (data.status === "READY" && data.output) setSuggestion(data.output);
      else
        setError(
          "AI 제안을 받지 못했습니다. 작성 중인 기획서는 그대로 편집할 수 있습니다.",
        );
    });

  const download = () => {
    if (!brief) return;
    const uri = URL.createObjectURL(
      new Blob([brief.markdown], { type: "text/markdown;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = uri;
    link.download = `brainnet-brief-${brief.id}.md`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(uri), 1000);
  };

  return (
    <details
      className="my-3 border-t pt-2"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer text-sm font-semibold">
        가지 기획서
      </summary>
      <div className="mt-2 space-y-2">
        {!readOnly && (
          <button
            type="button"
            className={button}
            disabled={!root || busy || dirty}
            onClick={() => void create()}
          >
            {replay?.root === root
              ? "생성 다시 시도"
              : "선택한 가지에서 새 초안 만들기"}
          </button>
        )}
        {!root && !readOnly && (
          <p className="text-xs">Markdown 범위에서 가지를 선택하세요.</p>
        )}
        {list.isError && (
          <button
            type="button"
            className={button}
            onClick={() => void list.refetch()}
          >
            초안 목록 다시 불러오기
          </button>
        )}
        {list.data && list.data.length > 0 && (
          <label className="block text-sm">
            저장된 기획서
            <select
              className="block w-full rounded border p-1"
              disabled={busy || dirty}
              value={brief?.id ?? ""}
              onChange={(e) => {
                const id = e.target.value;
                if (id)
                  void run(async () =>
                    showBrief(
                      (await apiClient.get<Brief>(`${path}/${id}`)).data,
                    ),
                  );
              }}
            >
              <option value="" disabled>
                기획서 선택
              </option>
              {list.data.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  노드 #{entry.root_id} ·{" "}
                  {new Date(entry.updated_at).toLocaleString()} ·{" "}
                  {entry.id.slice(0, 8)}
                </option>
              ))}
            </select>
          </label>
        )}
        {brief && (
          <>
            {brief.source_changed && (
              <p role="status" className="text-xs text-amber-800">
                초안 생성 이후에 원본 가지가 변경되었습니다.
              </p>
            )}
            <label className="block text-sm">
              기획서 Markdown
              <textarea
                className="mt-1 block h-48 w-full rounded border p-2 font-mono text-xs"
                value={markdown}
                maxLength={100000}
                disabled={busy}
                readOnly={readOnly}
                onChange={(event) => setMarkdown(event.target.value)}
              />
            </label>
            <div className="flex flex-wrap gap-2">
              {!readOnly && (
                <button
                  type="button"
                  className={button}
                  disabled={!dirty || busy || conflict}
                  onClick={() =>
                    void run(async () => {
                      const { data } = await apiClient.put<Brief>(
                        `${path}/${brief.id}`,
                        {
                          expected_version: brief.version,
                          markdown,
                        },
                      );
                      showBrief(data);
                      void list.refetch();
                    })
                  }
                >
                  기획서 저장
                </button>
              )}
              <button
                type="button"
                className={button}
                disabled={dirty || busy}
                onClick={download}
              >
                기획서 Markdown 다운로드
              </button>
              {dirty && (
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      if (conflict)
                        showBrief(
                          (await apiClient.get<Brief>(`${path}/${brief.id}`))
                            .data,
                        );
                      else showBrief(brief);
                    })
                  }
                >
                  {conflict ? "내 편집을 버리고 최신 열기" : "편집 버리기"}
                </button>
              )}
            </div>
            {aiEnabled &&
              !readOnly &&
              !brief.source_changed &&
              brief.ai_sources.length > 0 && (
                <details className="rounded border p-2 text-sm">
                  <summary className="cursor-pointer">AI 기획서 제안</summary>
                  <p className="mt-2 text-xs">
                    아래 노드 원문을 설정된 제공자에게 전달합니다. 결과는 팀의
                    AI 검토에도 표시됩니다.
                  </p>
                  <ul className="my-2 max-h-40 space-y-1 overflow-auto text-xs">
                    {brief.ai_sources.map((source) => (
                      <li
                        key={source.id}
                        className="whitespace-pre-wrap break-words"
                      >
                        #{source.id} {source.content}
                      </li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    className={button}
                    disabled={busy}
                    onClick={() => void suggest()}
                  >
                    {aiRequest
                      ? "AI 결과 다시 확인"
                      : "표시된 원문으로 AI 제안 요청"}
                  </button>
                  {suggestion && (
                    <div className="mt-2 space-y-2">
                      <p className="whitespace-pre-wrap break-words text-xs">
                        {suggestion}
                      </p>
                      <button
                        type="button"
                        className={button}
                        disabled={busy}
                        onClick={() => {
                          const quoted = suggestion
                            .split(/\r?\n/)
                            .map((line) => "    " + line)
                            .join("\n");
                          const draft =
                            markdown +
                            "\n\n## AI 제안 (검토 필요)\n\n" +
                            quoted +
                            "\n";
                          if (draft.length > 100000)
                            setError(
                              "기획서가 너무 길어 제안을 붙일 수 없습니다.",
                            );
                          else {
                            setMarkdown(draft);
                            setSuggestion("");
                          }
                        }}
                      >
                        제안을 편집본에 붙이기
                      </button>
                    </div>
                  )}
                </details>
              )}
          </>
        )}
        {error && (
          <p role="alert" className="text-xs text-red-700">
            {error}
          </p>
        )}
      </div>
    </details>
  );
}
