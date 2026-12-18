export type Phase = 'explore' | 'guide' | 'change' | 'verify'
export type CallStatus = 'running' | 'ok' | 'error' | 'denied'
export type Call = {
  id: string
  tool: string
  /** 한국어 동작 이름 */
  label: string
  /** 개수 셀 종류(소스 · 지침 메모 · 위키 · 검색 …), '' = 안 셈 */
  src: string
  /** 펼친 화면에만 흐리게 붙는 대상(파일 이름) */
  target?: string
  phase: Phase
  /** 이 동작이 속한 작업 번호 */
  task: number
  /** 묶음 번호, 0 = 설명 없이 시작 */
  group: number
  agent?: string
  /** 문서 파일(.md · .txt) 수정 */
  isDoc?: boolean
  /** 읽거나 고친 파일의 전체 경로(근거 파일 고르기 · 링크) */
  path?: string
  /** 셸(cat · head · tail · less · sed -n · Get-Content)로 읽은 파일: 작업 폴더 기준 전체 경로(모르면 적힌 그대로) */
  reads?: string[]
  /** 셸(> · >> · tee · Out-File · Set-Content)로 쓴 파일: 고친 파일처럼 근거에서 뺀다 */
  writes?: string[]
  status: CallStatus
  startedAt: number
  ms?: number
}

/** Claude 가 도구 전에 쓴 문장 하나 = 묶음 하나 */
export type Group = { n: number; task: number; title: string; tools: string[]; step?: { n: number; m: number } }

/** file = 읽은 파일(근거 칸에서 Call 로 고름 — 근거 기록에는 쌓지 않음) */
export type EvidenceKind = 'commit' | 'external' | 'guide' | 'skill' | 'file'
/** href = 누르면 여는 곳: 웹 주소 또는 파일 전체 경로(없으면 글만) */
export type Evidence = { kind: EvidenceKind; text: string; task: number; group: number; count: number; href?: string }

/** 카드의 근거 한 줄: 무엇을 봤나(text) + 그 단계에서 Claude 가 쓴 이유 문장(why) */
export type Item = { kind: EvidenceKind; text: string; why?: string; href?: string }

/** 사용자 설정 훅이 끼어든 일: 막음 · 확인을 물음 · 고침 · 지시를 덧붙임, 그리고 규칙 문서(CLAUDE.md 등)를 불러옴 */
export type HookAct = 'block' | 'ask' | 'edit' | 'note' | 'load'
export type HookNote = {
  /** 작업 번호, -1 = 아직 작업이 없을 때(요청 · 세션 시작): 다음 작업이 가져감 */
  task: number
  /** 묶음 번호, 0 = 단계 밖(요청 · 세션 시작 · 끝낼 때) */
  group: number
  act: HookAct
  /** 단계 밖일 때 언제: 요청 · 세션 시작 · 끝낼 */
  at?: string
  text: string
  /** 불러온 규칙 문서의 전체 경로(act 'load'): 이름을 누르면 열고, 같은 이름의 다른 파일과 가른다 */
  path?: string
  count: number
}

export type TurnStatus = 'idle' | 'running' | 'answer' | 'aborted' | 'refusal' | 'error'

/** 사용자 요청 하나 = 작업 하나. 이어서 하는 턴(백그라운드 알림 · 반복 예약)은 같은 작업에 붙는다 */
export type Task = {
  /** 세션 안에서 1부터 */
  id: number
  request: string
  /** 작은 모델이 줄인 한국어 제목(없으면 요청 첫 문장) */
  title?: string
  status: TurnStatus
  startedAt: number
  /** 지금(또는 마지막) 턴이 시작한 때 */
  turnAt: number
  /** 턴들의 걸린 시간 합 */
  ms?: number
  /** 작업 중에 사용자가 더 보낸 요청(엔진이 지금 턴에 넣어 준 것) */
  asks?: string[]
  /** 마지막 턴의 답이 사용자에게 묻는 말로 끝남(→ 「질문했어요 — 답을 기다려요」) */
  asked?: true
  /** 흐름에 보일 보고(아직 안 왔으면 없음) */
  brief?: Brief
  /** 마지막 턴이 끝난 때(5분 지나면 상태 칩이 쉬는 중) */
  endedAt?: number
}

/** 작은 모델이 팀장에게 하듯 줄인 보고: 흐름에 보이는 글은 모두 여기서 나온다 */
export type Brief = {
  /** 이 요청이 속한 큰 일의 이름(같은 목표면 앞 요청과 같은 글자) */
  job?: string
  /** 맡은 일(사용자가 시킨 것) */
  title: string
  /** 방금 한 일을 고치거나 잇는 요청: 흐름에서 앞 줄에 합친다 */
  more?: true
  /** 왜 하는 일인지 */
  goal?: string
  done: string[]
  now?: string
  next: string[]
  result?: string
  /** 사용자가 골라 주거나 해 줘야 이어지는 것 */
  need?: string
}

export type Sub = {
  key: string
  id?: string
  task: number
  type: string
  description: string
  status: 'running' | 'done' | 'denied'
  startedAt: number
  ms?: number
}

/** 이 컴퓨터의 여유. 모든 세션이 ~/.claude/live-trace/host.json 하나를 같이 읽고 씀 */
export type Host = {
  at: number
  diskGB: number
  memPct: number
  memFreeMB: number
  /** 마지막으로 정리를 시작한 때(모든 세션 공통 — 30분 안엔 자동 정리를 다시 안 함) */
  cleanAt?: number
}
/** 이 세션에서 한 디스크 정리. afterGB 가 없으면 도는 중 */
export type Cleanup = { at: number; beforeGB: number; afterGB?: number; auto: boolean }

/** 백그라운드 셸 · 감시 · 예약 */
export type Bg = { id: string; label: string; task: number }

/** 끝난 작업 하나의 설명: 상황 → 스킬 → 지침 → 근거 → 한 일 → 검증 */
export type Story = {
  task: number
  at: number
  /** 작업 폴더 이름 */
  where?: string
  request: string
  title?: string
  /** 보고의 결과 한 줄 */
  result?: string
  /** 작업 중에 더 받은 요청 */
  asks?: string[]
  status: TurnStatus
  skills: Item[]
  guides: Item[]
  basis: Item[]
  /** 훅이 끼어든 일 */
  hooks: HookNote[]
  steps: string[]
  checks: string[]
  unverified: boolean
  /** 확인한 것을 종류별 개수로(파일 이름은 나열하지 않음): 「소스 5개」 하나씩 */
  sources: string[]
  /** sources 를 쉼표로 이은 글(기록 파일용) */
  explored: string
  ms?: number
}

declare module 'claude-code' {
  interface PluginState {
    'live-trace': {
      calls: Shaped<Call[]>
      tasks: Shaped<Task[]>
      subs: Shaped<Sub[]>
      groups: Shaped<Group[]>
      evidence: Shaped<Evidence[]>
      bg: Shaped<Bg[]>
      stories: Shaped<Story[]>
      /** 사람이 펼친 것: 시킨 일 = 작업 번호, 큰 일 = 그 첫 작업 번호의 음수, 0 = 이전 일 모두 */
      opened: Shaped<number[]>
      /** 훅이 끼어든 일 */
      notes: Shaped<HookNote[]>
      /** 디스크 · 메모리 여유(마지막으로 읽은 값) */
      host: Shaped<Host>
      /** 메모리 사용률 최근 12번(20초마다 → 약 4분) */
      hostHist: Shaped<number[]>
      /** 이 세션에서 한 디스크 정리 */
      cleans: Shaped<Cleanup[]>
    }
  }
}
