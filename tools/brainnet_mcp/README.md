# BrainNet MCP 도구

## 가지의 미채택 아이디어 검토

아이디어가 쌓인 가지에서 이미 채택한 내용과 겹치는 후보를 찾아내고 다음 회의에서 검토할 후보를 정리할 수 있습니다. MCP를 연결한 모델에게 다음처럼 요청합니다.

> BrainNet 프로젝트 42의 ‘신규 입사자 온보딩’ 가지에서 이미 채택한 내용과 겹치는 후보를 빼고, 회의에 가져갈 후보를 세 개 골라 줘. 원본 노드 ID와 선정 이유도 알려줘.

`get_branch_review_context`는 가지의 노드 ID 또는 제목을 받아 그 아래 모든 깊이의 하위 노드를 조회합니다. 제목은 노드 내용 첫 줄과 대소문자·연속 공백을 정리해 비교합니다. 제목이 겹치면 응답에 나온 노드 ID로 다시 요청할 수 있습니다. 모델은 반환된 채택·미채택 노드의 내용과 ID를 바탕으로 비교하고, 사용자는 기존 BrainNet 화면에서 후보를 채택할 수 있습니다.

응답은 각 상태의 전체 개수와 목록을 제공합니다. 가지에 가까운 노드부터 상태별로 기본 30개, 최대 50개를 반환합니다. `complete: false`이면 일부 노드만 제공된 상태입니다. 큰 가지를 검토할 때는 하위 가지로 범위를 좁혀 요청하세요.

## 프로젝트 전체의 미채택 노드 목록

`list_pending_nodes`는 프로젝트 ID를 받아 현재 `GHOST` 상태인 노드를 조회합니다. AI 추천, 직접 입력한 임시 노드, 비활성화한 노드가 이 상태를 공유합니다. 결과에는 전체 건수와 ID 오름차순으로 정렬한 노드 목록이 들어갑니다. 기본 20개, 최대 50개를 반환하며 각 항목에는 노드 ID, 상위 노드 ID, 내용이 포함됩니다.

서버는 stdio로 MCP 클라이언트에 연결하고, BrainNet의 기존 `GET /projects/{project_id}/nodes`를 호출합니다. BrainNet 로그인 토큰은 서버 환경변수로 전달하고 프로젝트 멤버 여부는 기존 REST API가 확인합니다. 조회 요청은 설정한 로컬 포트로 보내며 리다이렉트는 따라가지 않습니다. 백엔드 응답을 받아 `GHOST` 노드만 골라내므로 조회 시점에 모델 API를 부르거나 데이터를 수정할 필요가 없습니다. 반환 개수 제한은 MCP 응답에 적용됩니다. [공식 MCP Python SDK](https://github.com/modelcontextprotocol/python-sdk)

## 실행

[BrainNet 로컬 실행 안내](../../deploy/README.md)에 따라 앱을 실행합니다. 아래 명령은 저장소 루트에서 실행합니다.

```bash
uv venv --python 3.12
uv pip install -r tools/brainnet_mcp/requirements.txt
```

BrainNet에 로그인해 발급받은 `access_token`을 MCP 클라이언트의 서버 환경변수로 전달합니다. 로컬 API의 `/docs`에서 `POST /auth/login`을 실행해 토큰을 발급받을 수 있습니다. 로그인한 사용자가 접근할 수 있는 프로젝트 ID는 프로젝트 화면 또는 `GET /projects` 응답에서 확인할 수 있습니다.

클라이언트에 다음 서버 설정을 추가합니다. 경로는 현재 작업환경의 절대 경로로 지정합니다. 로그인 토큰을 설정 파일에 적을 경우 파일은 로컬에 보관합니다.

| 설정 | 값 |
| --- | --- |
| 실행 파일 | 저장소의 `.venv/bin/python` (Windows에서는 `.venv/Scripts/python.exe`) |
| 실행 인자 | 저장소의 `tools/brainnet_mcp/server.py` 경로 |
| `BRAINNET_ACCESS_TOKEN` | BrainNet 로그인 응답의 `access_token` |
| `BRAINNET_API_PORT` | API 포트. 기본값은 `18000` |

연결한 뒤 도구 목록에서 `list_pending_nodes`를 골라 호출합니다. 예를 들어 프로젝트 ID가 42인 경우 입력은 `{"project_id": 42, "limit": 5}`입니다. 도구를 선택할 수 있는 모델 클라이언트에서는 “BrainNet 프로젝트 42에서 아직 채택하지 않은 노드 다섯 개를 보여줘”라고 요청할 수 있습니다.

## 통합 검증

별도의 Docker Compose 프로젝트에서 실행합니다. 스크립트는 테스트 DB에 임시 계정과 프로젝트를 생성하고, BrainNet의 모의 AI 응답으로 추천 노드를 준비합니다.

```bash
compose=(docker compose -p brainnet-mcp-check -f deploy/local-validation.compose.yml -f tools/brainnet_mcp/compose.verify.yml)
"${compose[@]}" build fastapi spring
"${compose[@]}" up -d --no-build fastapi spring provider
for target in fastapi:8000 spring:8080; do
  address=$("${compose[@]}" port "${target%:*}" "${target#*:}")
  curl -fsS --retry 15 --retry-all-errors --retry-delay 1 "http://$address/health" > /dev/null
  .venv/bin/python tools/brainnet_mcp/check_mcp.py --port "${address##*:}"
done
"${compose[@]}" down
```

공식 SDK의 MCP 클라이언트가 서버 프로세스를 실행해 도구 검색과 호출을 검증합니다. 미채택 목록의 상태 필터와 개수 제한, 선택한 가지의 하위 노드 범위, 동일 제목 처리, 일부 결과 표시, 프로젝트 외부 사용자의 접근 거절을 확인합니다.

## 자연어 도구 호출 시연

[실행 기록](demo-transcript.md)에서 모델의 도구 호출 인자, 도구 응답, 사용자에게 표시된 답변을 볼 수 있습니다. 동일한 요청을 프로젝트 소유자와 비회원으로 각각 실행했습니다.

재현하려면 위 통합 검증용 Compose를 실행한 상태에서 다음 명령을 실행합니다. 로그인된 Codex CLI가 필요합니다.

```bash
address=$("${compose[@]}" port spring 8080)
.venv/bin/python tools/brainnet_mcp/demo_mcp.py --port "${address##*:}"
```

스크립트는 테스트 DB에 계정 두 개와 프로젝트를 만들고, 모의 AI 추천 한 개와 수동 초안 두 개를 준비합니다. Codex CLI는 별도 임시 디렉터리에서 BrainNet MCP 서버에 연결합니다. 같은 한국어 요청을 두 번 보내고, 이벤트에 기록된 도구 호출 인자와 반환된 노드가 모델 답변에 인용됐는지 검증합니다. 비회원에게는 접근 거절이 전달되고 노드 내용이 반환되지 않는지도 확인합니다.

[가지 검토 실행 기록](branch-review-transcript.md)에서는 온보딩 가지를 조회한 모델이 기존 체크리스트와 의미가 겹치는 후보를 제외하고, 나머지 세 후보의 원본 ID와 이유를 제시하는 흐름을 볼 수 있습니다. 별도 가지의 데이터와 프로젝트 비회원의 응답도 검증합니다.

```bash
.venv/bin/python tools/brainnet_mcp/demo_branch_review.py --port "${address##*:}"
```
