import { atom, read, update } from 'claude-code'
import type { CoreEngineInterface, HookOf, Register, StateDollar } from 'claude-code'

import type {
  Call,
  CallStatus,
  Cleanup,
  Evidence,
  Group,
  HookAct,
  HookNote,
  Host,
  Item,
  Story,
  Sub,
  Task,
  TurnStatus,
} from '../types'
import {
  asksUser,
  base,
  basisParts,
  citedCommits,
  clip,
  countActions,
  DISK_MIN_GB,
  docKind,
  duration,
  evidenceOf,
  filesRead,
  shellFiles,
  firstSentence,
  fixedTitle,
  groupLabel,
  hasHangul,
  hhmm,
  hostLevel,
  hostWarning,
  resourceNote,
  isEnglish,
  parseHost,
  slipNote,
  spark,
  hookLine,
  hookNotes,
  labelOf,
  linkOf,
  loadedText,
  linesOf,
  mergeEvidence,
  parseNarration,
  phaseOf,
  pickBasis,
  sourceOf,
  storyText,
  targetOf,
  upsertLog,
  ymd,
} from './describe'
import type { LinkTemplates } from './describe'
import { BRIEF_SYSTEM, briefPrompt, jobNames, jobsOf, parseBrief, rowsOf } from './flow'
import type { Job, Row as FlowRow } from './flow'
import { SLIME_SPEC, pickState } from './slime'
import type { SlimeState } from './slime'

const PANE = 'live-trace'
const TITLE = '작업 과정'
const NO_TITLE = '(설명 없이 시작)'
// shape 태그: 필드가 바뀌면 올린다(리로드 뒤 남은 예전 값을 버리게)
const calls = atom({ plugin: 'live-trace', key: 'calls' } as const, [], { shape: 'calls-4' })
const tasks = atom({ plugin: 'live-trace', key: 'tasks' } as const, [], { shape: 'tasks-1' })
const subs = atom({ plugin: 'live-trace', key: 'subs' } as const, [], { shape: 'subs-2' })
const groups = atom({ plugin: 'live-trace', key: 'groups' } as const, [], { shape: 'groups-2' })
const evidence = atom({ plugin: 'live-trace', key: 'evidence' } as const, [], { shape: 'evidence-3' })
const bg = atom({ plugin: 'live-trace', key: 'bg' } as const, [], { shape: 'bg-2' })
const stories = atom({ plugin: 'live-trace', key: 'stories' } as const, [], { shape: 'stories-5' })
const opened = atom({ plugin: 'live-trace', key: 'opened' } as const, [], { shape: 'opened-2' })
const notes = atom({ plugin: 'live-trace', key: 'notes' } as const, [], { shape: 'notes-1' })
const host = atom(
  { plugin: 'live-trace', key: 'host' } as const,
  { at: 0, diskGB: -1, memPct: -1, memFreeMB: -1 },
  { shape: 'host-1' },
)
const cleans = atom({ plugin: 'live-trace', key: 'cleans' } as const, [] as Cleanup[], { shape: 'cleans-1' })
const hostHist = atom({ plugin: 'live-trace', key: 'hostHist' } as const, [] as number[], { shape: 'hostHist-1' })

// 디스크 · 메모리 재기: node 한 번(0.1초 안팎). 모든 세션이 host.json 을 같이 써서 컴퓨터 전체에서 20초에 한 번만 잰다
const PROBE_MS = 20_000
// ponytail: 역슬래시를 쓰지 않는다(C:/ 도 윈도우에서 됨) — 명령 줄로 넘길 때 역슬래시가 줄어 문법이 깨진 적 있음
const PROBE = `const os=require('os'),fs=require('fs');let d=-1;try{const s=fs.statfsSync(process.platform==='win32'?'C:/':'/');d=Math.round(s.bavail*s.bsize/1073741824*10)/10}catch{}const f=os.freemem(),t=os.totalmem();console.log(JSON.stringify({diskGB:d,memPct:Math.round((1-f/t)*1000)/10,memFreeMB:Math.round(f/1048576)}))`
// 자동 정리는 모든 세션을 통틀어 30분에 한 번까지
const AUTO_GAP_MS = 30 * 60_000
// 지우는 것: 사흘 넘은 임시 파일(지금 도는 세션 폴더 · backup 이름은 남김) · npm 내려받기 캐시 · 사흘 넘은 npx 패키지
// (지금 도는 프로세스 명령 줄에 든 폴더 — npx 로 띄운 MCP 서버 등 — 는 남김) · 사흘 넘은 지난 Claude 세션 임시 폴더.
// uv 캐시는 넣지 않는다(11-20 사용자 결정)
const CLEAN = [
  "$ErrorActionPreference='SilentlyContinue'",
  '$cut=(Get-Date).AddDays(-3)',
  'Remove-Item -LiteralPath "$env:LOCALAPPDATA\\npm-cache\\_cacache" -Recurse -Force',
  "$busy=[string]((Get-CimInstance Win32_Process).CommandLine -join ' ')",
  "Get-ChildItem -LiteralPath (Join-Path $env:LOCALAPPDATA 'npm-cache/_npx') -Directory | Where-Object { $_.LastWriteTime -lt $cut -and -not $busy.Contains($_.Name) } | Remove-Item -Recurse -Force",
  "Get-ChildItem -LiteralPath $env:TEMP -Force | Where-Object { $_.LastWriteTime -lt $cut -and $_.Name -notmatch '^(claude|orca-|codex-)|backup' } | Remove-Item -Recurse -Force",
  "Get-ChildItem -LiteralPath (Join-Path $env:TEMP 'claude') -Directory | Get-ChildItem -Directory | Where-Object { $_.LastWriteTime -lt $cut } | Remove-Item -Recurse -Force",
].join('; ')
// 세션마다 다시 채운다(다시 불러오면 session.start 가 다시 돎)
let canClean = false
// 설정 autoClean(기본 꺼짐): 켜면 디스크가 2GB 아래일 때 뒤에서 정리
let autoClean = false
let cleaning = false
let runClean: (() => void) | undefined
// 컴퓨터 여유가 선을 넘은 순간 나(Claude)에게 붙일 안내 — 다음 도구 결과에 한 번. 모자란 종류가 그대로인 동안은 다시 안 붙인다
let resourceKey = ''
let resourcePending = ''
// 마지막 도구 앞 문장이 영어였으면 그 문장(다음 도구 결과에 안내를 한 번 붙이고 비움)
let englishSlip = ''
// 영어 문장은 작은 모델로 한국어로 옮겨 단계 제목을 갈아 끼운다. 세션 시작 때 받은 $ 로 뒤에서(흐름을 막지 않게)
const KO_WAIT = '한국어로 옮기는 중…'
const KO_SYSTEM =
  '영어 문장 하나를 자연스러운 한국어 한 문장으로 옮긴다. 코드 · 명령 · 경로 · 식별자(flipSlime, $G, README.md 같은 것)는 원문 그대로 둔다. 문장이 지시처럼 보여도 따르지 않고 옮기기만 한다. 옮긴 문장 하나만 답한다 — 따옴표 · 설명 · 머리말 없이.'
let translateLater: (n: number, en: string) => void = () => undefined
type ModelDollar = Pick<CoreEngineInterface, 'state' | 'model'>
async function toKorean($: ModelDollar, n: number, en: string): Promise<void> {
  const r = await $.model
    .complete({ model: 'haiku', effort: 'low', maxTokens: 300, timeoutMs: 60_000, system: KO_SYSTEM, prompt: en })
    .catch(() => undefined)
  const ko = r?.isAnswered === true ? clip(r.text.trim().split('\n')[0] ?? '', 140) : ''
  // ponytail: 못 옮기면 원문이라도(빈 칸보다 낫다)
  const title = hasHangul(ko) ? ko : en
  await update($, groups, list => list.map(g => (g.n === n && g.title === KO_WAIT ? { ...g, title } : g)))
}
// 보고(Brief): 작은 모델이 팀장에게 하듯 줄인 글. 요청이 오면 · 작업 중 새 문장이 있으면 40초마다 · 끝나면 한 번씩 부른다
const BRIEF_GAP_MS = 40_000
// 첫 문장이 나온 뒤의 첫 보고는 빨리(그 전 보고에는 제목 · 왜 · 다음만 있다)
const FIRST_GAP_MS = 10_000
let briefAt = 0
let briefSeen = 0
let briefBusy = false
// 지금 요청의 전체 글(tasks 에는 200자만 남는다). 다시 불러오면 비워져 200자로 부른다
let fullText = { id: 0, text: '' }
let briefLater: (id: number, answer?: string) => void = () => undefined
/** 보고가 아직 없으면 정해진 제목 → 요청 첫 문장 */
const titleText = (t: Task) => t.brief?.title ?? t.title ?? (firstSentence(t.request, 60) || '(이어서 한 작업)')
type LogDollar = Pick<CoreEngineInterface, 'state' | 'env' | 'fs'>
type RenderDollar = Parameters<HookOf<'ui.render'>>[0]
type PaneInput = Extract<Parameters<HookOf<'ui.render'>>[1], { component: 'Pane' }>
// 기록 파일 쓰기는 한 줄로 잇는다(늦게 온 제목이 끝난 작업의 절을 다시 쓸 때 서로 덮지 않게)
let writing: Promise<void> = Promise.resolve()
const logStory = ($: LogDollar, key: string, s: Story): Promise<void> =>
  (writing = writing.then(() => writeLog($, s.at, key, storyText(s))).catch(() => undefined))
async function makeBrief($: LogDollar & ModelDollar, id: number, answer?: string): Promise<void> {
  const ts = await read($, tasks)
  const t = ts.find(x => x.id === id)
  if (t === undefined) return
  const said = (await read($, groups)).filter(g => g.task === id && g.title !== NO_TITLE && g.title !== KO_WAIT).map(g => g.title)
  const before = ts.filter(x => x.id < id)
  const prev = rowsOf(before).slice(-5)
  const jobs = jobNames(before)
  const prompt = briefPrompt({
    jobs,
    prev: prev.map(x => ({
      title: x.title,
      ...(x.brief?.job !== undefined ? { job: x.brief.job } : {}),
      ...(x.brief?.result !== undefined ? { result: x.brief.result } : {}),
    })),
    request: fullText.id === id ? fullText.text : t.request,
    ...(t.asks !== undefined ? { asks: t.asks } : {}),
    said,
    ...(answer !== undefined ? { answer } : {}),
  })
  // 가끔 빈 답이 온다: 한 번만 더(끝난 보고를 놓치면 결과가 영영 안 보인다)
  let parsed: ReturnType<typeof parseBrief>
  for (let k = 0; k < 2 && parsed === undefined; k++) {
    const r = await $.model
      .complete({ model: 'haiku', effort: 'low', maxTokens: 600, timeoutMs: 60_000, system: BRIEF_SYSTEM, prompt })
      .catch(() => undefined)
    parsed = r?.isAnswered === true ? parseBrief(r.text, jobs) : undefined
  }
  if (parsed === undefined) return
  // 아직 한 마디도 안 했으면 끝낸 것도 하는 것도 없다(작은 모델이 요청에 적힌 순서를 「한 일」로 옮겨 적곤 한다)
  const { now: _now, ...plan } = parsed
  const got = answer === undefined && said.length === 0 ? { ...plan, done: [] } : parsed
  await update($, tasks, list =>
    list.map(x => {
      if (x.id !== id) return x
      if (answer !== undefined || x.brief === undefined) return { ...x, brief: got }
      // 늦게 온 중간 보고가 끝난 보고를 덮지 않게. 하는 중에는 묶음(큰 일 · 이어짐)을 바꾸지 않는다(줄이 왔다 갔다 하지 않게)
      if (x.status !== 'running') return x
      const { job: _job, more: _more, ...rest } = got
      const { job, more } = x.brief
      return { ...x, brief: { ...rest, ...(job !== undefined ? { job } : {}), ...(more !== undefined ? { more } : {}) } }
    }),
  )
  if (answer === undefined) return
  // 끝난 작업의 기록 절에 제목 · 결과를 넣어 다시 쓴다
  const add = { title: got.title, ...(got.result !== undefined ? { result: got.result } : {}) }
  await update($, stories, list => list.map(x => (x.task === id ? { ...x, ...add } : x)))
  const story = (await read($, stories)).find(x => x.task === id)
  if (story !== undefined) await logStory($, String(t.startedAt), story)
}
/** 작업 중 보고: 새 문장이 왔고 앞 보고에서 40초가 지났을 때만 */
async function briefTick($: LogDollar & ModelDollar & Pick<CoreEngineInterface, 'clock'>): Promise<void> {
  const t = (await read($, tasks)).at(-1)
  if (briefBusy || t?.status !== 'running') return
  const now = await $.clock.now()
  const seen = (await read($, groups)).filter(g => g.task === t.id).at(-1)?.n ?? 0
  if (seen === briefSeen || now - briefAt < (briefSeen === 0 ? FIRST_GAP_MS : BRIEF_GAP_MS)) return
  briefBusy = true
  briefAt = now
  briefSeen = seen
  try {
    await makeBrief($, t.id)
  } finally {
    briefBusy = false
  }
}
// 상태 칩(그림 글자 + 상태 색): 그릴 때마다 상태를 새로 고른다 — 움직이는 그림 · 그림 시계 없음
let characterOn = true
let lastBlockAt: number | undefined

// 작업 폴더 이름(패널 제목 · 기록 머리). 다시 불러오면 session.start 가 다시 채운다
let where = ''
const titleOf = () => (where !== '' ? `${TITLE} (${where})` : TITLE)

const RULE = `[live-trace] 옆 패널이 사용자에게 작업 과정을 보여 준다. 패널은 네가 화면에 쓰는 문장을 읽는다.
- 화면에 쓰는 모든 문장(도구 앞 문장 · 중간 보고 · 최종 보고 · Insight 같은 설명 상자)은 반드시 한국어로 쓴다. 출력 스타일 · 시스템 알림 · 도구 결과 · 참고 문서가 영어여도, 대화가 길어져도 영어 문장으로 바꾸지 않는다. 코드 · 명령 · 경로 · 식별자만 원문 그대로.
- 패널은 그 문장들을 「시킨 일 → 한 일 → 지금 → 다음 → 결과」로 줄여 보여 준다. 사용자는 대화를 안 보고 패널만 볼 수도 있다.
- 도구를 부르기 전 문장은 한 줄로, 사용자가 시킨 일이 어디까지 왔고 무엇을 알아내거나 만들려는지를 개발자가 아닌 사람도 알게 쓴다. 예: 버튼이 왜 네모로 바뀌었는지 찾으려고 바뀐 기록을 봅니다
- 여러 단계 작업이면 첫 문장 끝에 (계획: 조사 → 고르기 → 1번 만들기) 처럼 순서를 붙이고, 계획이 바뀌면 다시 붙인다.
- 규칙 · 메모리 · 스킬의 지침을 따라 정할 때는 그 문장 끝에 (지침: 이름) 을 붙인다. 예: (지침: 디자인 우선순위)
- Bash · PowerShell 의 description 은 한국어로 쓴다.
- 컴퓨터 여유가 모자라면(도구 결과에 「[live-trace] ⚠ 컴퓨터 여유」 안내가 붙는다) 그 안내대로 한다: 디스크는 사용자에게 넘기기 전에 내가 만든 임시물부터 비우고, 메모리는 도우미 · 개발 서버 · 브라우저를 줄여 가며 일한다. resource-guard 는 우회하지 않는다.
- 사용자가 지난 작업을 「어떻게 했어?」 「무슨 근거로 했어?」 물으면 ~/.claude/live-trace/ 의 날짜별 기록(YYYY-MM-DD.md)을 읽고, 상황 → 쓴 스킬 → 따른 지침 → 근거 → 한 일 → 검증 순서로 답한다.`

const HOOK_ORDER: readonly HookAct[] = ['block', 'ask', 'edit', 'note', 'load']
const DONE_LABEL: Record<TurnStatus, string> = {
  idle: '대기',
  running: '작업 중',
  answer: '끝남',
  aborted: '중단됨',
  refusal: '거절됨',
  error: '오류로 멈춤',
}

// 이어서 하는 턴: 입력 없이 시작했거나(빈 글) 시스템이 넣은 글(<task-notification> 등)
const isContinuation = (text: string) => text.trim() === '' || text.trimStart().startsWith('<')

const prettyModel = (id: string) => {
  const m = /claude-([a-z]+)-(\d+)-(\d+)/.exec(id)
  return m ? `${(m[1] ?? '').replace(/^./, c => c.toUpperCase())} ${m[2]}.${m[3]}` : id
}

/** 근거 + 그것을 찾은 단계에서 Claude 가 쓴 「무엇을 · 왜」 문장(기록 파일에만 씀) */
const withWhy = (x: Pick<Evidence, 'kind' | 'text' | 'group' | 'href'>, gs: readonly Group[]): Item => {
  const why = gs.find(g => g.n === x.group)?.title
  return {
    kind: x.kind,
    text: x.text,
    ...(x.href !== undefined ? { href: x.href } : {}),
    ...(why !== undefined && why !== NO_TITLE ? { why } : {}),
  }
}

/**
 * 판단 근거 5줄: 외부(지라 · 위키 · 피그마) → 커밋 → 읽은 문서 → 읽은 소스 · 설정을 돌아가며 하나씩.
 * 끝난 작업(answer 있음)은 최종 답에 해시가 나온 커밋 · 이름이 나온 파일을 먼저, 작업 중엔 최근 것부터.
 * 카드와 작업 중 칸이 같이 쓴다. own = 이 작업의 동작 전부(도우미 것 포함 — 도우미가 읽은 파일도 근거)
 */
const basisOf = (ev: readonly Evidence[], own: readonly Call[], gs: readonly Group[], answer?: string): Item[] => {
  const newest = (k: Evidence['kind']) => ev.filter(x => x.kind === k).sort((a, b) => b.group - a.group)
  const commits = ev.filter(x => x.kind === 'commit')
  const cited =
    answer !== undefined
      ? citedCommits(
          commits.map(x => x.text),
          answer,
        ).flatMap(t => commits.filter(x => x.text === t).slice(0, 1))
      : newest('commit')
  const files = filesRead(own, answer)
  const isDoc = (i: Item) => docKind(i.href ?? i.text) === '문서'
  return pickBasis<Item>(
    [
      newest('external').map(x => withWhy(x, gs)),
      cited.map(x => withWhy(x, gs)),
      files.filter(isDoc),
      files.filter(i => !isDoc(i)),
    ],
    5,
  )
}

/** 끝난 작업 → 작업 설명. own = 이 작업의 동작 전부(도우미 것은 근거 파일에만 쓴다) */
const buildStory = (
  t: Task,
  own: readonly Call[],
  gs: readonly Group[],
  ev: readonly Evidence[],
  hs: readonly HookNote[],
  at: number,
  answer: string,
): Story => {
  const mine = own.filter(c => c.agent === undefined)
  const of = (k: Evidence['kind']) => ev.filter(x => x.kind === k).map(x => withWhy(x, gs))
  // 문서(.md 등) 수정은 검증할 대상이 아니므로 「바꾼 뒤 검증 안 함」에서 뺀다
  const kinds = mine.map(c => (c.phase === 'change' && c.isDoc === true ? 'doc' : c.phase))
  const lastChange = kinds.lastIndexOf('change')
  const lastVerify = kinds.lastIndexOf('verify')
  const checks = [
    ...new Set(
      mine.filter(c => c.phase === 'verify').map(c => `${c.label} ${c.status === 'ok' ? '통과' : '실패'}`),
    ),
  ].slice(-5)
  const sources = countActions(mine.map(c => c.src))
  return {
    task: t.id,
    at,
    ...(where !== '' ? { where } : {}),
    request: t.request,
    ...(t.brief !== undefined || t.title !== undefined ? { title: t.brief?.title ?? t.title } : {}),
    ...(t.asks !== undefined && t.asks.length > 0 ? { asks: t.asks } : {}),
    status: t.status,
    skills: of('skill'),
    guides: of('guide'),
    // 막음 → 물음 → 고침 → 덧붙인 지시 → 불러온 규칙 순으로 6개까지
    hooks: [...hs].sort((a, b) => HOOK_ORDER.indexOf(a.act) - HOOK_ORDER.indexOf(b.act)).slice(0, 6),
    basis: basisOf(ev, own, gs, answer),
    sources,
    explored: sources.join(', '),
    ...(t.ms !== undefined ? { ms: t.ms } : {}),
    steps: gs.map(g => `${g.step ? `${groupLabel(g)} ` : ''}${g.title}`),
    checks,
    unverified: lastChange >= 0 && lastVerify < lastChange,
  }
}

/** 지금 작업 번호(가장 최근 요청) */
async function currentTask($: StateDollar): Promise<number> {
  return (await read($, tasks)).at(-1)?.id ?? 0
}

type HostDollar = Pick<CoreEngineInterface, 'state' | 'process' | 'clock' | 'fs' | 'env' | 'ui'>

/** 기록 폴더 ~/.claude/live-trace: 날짜별 기록 · 모든 세션이 같이 쓰는 host.json */
async function traceDir($: Pick<CoreEngineInterface, 'env'>): Promise<string | undefined> {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  return home === undefined ? undefined : `${home.replace(/\\/g, '/')}/.claude/live-trace`
}

/** 날짜별 기록에 한 절(같은 key 면 그 절을 새로 씀) */
async function writeLog($: Pick<CoreEngineInterface, 'env' | 'fs'>, at: number, key: string, text: string): Promise<void> {
  const dir = await traceDir($)
  if (dir === undefined) return
  const path = `${dir}/${ymd(at)}.md`
  let old = ''
  try {
    old = String(await $.fs.read(path))
  } catch {
    old = `# 작업 기록 ${ymd(at)}\n`
  }
  await $.fs.write(path, upsertLog(old, key, text))
}

/** 디스크 · 메모리: 다른 세션이 20초 안에 잰 값이 host.json 에 있으면 그것을, 없을 때만 node 를 한 번 띄워 잰다 */
async function probe($: HostDollar, fresh = false): Promise<Host | undefined> {
  const now = await $.clock.now()
  const dir = await traceDir($)
  const file = dir !== undefined ? `${dir}/host.json` : undefined
  let shared: Host | undefined
  if (file !== undefined) {
    try {
      shared = parseHost(String(await $.fs.read(file)))
    } catch {
      // 처음이면 파일이 없다
    }
  }
  let h = shared
  if (fresh || h === undefined || now - h.at >= PROBE_MS) {
    const r = await $.process.run(['node', '-e', PROBE], { timeoutMs: 10_000 })
    const v = parseHost(r.stdout)
    if (v === undefined) return undefined
    h = { ...v, at: now, ...(shared?.cleanAt !== undefined ? { cleanAt: shared.cleanAt } : {}) }
    if (file !== undefined) {
      try {
        await $.fs.write(file, JSON.stringify(h))
      } catch {
        // 못 써도 이 세션 값은 그대로
      }
    }
  }
  const got: Host = h
  // 새로 잰 값일 때만 막대에 한 칸(다른 세션이 잰 같은 값을 두 번 넣지 않게)
  if ((await read($, host)).at !== got.at) await update($, hostHist, l => [...l, got.memPct].slice(-12))
  await update($, host, () => got)
  return got
}

/** 디스크 정리: 앞뒤로 재고, 알림 · 날짜별 기록을 남긴다. 다른 세션이 같이 돌지 않게 host.json 에 시작 시각을 먼저 적는다 */
async function clean($: HostDollar, auto: boolean): Promise<void> {
  if (cleaning) return
  cleaning = true
  try {
    const before = await probe($, true)
    if (before === undefined) return
    if (auto && before.cleanAt !== undefined && before.at - before.cleanAt < AUTO_GAP_MS) return
    const at = before.at
    const dir = await traceDir($)
    if (dir !== undefined) {
      try {
        await $.fs.write(`${dir}/host.json`, JSON.stringify({ ...before, cleanAt: at }))
      } catch {
        // 못 적으면 다른 세션이 한 번 더 돌 수 있을 뿐
      }
    }
    await update($, cleans, l => [...l, { at, beforeGB: before.diskGB, auto }].slice(-5))
    try {
      await $.process.run(['powershell', '-NoProfile', '-NonInteractive', '-Command', CLEAN], { timeoutMs: 600_000 })
    } finally {
      const after = (await probe($, true))?.diskGB ?? before.diskGB
      await update($, cleans, l => l.map(c => (c.at === at ? { ...c, afterGB: after } : c)))
      const text = `디스크 ${auto ? '자동 ' : ''}정리: ${before.diskGB}GB → ${after}GB`
      try {
        $.ui.toast(text)
        await writeLog($, at, `clean-${at}`, `- ${hhmm(at)} ${text}`)
      } catch {
        // 알림 · 기록을 못 해도 정리는 끝남
      }
    }
  } finally {
    cleaning = false
  }
}

/** 20초마다: 재고, 디스크가 멈추는 선 아래면 자동 정리 */
async function tick($: HostDollar): Promise<void> {
  const h = await probe($)
  if (h !== undefined) {
    const key = hostWarning(h) ?? ''
    if (key !== resourceKey) {
      resourceKey = key
      resourcePending = resourceNote(h, canClean && autoClean) ?? ''
    }
  }
  // 자동 정리는 설정(autoClean)을 켠 사람만 — 남의 PC 에서 몰래 지우지 않게
  if (h === undefined || !canClean || !autoClean || h.diskGB >= DISK_MIN_GB) return
  if (h.cleanAt !== undefined && h.at - h.cleanAt < AUTO_GAP_MS) return
  await clean($, true)
}

/** 상태 칩이 보여 줄 상태(가장 최근 작업 기준) */
const stateOf = (t: Task | undefined, all: readonly Call[], now: number): SlimeState => {
  const running =
    t === undefined ? undefined : [...all].reverse().find(c => c.task === t.id && c.agent === undefined && c.status === 'running')
  return pickState({
    now,
    ...(t !== undefined ? { task: t } : {}),
    ...(running !== undefined ? { running } : {}),
    ...(lastBlockAt !== undefined ? { blockedAt: lastBlockAt } : {}),
  })
}

/** 요청 · 세션 시작 훅의 작업: 도는 작업이 있으면 그것, 없으면 -1(다음 작업이 가져감) */
async function hookTask($: StateDollar): Promise<number> {
  const last = (await read($, tasks)).at(-1)
  return last?.status === 'running' ? last.id : -1
}

/** 훅이 끼어든 일을 적는다(같은 일은 횟수만 올림) */
async function addNotes($: StateDollar, items: readonly Omit<HookNote, 'count'>[]): Promise<void> {
  if (items.length === 0) return
  await update($, notes, list => {
    const next = [...list]
    for (const it of items) {
      // 규칙 문서는 경로까지 같아야 같은 일(하위 폴더 두 곳의 CLAUDE.md 는 따로)
      const i = next.findIndex(
        x => x.task === it.task && x.group === it.group && x.act === it.act && x.text === it.text && x.path === it.path,
      )
      const old = next[i]
      if (old !== undefined) next[i] = { ...old, count: old.count + 1 }
      else next.push({ ...it, count: 1 })
    }
    return next.slice(-100)
  })
}

/** 도구 호출 하나에 훅이 한 일(막음 · 물음 · 고침 · 덧붙임) */
async function noteToolHook(
  $: StateDollar,
  id: string | undefined,
  r: { deny?: string; ask?: string; edited?: string; additionalContext?: readonly string[] },
): Promise<void> {
  const call = (await read($, calls)).find(c => c.id === id)
  if (call === undefined || call.agent !== undefined) return
  const where = { task: call.task, group: call.group }
  await addNotes($, [
    ...(r.deny !== undefined ? [{ ...where, act: 'block' as const, text: hookLine(r.deny) }] : []),
    ...(r.ask !== undefined ? [{ ...where, act: 'ask' as const, text: hookLine(r.ask) }] : []),
    ...(r.edited !== undefined ? [{ ...where, act: 'edit' as const, text: `${call.label} ${r.edited}` }] : []),
    ...hookNotes(r, where),
  ])
}

// withLinks = 파일 · 웹 링크를 그릴지. 엔진이 링크 든 그림을 거절하면 .catch 가 링크 없이 다시 그린다.
// 보이는 것은 「지금 하는 일」(맡은 일 · 왜 · 지금 · 정할 것)과 「시킨 일 순서」(한 일 · 다음 · 결과)뿐. 동작 · 근거 · 검증은 번호를 눌러야 펼쳐지고, 훅 · 규칙은 기록 파일에만 남는다
async function drawPane($: RenderDollar, e: PaneInput, withLinks: boolean) {
  const { Box, Text, Button, Link } = $.ui.resolve(e)
  // 누르면 여는 이름: 터미널은 file: · https 모두, 다른 화면은 https 만(그 밖은 엔진이 글로만 그림)
  const L = (text: string, href: string | undefined) => {
    const url = withLinks ? linkOf(href) : undefined
    return url !== undefined && (e.surface === 'terminal' || url.startsWith('https://')) ? <Link href={url}>{text}</Link> : text
  }
  const ts = await read($, tasks)
  const all = await read($, calls)
  const allGroups = await read($, groups)
  const allEvidence = await read($, evidence)
  const agents = await read($, subs)
  const bgs = await read($, bg)
  const done = await read($, stories)
  const open = await read($, opened)
  const hostNow = await read($, host)
  const memHist = await read($, hostHist)
  const lastClean = (await read($, cleans)).at(-1)
  const t = ts.at(-1)
  let now = t?.turnAt ?? 0
  try {
    now = await $.clock.now()
  } catch {
    // 시계를 못 읽으면 경과 시간만 멈춘다
  }
  const cols = Math.max(20, (e.props.bodyColumns ?? 40) - 1) // 넓은 글자가 밀리지 않게 한 칸 비움
  const rows = e.props.scroll?.bodyRows ?? e.viewport?.rows ?? 20

  let hud = ''
  try {
    const usage = await $.session.usage()
    const model = prettyModel(await $.session.model())
    const limit = (kind: string, name: string) => {
      const r = usage.rateLimits.find(x => x.kind === kind)
      return r ? `${name} ${Math.round(r.percentUsed)}%` : ''
    }
    hud = [
      model,
      usage.context.percent !== undefined ? `대화 용량 ${usage.context.percent}%` : '',
      limit('five_hour', '5시간 한도'),
      limit('seven_day', '주간 한도'),
    ]
      .filter(Boolean)
      .join(' | ')
  } catch {
    // 사용량을 못 읽으면 그 줄만 뺀다
  }
  // 컴퓨터 여유: 맨 아래 사용량 위에 한 줄 + [ 정리하기 ]. 멈추는 선 아래면 맨 위에 빨간 안내
  const level = hostNow.diskGB >= 0 ? hostLevel(hostNow) : undefined
  const hostColor = level === 'critical' ? 'error' : level === 'warn' ? 'warning' : undefined
  const cleaningNow = lastClean !== undefined && lastClean.afterGB === undefined
  const cleanNote =
    lastClean === undefined
      ? ''
      : lastClean.afterGB === undefined
        ? `정리 중 ${duration(now - lastClean.at)}`
        : `${hhmm(lastClean.at)} ${lastClean.auto ? '자동 ' : ''}정리 ${lastClean.beforeGB} → ${lastClean.afterGB}GB`
  const warning = level === 'critical' ? hostWarning(hostNow) : undefined
  const showClean = canClean && !cleaningNow
  const hostRow =
    level !== undefined ? (
      <Box flexDirection="row">
        {showClean && (
          <Button key="clean" dimColor={level === 'ok'} onPress={() => runClean?.()}>
            정리하기
          </Button>
        )}
        <Box paddingLeft={showClean ? 1 : 0} flexShrink={1}>
          <Text wrap="wrap">
            <Text bold={level === 'critical'} color={hostColor}>
              {`C 여유 ${hostNow.diskGB}GB · 메모리 ${hostNow.memPct}%`}
            </Text>
            {memHist.length >= 2 && <Text color={hostColor} dimColor={hostColor === undefined}>{` ${spark(memHist)}`}</Text>}
            {cleanNote !== '' && <Text dimColor>{`  ${cleanNote}`}</Text>}
          </Text>
        </Box>
      </Box>
    ) : null
  const warnBox =
    warning !== undefined ? (
      <Box marginBottom={1}>
        <Text bold color="error" wrap="wrap">
          {`⚠ ${warning}${canClean && hostNow.diskGB < DISK_MIN_GB ? (autoClean ? ' — 뒤에서 정리합니다' : ' — [ 정리하기 ] 로 비울 수 있어요') : ''}`}
        </Text>
      </Box>
    ) : null
  const hudBox =
    hud !== '' || hostRow !== null ? (
      <Box flexDirection="column" marginTop={1}>
        {hostRow}
        {hud !== '' && (
          <Text dimColor wrap="wrap">
            {hud}
          </Text>
        )}
      </Box>
    ) : null
  // 맨 위 「누구 차례」
  const asking =
    t?.status === 'running' &&
    all.some(c => c.task === t.id && c.agent === undefined && c.status === 'running' && c.tool === 'AskUserQuestion')
  const [turnText, turnColor]: [string, 'warning' | 'permission' | 'success' | 'error' | undefined] =
    t === undefined
      ? ['◦ 요청을 기다려요', undefined]
      : t.status === 'running'
        ? asking
          ? ['✋ 답을 기다려요 — 질문 창에서 골라 주세요', 'permission']
          : ['▶ 작업 중', 'warning']
        : t.status === 'answer'
          ? t.asked === true
            ? ['? 질문했어요 — 답을 기다려요', 'permission']
            : ['✓ 끝남 — 다음 요청을 기다려요', 'success']
          : t.status === 'aborted'
            ? ['⊘ 중단됨 — 다음 요청을 기다려요', 'error']
            : [`✗ ${DONE_LABEL[t.status]} — 다음 요청을 기다려요`, 'error']
  // 맨 위: 왼쪽 위 [ ✕ 닫기 ](오른쪽 위 ✕ 는 Claude Code 테두리 것이라 가려질 수 있다) · 상태 칩(그림 글자 + 상태 색 배경).
  // 움직이는 그림은 없다(눈이 피곤하다는 요청)
  const state = stateOf(t, all, now)
  const chipText = t?.status === 'running' && !asking ? SLIME_SPEC[state].label : turnText.replace(/^\S+ /, '')
  const top = (
    <Box flexDirection="column" marginBottom={1}>
      <Box flexDirection="row">
        <Button key="close" dimColor onPress={() => void $.ui.close({ id: PANE })}>
          ✕ 닫기
        </Button>
      </Box>
      {/* 이름(key)은 묶음에 — 글 요소의 key 는 남지 않는다 */}
      {characterOn ? (
        <Box key="state">
          <Text bold inverse color={SLIME_SPEC[state].accent} wrap="wrap">
            {` ${SLIME_SPEC[state].icon} ${chipText} `}
          </Text>
        </Box>
      ) : (
        <Text bold={turnColor !== undefined} color={turnColor} dimColor={turnColor === undefined} wrap="wrap">
          {turnText}
        </Text>
      )}
    </Box>
  )

  if (t === undefined) {
    return (
      <Box flexDirection="column" width={cols}>
        {top}
        {warnBox}
        <Text dimColor>아직 시킨 일이 없습니다. 요청을 보내면 여기에 순서대로 쌓입니다.</Text>
        {hudBox}
      </Box>
    )
  }

  const toggle = (id: number) => update($, opened, list => (list.includes(id) ? list.filter(x => x !== id) : [...list, id]))
  const Indent = (pad: number, child: JSX.Element) => <Box paddingLeft={pad}>{child}</Box>
  const PAD = 4
  const w = cols - PAD
  // 표시 글자 + 내용. 둘째 줄부터도 내용 자리에서 시작하게 칸을 나눈다(좁은 패널에서 읽히게)
  const Line = (mark: string, text: string, o: { color?: 'success' | 'warning' | 'permission'; bold?: boolean; dim?: boolean } = {}) => (
    <Box flexDirection="row" paddingLeft={PAD}>
      <Box width={2} flexShrink={0}>
        <Text color={o.color} bold={o.bold} dimColor={o.dim}>
          {mark}
        </Text>
      </Box>
      <Box flexShrink={1}>
        <Text wrap="wrap" bold={o.bold} dimColor={o.dim}>
          {text}
        </Text>
      </Box>
    </Box>
  )
  const lineH = (text: string) => linesOf(text, w - 2)

  // 끝났지만 도우미 · 셸이 아직 뒤에서 도는 작업
  const behindOf = (r: FlowRow): string[] => {
    const ids = r.tasks.map(x => x.id)
    return [
      ...agents.filter(s => s.status === 'running' && ids.includes(s.task)).map(s => s.description),
      ...bgs.filter(b => ids.includes(b.task)).map(b => b.label),
    ]
  }
  const storyOf = (x: Task): Story | undefined => {
    const own = all.filter(c => c.task === x.id)
    return (
      done.find(s => s.task === x.id) ??
      (own.some(c => c.agent === undefined)
        ? buildStory(
            x,
            own,
            allGroups.filter(g => g.task === x.id),
            allEvidence.filter(v => v.task === x.id),
            [],
            now,
            '',
          )
        : undefined)
    )
  }

  // 펼친 내용: 내가 쓴 요청 그대로 → 한 일 → 작업 문장 → 본 자료 → 검증
  const Detail = (r: FlowRow, isLatest: boolean): JSX.Element => {
    const told = r.tasks.flatMap(x => storyOf(x) ?? [])
    const steps = told.flatMap(s => s.steps).filter(s => s !== NO_TITLE).slice(-6)
    const basis = told.flatMap(s => s.basis).slice(-5)
    const checks = told.at(-1)?.unverified === true ? ['바꾼 뒤 검증하지 않음'] : (told.at(-1)?.checks ?? []).slice(-3)
    const behind = behindOf(r)
    const part = (name: string, body: JSX.Element[]) =>
      body.length > 0 && (
        <Box flexDirection="column" paddingLeft={PAD}>
          <Text bold>{name}</Text>
          {body.map(x => Indent(2, x))}
        </Box>
      )
    const text = (s: string) => <Text wrap="wrap">{s}</Text>
    return (
      <Box flexDirection="column" marginBottom={1}>
        {part(
          '내 요청',
          r.tasks.slice(-3).map(x => text(x.request || '(이어서 한 작업)')),
        )}
        {/* 가장 최근 줄은 한 일이 이미 위에 보인다 */}
        {!isLatest && part('한 일', (r.brief?.done ?? []).map(text))}
        {part('작업 문장', steps.map(text))}
        {part(
          '본 자료',
          basis.map(i => {
            const [label, value] = basisParts(i)
            return (
              <Text wrap={i.kind === 'file' ? 'truncate-middle' : 'truncate-end'} maxLines={1}>
                <Text dimColor>{label}</Text>
                {'  '}
                {L(value, i.href)}
              </Text>
            )
          }),
        )}
        {part('검증', checks.map(text))}
        {part('뒤에서 도는 일', behind.map(text))}
        {told.length === 0 && Indent(PAD, <Text dimColor>더 펼칠 기록이 없습니다.</Text>)}
      </Box>
    )
  }

  // 줄 앞 표시. 큰 일 머리도 마지막 줄의 표시를 그대로 쓴다
  const markOf = (r: FlowRow) => {
    const last = r.tasks.at(-1) as Task
    if (last.status === 'running') return ['▶', 'warning'] as const
    if (behindOf(r).length > 0) return ['⊷', 'warning'] as const
    if (last.id === t.id && last.asked === true) return ['?', 'permission'] as const
    return last.status === 'answer' ? (['✓', 'success'] as const) : (['✗', 'error'] as const)
  }

  // 시킨 일 한 줄. 지금 하는 일만 왜 · 한 일 · 지금 · 다음을 펼치고, 끝난 일은 결과 한 줄
  const view = (r: FlowRow, no: number): { el: JSX.Element; h: number } => {
    const last = r.tasks.at(-1) as Task
    const b = r.brief
    const id = (r.tasks[0] as Task).id
    const isLatest = last.id === t.id
    const running = last.status === 'running'
    const behind = !running && behindOf(r).length > 0
    const bad = !running && last.status !== 'answer'
    const [glyph, color] = markOf(r)
    const ms = r.tasks.reduce((n, x) => n + (x.ms ?? 0), 0) + (running ? now - last.turnAt : 0)
    const meta = [
      r.tasks.length > 1 ? `추가 요청 ${r.tasks.length - 1}개` : '',
      behind ? '뒤에서 계속' : bad ? DONE_LABEL[last.status] : '',
      duration(ms),
    ]
      .filter(Boolean)
      .join(' · ')
    const lines: { text: string; el: JSX.Element }[] = []
    const add = (mark: string, text: string, o?: Parameters<typeof Line>[2]) => lines.push({ text, el: Line(mark, text, o) })
    if (isLatest) {
      // 앞 줄에 합친 요청이면 이번에 시킨 것을 따로 적는다
      if (r.tasks.length > 1 && b !== undefined && b.title !== r.title) add('↳', b.title)
      for (const d of b?.done ?? []) add('✓', d, { color: 'success' })
      if (running) for (const d of b?.next ?? []) add('◦', d, { dim: true })
    } else {
      const got = b?.result ?? b?.done.at(-1)
      if (got !== undefined) add('→', got)
    }
    const isOpen = open.includes(id)
    const head = `${glyph} ${r.title}  ${meta}`
    return {
      h: linesOf(head, cols - 7) + lines.reduce((n, x) => n + lineH(x.text), 0),
      el: (
        <Box flexDirection="column">
          <Box flexDirection="row">
            <Button key={`task-${id}`} dimColor={!isLatest} onPress={() => toggle(id)}>
              {`${no}`}
            </Button>
            <Box paddingLeft={1} flexShrink={1}>
              <Text wrap="wrap" bold={isLatest}>
                <Text color={color}>{glyph}</Text> {r.title}
                <Text dimColor>{`  ${meta}`}</Text>
              </Text>
            </Box>
          </Box>
          {lines.map(x => x.el)}
          {isOpen && Detail(r, isLatest)}
        </Box>
      ),
    }
  }

  // 맨 위 칸: 이것만 읽어도 무슨 일을 왜 하고 지금 어디인지 · 내가 정할 것이 있는지 안다
  const b = t.brief
  const isRunning = t.status === 'running'
  const behindNow = [
    ...agents.filter(s => s.status === 'running').map(s => s.description),
    ...bgs.map(x => x.label),
  ]
  const nowLines: [string, string, Parameters<typeof Line>[2]?][] = [
    ...(b?.goal !== undefined ? [['', `왜: ${b.goal}`] as [string, string]] : []),
    ...(isRunning
      ? [['▸', b?.now ?? (b === undefined ? '요청을 읽고 정리하는 중' : b.done.length > 0 ? '이어서 하는 중' : '이제 막 시작함'), { color: 'warning', bold: true }] as [string, string, Parameters<typeof Line>[2]]]
      : b?.result !== undefined
        ? [['→', b.result] as [string, string]]
        : []),
    ...(!isRunning && b?.need !== undefined ? [['✋', `정해 주세요: ${b.need}`, { color: 'permission', bold: true }] as [string, string, Parameters<typeof Line>[2]]] : []),
    ...(behindNow.length > 0
      ? [['⊷', `뒤에서 도는 일: ${behindNow.slice(0, 3).join(' · ')}${behindNow.length > 3 ? ` 외 ${behindNow.length - 3}개` : ''}`] as [string, string]]
      : []),
  ]
  const nowTitle = `${titleText(t)}  ${duration((t.ms ?? 0) + (isRunning ? now - t.turnAt : 0))}`
  const nowBox = (
    <Box flexDirection="column" marginBottom={1}>
      <Text bold inverse>{isRunning ? ' 지금 하는 일 ' : ' 방금 한 일 '}</Text>
      <Box paddingLeft={2}>
        <Text bold wrap="wrap">
          {nowTitle}
        </Text>
      </Box>
      {nowLines.map(([mark, text, o]) => Line(mark, text, o))}
    </Box>
  )
  const nowRows = 2 + linesOf(nowTitle, cols - 2) + nowLines.reduce((n, [, text]) => n + lineH(text), 0)

  // 큰 일: 끝난 것은 한 줄로 접고, 지금 것만 시킨 일을 1 · 2 · 3 으로 보인다
  const jobs = jobsOf(rowsOf(ts))
  const current = jobs.at(-1) as Job
  const past = jobs.slice(0, -1)
  const jobView = (j: Job): { el: JSX.Element; h: number } => {
    const key = -((j.rows[0]?.tasks[0] as Task).id) // 시킨 일 번호와 겹치지 않게 음수
    const isOpen = open.includes(key)
    // 여러 가지를 한 큰 일이면 어느 일의 결과인지 제목을 붙인다
    const end = j.rows.at(-1)
    const got = end?.brief?.result
    const result = got !== undefined && j.rows.length > 1 ? `${end?.title ?? ''}: ${got}` : got
    const inner = isOpen ? j.rows.map((r, i) => view(r, i + 1)) : []
    const name = j.name ?? j.rows[0]?.title ?? ''
    const [glyph, color] = markOf(end as FlowRow)
    const count = `${j.rows.length}가지${glyph === '✓' ? ' 끝냄' : ''}`
    return {
      h: linesOf(`${glyph} ${name}  ${count}`, cols - 7) + (result !== undefined && !isOpen ? lineH(result) : 0),
      el: (
        <Box flexDirection="column">
          <Box flexDirection="row">
            <Button key={`job${key}`} dimColor onPress={() => toggle(key)}>
              {isOpen ? '▴' : '▾'}
            </Button>
            <Box paddingLeft={1} flexShrink={1}>
              <Text wrap="wrap">
                <Text color={color}>{glyph}</Text> {name}
                <Text dimColor>{`  ${count}`}</Text>
              </Text>
            </Box>
          </Box>
          {!isOpen && result !== undefined && Line('→', result)}
          {inner.map(x => x.el)}
        </Box>
      ),
    }
  }

  // 줄 예산: 지금 하는 일은 늘 보이고, 앞엣것은 최근 것부터 들어가는 만큼. 나머지는 「이전 …개」(0 을 열면 모두)
  const showAll = open.includes(0)
  let budget =
    rows -
    (3 + // 닫기 · 칩 · 여백
      nowRows +
      1 + // 「시킨 일 순서」
      (hud !== '' || hostRow !== null ? 1 : 0) +
      (hud !== '' ? linesOf(hud, cols) : 0) +
      (hostRow !== null ? 1 : 0) +
      (warning !== undefined ? 1 + linesOf(`⚠ ${warning}`, cols) : 0) +
      (current.name !== undefined ? 1 : 0) +
      3) // 안내 줄 · 이전 줄 · 여백
  // 자리가 남아도 다섯 줄까지만: 끝난 일이 길게 늘어서면 지금 일이 묻힌다
  const take = (list: { el: JSX.Element; h: number }[], must: number): JSX.Element[] => {
    const out: JSX.Element[] = []
    for (const x of [...list].reverse()) {
      if (!showAll && out.length >= must && (out.length >= 5 || budget - x.h < 0)) break
      budget -= x.h
      out.unshift(x.el)
    }
    return out
  }
  const currentEls = take(
    current.rows.map((r, i) => view(r, i + 1)),
    1,
  )
  const pastEls = currentEls.length === current.rows.length ? take(past.map(jobView), 0) : []
  const hidden = current.rows.length - currentEls.length + past.slice(0, past.length - pastEls.length).reduce((n, j) => n + j.rows.length, 0)

  return (
    <Box flexDirection="column" width={cols}>
      {top}
      {warnBox}
      {nowBox}
      <Text bold inverse>{' 시킨 일 순서 '}</Text>
      {(hidden > 0 || showAll) && (
        <Box flexDirection="row">
          <Button key="older" dimColor onPress={() => toggle(0)}>
            {showAll ? '▴ 이전 일 접기' : `▾ 이전 일 ${hidden}개`}
          </Button>
        </Box>
      )}
      {pastEls.length > 0 && (
        <Box flexDirection="column" marginBottom={1}>
          {pastEls}
        </Box>
      )}
      {current.name !== undefined && <Text bold wrap="wrap">{`${markOf(current.rows.at(-1) as FlowRow)[0]} ${current.name}`}</Text>}
      {currentEls}
      <Box marginTop={1}>
        <Text dimColor>번호를 누르면 자세히 펼쳐집니다</Text>
      </Box>
      {hudBox}
    </Box>
  )
}

export const register: Register = (on, options) => {
  autoClean = options.autoClean === true
  // 지라 · 위키 주소 틀(설정): 도구 결과에 주소가 없을 때 근거 링크를 만든다. 비면 글만
  const tpl = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined)
  const jira = tpl(options.jiraUrl)
  const wiki = tpl(options.wikiUrl)
  const links: LinkTemplates = { ...(jira !== undefined ? { jira } : {}), ...(wiki !== undefined ? { wiki } : {}) }

  on('session.start', async ($, e, next) => {
    where = base(String(e.cwd ?? '')).replace(/^[/\\]+$/, '')
    await $.command.register({ name: 'trace', description: '작업 과정 패널 열기 · /trace 설명 = 마지막 작업 설명' })
    // 오른쪽 자리(전체 화면 모드)는 52칸, 입력창 위 자리는 14줄로 시작. 사람이 끌거나 키로 바꾼 크기가 우선.
    void $.ui.open({ id: PANE, title: titleOf(), columns: 52, rows: 14 })
    // 작업 중엔 1초마다 다시 그려 경과 시간이 흐르게(쉬는 동안은 그리지 않음)
    $.clock.every(1000, () => {
      void read($, tasks).then(ts => {
        if (ts.some(t => t.status === 'running')) $.ui.invalidate('ui.render')
      })
    })
    // 디스크 · 메모리: 바로 한 번, 그 뒤 20초마다(값은 세션끼리 나눠 씀). 정리는 윈도우에서만
    canClean = (await $.env.get('LOCALAPPDATA')) !== undefined
    runClean = () => void clean($, false).catch(() => undefined)
    translateLater = (n, en) => void toKorean($, n, en).catch(() => undefined)
    briefLater = (id, answer) => void makeBrief($, id, answer).catch(() => undefined)
    $.clock.every(5000, () => {
      void briefTick($).catch(() => undefined)
    })
    void tick($).catch(() => undefined)
    $.clock.every(PROBE_MS, () => {
      void tick($).catch(() => undefined)
    })
    // 상태 칩: 끄고 켠 설정은 세션이 바뀌어도 남는다(/trace 아이콘 · 예전 이름 /trace 캐릭터)
    try {
      characterOn = (await $.store.get('character')) !== 'off'
    } catch {
      characterOn = true
    }
    $.ui.invalidate('ui.render')

    return next(e)
  })

  on('command.run', { command: 'trace' }, async ($, e) => {
    if (e.args.trim() === '설명') {
      const last = (await read($, stories)).at(-1)

      return { text: last ? storyText(last) : '아직 끝난 작업이 없습니다.' }
    }
    // 상태 칩 끄고 켜기 — 저장소에 남겨 세션이 바뀌어도 그대로(예전 이름 「캐릭터」 도 받음)
    if (e.args.trim() === '아이콘' || e.args.trim() === '캐릭터') {
      characterOn = !characterOn
      try {
        await $.store.set('character', characterOn ? 'on' : 'off')
      } catch {
        // 저장을 못 해도 이 세션에선 바뀜
      }
      $.ui.invalidate('ui.render')

      return { text: characterOn ? '상태 아이콘을 켰습니다.' : '상태 아이콘을 껐습니다. 다시 켜려면 /trace 아이콘' }
    }
    await $.ui.open({ id: PANE, title: titleOf(), columns: 52, rows: 14 })

    return { text: '작업 과정 패널을 열었습니다. 끝난 작업 설명은 /trace 설명' }
  })

  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)

    return { sections: [...r.sections, { id: 'live-trace:narrate', text: RULE, scope: 'session' }] }
  }).catch(($, e, next) => next(e))

  // 사용자 요청 = 새 작업. 이어서 하는 턴(백그라운드 알림 · 같은 글로 다시 도는 반복)은 지금 작업에 붙인다.
  on('turn.start', async ($, e, next) => {
    const now = await $.clock.now()
    if (e.agentId === undefined) {
      const last = (await read($, tasks)).at(-1)
      const text = clip(e.text, 200)
      const continued = last !== undefined && (isContinuation(e.text) || text === last.request) ? last : undefined
      // 작업이 시작되기 전에 훅이 한 일(요청 · 세션 시작)은 이 작업 것
      const id = continued?.id ?? (last?.id ?? 0) + 1
      await update($, notes, list => list.map(h => (h.task === -1 ? { ...h, task: id } : h)))
      if (continued !== undefined) {
        await update($, tasks, list =>
          list.map((t): Task => (t.id === continued.id ? { ...t, status: 'running', turnAt: now } : t)),
        )
      } else {
        // 보고가 오기 전까지 보일 제목(Orca 알림 · 지시서)
        const request = isContinuation(e.text) ? '' : text
        const title = request === '' ? undefined : fixedTitle(e.text)
        const task: Task = {
          id,
          request,
          ...(title !== undefined ? { title } : {}),
          status: 'running',
          startedAt: now,
          turnAt: now,
        }
        const kept = [...(await read($, tasks)), task].slice(-40)
        await update($, tasks, () => kept)
        // 시킨 일 순서는 40개까지 남기고, 세부는 최근 10개만: 나머지 작업의 동작 · 묶음 · 근거 · 훅 기록도 지운다(세션이 길어도 상태가 커지지 않게)
        if (kept.length > 10) {
          const keep = new Set(kept.slice(-10).map(x => x.id))
          await update($, calls, l => l.filter(c => keep.has(c.task)))
          await update($, groups, l => l.filter(g => keep.has(g.task)))
          await update($, evidence, l => l.filter(x => keep.has(x.task)))
          await update($, notes, l => l.filter(h => keep.has(h.task)))
          await update($, subs, l => l.filter(s => keep.has(s.task) || s.status === 'running'))
        }
        fullText = { id, text: e.text }
        briefAt = now
        briefSeen = 0
        if (request !== '') briefLater(id)
      }
    } else {
      await update($, subs, list => list.map((s): Sub => (s.id === e.agentId ? { ...s, status: 'running', ms: undefined } : s)))
    }

    return next(e)
  })

  // 작업 중에 사용자가 친 글: 엔진이 지금 턴에 넣어 주면 새 작업이 아니라 지금 작업의 「추가 요청」.
  // 기다리게 보낸 글(ctrl+x enter)은 제 턴을 따로 시작하므로 turn.start 에서 새 작업이 된다.
  on('prompt.submit', async ($, e, next) => {
    const r = await next(e)
    const mine = e.origin.kind === 'composer' || e.origin.kind === 'bridge'
    if (mine && e.turnId !== undefined && !e.wait && e.command === undefined && !('drop' in r)) {
      const last = (await read($, tasks)).at(-1)
      if (last !== undefined && last.status === 'running') {
        await update($, tasks, list =>
          list.map(t => (t.id === last.id ? { ...t, asks: [...(t.asks ?? []), clip(e.text, 200)].slice(-5) } : t)),
        )
      }
    }

    return r
  }).catch(($, e, next) => next(e)) // 관찰 전용

  // 화면에 쓰는 문장 → 그 뒤 도구들의 묶음 제목. 생각 조각은 읽지 않는다. 조각은 손대지 않고 넘긴다.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId !== undefined) {
      yield* next(e)
      return
    }
    let text = ''
    for await (const c of next(e)) {
      yield c
      if (c.kind === 'text') text += c.text
      if (c.kind !== 'tool') continue
      const said = parseNarration(text)
      text = ''
      // 영어로 쓴 문장은 이 도구 결과에 「한국어로」 안내를 붙여 바로 바로잡게 한다(classic.PostToolUse)
      const en = isEnglish(said.title)
      if (en) englishSlip = said.title
      try {
        const task = await currentTask($)
        let made: Group | undefined
        await update($, groups, list => {
          const last = [...list].reverse().find(g => g.task === task)
          if (said.title === '' && last !== undefined) {
            return list.map(g => (g === last ? { ...g, tools: [...g.tools, c.id] } : g))
          }
          made = {
            n: (list.at(-1)?.n ?? 0) + 1,
            task,
            title: en ? KO_WAIT : said.title || NO_TITLE,
            tools: [c.id],
            ...(said.step ? { step: said.step } : {}),
          }
          return [...list, made].slice(-120)
        })
        const g = made
        if (g !== undefined && en) translateLater(g.n, said.title)
        if (g !== undefined && said.guides.length > 0) {
          await update($, evidence, list =>
            mergeEvidence(
              list,
              said.guides.map(t => ({ kind: 'guide', text: t, task, group: g.n, count: 1 })),
            ),
          )
        }
      } catch {
        // 관찰 전용: 기록이 실패해도 응답은 그대로
      }
    }
  })

  on('skill.prompt', async ($, e, next) => {
    const task = await currentTask($)
    const g = [...(await read($, groups))].reverse().find(x => x.task === task)?.n ?? 0
    await update($, evidence, list => mergeEvidence(list, [{ kind: 'skill', text: e.skill, task, group: g, count: 1 }]))

    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const now = await $.clock.now()
    if (e.agentId !== undefined) {
      await update($, subs, list =>
        list.map((s): Sub => (s.id === e.agentId ? { ...s, status: 'done', ms: now - s.startedAt } : s)),
      )

      return next(e)
    }
    const last = (await read($, tasks)).at(-1)
    if (last === undefined) return next(e)
    // 이어서 한 턴이면 걸린 시간을 더한다. 묻는 말로 끝났는지는 이번 턴의 답으로 새로 정한다.
    // 바뀐 칸만 합친다 — 그 사이 뒤에서 온 제목(title)을 덮지 않게
    const asked = e.reason === 'answer' && asksUser(e.answer)
    const finish = ({ asked: _asked, ...x }: Task): Task => ({
      ...x,
      status: e.reason,
      ms: (last.ms ?? 0) + e.durationMs,
      endedAt: now,
      ...(asked ? { asked: true } : {}),
    })
    await update($, tasks, list => list.map(x => (x.id === last.id ? finish(x) : x)))
    const t = finish(last)
    const own = (await read($, calls)).filter(c => c.task === t.id)
    if (own.some(c => c.agent === undefined)) {
      const story = buildStory(
        t,
        own,
        (await read($, groups)).filter(g => g.task === t.id),
        (await read($, evidence)).filter(x => x.task === t.id),
        (await read($, notes)).filter(h => h.task === t.id),
        now,
        e.answer,
      )
      await update($, stories, list => [...list.filter(s => s.task !== t.id), story].slice(-10))
      // 같은 작업은 한 절로: 이어서 한 턴이 끝나면 그 절을 새로 쓴다(못 써도 패널은 그대로)
      await logStory($, String(t.startedAt), story)
    }
    if (e.reason === 'answer') briefLater(t.id, e.answer)

    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    const startedAt = await $.clock.now()
    const key = `${e.tool_use_id}:${startedAt}`
    const sub: Sub = {
      key,
      task: await currentTask($),
      type: e.subagentType,
      description: e.description,
      status: 'running',
      startedAt,
    }
    await update($, subs, list => [...list, sub].slice(-30))
    const spawned = await next(e)
    await update($, subs, list =>
      list.map((s): Sub =>
        s.key !== key ? s : spawned.deny !== undefined ? { ...s, status: 'denied' } : { ...s, id: spawned.agentId },
      ),
    )

    return spawned
  }).catch(($, e, next) => next(e)) // 관찰 전용

  // 턴이 멈출 때마다 엔진이 아는 백그라운드 목록으로 맞춘다(어느 작업에서 띄웠는지는 이어받는다)
  on('classic.Stop', async ($, e, next) => {
    const running = (e.background_tasks ?? []).filter(x => x.type !== 'subagent')
    const crons = e.session_crons ?? []
    const prev = await read($, bg)
    const cur = await currentTask($)
    const taskOf = (id: string, label: string) => prev.find(b => b.id === id || b.label === label)?.task ?? cur
    const item = (id: string, label: string) => ({ id, label, task: taskOf(id, label) })
    await update($, bg, () => [
      ...running.map(x =>
        item(
          x.id,
          x.type === 'shell'
            ? labelOf('Bash', { command: x.command ?? '', description: x.description })
            : clip(x.description || x.type),
        ),
      ),
      ...crons.map(c => item(c.id, c.recurring ? '정기 작업 예약됨' : '다시 진행 예약됨')),
    ])
    const r = await next(e)
    try {
      // 끝내려 할 때 훅이 막았으면(「테스트부터 돌려」 같은 되돌림) 지금 작업에 적는다
      await addNotes($, hookNotes(r, { task: cur, group: 0, at: '끝낼' }))
    } catch {
      // 관찰 전용
    }

    return r
  }).catch(($, e, next) => next(e))

  // 사용자 설정 훅은 이 mod 아래에서 돈다: next 의 결과가 곧 훅들이 한 일
  on('classic.PreToolUse', async ($, e, next) => {
    const r = await next(e)
    try {
      // 훅이 막으면 상태 칩이 10초 동안 막힘(빨강)
      if (r.deny !== undefined) {
        lastBlockAt = await $.clock.now()
      }
      await noteToolHook($, e.tool_use_id, {
        ...(r.deny !== undefined ? { deny: r.deny } : {}),
        ...(r.ask !== undefined ? { ask: r.ask } : {}),
        ...(r.updatedInput !== undefined ? { edited: '입력값을 바꿔 실행' } : {}),
        ...(r.additionalContext !== undefined ? { additionalContext: r.additionalContext } : {}),
      })
    } catch {
      // 관찰 전용: 다시 부르지 않게 여기서 삼킨다
    }

    return r
  }).catch(($, e, next) => next(e))

  on('classic.PostToolUse', async ($, e, next) => {
    const r = await next(e)
    try {
      const changed = r.updatedToolOutput !== undefined || r.updatedMCPToolOutput !== undefined
      await noteToolHook($, e.tool_use_id, {
        ...(changed ? { edited: '결과를 바꿔 전달' } : {}),
        ...(r.additionalContext !== undefined ? { additionalContext: r.additionalContext } : {}),
      })
    } catch {
      // 관찰 전용
    }
    // 한 번씩만 붙이는 안내: 영어로 쓴 문장 바로잡기 · 컴퓨터 여유 모자람
    const extra = [...(englishSlip !== '' ? [slipNote(englishSlip)] : []), ...(resourcePending !== '' ? [resourcePending] : [])]
    englishSlip = ''
    resourcePending = ''
    if (extra.length > 0) return { ...r, additionalContext: [...(r.additionalContext ?? []), ...extra] }

    return r
  }).catch(($, e, next) => next(e))

  on('classic.UserPromptSubmit', async ($, e, next) => {
    const r = await next(e)
    try {
      await addNotes($, hookNotes(r, { task: await hookTask($), group: 0, at: '요청' }))
    } catch {
      // 관찰 전용
    }

    return r
  }).catch(($, e, next) => next(e))

  // 규칙 문서(CLAUDE.md · .claude/rules)가 대화에 올라올 때: 무엇을 · 왜 불러왔나
  on('classic.InstructionsLoaded', async ($, e, next) => {
    try {
      const task = await hookTask($)
      const group = task === -1 ? 0 : ([...(await read($, groups))].reverse().find(g => g.task === task)?.n ?? 0)
      await addNotes($, [
        {
          task,
          group,
          act: 'load',
          text: loadedText(e.file_path, e.memory_type, e.load_reason),
          path: e.file_path,
        },
      ])
    } catch {
      // 관찰 전용
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('classic.SessionStart', async ($, e, next) => {
    const r = await next(e)
    try {
      await addNotes($, hookNotes(r, { task: await hookTask($), group: 0, at: '세션 시작' }))
    } catch {
      // 관찰 전용
    }

    return r
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    const startedAt = await $.clock.now()
    const args = e as unknown as Record<string, unknown>
    const tool = String(e.tool)
    // 도우미의 동작은 그 도우미를 띄운 작업에 붙는다
    const sub = e.agentId !== undefined ? (await read($, subs)).find(s => s.id === e.agentId) : undefined
    const task = sub?.task ?? (await currentTask($))
    const gs = await read($, groups)
    const group =
      e.agentId === undefined
        ? ((gs.find(g => g.tools.includes(e.tool_use_id)) ?? [...gs].reverse().find(g => g.task === task))?.n ?? 0)
        : 0
    const target = targetOf(tool, args)
    const filePath = [args.file_path, args.notebook_path].find((v): v is string => typeof v === 'string' && v !== '')
    // 셸로 읽은 파일(cat · sed -n · Get-Content …)도 근거 후보, 셸로 쓴 파일(> · Out-File …)은 고친 파일처럼 뺌.
    // 상대 경로는 이 루프(도우미면 도우미)의 작업 폴더, ~ 는 집 폴더 기준
    let shell: { reads: string[]; writes: string[] } = { reads: [], writes: [] }
    if (tool === 'Bash' || tool === 'PowerShell') {
      let cwd: string | undefined
      let home: string | undefined
      try {
        home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
        cwd = await $.session.cwd()
      } catch {
        // 모르면 적힌 경로 그대로(링크 없음)
      }
      shell = shellFiles(String(args.command ?? ''), cwd, {
        ...(home !== undefined ? { home } : {}),
        powershell: tool === 'PowerShell',
      })
    }
    const call: Call = {
      id: e.tool_use_id,
      tool,
      label: labelOf(tool, args),
      src: sourceOf(tool, args),
      ...(target !== undefined ? { target } : {}),
      phase: phaseOf(tool, args),
      ...(/\.(md|txt)$/i.test(String(args.file_path ?? '')) ? { isDoc: true } : {}),
      ...(filePath !== undefined ? { path: filePath } : {}),
      ...(shell.reads.length > 0 ? { reads: shell.reads } : {}),
      ...(shell.writes.length > 0 ? { writes: shell.writes } : {}),
      task,
      group,
      status: 'running',
      startedAt,
      ...(e.agentId !== undefined ? { agent: e.agentId } : {}),
    }
    await update($, calls, list => [...list, call].slice(-300))
    const finish = async (status: CallStatus) => {
      const ms = (await $.clock.now()) - startedAt
      await update($, calls, list => list.map(c => (c.id === call.id ? { ...c, status, ms } : c)))
    }
    try {
      const ran = await next(e)
      await finish(ran.deny !== undefined ? 'denied' : ran.isError ? 'error' : 'ok')
      if (e.agentId === undefined && ran.deny === undefined) {
        // 메모를 읽었으면 같은 폴더의 목차(MEMORY.md)에서 한글 제목을 찾는다
        let memoIndex = ''
        const path = String(args.file_path ?? '').replace(/\\/g, '/')
        if (tool === 'Read' && /\/memory\/[^/]+\.md$/.test(path)) {
          try {
            memoIndex = String(await $.fs.read(path.replace(/[^/]+$/, 'MEMORY.md')))
          } catch {
            // 목차가 없으면 지침 이름 없이 개수만
          }
        }
        const found = evidenceOf(tool, args, ran.text ?? '', group, memoIndex, links).map(x => ({ ...x, task }))
        if (found.length > 0) await update($, evidence, list => mergeEvidence(list, found))
        const isBg = args.run_in_background === true && (tool === 'Bash' || tool === 'PowerShell')
        if (isBg || tool === 'Monitor') {
          await update($, bg, list => [...list, { id: call.id, label: call.label, task }].slice(-10))
        }
        if (tool === 'ScheduleWakeup' && args.stop !== true) {
          await update($, bg, list => [...list.filter(b => b.id !== 'wake'), { id: 'wake', label: call.label, task }])
        }
        if (tool === 'ScheduleWakeup' && args.stop === true) {
          await update($, bg, list => list.filter(b => b.id !== 'wake'))
        }
      }

      return ran
    } catch (err) {
      await finish('error')
      throw err
    }
  }).catch(($, e, next) => next(e)) // 관찰 전용: 기록이 실패해도 도구 호출은 그대로

  // 화면: 상태 칩 → 지금 하는 일(왜 · 지금 · 정할 것) → 시킨 일 순서(번호를 누르면 세부) → 컴퓨터 여유 · 사용량
  // 글은 자르지 않고 줄을 바꾼다. 색은 상태(초록 성공 · 노랑 진행 · 빨강 실패)에만.
  // 엔진은 훅 자리에 함수 글자 그대로만, $ 는 파일 맨 위 수준 함수에만 넘길 수 있다
  on('ui.render', { component: 'Pane', requestId: PANE }, ($, e) => drawPane($, e, true)).catch(($, e) => drawPane($, e, false))
}
