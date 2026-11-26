import { describe, expect, test } from 'claude-code/testing'

import { SLIME_SPEC, miniLabel, pickMini, pickState } from './slime'
import type { SlimeState } from './slime'

const STATES = Object.keys(SLIME_SPEC) as SlimeState[]

describe('상태 아이콘', () => {
  test('상태 10가지', async () => {
    expect(STATES).toEqual(['think', 'search', 'read', 'fix', 'verify', 'wait', 'block', 'fail', 'done', 'rest'])
  })

  test('상태마다 서로 다른 그림 글자 하나 + 상태 색(움직이는 그림 대신 한눈에 갈리게)', async () => {
    const icons = STATES.map(s => SLIME_SPEC[s].icon)
    expect(new Set(icons).size).toBe(STATES.length)
    expect([SLIME_SPEC.search.icon, SLIME_SPEC.fix.icon, SLIME_SPEC.wait.icon, SLIME_SPEC.done.icon, SLIME_SPEC.rest.icon]).toEqual([
      '🔍',
      '🔧',
      '✋',
      '✅',
      '💤',
    ])
    for (const s of STATES) expect(SLIME_SPEC[s].accent).toMatch(/^#[0-9a-f]{6}$/)
  })

  test('상태 고르기: 설계서 5절 표 그대로', async () => {
    const now = 1_000_000
    const run = (running?: { tool: string; phase: 'explore' | 'guide' | 'change' | 'verify' }, blockedAt?: number) =>
      pickState({ task: { status: 'running' }, now, ...(running ? { running } : {}), ...(blockedAt !== undefined ? { blockedAt } : {}) })
    expect(pickState({ now })).toBe('rest')
    expect(run({ tool: 'AskUserQuestion', phase: 'explore' })).toBe('wait')
    expect(run({ tool: 'Bash', phase: 'explore' }, now - 9_000)).toBe('block')
    expect(run({ tool: 'Bash', phase: 'explore' }, now - 11_000)).toBe('search')
    expect(run({ tool: 'Read', phase: 'guide' })).toBe('read')
    expect(run({ tool: 'Edit', phase: 'change' })).toBe('fix')
    expect(run({ tool: 'Bash', phase: 'verify' })).toBe('verify')
    expect(run()).toBe('think')
    expect(pickState({ task: { status: 'answer', asked: true, endedAt: now }, now })).toBe('wait')
    expect(pickState({ task: { status: 'answer', endedAt: now - 299_000 }, now })).toBe('done')
    expect(pickState({ task: { status: 'answer', endedAt: now - 300_000 }, now })).toBe('rest')
    expect(pickState({ task: { status: 'aborted' }, now })).toBe('block')
    expect(pickState({ task: { status: 'error' }, now })).toBe('fail')
    expect(pickState({ task: { status: 'refusal' }, now })).toBe('fail')
  })

  test('도우미 상태: 마지막 동작 단계, 동작이 없으면 생각 중, 끝나면 30초만 끝남', async () => {
    const now = 100_000
    expect(pickMini({ status: 'running', startedAt: 0, phase: 'explore', now })).toBe('search')
    expect(pickMini({ status: 'running', startedAt: 0, now })).toBe('think')
    expect(pickMini({ status: 'done', startedAt: 50_000, ms: 21_000, now })).toBe('done')
    expect(pickMini({ status: 'done', startedAt: 50_000, ms: 19_000, now })).toBe(undefined)
    expect(pickMini({ status: 'denied', startedAt: 0, now })).toBe(undefined)
  })

  test('이름표: 도우미 종류 짧게 · 상태', async () => {
    expect(miniLabel('Explore', 'search')).toBe('탐색 · 찾는 중')
    expect(miniLabel('Plan', 'think')).toBe('설계 · 생각 중')
    expect(miniLabel('general-purpose', 'done')).toBe('도우미 · 끝남')
    expect(miniLabel('code-reviewer', 'fix')).toBe('code-reviewer · 고치는 중')
  })
})
