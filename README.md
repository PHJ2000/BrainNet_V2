# BRAINNET

AI로 아이디어를 확장하고 마인드맵으로 정리하는 웹 애플리케이션입니다. 프로젝트별로 주제를 입력하고, AI 추천이나 직접 작성한 아이디어를 연결하며, 태그로 분류하고 이미지로 내보낼 수 있습니다.

```text
회원가입·로그인 → 프로젝트 생성 → 주제 입력 → 아이디어 확장 → 태그 분류·PNG 내보내기
```

## 현재 구현 범위

마인드맵 편집·검색·접기·변경 기록 복구에 더해 실행 보드, 체크리스트·반복 과제·선행 조건, 토론·답글·알림, 지식 검색·북마크, AI 제안 검토·채택, 개인 초안·템플릿, JSON/Markdown 백업과 휴지통을 제공한다. 멤버 초대·역할 변경·참여 화면도 포함한다.

[BrainNet MCP 도구](tools/brainnet_mcp/README.md)로 미채택 노드를 조회하고, 특정 가지의 채택·미채택 아이디어를 비교해 회의 후보를 정리할 수 있습니다.

### 결정 검토

프로젝트의 **결정 검토**에서 두 가지 흐름을 사용할 수 있습니다. 아이디어 맵의 우클릭 메뉴에서도 노드를 선택할 수 있습니다. 해석 확인과 새 근거에는 활성 노드를 사용합니다.

- **해석 확인**에서 원문 두 개를 고르면 AI가 하나의 상황과 두 행동을 제안합니다. 질문과 선택지를 검토·수정한 뒤 응답을 열 수 있습니다. 소유자·편집자는 자기 응답만 볼 수 있으며, 두 사람 이상이 응답하면 작성자나 소유자가 집계를 공개할 수 있습니다. 회의에서 합의한 행동과 인수 조건은 원문 링크와 함께 보관합니다.
- **보류 아이디어**에 당시 아이디어의 원문과 보류 사유를 기록합니다. 사유가 여러 개라면 한 줄에 하나씩 적습니다. 근거 노드를 지정해 바로 비교하거나, 소유자가 **새 근거 자동 확인**을 켜서 이후 활성화되거나 내용이 변경된 노드를 확인할 수 있습니다. 관련 후보는 최대 네 개입니다. 재검토 카드는 달라진 전제, 남은 확인과 인용문을 보여줍니다. 편집자가 **다시 검토하기**를 눌러 상태를 전환합니다.

AI 검토는 프로젝트의 기존 요청 한도와 대기열을 사용합니다. 수동 확인을 요청하거나 자동 확인을 켜면 관련 원문과 보류 사유가 설정된 AI 제공자에 전달됩니다. 자동 확인은 프로젝트별로 기본 꺼짐입니다. 결정 검토 기록은 프로젝트 DB에 함께 보관되며, 현재 JSON 내보내기의 이식 범위는 기존 작업 공간 항목까지입니다.

## 구성

```text
Next.js / React / Cytoscape
       │
       nginx ── 모든 업무 API ── Spring / Java 25 ── AI provider
         └──── WebSocket ────── Python relay
                                    │
                     PostgreSQL / transactional outbox
```

**WebSocket 전달 외의 백엔드 기능과 DB 마이그레이션은 Spring이 담당한다.** Python에는 업무 HTTP API를 등록하지 않는다. 기존 main과 Workspace 브랜치의 DB는 Spring/Flyway가 데이터를 유지하며 확장한다. 기존 데이터가 있으면 시작 전에 DB 백업을 보관한다.

구현 경계, 이전 방법, 복구 범위와 검증 절차는 [Spring 작업 공간 통합](docs/migration/spring-workspace.md)을 참고한다.

## 실행 방식 선택

Docker와 Docker Compose v2 이상이 필요합니다. 두 앱 구성 모두 프론트 포트 `3000`을 사용하므로 동시에 실행하지 않습니다.

| 구성 | 용도 | 앱 / API | AI 설정 |
| --- | --- | --- | --- |
| `deploy/local-app.compose.yml` | 평소 로컬 사용, production 프론트 빌드, 전용 DB 영속 볼륨 | `3000` / `18000` | 기본 꺼짐, Ollama는 별도 옵션 |
| 루트 `docker-compose.yml` | 개발 서버, 소스 변경 반영, 실제 AI 연결 | `3000` / `8000` | `.env`의 키 사용 |
| `deploy/spring-workspace.compose.yml` | Spring 작업 공간·브라우저·실시간 검증 | `18180` / 같은 주소 | 로컬 모의 provider |

처음 내려받는 경우:

```bash
git clone https://github.com/PHJ2000/BrainNet_V2.git
cd BrainNet_V2
```

### 1. 평소 사용할 로컬 앱

이 구성은 앱과 API를 `127.0.0.1`에만 열고 DB 포트는 호스트에 공개하지 않습니다. 프론트 production 빌드와 각 서비스의 health check를 사용합니다.

**PowerShell 7**에서는 저장소 루트에서 실행합니다.

```powershell
./deploy/start-local.ps1

# 이미지를 다시 빌드하지 않고 시작
./deploy/start-local.ps1 -NoBuild

# 중지: DB 데이터 유지
./deploy/stop-local.ps1
```

**Linux / Bash**에서는 같은 구성을 다음과 같이 실행할 수 있습니다. 비밀값 생성에는 `openssl`이 필요합니다.

```bash
# 최초 한 번만 생성. 기존 .env.local은 덮어쓰지 않습니다.
if [ ! -f .env.local ]; then
  (
    umask 077
    printf 'JWT_SECRET=%s\nBRAINNET_LOCAL_DB_PASSWORD=%s\n' \
      "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > .env.local
  )
fi

docker compose -p brainnet-local --env-file .env.local \
  -f deploy/local-app.compose.yml up --build -d --wait --wait-timeout 180

# 상태 확인
docker compose -p brainnet-local --env-file .env.local \
  -f deploy/local-app.compose.yml ps

# 중지: DB 데이터 유지
docker compose -p brainnet-local --env-file .env.local \
  -f deploy/local-app.compose.yml stop
```

다음 실행에서는 `up` 명령의 `--build`를 생략할 수 있습니다.

- 앱: <http://localhost:3000>
- API: <http://localhost:18000>
- DB 데이터: `brainnet-local_local-db` 볼륨에 보존됩니다.
- `.env.local`은 DB 비밀번호와 JWT 비밀값을 담고 있으므로 볼륨과 함께 보관합니다. Git에는 포함되지 않습니다.

평소 로컬 구성에서는 수동으로 아이디어를 작성합니다. 내 PC의 모델을 사용하려면 [Ollama 실행과 검증 안내](docs/local-ai.md)의 선택 구성을 추가합니다. 외부 API는 아래 개발 구성에서 별도로 설정합니다.

### 2. 개발 및 실제 AI 연결

저장소 루트에서 실행합니다. 아래 환경파일 준비 명령은 Bash 기준이며 기존 `.env`를 보존합니다.

```bash
if [ ! -f .env ]; then
  cp .env.example .env
  JWT_SECRET_VALUE="$(openssl rand -hex 32)"
  sed -i "s/^JWT_SECRET=.*/JWT_SECRET=${JWT_SECRET_VALUE}/" .env
fi
```

기존 `.env`를 사용한다면 `JWT_SECRET`이 설정되어 있는지 확인합니다. 최소 32바이트가 아니면 백엔드가 시작되지 않습니다.

실제 AI 추천을 사용하려면 `.env`를 편집합니다.

```dotenv
OPENAI_API_KEY=본인의_API_키
OPENAI_MODEL=gpt-3.5-turbo
OPENAI_TIMEOUT_SECONDS=30
```

`OPENAI_MODEL`은 저장소 기본값입니다. 연결하는 계정에서 사용할 모델에 맞춰 변경할 수 있습니다. 실제 API 호출에는 사용 요금이 발생할 수 있습니다. 키 없이도 직접 입력과 일반 마인드맵 기능을 사용할 수 있습니다.

```bash
# 빌드 및 실행
docker compose up --build -d

# 상태 및 로그 확인
docker compose ps
docker compose logs --tail=100 spring backend proxy frontend

# 중지 / 재시작
docker compose stop
docker compose start
```

- 앱: <http://localhost:3000>
- API: <http://localhost:8000>
- DB: `localhost:5432`

루트 Compose의 프론트는 `npm run dev`로 실행되며 소스 디렉터리를 연결합니다. 이 구성은 고정된 개발용 DB 계정과 호스트 공개 포트를 사용하고, DB의 명시적 이름 있는 볼륨을 정의하지 않습니다. 지속적인 로컬 데이터 보관에는 앞의 로컬 앱 구성을 사용합니다. `down -v`는 볼륨까지 제거하므로 데이터 보존용 중지 명령으로 사용하지 않습니다.

### 프론트엔드 개별 빌드

Docker 밖에서 프론트만 개발하거나 빌드를 확인하려면 Node.js 20 기준으로 실행합니다. 명령은 루트가 아닌 `frontend` 디렉터리에서 실행합니다.

```bash
cd frontend
npm ci

# 개발 서버: 별도 실행한 백엔드 필요
npm run dev

# production 빌드 및 실행
npm run build
npm start
```

API 기본 주소는 `http://localhost:8000`입니다. 다른 백엔드 주소를 사용한다면 `NEXT_PUBLIC_API_BASE_URL`을 설정합니다. production 빌드에는 이 값이 빌드 시 반영되므로, 주소를 바꾸면 다시 빌드해야 합니다. 예를 들어 로컬 앱의 API에 연결하는 빌드는 다음과 같습니다.

```bash
NEXT_PUBLIC_API_BASE_URL=http://localhost:18000 npm run build
```

## 화면 사용법

1. 앱에서 **회원가입 → 로그인**합니다.
2. **새 프로젝트 만들기** 또는 왼쪽 **새 프로젝트** 버튼으로 이름과 설명을 입력합니다.
3. 왼쪽 **내 프로젝트** 목록에서 만든 프로젝트를 엽니다. 검색창에 이름 일부를 입력하면 대소문자와 검색어 앞뒤 공백을 무시하고 목록을 좁힙니다. 검색창의 **×** 버튼으로 전체 목록을 다시 표시합니다.
4. 가운데 **주제를 입력하세요** 노드를 클릭해 주제를 입력하고 **저장**합니다. 노드 선택 후 편집과 **AI 아이디어 생성**을 각각 실행할 수 있으며, AI 연결이 꺼져 있거나 실패해도 수동으로 노드를 추가할 수 있습니다.
5. 노드를 드래그해서 배치합니다. **전체 보기**로 모든 노드가 보이도록 맞춥니다. 검색·태그 필터·가지 접기는 표시 범위에만 적용됩니다. **이미지 내보내기**는 화면에 표시된 그래프를 PNG로 저장합니다.
6. **파일**에서 프로젝트 전체 또는 고른 가지의 Markdown을 내보내거나 JSON 백업을 만들 수 있습니다. JSON 백업은 새 프로젝트로 복원합니다.
7. **파일 → Markdown 범위**에서 가지를 고르고 **가지 기획서**를 열면 본인의 편집 가능한 초안을 만들 수 있습니다. 활성 노드 원문에 출처 번호를 달고, 정보가 없는 항목은 미정으로 남깁니다. 저장 후 Markdown으로 다운로드하거나 다른 날 다시 열 수 있습니다. 제공자를 설정했다면 보낼 활성 노드 원문을 먼저 확인하고 AI 제안을 별도로 요청할 수 있습니다.

노드 내용과 위치는 API를 통해 저장됩니다. 화면 하단에는 저장·동기화 상태가 표시됩니다. 수정 충돌이 발생했을 때는 최신 상태를 확인하고 보존된 입력을 다시 편집할 수 있습니다.

프로젝트 설정에서 동료를 초대할 수 있습니다. 멤버 관리에서는 소유권을 넘기거나 참여 중인 프로젝트에서 나갈 수 있습니다. **의사결정** 탭에서 태그의 활성 아이디어를 발췌하고, 요약에 투표한 뒤 확정된 원문을 다시 읽을 수 있습니다. 노드의 **이력과 가지 지표 보기**에서는 현재 내용과 이전 버전을 비교하고, 선택한 내용을 새 버전으로 복원할 수 있습니다.

## API 및 개발 문서

모든 REST API는 Spring이 처리한다. `/docs`와 `/openapi.json`은 더 이상 FastAPI 문서로 연결하지 않는다. 보호된 API에는 `Authorization: Bearer <token>`이 필요하다. 로그인은 `application/x-www-form-urlencoded` 형식의 `username`(이메일)과 `password`를 받는다.

| 영역 | 주요 경로 |
| --- | --- |
| 인증 | `POST /auth/register`, `POST /auth/login` |
| 사용자 | `GET /users/me`, `GET /users/me/tag-summaries` |
| 프로젝트 | `/projects`, `/projects/{project_id}` |
| 초대·참여 | `POST /projects/{project_id}/invite?email=...`, `POST /projects/join` (JSON token) |
| 노드 | `/projects/{project_id}/nodes`, `/projects/{project_id}/nodes/{node_id}` |
| 아이디어 실행 과제 | `POST /projects/{p}/nodes/{n}/task`로 기존 연결 과제를 열거나 기본 과제를 생성 |
| 노드 활성화 | `POST /projects/{project_id}/nodes/{node_id}/activate`, `/deactivate` |
| 태그 | `/projects/{project_id}/tags` |
| 태그 요약 | `POST/GET /projects/{project_id}/tags/{tag_id}/summary`, `GET /projects/{project_id}/tags/{tag_id}/summaries` |
| 투표·히스토리 | `/projects/{project_id}/tags/{tag_id}/vote`, `/projects/{project_id}/votes/confirm`, `/projects/{project_id}/history` |
| 노드 내용 이력·복원 | `GET /projects/{p}/nodes/{n}/versions`, `POST /projects/{p}/nodes/{n}/versions/{v}/restore` |
| 활동·지표 | `GET /projects/{p}/activities`, `GET /projects/{p}/metrics`, `GET /projects/{p}/nodes/{n}/metrics` |
| 멤버 관리 | `GET /projects/{p}/members`, `PATCH/DELETE /projects/{p}/members/{user_id}`, `DELETE /projects/{p}/members/me` |
| 실시간 이벤트 | `WS /projects/{project_id}/ws?token=...` |
| 상태 확인 | `GET /health`, `GET /health/events`, `GET /metrics` |

마인드맵에서 확정한 노드의 메뉴에서 **실행 항목으로 만들기**를 선택하면 기존 연결 과제를 열거나 할 일 상태의 과제를 만듭니다. 실행 보드에서 상태와 날짜를 수정하고 **원본 아이디어 보기**로 맵의 해당 노드에 돌아갈 수 있습니다. 연결된 과제를 보존하려면 가지 삭제 전에 각 과제에서 연결을 해제하세요. Markdown은 내보낸 노드의 연결 과제 상태를 표시하고, 작업 공간 JSON은 마감일과 연결 관계를 함께 보존합니다.

노드 생성 재시도에는 같은 `Idempotency-Key`를 사용하고, 수정에는 `expected_version`을 전달합니다. 상세 동작과 오류 응답은 [노드 요청·이벤트 계약](docs/migration/node-request-and-event-contract.md)을 참고합니다.

## 검증

[Spring 작업 공간 검증 절차](docs/migration/spring-workspace.md)와 [CI](.github/workflows/ci.yml)를 기준으로 실행한다. Spring 통합 검사는 실제 PostgreSQL에서 권한·동시 수정·요청 재시도·백업·기존 DB 이전을 검사한다. 브라우저 검사는 전용 계정을 만들고 실제 Spring API에 연결한다. AI는 로컬 모의 provider로 검증하며 실제 외부 API의 품질·요금·장시간 성능 검증을 대신하지 않는다.

과거 `docs/PERFORMANCE_*`, `experiments/*`, canary·FastAPI 롤백 문서는 당시 실험 기록이다. 현재 실행 경로는 Spring으로 고정되어 있고 과거 롤백 설정을 적용하지 않는다.

## 디렉터리

```text
backend/                 WebSocket relay, 과거 Python 업무·Alembic 소스, relay 테스트
frontend/                Next.js 화면, 그래프, 프론트 단위·E2E 테스트
spring/vertical-slice/   Java 25 / Spring REST API 및 계약 검증
deploy/                  로컬 앱·검증 Compose, 실행 스크립트, 라우팅·모니터링
docs/                    설계 결정, 요청·이벤트 계약, 리팩터링·성능 보고서
experiments/             provider·런타임 비교, 부하·연속 검증 및 결과
images/                  소개 다이어그램, ERD
```

## 팀

| 이름 | 담당 |
| --- | --- |
| 김동건 | 팀 리더, 프론트엔드, AI |
| 박재홍 | 백엔드, 아키텍처, FastAPI·PostgreSQL |
| 이승재 | 백엔드·프론트엔드, API, 실행 환경, Next.js·Cytoscape.js |

라이선스: MIT License.

문의: [koreaworldclass@gmail.com](mailto:koreaworldclass@gmail.com) 또는 GitHub Issues.
