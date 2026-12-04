"""Measure the local provider through BrainNet using a fresh pair of test projects."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import math
from pathlib import Path
from statistics import median
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from uuid import uuid4

TOPICS = [
    "동네 도서관 어린이 독서 모임", "온보딩 체크리스트에서 신입사원의 질문 줄이기",
    "마감 빵을 활용하는 야간 러닝 모임", "재사용 컵 반납률 높이기",
    "평일 오후 버스 혼잡도 줄이기", "청각 장벽 없는 동네 영화제",
    "공동 육아 일정의 빈 시간 공유", "지역 식재료로 만드는 저염식 수업",
    "청소년을 위한 중고 자전거 수리 교실", "공원 벤치의 여름 그늘 확보",
    "공원 텃밭에서 빗물 모으기", "가족 여행 중 분실물을 빨리 찾기",
    "신규 개발자의 첫 PR 리뷰 돕기", "동네 상점의 다국어 안내 만들기",
    "혼자 운동하는 사람을 위한 실내 활동", "퇴근 뒤 온라인 한국어 독서 모임",
    "초보 요리사의 재료 낭비 줄이기", "골목 소음 기록을 시민과 공유하기",
    "비 오는 날 학교 걷기 동선 개선", "음악 연습실 빈 시간을 공동 예약하기",
]


def call(base, path, data, token=None, *, form=False, key=None):
    headers = {"Content-Type": "application/x-www-form-urlencoded" if form else "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if key:
        headers["Idempotency-Key"] = key
    body = urlencode(data).encode() if form else json.dumps(data, ensure_ascii=False).encode()
    start = time.perf_counter()
    try:
        with urlopen(Request(base + path, data=body, headers=headers), timeout=65) as response:
            status, payload = response.status, json.load(response)
    except HTTPError as exc:
        status, payload = exc.code, json.load(exc)
    except (URLError, TimeoutError):
        status, payload = None, {"code": "TRANSPORT_ERROR"}
    return {"ms": round((time.perf_counter() - start) * 1000, 1), "status": status,
            "payload": payload}


def project(base, token, name):
    result = call(base, "/projects", {"name": name}, token)
    request = Request(base + f"/projects/{result['payload']['id']}/nodes",
                      headers={"Authorization": f"Bearer {token}"})
    with urlopen(request, timeout=10) as response:
        nodes = json.load(response)
    return f"/projects/{result['payload']['id']}/nodes", nodes[0]["id"]


def metrics(results):
    samples = sorted(row["ms"] for row in results if row["status"] == 201)
    return {"success": len(samples), "errors": len(results) - len(samples),
            "p50_ms": median(samples) if samples else None,
            "p95_ms": samples[math.ceil(len(samples) * .95) - 1] if samples else None}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=18000)
    parser.add_argument("--model", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    base = f"http://127.0.0.1:{args.port}"
    credentials = {"username": f"provider-benchmark-{uuid4().hex}@example.com",
                   "password": f"BrainNet-{uuid4().hex}!"}
    registration = dict(email=credentials["username"], password=credentials["password"], name="Local AI QA")
    if call(base, "/auth/register", registration)["status"] != 201:
        raise SystemExit("Could not create the disposable benchmark account.")
    token = call(base, "/auth/login", credentials, form=True)["payload"]["access_token"]
    ai_path, ai_root = project(base, token, "Local AI provider benchmark")
    manual_path, manual_root = project(base, token, "Manual creation benchmark")

    def sample(index, topic):
        key = uuid4().hex
        result = call(base, ai_path, {"ai_prompt": topic, "parent_id": ai_root}, token, key=key)
        payload = result.pop("payload")
        suggestion = payload[0] if isinstance(payload, list) and len(payload) == 1 else {}
        answer = suggestion.get("content")
        valid = isinstance(answer, str) and bool(answer.strip()) and suggestion.get("state") == "GHOST"
        return dict(result, index=index, topic=topic, schema_valid=valid,
                    suggestion=answer, error=payload.get("code") if isinstance(payload, dict) else None)

    def manual(index):
        result = call(base, manual_path, {"content": f"수동 검증 {index}", "parent_id": manual_root},
                      token, key=uuid4().hex)
        result.pop("payload")
        return result

    baseline = [manual(i) for i in range(len(TOPICS))]
    first = sample(0, TOPICS[0])
    warm, manual_during = [], []
    with ThreadPoolExecutor(max_workers=2) as executor:
        for index, topic in enumerate(TOPICS[1:], 1):
            queued = executor.submit(sample, index, topic)
            manual_during.append(manual(index))
            warm.append(queued.result())
    rows = [first, *warm]
    accepted_text = [row["suggestion"].strip().casefold() for row in rows if row["schema_valid"]]
    report = {
        "model": args.model,
        "first_request": first,
        "warm": metrics(warm),
        "schema_valid": len(accepted_text),
        "exact_duplicates": len(accepted_text) - len(set(accepted_text)),
        "manual_baseline": metrics(baseline),
        "manual_during_ai": metrics(manual_during),
        "requests": rows,
    }
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({k: v for k, v in report.items() if k != "requests"}, ensure_ascii=False))
    return 0 if len(accepted_text) == len(rows) else 1


if __name__ == "__main__":
    raise SystemExit(main())
