# BrainNet MCP 자연어 조회 시연

Codex CLI의 실행 이벤트에서 도구 호출과 응답을 가져왔습니다. 모의 AI 추천과 수동 초안을 넣은 로컬 테스트 프로젝트에서 같은 요청을 두 계정으로 실행했습니다.

**사용자 요청** BrainNet 프로젝트 2의 미채택 노드를 최대 3개 보여줘. 조회된 노드의 내용은 원문 그대로 인용하고, 조회에 실패하면 이유만 한국어로 알려줘. BrainNet MCP 도구만 사용해 줘.

### 프로젝트 소유자

**도구 호출** `list_pending_nodes({"project_id": 2, "limit": 3})`

**도구 결과** `{"total": 3, "nodes": [{"id": 6, "parent_id": 5, "content": "검증용 아이디어"}, {"id": 7, "parent_id": 5, "content": "온보딩 체크리스트"}, {"id": 8, "parent_id": 5, "content": "주간 회고 템플릿"}]}`

**모델 답변**

프로젝트 2의 미채택 노드 세 개를 가져왔사와요.

**노드 6**
> 검증용 아이디어

**노드 7**
> 온보딩 체크리스트

**노드 8**
> 주간 회고 템플릿

### 프로젝트 비회원

**도구 호출** `list_pending_nodes({"project_id": 2, "limit": 3})`

**도구 결과** `[{"type": "text", "text": "Error executing tool list_pending_nodes: Project not found or access denied."}]`

**모델 답변**

프로젝트 2를 찾을 수 없거나 접근 권한이 없어 조회에 실패했사와요.
