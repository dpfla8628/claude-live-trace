// 상태 아이콘: 상태마다 이름 · 색 · 그림 글자 하나 + 상태 고르기. 엔진 호출 없는 순수 함수들.
// 0.10.0 부터 움직이는 젤리 슬라임 그림은 뺐다(계속 움직여 눈이 피곤하다는 사용자 요청) — 정적인 칩 한 줄만.
import type { Phase, Sub, TurnStatus } from '../types'

import { agentName } from './describe'

export type SlimeState = 'think' | 'search' | 'read' | 'fix' | 'verify' | 'wait' | 'block' | 'fail' | 'done' | 'rest'

/** 상태마다 이름 · 칩 배경색 · 그림 글자(글자 폭이 고른 그림 문자만 — 변형 선택자가 필요한 🛠 같은 것은 안 씀) */
export const SLIME_SPEC: Record<SlimeState, { label: string; accent: string; icon: string }> = {
  think: { label: '생각 중', accent: '#6ea8fe', icon: '💭' },
  search: { label: '찾는 중', accent: '#ffd43b', icon: '🔍' },
  read: { label: '읽는 중', accent: '#b197fc', icon: '📖' },
  fix: { label: '고치는 중', accent: '#ff922b', icon: '🔧' },
  verify: { label: '검사 중', accent: '#20c997', icon: '🧪' },
  wait: { label: '답을 기다려요', accent: '#4dabf7', icon: '✋' },
  block: { label: '막힘', accent: '#fa5252', icon: '⛔' },
  fail: { label: '실패', accent: '#868e96', icon: '❌' },
  done: { label: '끝남', accent: '#51cf66', icon: '✅' },
  rest: { label: '쉬는 중', accent: '#a5d8ff', icon: '💤' },
}

const BY_PHASE: Record<Phase, SlimeState> = { explore: 'search', guide: 'read', change: 'fix', verify: 'verify' }
const REST_AFTER_MS = 5 * 60_000
const BLOCK_SHOW_MS = 10_000
const MINI_DONE_MS = 30_000

/** 상태(설계서 5절): 가장 최근 작업 · 지금 도는 도구 · 훅이 막은 때 */
export const pickState = (x: {
  task?: { status: TurnStatus; asked?: true; endedAt?: number }
  running?: { tool: string; phase: Phase }
  blockedAt?: number
  now: number
}): SlimeState => {
  const t = x.task
  if (t === undefined || t.status === 'idle') return 'rest'
  if (t.status === 'running') {
    if (x.running?.tool === 'AskUserQuestion') return 'wait'
    if (x.blockedAt !== undefined && x.now - x.blockedAt < BLOCK_SHOW_MS) return 'block'
    return x.running ? BY_PHASE[x.running.phase] : 'think'
  }
  if (t.status === 'answer') {
    if (t.asked === true) return 'wait'
    return t.endedAt !== undefined && x.now - t.endedAt >= REST_AFTER_MS ? 'rest' : 'done'
  }
  return t.status === 'aborted' ? 'block' : 'fail'
}

/** 도우미 상태: 마지막 동작 단계(없으면 생각 중), 끝난 뒤 30초만 끝남, 그 뒤 · 거절은 안 보임 */
export const pickMini = (x: { status: Sub['status']; startedAt: number; ms?: number; phase?: Phase; now: number }): SlimeState | undefined => {
  if (x.status === 'running') return x.phase ? BY_PHASE[x.phase] : 'think'
  if (x.status === 'done' && x.now - (x.startedAt + (x.ms ?? 0)) <= MINI_DONE_MS) return 'done'
  return undefined
}

/** 「탐색 · 찾는 중」: 도우미 종류를 짧게(「… 도우미」 를 떼고) + 상태 */
export const miniLabel = (type: string, state: SlimeState): string => {
  const name = agentName(type).replace(/\s*도우미$/, '') || '도우미'
  return `${name} · ${SLIME_SPEC[state].label}`
}
