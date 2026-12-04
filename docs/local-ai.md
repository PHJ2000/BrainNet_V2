# 로컬 Ollama로 BrainNet 실행

기본 로컬 앱은 모델을 내려받거나 AI API를 호출하지 않는다. Ollama를 쓰려면 `deploy/local-ai.compose.yml`을 추가하고 모델을 직접 받는다. BrainNet의 Spring은 같은 Compose 네트워크의 `ollama:11434/v1/chat/completions`에 연결한다. Ollama 포트는 호스트에 공개하지 않으며 클라우드 모드를 끈다. `ollama-local`은 OpenAI 호환 요청을 위한 고정 문자열이다.

## 시작과 종료

README의 로컬 앱 안내대로 `.env.local`을 준비한다. 저장소 루트에서 실행한다.

```bash
compose=(docker compose -p brainnet-local --env-file .env.local \
  -f deploy/local-app.compose.yml -f deploy/local-ai.compose.yml)

"${compose[@]}" up -d ollama
"${compose[@]}" exec ollama ollama pull qwen3:4b-instruct-2507-q4_K_M
"${compose[@]}" up --build -d --wait --wait-timeout 240

# 애플리케이션과 모델 서비스 중지
"${compose[@]}" stop
```

모델은 별도 Docker 볼륨 `brainnet-local_ollama-models`에 저장된다. PC에 맞춰 `BRAINNET_LOCAL_AI_MODEL`과 `BRAINNET_LOCAL_AI_TIMEOUT_SECONDS`를 로컬 실행 환경에서 바꿀 수 있다. 지정한 모델은 먼저 Ollama에서 받아야 한다. 기본 모델은 약 2.5GB인 Qwen3 4B Instruct 2507 Q4_K_M(Apache 2.0)이다. CPU에서도 실행할 수 있으며 아래 결과는 GPU가 있는 PC의 측정치다. [Ollama OpenAI 호환 API](https://docs.ollama.com/api/openai-compatibility) · [배포 모델](https://ollama.com/library/qwen3:4b-instruct-2507-q4_K_M)

한 번에 모델 한 개와 모델 요청 한 건을 실행하도록 설정한다. 기본 컨텍스트는 4,096토큰이며 Spring은 원문 2,500자 상한, 노드 생성 256토큰 출력 상한, 작업 공간 제안 1,024토큰 출력 상한을 적용한다. 프로젝트의 제안 예산과 입력 한도도 계속 적용한다. 처음 모델을 불러오는 요청에는 기본 45초 제한을 적용한다. **AI 검토**에서는 현재 연결 상태와 설치 여부를 확인할 수 있다. 모델이 없거나 응답이 실패하면 수동 노드 생성은 계속할 수 있다.

## 실제 모델 검증

2026-12-04, RTX 4060 8GiB·i5-13600KF·RAM 61GiB에서 Spring의 노드 생성 API를 호출해 확인했다. Ollama 0.17.7 네이티브 서버를 전용 Docker 브리지로 연결했다. 모델 태그의 digest 접두사는 `0edcdef34593`다. 모델 언로드 뒤 첫 요청을 cold로 측정했고 이후 각 AI 요청과 일반 노드 요청을 별도 테스트 프로젝트에 동시에 보냈다.

| 항목 | 결과 |
| --- | --- |
| 고정 한국어 입력 응답 | 20/20 생성 성공 및 비어 있지 않은 GHOST 노드 |
| 문자 그대로 중복된 결과 | 0건 |
| 출력 길이 | 52~100자, 중앙값 69.5자 |
| 첫 요청 | 26.192초 |
| 이후 19건 warm | p50 721ms, p95 1,178ms |
| 일반 생성만 20건 | p50 9.3ms, p95 14.7ms |
| AI 처리 중 일반 생성 19건 | p50 9.5ms, p95 17.5ms |
| 자원 샘플 | 호스트 GPU 메모리 608→3,788MiB, Ollama 프로세스 최대 RSS 약 1.14GiB, 추론 프로세스 최대 CPU 약 102% |

모든 모델 응답이 형식 검사를 통과했지만, 청각 접근성 입력에서 시각 장애를 언급하고 마감 빵을 저품질로 해석한 응답이 있었다. 대표 문장 대조 결과 제안 내용을 사용자가 검토해야 한다. 표는 한 번의 로컬 측정이며, 별도 모의 제공자 테스트의 장애 검증 수치는 여기에 합산하지 않았다.

같은 모델을 사용해 진행 중인 작업 공간 제안을 취소한 뒤 다음 제안이 완료되는지, 같은 노드 생성 키가 같은 응답을 돌려주는지 확인했다. 동시 AI 클라이언트 2개도 성공했다. 선택 Compose의 컨테이너 간 주소에서도 같은 점검을 다시 수행했다. 기본 꺼짐 상태와 존재하지 않는 모델을 지정한 상태에서는 제안이 저장되지 않았고, 일반 노드는 계속 생성됐다.

### 모의 제공자 오류 검증

메모리 부족 응답, 잘못된 JSON, 빈 결과는 502로, 2초 설정에서 응답 지연은 504로 처리했다. 각 경우 가짜 노드를 저장하지 않았으며 수동 작성은 계속됐다. 같은 키와 입력으로 재시도하면 복구 후 노드 하나만 생성되고, 다음 재시도는 첫 성공 응답을 반환했다.

같은 고정 예제로 측정하려면 검증 전용 앱과 DB를 준비해 아래를 실행한다. 테스트 계정과 프로젝트 두 개를 새로 만든다.

```bash
python3 experiments/local-ai/evaluate.py --port 18000 \
  --model qwen3:4b-instruct-2507-q4_K_M --output /tmp/brainnet-local-ai.json
```
